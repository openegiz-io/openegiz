"""Constrained receding-horizon economic MPC for the Shatyrkul simulator.

Problem solved each cycle (every `schema.MPC_CADENCE_S` simulated seconds):

    min_u  (1/N) sum_k [ -R_k + w_e * SEC_k + lambda . (pv_k - pv_nom) ]
           + w_u * sum_j |(u_j - u_{j-1}) / max_step|^2 + w_r * |(u_end - u_nom) / range|^2
           + soft penalties (power <= cap, grade >= floor (СИМ), mill load <= limit, sump dilution >= min)
    s.t.   effective bounds (policy bounds tightened by active Safety Gate interlocks)
           |u_0 - u_ref| <= max_step, |u_j - u_{j-1}| <= max_step

* R (recovery, %), SEC (specific energy, kWh/t), P (power, kW), grade (% Cu, СИМ), mill load
  and sump dilution come from the steady-state map `physics.steady_state` (the plant's
  own unit operations). Each output follows it with a first-order lag `TAU_Y_S`, and the
  setpoints reach the plant through the per-actuator lags from `schema.SETPOINTS`.
* Offset-free: an output-disturbance observer (`bias = y_measured - y_model`) absorbs
  model mismatch, virtual-sensor error and noise.
* `lambda` holds economic shadow prices for throughput, reagent, aeration, pumping and
  water. They are calibrated so the design setpoints are the optimum on design ore, so
  the controller only re-optimises when the ore or a constraint changes.
* Move blocking: `BLOCKS` free moves over `HORIZON_STEPS` steps of `MPC_CADENCE_S`.

Backends: CasADi + IPOPT (exact derivatives, preferred) or SciPy SLSQP on the identical
objective (fallback when CasADi is unavailable). The solver name and solve time are
reported for every cycle.
"""

from __future__ import annotations

import logging
import math
import threading
import time
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any

from kazakhmys.common import schema

from . import physics as ph

log = logging.getLogger("kazakhmys.mpc")

KEYS = ph.SETPOINT_KEYS
SPECS = tuple(schema.SETPOINT_BY_KEY[k] for k in KEYS)
NU = len(KEYS)
HORIZON_STEPS = schema.MPC_HORIZON_STEPS
DT_S = schema.MPC_CADENCE_S
BLOCKS = 3
BLOCK_OF_STEP = tuple(min(k, BLOCKS - 1) for k in range(HORIZON_STEPS))
TAU_Y_S = 35.0
SS_ITERATIONS = 8

Y_KEYS = ("recovery_pct", "p80_um", "specific_energy_kwh_t", "power_kw", "conc_cu_pct", "mill_load_pct")
NY = len(Y_KEYS)

W_E = 0.5  # recovery points per kWh/t
W_PLAN = 0.5  # production-plan tracking, per (10 t/h deviation)^2
W_Q = 1.0  # exponent on feed in the copper production index (1 = copper produced)
W_U = 0.05  # per (move / max_step)^2
OBSERVER_GAIN = 0.2  # output-disturbance filter gain per cycle (noise rejection)
W_R = 0.5  # per (distance from design / range)^2 at the end of the horizon
W_POWER = 6.0
W_GRADE = 4.0
W_LOAD = 2.0
W_DILUTION = 2.0
POWER_MARGIN = 0.985  # target <= 98.5 % of the cap
GRADE_MARGIN_PCT = 0.15
MILL_LOAD_LIMIT_PCT = 90.0
DILUTION_MIN_M3H = 30.0
TERMINAL_WEIGHT = 4.0

NOMINAL = tuple(ph.NOMINAL_SETPOINTS[k] for k in KEYS)
RANGES = tuple(s.max - s.min for s in SPECS)
STEPS = tuple(s.max_step for s in SPECS)
ALPHA = tuple(1.0 - math.exp(-DT_S / ph.ACTUATOR_TAU_S[k]) for k in KEYS)
BETA = 1.0 - math.exp(-DT_S / TAU_Y_S)


def economic_value(recovery_pct: Any, specific_energy_kwh_t: Any, feed_tph: Any) -> Any:
    """Copper production index (recovery weighted by feed, % of design) minus energy cost."""
    return recovery_pct * (feed_tph / schema.NOMINAL_FEED_TPH) ** W_Q - W_E * specific_energy_kwh_t


def _economic(ss: dict[str, Any]) -> Any:
    return economic_value(ss["recovery_pct"], ss["specific_energy_kwh_t"], ss["feed_tph"])


def _shadow_prices() -> tuple[float, ...]:
    """d(R - w_e SEC)/du at the design point on design ore (central differences)."""
    out = []
    for i in range(NU):
        h = 0.01 * RANGES[i]
        up, dn = list(NOMINAL), list(NOMINAL)
        up[i] += h
        dn[i] -= h
        f_up = _economic(ph.steady_state(tuple(up), schema.BOND_WI_NOMINAL_KWH_T, ph.FEED_CU_PCT_NOMINAL, iterations=40))
        f_dn = _economic(ph.steady_state(tuple(dn), schema.BOND_WI_NOMINAL_KWH_T, ph.FEED_CU_PCT_NOMINAL, iterations=40))
        out.append((f_up - f_dn) / (2.0 * h))
    return tuple(out)


LAMBDA = _shadow_prices()


# --------------------------------------------------------------------------- measurement


@dataclass
class MpcMeasurement:
    """What the controller sees: telemetry only, so live and standalone use the same path."""

    t_s: float
    setpoints: dict[str, float]  # last applied setpoint per key (gate rate-limit reference)
    pv: dict[str, float]  # measured actuator process values
    bond_wi: float
    feed_cu_pct: float
    y: dict[str, float]  # Y_KEYS
    power_cap_kw: float | None = None
    circulating_load_pct: float = 157.0
    grade_floor_pct: float = schema.CONC_GRADE_FLOOR_PCT_SIM


def measurement_from_features(
    features: dict[str, dict[str, Any]], setpoints: dict[str, float] | None, t_s: float,
    power_cap_kw: float | None = None,
) -> MpcMeasurement:
    """Build a measurement from `PlantEngine.twin_features()` or Ditto twin feature values."""

    def f(twin: str, feat: str, default: float) -> float:
        v = (features.get(schema.thing_id(twin)) or {}).get(feat)
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else default

    sps = {}
    pvs = {}
    for spec in SPECS:
        sp_val = (setpoints or {}).get(spec.key)
        if sp_val is None:
            sp_val = f(spec.twin, spec.field, spec.nominal)
        sps[spec.key] = float(sp_val)
        pvs[spec.key] = f(spec.twin, schema.SETPOINT_PV[spec.key], sps[spec.key])
    ns = ph.NOMINAL_STEADY
    y = {
        "recovery_pct": f("plant-01", "est_recovery_pct", ns["recovery_pct"]),
        "p80_um": f("circuit-comminution", "est_p80_um", ns["p80_um"]),
        "specific_energy_kwh_t": f("power-bus", "specific_energy_kwh_t", ns["specific_energy_kwh_t"]),
        "power_kw": f("power-bus", "power_kw", ns["power_kw"]),
        "conc_cu_pct": f("plant-01", "est_conc_cu_pct", ns["conc_cu_pct"]),
        "mill_load_pct": f("mill-01", "mill_load_pct", ns["mill_load_pct"]),
    }
    cap = power_cap_kw
    if cap is None:
        raw = (features.get(schema.thing_id("power-bus")) or {}).get("power_cap_kw")
        cap = float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) and raw > 0 else None
    return MpcMeasurement(
        t_s=float(t_s), setpoints=sps, pv=pvs,
        bond_wi=f("ore-blend-current", "bond_wi_kwh_t", schema.BOND_WI_NOMINAL_KWH_T),
        feed_cu_pct=f("ore-blend-current", "feed_cu_pct", ph.FEED_CU_PCT_NOMINAL),
        y=y, power_cap_kw=cap,
        circulating_load_pct=f("circuit-comminution", "circulating_load_pct", ns["circulating_load_pct"]),
    )


def effective_bounds_from_interlocks(active: list[dict]) -> dict[str, tuple[float, float]]:
    """Stage 2a `active_interlocks_snapshot()` -> per-key (min, max) after cap_min/cap_max."""
    out: dict[str, tuple[float, float]] = {}
    for item in active or []:
        key = f"{schema.short_name(str(item.get('thing_id', '')))}.{item.get('field')}"
        spec = schema.SETPOINT_BY_KEY.get(key)
        cap = item.get("cap_value")
        if spec is None or not isinstance(cap, (int, float)):
            continue
        lo, hi = out.get(key, (spec.min, spec.max))
        if item.get("action") == "cap_max":
            hi = min(hi, float(cap))
        elif item.get("action") == "cap_min":
            lo = max(lo, float(cap))
        out[key] = (lo, hi)
    return out


# --------------------------------------------------------------------------- prediction model


def ru0_from_cl(circulating_load_pct: float) -> float:
    """Warm start of the circulating-load fixed point from the measured circulating load."""
    cl = max(float(circulating_load_pct), 1.0) / 100.0
    return min(max(cl / (1.0 + cl), ph.RU_MIN), ph.RU_MAX)


def _ss_outputs(pv: list[Any], wi: Any, cu: Any, ops: Any, ru0: Any = 0.61) -> tuple[list[Any], Any]:
    ss = ph.steady_state(tuple(pv), wi, cu, ops=ops, iterations=SS_ITERATIONS, ru0=ru0)
    return [ss[k] for k in Y_KEYS], ss["dilution_m3h"]


def _penalty(yb: list[Any], dil: Any, p: Params, ops: Any) -> Any:
    cap_ref = p.cap * POWER_MARGIN
    pen = p.cap_on * W_POWER * (ops.fmax(yb[3] - cap_ref, 0.0) / 25.0) ** 2
    pen = pen + W_GRADE * (ops.fmax(p.floor + GRADE_MARGIN_PCT - yb[4], 0.0) / 0.1) ** 2
    pen = pen + W_LOAD * ops.fmax(yb[5] - MILL_LOAD_LIMIT_PCT, 0.0) ** 2
    pen = pen + W_DILUTION * (ops.fmax(DILUTION_MIN_M3H - dil, 0.0) / 10.0) ** 2
    return pen


def rollout(u_blocks: list[list[Any]], p: Params, ops: Any) -> dict[str, Any]:
    """Simulate the prediction model; returns per-step outputs (bias included) and the cost.

    The economic stage cost uses the steady-state outputs of each step's actuator values, so
    the slow output lag cannot make a short horizon myopic. The constraint penalties act on the
    lagged trajectory (transient) and on the terminal steady state (long-run feasibility).
    """
    pv = list(p.pv)
    y = list(p.yhat0)
    econ = 0.0
    pen = 0.0
    traj = []
    yss_b: list[Any] = []
    dil: Any = 0.0
    for k in range(HORIZON_STEPS):
        u = u_blocks[BLOCK_OF_STEP[k]]
        pv = [pv[i] + ALPHA[i] * (u[i] - pv[i]) for i in range(NU)]
        yss, dil = _ss_outputs(pv, p.wi, p.cu, ops, p.ru0)
        y = [y[j] + BETA * (yss[j] - y[j]) for j in range(NY)]
        yb = [y[j] + p.bias[j] for j in range(NY)]
        yss_b = [yss[j] + p.bias[j] for j in range(NY)]
        traj.append(yb)
        econ = econ - economic_value(yss_b[0], yss_b[2], pv[0]) + sum(LAMBDA[i] * (pv[i] - NOMINAL[i]) for i in range(NU))
        econ = econ + W_PLAN * ((pv[0] - schema.NOMINAL_FEED_TPH) / 10.0) ** 2
        pen = pen + _penalty(yb, dil, p, ops)
    pen = pen + TERMINAL_WEIGHT * _penalty(yss_b, dil, p, ops)
    move = 0.0
    prev = list(p.ref)
    for j in range(BLOCKS):
        for i in range(NU):
            move = move + W_U * ((u_blocks[j][i] - prev[i]) / STEPS[i]) ** 2
        prev = u_blocks[j]
    reg = sum(W_R * ((u_blocks[-1][i] - NOMINAL[i]) / RANGES[i]) ** 2 for i in range(NU))
    cost = econ / HORIZON_STEPS + pen / HORIZON_STEPS + move + reg
    return {"cost": cost, "traj": traj, "terminal": yss_b, "econ": econ, "pen": pen}


@dataclass
class Params:
    ref: tuple[float, ...]  # step-limit reference per key (current setpoint, clamped into bounds)
    pv: tuple[float, ...]
    yhat0: tuple[float, ...]
    bias: tuple[float, ...]
    wi: float
    cu: float
    cap: float
    cap_on: float
    floor: float
    ru0: float
    lb: tuple[float, ...]
    ub: tuple[float, ...]

    def vector(self) -> list[float]:
        return [*self.ref, *self.pv, *self.yhat0, *self.bias, self.wi, self.cu, self.cap, self.cap_on, self.floor,
                self.ru0]


# --------------------------------------------------------------------------- backends


class _CasadiBackend:
    name = "casadi-ipopt"

    def __init__(self) -> None:
        import casadi as ca

        self.ca = ca
        ops = SimpleNamespace(exp=ca.exp, sqrt=ca.sqrt, log=ca.log, fmin=ca.fmin, fmax=ca.fmax)
        x = ca.SX.sym("x", BLOCKS * NU)
        n_p = NU * 2 + NY * 2 + 6
        pp = ca.SX.sym("p", n_p)
        o = 0
        ref = [pp[o + i] for i in range(NU)]
        o += NU
        pv = [pp[o + i] for i in range(NU)]
        o += NU
        yhat0 = [pp[o + j] for j in range(NY)]
        o += NY
        bias = [pp[o + j] for j in range(NY)]
        o += NY
        wi, cu, cap, cap_on, floor, ru0 = (pp[o + i] for i in range(6))
        sym = Params(tuple(ref), tuple(pv), tuple(yhat0), tuple(bias), wi, cu, cap, cap_on, floor, ru0, (), ())
        u_blocks = [[x[j * NU + i] for i in range(NU)] for j in range(BLOCKS)]
        res = rollout(u_blocks, sym, ops)
        g = []
        prev = ref
        for j in range(BLOCKS):
            for i in range(NU):
                g.append((u_blocks[j][i] - prev[i]) / STEPS[i])
            prev = u_blocks[j]
        nlp = {"x": x, "p": pp, "f": res["cost"], "g": ca.vertcat(*g)}
        opts = {
            "ipopt.print_level": 0, "ipopt.sb": "yes", "print_time": False, "ipopt.max_iter": 80,
            "ipopt.tol": 1e-6, "ipopt.acceptable_tol": 1e-4, "ipopt.acceptable_iter": 5,
            "ipopt.mu_strategy": "adaptive",
        }
        self.solver = ca.nlpsol("km_mpc", "ipopt", nlp, opts)
        self.lock = threading.Lock()

    def solve(self, p: Params, x0: list[float]) -> tuple[list[float], str]:
        lbx = [p.lb[i] for _ in range(BLOCKS) for i in range(NU)]
        ubx = [p.ub[i] for _ in range(BLOCKS) for i in range(NU)]
        with self.lock:
            r = self.solver(x0=x0, p=p.vector(), lbx=lbx, ubx=ubx, lbg=-1.0, ubg=1.0)
            stats = self.solver.stats()
        ok = bool(stats.get("success")) or stats.get("return_status") in ("Solve_Succeeded", "Solved_To_Acceptable_Level")
        return [float(v) for v in self.ca.DM(r["x"]).full().ravel()], ("optimal" if ok else "fallback")


class _ScipyBackend:
    name = "scipy-slsqp"

    def __init__(self) -> None:
        from scipy.optimize import minimize  # noqa: F401

    def solve(self, p: Params, x0: list[float]) -> tuple[list[float], str]:
        from scipy.optimize import minimize

        def blocks(x):
            return [[float(x[j * NU + i]) for i in range(NU)] for j in range(BLOCKS)]

        def fun(x):
            return float(rollout(blocks(x), p, ph.MATH)["cost"])

        def cons(x):
            out = []
            prev = p.ref
            for j in range(BLOCKS):
                for i in range(NU):
                    d = (x[j * NU + i] - prev[i]) / STEPS[i]
                    out.extend((1.0 - d, 1.0 + d))
                prev = [x[j * NU + i] for i in range(NU)]
            return out

        bounds = [(p.lb[i], p.ub[i]) for _ in range(BLOCKS) for i in range(NU)]
        r = minimize(fun, x0, method="SLSQP", bounds=bounds, constraints=[{"type": "ineq", "fun": cons}],
                     options={"maxiter": 60, "ftol": 1e-7})
        return [float(v) for v in r.x], ("optimal" if r.success else "fallback")


_BACKEND_CACHE: dict[str, Any] = {}
_BACKEND_LOCK = threading.Lock()


def get_backend(preferred: str = "auto") -> Any:
    """Process-wide solver (built once). `preferred`: auto | casadi | scipy."""
    with _BACKEND_LOCK:
        if preferred in _BACKEND_CACHE:
            return _BACKEND_CACHE[preferred]
        backend = None
        if preferred in ("auto", "casadi"):
            try:
                backend = _CasadiBackend()
            except Exception as exc:  # ImportError or a CasADi build problem
                if preferred == "casadi":
                    raise
                log.warning("CasADi unavailable (%s); using SciPy SLSQP", exc)
        if backend is None:
            backend = _ScipyBackend()
        _BACKEND_CACHE[preferred] = backend
        return backend


# --------------------------------------------------------------------------- controller


@dataclass
class MpcController:
    """Stateful (observer) controller; one per plant/session. Solver is shared per process."""

    backend: str = "auto"
    _yhat: list[float] | None = None
    _bias: list[float] = field(default_factory=lambda: [0.0] * NY)
    _last_t: float | None = None
    _x_prev: list[float] | None = None
    solve_ms: list[float] = field(default_factory=list)

    @property
    def solver_name(self) -> str:
        try:
            return get_backend(self.backend).name
        except Exception:
            return "none"

    def reset(self) -> None:
        self._yhat = None
        self._bias = [0.0] * NY
        self._last_t = None
        self._x_prev = None

    def mean_solve_ms(self) -> float | None:
        return round(sum(self.solve_ms) / len(self.solve_ms), 2) if self.solve_ms else None

    def _observe(self, m: MpcMeasurement) -> None:
        pv = [m.pv[k] for k in KEYS]
        yss, _ = _ss_outputs(pv, m.bond_wi, m.feed_cu_pct, ph.MATH, ru0_from_cl(m.circulating_load_pct))
        ymeas = [m.y[k] for k in Y_KEYS]
        if self._yhat is None or self._last_t is None or not 0.0 < m.t_s - self._last_t <= 60.0:
            self._yhat = list(yss)
            self._bias = [ymeas[j] - yss[j] for j in range(NY)]
        else:
            b = 1.0 - math.exp(-(m.t_s - self._last_t) / TAU_Y_S)
            self._yhat = [self._yhat[j] + b * (yss[j] - self._yhat[j]) for j in range(NY)]
            self._bias = [self._bias[j] + OBSERVER_GAIN * (ymeas[j] - self._yhat[j] - self._bias[j]) for j in range(NY)]
        self._last_t = m.t_s

    def solve(self, m: MpcMeasurement, effective_bounds: dict[str, tuple[float, float]] | None = None) -> dict:
        """One receding-horizon solve. Returns the MpcResult fields except `cycle_id`/`t_s`."""
        self._observe(m)
        lb, ub, ref = [], [], []
        for spec in SPECS:
            lo, hi = (effective_bounds or {}).get(spec.key, (spec.min, spec.max))
            lo, hi = max(float(lo), spec.min), min(float(hi), spec.max)
            if lo > hi:
                lo = hi
            lb.append(lo)
            ub.append(hi)
            ref.append(min(max(m.setpoints[spec.key], lo), hi))
        cap = m.power_cap_kw if m.power_cap_kw else 1.0e9
        p = Params(tuple(ref), tuple(m.pv[k] for k in KEYS), tuple(self._yhat), tuple(self._bias),
                   m.bond_wi, m.feed_cu_pct, float(cap), 1.0 if m.power_cap_kw else 0.0, m.grade_floor_pct,
                   ru0_from_cl(m.circulating_load_pct), tuple(lb), tuple(ub))
        x0 = list(ref) * BLOCKS
        if self._x_prev is not None:  # shifted warm start, projected into the step box
            x0 = []
            prev = ref
            for j in range(BLOCKS):
                src = self._x_prev[min(j + 1, BLOCKS - 1) * NU:(min(j + 1, BLOCKS - 1) + 1) * NU]
                blk = [min(max(src[i], prev[i] - STEPS[i], lb[i]), prev[i] + STEPS[i], ub[i]) for i in range(NU)]
                x0.extend(blk)
                prev = blk
        t0 = time.perf_counter()
        try:
            backend = get_backend(self.backend)
            x, status = backend.solve(p, x0)
        except Exception as exc:  # no solver installed or a numerical failure: hold, report honestly
            log.warning("MPC solve failed (%s); holding setpoints", exc)
            x, status = list(ref) * BLOCKS, "fallback"
            backend = SimpleNamespace(name="none")
        solve_ms = (time.perf_counter() - t0) * 1000.0
        self.solve_ms.append(solve_ms)
        del self.solve_ms[:-200]
        self._x_prev = x
        u_opt = [[x[j * NU + i] for i in range(NU)] for j in range(BLOCKS)]
        hold = [list(ref)] * BLOCKS
        r_opt = rollout(u_opt, p, ph.MATH)
        r_hold = rollout(hold, p, ph.MATH)
        end_o, end_h = r_opt["traj"][-1], r_hold["traj"][-1]
        if status == "optimal" and (
            (m.power_cap_kw and end_o[3] > m.power_cap_kw * 1.01)
            or end_o[4] < m.grade_floor_pct - 0.1
            or end_o[5] > schema.MILL_OVERLOAD_RULE[3]
        ):
            status = "infeasible"
        moves = []
        for i, spec in enumerate(SPECS):
            value = round(u_opt[0][i], 1)
            if abs(value - m.setpoints[spec.key]) < schema.MPC_MOVE_DEADBAND_FRAC * spec.max_step:
                continue
            moves.append({"key": spec.key, "thing_id": spec.thing_id, "field": spec.field, "value": value})
        return {
            "solver": backend.name,
            "solve_ms": round(solve_ms, 2),
            "status": status,
            "moves": moves,
            "predicted": {
                "d_recovery_pct": round(end_o[0] - end_h[0], 2),
                "d_specific_energy_kwh_t": round(end_o[2] - end_h[2], 3),
                "horizon_s": int(HORIZON_STEPS * DT_S),
            },
            "plan": {k: [round(u_opt[j][i], 2) for j in range(BLOCKS)] for i, k in enumerate(KEYS)},
            "predicted_end": {k: round(end_o[j], 3) for j, k in enumerate(Y_KEYS)},
        }
