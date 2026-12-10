"""Deterministic 1 Hz plant model of the Shatyrkul copper concentrator (simulator only).

Flowsheet (one line, closed grinding circuit):

    ore -> crusher -> conveyor-01 -> mill-01 -> sump-01 -> pump-01 -> cyclone-01
                                      ^                                  |  |
                                      +------------ underflow -----------+  | overflow
                                                                            v
                          doser-01 + flotation-01 -> concentrate / tailings -> thickener-01

Unit operations (all simulator parameters, label every value `СИМ`):

* Bond's law: specific grinding energy `E = 10 Wi (1/sqrt(P80) - 1/sqrt(F80))`; the mill
  draws power from its load (power curve with a peak), so harder ore at a fixed feed rate
  coarsens the grind.
* Plitt-style hydrocyclone: `d50c ~ Q^-0.45 exp(0.063 Cv)`; the cyclone feed flow follows
  the pump speed (affinity law) and the sump level is held by a dilution-water P controller.
  The cut size shifts the circuit product P80 and the circulating load (Rosin-Rammler
  partition of the mill discharge).
* Flotation: first-order kinetics over N cells in series. The rate constant depends on
  P80, collector dosage and aeration. Gangue reports by entrainment, which sets the
  recovery-versus-grade trade-off.
* Slurry pump bearing: vibration and temperature with a scenario-driven defect term.

Mass (solids, copper) and water are integrated with explicit inventories. Cumulative
in/out counters let tests check closure to floating-point precision. Time constants
are compressed (about 10x faster than a real plant) so a showcase visitor sees the
response within a minute.

The unit-operation functions take an `ops` namespace (`exp`, `sqrt`, `fmin`, `fmax`).
The same code therefore runs on Python floats (plant, SciPy MPC) and on CasADi symbols
(the CasADi MPC model). `steady_state()` is the algebraic steady state that the MPC
uses as its prediction model.
"""

from __future__ import annotations

import copy
import math
import random
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any

from kazakhmys.common import schema

# --------------------------------------------------------------------------- ops

MATH = SimpleNamespace(exp=math.exp, sqrt=math.sqrt, log=math.log, fmin=min, fmax=max)

# --------------------------------------------------------------------------- constants (СИМ)

RHO_S = 2.8  # ore solids density, t/m3
MOISTURE = 0.03  # mass fraction of water in the crushed ore
F80_UM = 7000.0  # crusher product (mill fresh feed) F80, µm

# Ore blend: Shatyrkul + Zhaisan; Bond Wi of the blend is linear in the Zhaisan fraction.
ZHAISAN_FRAC_NOMINAL = 0.35
ZHAISAN_FRAC_HARD = 0.75
WI_ZHAISAN_SLOPE = (schema.BOND_WI_HARD_KWH_T - schema.BOND_WI_NOMINAL_KWH_T) / (
    ZHAISAN_FRAC_HARD - ZHAISAN_FRAC_NOMINAL
)
FEED_CU_PCT_NOMINAL = 1.85  # simulated head grade
CU_MINERAL_PCT = 34.6  # chalcopyrite Cu content

# Mill
MILL_TAU_S = 40.0  # nominal solids residence time (compressed)
MILL_WATER_REF_M3H = 148.0  # nominal total water through the mill
MILL_POWER_PEAK_KW = 1685.0
MILL_LOAD_PEAK_PCT = 92.0
MILL_LOAD_WIDTH_PCT = 65.0
MILL_RHO_OPT_PCT = 73.0  # discharge % solids with the best grinding efficiency
MILL_RHO_WIDTH_PCT = 22.0
MILL_POWER_FLOOR_FRAC = 0.35
GRIND_EFF_MIN = 0.3
E_MIN_KWH_T = 4.0
M_CAP_T = 0.0  # mill solids holdup at 100 % load; calibrated below
LINER_WEAR_START_PCT = 38.0
LINER_WEAR_RATE_PCT_S = 2.0e-5

# Sump, pump, cyclone
SUMP_VOLUME_M3 = 45.0
SUMP_LEVEL_SP_PCT = 60.0
DILUTION_KP_M3H_PER_PCT = 6.0
DILUTION_MAX_M3H = 520.0
PUMP_RPM_NOMINAL = 860.0
PUMP_FLOW_NOMINAL_M3H = 460.0
PUMP_POWER_NOMINAL_KW = 165.0
CYCLONE_P_NOMINAL_KPA = 95.0
PUMP_STATIC_HEAD_KPA = 55.0
D50_REF_UM = 100.0  # Plitt reference cut size at nominal flow and CV_REF
CV_REF_PCT = 30.0
PLITT_Q_EXP = -0.45
PLITT_CV_COEF = 0.063
RF_WATER_SPLIT = 0.25  # water (and fines bypass) to underflow
RR_N = 0.9  # Rosin-Rammler spread of the mill discharge
RU_MIN, RU_MAX = 0.30, 0.82  # physical range of the solids split to underflow
MD_P80_RATIO = 2.0  # mill discharge P80 / circuit product P80
P80_D50_EXP = 0.45

# Flotation
FLOT_VOLUME_M3 = 89.0  # effective pulp volume of the bank
FLOT_CELLS = 6
FLOT_RMAX = 0.97
FLOT_K0 = 0.2435  # 1/min
FLOT_C50_GPT = 12.0
FLOT_P80_REF_UM = 120.0
FLOT_P80_EXP = 0.9
FLOT_TAU_REF_MIN = 18.0
FLOT_TAU_EXP = 0.35
FLOT_AIR_REF_M3H = 340.0
FLOT_G0 = 0.0290  # gangue entrainment recovery at reference conditions
CONC_SOLIDS_FRAC = 0.30
THICKENER_UF_SOLIDS_PCT = 58.0

# Other power consumers
CRUSHER_POWER_NOMINAL_KW = 260.0
FLOT_AGITATOR_KW = 150.0
FLOT_BLOWER_NOMINAL_KW = 70.0
ASPIRATION_KW = 75.0
AUX_BASE_KW = 60.0
CONVEYOR_KW_PER_TPH = 0.25
THICKENER_KW = 15.0
DRIVE_VOLTAGE_V = 6000.0
DRIVE_PF = 0.9

# Pump bearing
PUMP_VIB_BASE_MM_S = 2.1
PUMP_TEMP_BASE_C = 52.0
PUMP_TEMP_TAU_S = 60.0
PUMP_VIB_ZONE_D_MM_S = 11.2  # end-of-life vibration used by the RUL health index
PUMP_RUL_HEALTHY_H = 5000.0

# Virtual-sensor model error amplitudes (deterministic, slow) and lab noise.
EST_ERR = {"p80": (0.020, 1500.0, 0.3), "conc": (0.010, 1900.0, 1.1), "tail": (0.040, 1100.0, 2.0)}
LAB_NOISE = {"p80": 2.0, "conc": 0.12, "tail": 0.004, "feed_cu": 0.015, "wi": 0.12}
LAB_BIAS_GAIN = 0.5
LOT_PERIOD_S = 600.0

SETPOINT_KEYS = tuple(s.key for s in schema.SETPOINTS)
KEY_FEED, KEY_WATER, KEY_PUMP, KEY_COLLECTOR, KEY_AIR = SETPOINT_KEYS
NOMINAL_SETPOINTS: dict[str, float] = {s.key: s.nominal for s in schema.SETPOINTS}
ACTUATOR_TAU_S: dict[str, float] = {s.key: s.actuator_tau_s for s in schema.SETPOINTS}

# --------------------------------------------------------------------------- unit operations


def ore_wi(zhaisan_frac: float) -> float:
    return schema.BOND_WI_NOMINAL_KWH_T + WI_ZHAISAN_SLOPE * (zhaisan_frac - ZHAISAN_FRAC_NOMINAL)


def bond_specific_energy(wi: Any, p80_um: Any, f80_um: Any = F80_UM, ops: Any = MATH) -> Any:
    """Bond's law, kWh/t to grind from F80 to P80 (both µm)."""
    return 10.0 * wi * (1.0 / ops.sqrt(p80_um) - 1.0 / ops.sqrt(f80_um))


def bond_p80_um(e_kwh_t: Any, wi: Any, f80_um: Any = F80_UM, ops: Any = MATH) -> Any:
    """Inverse Bond's law: product P80 (µm) for a specific energy input (kWh/t)."""
    return (10.0 * wi / (e_kwh_t + 10.0 * wi / ops.sqrt(f80_um))) ** 2


def mill_power_kw(load_pct: Any, ops: Any = MATH) -> Any:
    """Mill power curve versus charge load: rises to a peak, then falls when overloaded."""
    shape = 1.0 - ((load_pct - MILL_LOAD_PEAK_PCT) / MILL_LOAD_WIDTH_PCT) ** 2
    return MILL_POWER_PEAK_KW * ops.fmax(shape, MILL_POWER_FLOOR_FRAC)


def grind_efficiency(rho_pct: Any) -> Any:
    """Grinding efficiency versus mill discharge % solids (best near 73 %)."""
    return 1.0 - ((rho_pct - MILL_RHO_OPT_PCT) / MILL_RHO_WIDTH_PCT) ** 2


def mill_rate_per_s(wi: Any, mill_water_m3h: Any, ops: Any = MATH) -> Any:
    """Discharge rate constant: harder ore stays longer; more water transports faster."""
    return (1.0 / MILL_TAU_S) * (schema.BOND_WI_NOMINAL_KWH_T / wi) ** 0.6 * (
        ops.fmax(mill_water_m3h, 1.0) / MILL_WATER_REF_M3H
    ) ** 0.25


def plitt_d50c_um(q_m3h: Any, cv_pct: Any, ops: Any = MATH) -> Any:
    """Plitt-style corrected cut size: finer with more flow, coarser with denser feed."""
    return D50_REF_UM * (ops.fmax(q_m3h, 1.0) / PUMP_FLOW_NOMINAL_M3H) ** PLITT_Q_EXP * ops.exp(
        PLITT_CV_COEF * (cv_pct - CV_REF_PCT)
    )


def cyclone_underflow_split(d50c_um: Any, p80_bond_um: Any, ops: Any = MATH) -> Any:
    """Solids fraction to underflow: fines bypass plus the mill-discharge mass coarser than d50c."""
    d63 = MD_P80_RATIO * p80_bond_um / math.log(5.0) ** (1.0 / RR_N)
    ru = RF_WATER_SPLIT + (1.0 - RF_WATER_SPLIT) * ops.exp(-((d50c_um / d63) ** RR_N))
    return ops.fmin(ops.fmax(ru, RU_MIN), RU_MAX)


def product_p80_um(p80_bond_um: Any, d50c_um: Any) -> Any:
    return p80_bond_um * (d50c_um / D50_REF_UM) ** P80_D50_EXP


def pump_flow_m3h(rpm: Any) -> Any:
    return PUMP_FLOW_NOMINAL_M3H * rpm / PUMP_RPM_NOMINAL


def pump_power_kw(rpm: Any) -> Any:
    return PUMP_POWER_NOMINAL_KW * (rpm / PUMP_RPM_NOMINAL) ** 3


def collector_factor(c_gpt: Any) -> Any:
    return c_gpt / (c_gpt + FLOT_C50_GPT)


def air_factor(air_m3h: Any, ops: Any = MATH) -> Any:
    r = air_m3h / FLOT_AIR_REF_M3H
    return 1.0 + 0.35 * ops.log(r) - 0.25 * (r - 1.0) ** 2


def flotation(
    p80_um: Any, collector_gpt: Any, air_m3h: Any, tau_min: Any, feed_cu_pct: Any, ops: Any = MATH
) -> dict[str, Any]:
    """Kinetic flotation of a chalcopyrite ore. Returns recoveries, mass pull and grades (%)."""
    k_v = (
        FLOT_K0
        * (FLOT_P80_REF_UM / p80_um) ** FLOT_P80_EXP
        * collector_factor(collector_gpt)
        * air_factor(air_m3h, ops)
    )
    # Feed density is trimmed ahead of the bank, so residence time acts with a damped exponent.
    tau_eff = FLOT_TAU_REF_MIN * (tau_min / FLOT_TAU_REF_MIN) ** FLOT_TAU_EXP
    r_v = FLOT_RMAX * (1.0 - (1.0 + k_v * tau_eff / FLOT_CELLS) ** (-FLOT_CELLS))
    r_g = (
        FLOT_G0
        * (air_m3h / FLOT_AIR_REF_M3H) ** 0.9
        * (collector_gpt / 32.0) ** 0.25
        * (FLOT_P80_REF_UM / p80_um) ** 0.3
        * (tau_min / 18.0) ** 0.3
    )
    x_v = feed_cu_pct / CU_MINERAL_PCT
    mass_pull = x_v * r_v + (1.0 - x_v) * r_g
    conc_cu = feed_cu_pct * r_v / mass_pull
    tail_cu = feed_cu_pct * (1.0 - r_v) / (1.0 - mass_pull)
    return {"r_v": r_v, "r_g": r_g, "mass_pull": mass_pull, "conc_cu_pct": conc_cu, "tail_cu_pct": tail_cu}


def other_power_kw(feed_tph: Any, wi: Any, rpm: Any, air_m3h: Any) -> Any:
    """Plant power excluding the mill drive."""
    crusher = CRUSHER_POWER_NOMINAL_KW * (feed_tph / schema.NOMINAL_FEED_TPH) * (wi / schema.BOND_WI_NOMINAL_KWH_T) ** 0.8
    flot = FLOT_AGITATOR_KW + FLOT_BLOWER_NOMINAL_KW * air_m3h / FLOT_AIR_REF_M3H
    aux = AUX_BASE_KW + CONVEYOR_KW_PER_TPH * feed_tph + THICKENER_KW
    return crusher + pump_power_kw(rpm) + flot + ASPIRATION_KW + aux


# --------------------------------------------------------------------------- steady state


def steady_state(
    u: dict[str, Any] | tuple, wi: Any, feed_cu_pct: Any, *, ops: Any = MATH, iterations: int = 10,
    m_cap_t: float | None = None, ru0: Any = 0.61,
) -> dict[str, Any]:
    """Algebraic steady state of the circuit for actuator values `u`.

    `u` is either a dict keyed by setpoint key or a 5-tuple in `SETPOINT_KEYS` order. The
    circulating-load loop (scalar underflow split `ru`) is solved with damped fixed-point
    iterations, unrolled so the function is differentiable under CasADi. The MPC warm-starts
    `ru0` from the measured circulating load, so a few iterations suffice near the operating point.
    """
    if isinstance(u, dict):
        qf, ww, rpm, coll, air = (u[k] for k in SETPOINT_KEYS)
    else:
        qf, ww, rpm, coll, air = u
    m_cap = M_CAP_T if m_cap_t is None else m_cap_t
    moist = qf * MOISTURE / (1.0 - MOISTURE)
    qp = pump_flow_m3h(rpm)
    ru = ru0
    load = p_mill = rho_md = p80b = d50 = cv = wp = None
    for _ in range(iterations):
        s = qf / (1.0 - ru)
        cv = 100.0 * (s / RHO_S) / qp
        wp = qp - s / RHO_S
        w_mill = ww + RF_WATER_SPLIT * wp + moist
        k = mill_rate_per_s(wi, w_mill, ops)
        m = s / (3600.0 * k)
        load = 100.0 * m / m_cap
        p_mill = mill_power_kw(load, ops)
        rho_md = 100.0 * s / (s + w_mill)
        e = ops.fmax(ops.fmax(grind_efficiency(rho_md), GRIND_EFF_MIN) * p_mill / qf, E_MIN_KWH_T)
        p80b = bond_p80_um(e, wi, F80_UM, ops)
        d50 = plitt_d50c_um(qp, cv, ops)
        ru_new = cyclone_underflow_split(d50, p80b, ops)
        ru = ru + 0.3 * (ru_new - ru)
    s = qf / (1.0 - ru)
    p80 = product_p80_um(p80b, d50)
    ov_water = (1.0 - RF_WATER_SPLIT) * wp
    q_ov = qf / RHO_S + ov_water
    tau_min = 60.0 * FLOT_VOLUME_M3 / q_ov
    fl = flotation(p80, coll, air, tau_min, feed_cu_pct, ops)
    power = p_mill + other_power_kw(qf, wi, rpm, air)
    dilution = ov_water - ww - moist
    return {
        "feed_tph": qf,
        "ru": ru,
        "circulating_load_pct": 100.0 * ru / (1.0 - ru),
        "cyclone_feed_tph": s,
        "cv_pct": cv,
        "d50c_um": d50,
        "mill_load_pct": load,
        "mill_power_kw": p_mill,
        "mill_rho_pct": rho_md,
        "p80_bond_um": p80b,
        "p80_um": p80,
        "tau_min": tau_min,
        "recovery_pct": 100.0 * fl["r_v"],
        "conc_cu_pct": fl["conc_cu_pct"],
        "tail_cu_pct": fl["tail_cu_pct"],
        "mass_pull": fl["mass_pull"],
        "power_kw": power,
        "specific_energy_kwh_t": power / qf,
        "dilution_m3h": dilution,
    }


def _calibrate_mill_capacity() -> float:
    """Holdup at 100 % load such that the nominal steady state sits at MILL_LOAD_NOMINAL_PCT."""
    m_cap = 10.0
    for _ in range(60):
        ss = steady_state(NOMINAL_SETPOINTS, schema.BOND_WI_NOMINAL_KWH_T, FEED_CU_PCT_NOMINAL, m_cap_t=m_cap,
                          iterations=40)
        m_cap *= ss["mill_load_pct"] / schema.MILL_LOAD_NOMINAL_PCT
    return m_cap


M_CAP_T = _calibrate_mill_capacity()
NOMINAL_STEADY = steady_state(NOMINAL_SETPOINTS, schema.BOND_WI_NOMINAL_KWH_T, FEED_CU_PCT_NOMINAL, iterations=40)

# --------------------------------------------------------------------------- disturbances


@dataclass(frozen=True)
class Disturbance:
    """Boundary conditions shared by the live plant and the baseline_monitor shadow."""

    zhaisan_frac: float
    bond_wi: float
    feed_cu_pct: float
    power_cap_kw: float | None
    pump_defect_mm_s: float
    pump_heat_c: float


def disturbance_at(scenario: str, elapsed_s: float, t_s: float, power_cap_kw: float | None) -> Disturbance:
    """Scenario boundary conditions, a pure function of time (so live and shadow agree)."""
    z = ZHAISAN_FRAC_NOMINAL
    if scenario == schema.SCENARIO_HARD_ORE:
        frac = min(max(elapsed_s / schema.HARD_ORE_RAMP_S, 0.0), 1.0)
        z = ZHAISAN_FRAC_NOMINAL + frac * (ZHAISAN_FRAC_HARD - ZHAISAN_FRAC_NOMINAL)
    cu = FEED_CU_PCT_NOMINAL + 0.03 * math.sin(2.0 * math.pi * t_s / 1300.0 + 0.7)
    defect = heat = 0.0
    if scenario == schema.SCENARIO_PUMP_WEAR:
        e = max(elapsed_s, 0.0)
        defect = 6.5 * (1.0 - math.exp(-e / 40.0)) + 1.5 * min(e / schema.PUMP_WEAR_RAMP_S, 1.0)
        heat = 20.0 * (1.0 - math.exp(-e / 300.0))
    cap = power_cap_kw if scenario == schema.SCENARIO_POWER_CAP else None
    return Disturbance(z, ore_wi(z), cu, cap, defect, heat)


# --------------------------------------------------------------------------- dynamic plant


def _est_error(kind: str, t_s: float) -> float:
    amp, period, phase = EST_ERR[kind]
    return amp * math.sin(2.0 * math.pi * t_s / period + phase)


@dataclass
class Totals:
    """Cumulative boundary flows (t or m3) since the plant was created."""

    solids_in: float = 0.0
    solids_out: float = 0.0
    water_in: float = 0.0
    water_out: float = 0.0
    cu_in: float = 0.0
    cu_out: float = 0.0


@dataclass
class Plant:
    """One dynamic plant instance (live or the baseline_monitor shadow).

    State: actuator PVs, mill solids/Cu holdup, sump solids/Cu/water inventory, bearing
    temperature, liner wear, virtual-sensor biases and the lab assay queue.
    """

    seed: int = 23
    t_s: float = 0.0
    sp: dict[str, float] = field(default_factory=lambda: dict(NOMINAL_SETPOINTS))
    pv: dict[str, float] = field(default_factory=lambda: dict(NOMINAL_SETPOINTS))
    mill_solids_t: float = 0.0
    mill_cu_t: float = 0.0
    sump_solids_t: float = 0.0
    sump_cu_t: float = 0.0
    sump_water_m3: float = 0.0
    bearing_temp_c: float = 0.0
    liner_wear_pct: float = LINER_WEAR_START_PCT
    totals: Totals = field(default_factory=Totals)
    bias: dict[str, float] = field(default_factory=lambda: {"p80": 0.0, "conc": 0.0, "tail": 0.0})
    y: dict[str, float] = field(default_factory=dict)
    lab_last: dict[str, float] = field(default_factory=dict)
    sample_seq: int = 0
    next_sample_t: float = schema.LAB_SAMPLE_PERIOD_S
    pending_assays: list[dict] = field(default_factory=list)
    ready_assays: list[dict] = field(default_factory=list)
    rng: random.Random = field(default_factory=random.Random)

    def __post_init__(self) -> None:
        self.rng = random.Random(self.seed)
        ss = NOMINAL_STEADY
        s = ss["cyclone_feed_tph"]
        qf = ss["feed_tph"]
        cu = FEED_CU_PCT_NOMINAL / 100.0
        k = mill_rate_per_s(schema.BOND_WI_NOMINAL_KWH_T,
                            NOMINAL_SETPOINTS[KEY_WATER] + RF_WATER_SPLIT * (pump_flow_m3h(PUMP_RPM_NOMINAL) - s / RHO_S)
                            + qf * MOISTURE / (1 - MOISTURE))
        self.mill_solids_t = s / (3600.0 * k)
        self.mill_cu_t = self.mill_solids_t * cu
        v = SUMP_VOLUME_M3 * SUMP_LEVEL_SP_PCT / 100.0
        cv = ss["cv_pct"] / 100.0
        self.sump_solids_t = v * cv * RHO_S
        self.sump_cu_t = self.sump_solids_t * cu
        self.sump_water_m3 = v * (1.0 - cv)
        self.bearing_temp_c = PUMP_TEMP_BASE_C + 4.0
        self.lab_last = {
            "lab_feed_cu_pct": FEED_CU_PCT_NOMINAL, "lab_bond_wi_kwh_t": schema.BOND_WI_NOMINAL_KWH_T,
            "lab_p80_um": ss["p80_um"], "lab_conc_cu_pct": ss["conc_cu_pct"], "lab_tail_cu_pct": ss["tail_cu_pct"],
        }

    # ------------------------------------------------------------------ control

    def set_setpoint(self, key: str, value: float) -> None:
        spec = schema.SETPOINT_BY_KEY[key]
        self.sp[key] = min(max(float(value), spec.min), spec.max)

    def fork(self) -> Plant:
        return copy.deepcopy(self)

    # ------------------------------------------------------------------ integration

    def step(self, dt_s: float, dist: Disturbance, *, substeps: int = 2) -> None:
        h = dt_s / substeps
        for _ in range(substeps):
            self._substep(h, dist)
        self.t_s += dt_s
        self._virtual_sensors()
        self._lab(dist)

    def _substep(self, h: float, d: Disturbance) -> None:
        for key in SETPOINT_KEYS:
            a = 1.0 - math.exp(-h / ACTUATOR_TAU_S[key])
            self.pv[key] += (self.sp[key] - self.pv[key]) * a
        qf = max(self.pv[KEY_FEED], 0.0)
        ww = self.pv[KEY_WATER]
        rpm = self.pv[KEY_PUMP]
        coll = self.pv[KEY_COLLECTOR]
        air = self.pv[KEY_AIR]
        wi = d.bond_wi
        cu_feed = d.feed_cu_pct / 100.0
        moist = qf * MOISTURE / (1.0 - MOISTURE)

        # Sump composition and pump outflow.
        vol = self.sump_solids_t / RHO_S + self.sump_water_m3
        level = 100.0 * vol / SUMP_VOLUME_M3
        cv = (self.sump_solids_t / RHO_S) / vol if vol > 1e-9 else 0.0
        cu_frac_sump = self.sump_cu_t / self.sump_solids_t if self.sump_solids_t > 1e-9 else cu_feed
        qp_cap = pump_flow_m3h(rpm)
        qp = qp_cap * min(max(level / 5.0, 0.0), 1.0)
        out_s = qp * cv * RHO_S
        out_w = qp * (1.0 - cv)
        out_cu = out_s * cu_frac_sump

        # Mill (water passes through without holdup).
        w_mill = ww + RF_WATER_SPLIT * out_w + moist
        k = mill_rate_per_s(wi, w_mill)
        mill_out = self.mill_solids_t * k * 3600.0
        cu_frac_mill = self.mill_cu_t / self.mill_solids_t if self.mill_solids_t > 1e-9 else cu_feed
        mill_out_cu = mill_out * cu_frac_mill
        load = 100.0 * self.mill_solids_t / M_CAP_T
        p_mill = mill_power_kw(load)
        rho_md = 100.0 * mill_out / max(mill_out + w_mill, 1e-9)
        e = max(max(grind_efficiency(rho_md), GRIND_EFF_MIN) * p_mill / max(qf, 20.0), E_MIN_KWH_T)
        p80b = bond_p80_um(e, wi)

        # Cyclone.
        d50 = plitt_d50c_um(max(qp, 1.0), 100.0 * cv)
        ru = cyclone_underflow_split(d50, p80b)
        uf_s, uf_cu, uf_w = ru * out_s, ru * out_cu, RF_WATER_SPLIT * out_w
        ov_s, ov_cu, ov_w = out_s - uf_s, out_cu - uf_cu, out_w - uf_w
        p80 = product_p80_um(p80b, d50)

        # Sump dilution water: feedforward on the volume balance plus P correction on level.
        q_in_vol = mill_out / RHO_S + w_mill
        dil = min(max(qp - q_in_vol - DILUTION_KP_M3H_PER_PCT * (level - SUMP_LEVEL_SP_PCT), 0.0), DILUTION_MAX_M3H)

        # Flotation (no holdup) and dewatering.
        if ov_s > 1e-6:
            cu_ov_pct = 100.0 * ov_cu / ov_s
            q_ov = ov_s / RHO_S + ov_w
            tau_min = 60.0 * FLOT_VOLUME_M3 / max(q_ov, 1.0)
            fl = flotation(p80, coll, air, tau_min, cu_ov_pct)
            conc_s = ov_s * fl["mass_pull"]
            conc_cu = ov_cu * fl["r_v"]
        else:
            cu_ov_pct, q_ov, tau_min = 0.0, ov_w, 0.0
            fl = {"r_v": 0.0, "conc_cu_pct": 0.0, "tail_cu_pct": 0.0, "mass_pull": 0.0}
            conc_s = conc_cu = 0.0
        tail_s, tail_cu = ov_s - conc_s, ov_cu - conc_cu
        conc_w = min(conc_s * (1.0 - CONC_SOLIDS_FRAC) / CONC_SOLIDS_FRAC, ov_w)
        tail_w = ov_w - conc_w
        uf_req = tail_s * (100.0 - THICKENER_UF_SOLIDS_PCT) / THICKENER_UF_SOLIDS_PCT
        thick_uf_w = min(uf_req, tail_w)
        ret_w = tail_w - thick_uf_w

        # Integrate inventories (t, m3) and boundary totals with the same flows.
        f = h / 3600.0
        self.mill_solids_t += (qf + uf_s - mill_out) * f
        self.mill_cu_t += (qf * cu_feed + uf_cu - mill_out_cu) * f
        self.sump_solids_t += (mill_out - out_s) * f
        self.sump_cu_t += (mill_out_cu - out_cu) * f
        self.sump_water_m3 += (w_mill + dil - out_w) * f
        spill_s = spill_w = spill_cu = 0.0
        vol = self.sump_solids_t / RHO_S + self.sump_water_m3
        if vol > SUMP_VOLUME_M3:  # overflow spill keeps the balance closed
            frac = (vol - SUMP_VOLUME_M3) / vol
            spill_s, spill_w, spill_cu = self.sump_solids_t * frac, self.sump_water_m3 * frac, self.sump_cu_t * frac
            self.sump_solids_t -= spill_s
            self.sump_water_m3 -= spill_w
            self.sump_cu_t -= spill_cu
        tot = self.totals
        tot.solids_in += qf * f
        tot.solids_out += (conc_s + tail_s) * f + spill_s
        tot.water_in += (ww + moist + dil) * f
        tot.water_out += (conc_w + thick_uf_w + ret_w) * f + spill_w
        tot.cu_in += qf * cu_feed * f
        tot.cu_out += (conc_cu + tail_cu) * f + spill_cu
        self.liner_wear_pct += LINER_WEAR_RATE_PCT_S * h

        # Pump bearing (temperature has thermal lag).
        rpm_r = rpm / PUMP_RPM_NOMINAL
        vib = PUMP_VIB_BASE_MM_S * rpm_r ** 1.5 + d.pump_defect_mm_s * (0.85 + 0.15 * rpm_r)
        temp_ss = PUMP_TEMP_BASE_C + 4.0 * rpm_r ** 2 + d.pump_heat_c + 6.0 * (d.pump_defect_mm_s / 8.0) * rpm_r
        self.bearing_temp_c += (temp_ss - self.bearing_temp_c) * (1.0 - math.exp(-h / PUMP_TEMP_TAU_S))

        other = other_power_kw(qf, wi, rpm, air)
        power = p_mill + other
        tail_flow = max(tail_s, 1e-6)
        uf_dens = 100.0 * tail_s / max(tail_s + thick_uf_w, 1e-6)
        vol = self.sump_solids_t / RHO_S + self.sump_water_m3
        nominal_tail = NOMINAL_STEADY["feed_tph"] * (1.0 - NOMINAL_STEADY["mass_pull"])
        self.y = {
            "feed_tph": qf,
            "bond_wi": wi,
            "zhaisan_frac": d.zhaisan_frac,
            "feed_cu_pct": d.feed_cu_pct,
            "mill_load_pct": load,
            "mill_power_kw": p_mill,
            "mill_current_a": p_mill * 1000.0 / (math.sqrt(3.0) * DRIVE_VOLTAGE_V * DRIVE_PF),
            "mill_bearing_temp_c": 47.0 + 6.0 * p_mill / MILL_POWER_PEAK_KW,
            "mill_rho_pct": rho_md,
            "mill_water_m3h": ww,
            "sump_level_pct": 100.0 * vol / SUMP_VOLUME_M3,
            "sump_rho_pct": 100.0 * self.sump_solids_t / max(self.sump_solids_t + self.sump_water_m3, 1e-9),
            "dilution_m3h": dil,
            "pump_rpm": rpm,
            "pump_flow_m3h": qp,
            "cyclone_pressure_kpa": CYCLONE_P_NOMINAL_KPA * (qp / PUMP_FLOW_NOMINAL_M3H) ** 2 * (1.0 + 0.6 * (cv - 0.30)),
            "pump_vib_mm_s": vib,
            "pump_bearing_temp_c": self.bearing_temp_c,
            "d50c_um": d50,
            "circulating_load_pct": 100.0 * uf_s / max(qf, 1e-6),
            "p80_um": p80,
            "collector_gpt": coll,
            "air_m3h": air,
            "tau_min": tau_min,
            "recovery_pct": 100.0 * conc_cu / ov_cu if ov_cu > 1e-9 else 0.0,
            "conc_cu_pct": 100.0 * conc_cu / conc_s if conc_s > 1e-9 else 0.0,
            "tail_cu_pct": 100.0 * tail_cu / tail_flow,
            "ov_cu_pct": cu_ov_pct,
            "conc_tph": conc_s,
            "froth_stability_pct": min(max(72.0 - 30.0 * (air / FLOT_AIR_REF_M3H - 1.0) + 8.0 * (coll / 32.0 - 1.0), 20.0), 98.0),
            "cell_level_pct": min(max(55.0 + 8.0 * (q_ov / 360.0 - 1.0), 30.0), 85.0),
            "return_water_m3h": ret_w,
            "makeup_net_m3h": ww + dil - ret_w,
            "thickener_uf_pct": uf_dens,
            "rake_torque_pct": 35.0 * (tail_s / nominal_tail) * (uf_dens / THICKENER_UF_SOLIDS_PCT) ** 2,
            "power_kw": power,
            "crusher_power_kw": CRUSHER_POWER_NOMINAL_KW * (qf / schema.NOMINAL_FEED_TPH) * (wi / schema.BOND_WI_NOMINAL_KWH_T) ** 0.8,
            "comminution_power_kw": p_mill + pump_power_kw(rpm)
            + CRUSHER_POWER_NOMINAL_KW * (qf / schema.NOMINAL_FEED_TPH) * (wi / schema.BOND_WI_NOMINAL_KWH_T) ** 0.8,
            "specific_energy_kwh_t": power / max(qf, 1.0),
            "liner_wear_pct": self.liner_wear_pct,
        }

    # ------------------------------------------------------------------ virtual sensors + lab

    def _virtual_sensors(self) -> None:
        y = self.y
        t = self.t_s
        y["est_p80_um"] = y["p80_um"] * (1.0 + _est_error("p80", t)) + self.bias["p80"]
        y["est_conc_cu_pct"] = y["conc_cu_pct"] * (1.0 + _est_error("conc", t)) + self.bias["conc"]
        y["est_tail_cu_pct"] = max(y["tail_cu_pct"] * (1.0 + _est_error("tail", t)) + self.bias["tail"], 0.001)
        f, c, tl = y["ov_cu_pct"], y["est_conc_cu_pct"], y["est_tail_cu_pct"]
        # Two-product formula on the (estimated) assays.
        y["est_recovery_pct"] = 100.0 * c * (f - tl) / (f * (c - tl)) if f > tl and c > tl else 0.0

    @property
    def lot_id(self) -> str:
        return f"LOT-{int(self.t_s // LOT_PERIOD_S) + 1:04d}"

    def _lab(self, d: Disturbance) -> None:
        if self.t_s + 1e-9 >= self.next_sample_t:
            self._take_sample(d)
            self.next_sample_t += schema.LAB_SAMPLE_PERIOD_S
        due = [a for a in self.pending_assays if a["reported_at_s"] <= self.t_s + 1e-9]
        if due:
            self.pending_assays = [a for a in self.pending_assays if a["reported_at_s"] > self.t_s + 1e-9]
            for rec in due:
                self._report(rec)

    def _take_sample(self, d: Disturbance) -> None:
        y, g = self.y, self.rng.gauss
        self.sample_seq += 1
        values = {
            "lab_feed_cu_pct": round(d.feed_cu_pct + g(0.0, LAB_NOISE["feed_cu"]), 3),
            "lab_bond_wi_kwh_t": round(d.bond_wi + g(0.0, LAB_NOISE["wi"]), 2),
            "lab_p80_um": round(y["p80_um"] + g(0.0, LAB_NOISE["p80"]), 1),
            "lab_conc_cu_pct": round(y["conc_cu_pct"] + g(0.0, LAB_NOISE["conc"]), 2),
            "lab_tail_cu_pct": round(max(y["tail_cu_pct"] + g(0.0, LAB_NOISE["tail"]), 0.001), 4),
        }
        est = {
            "est_p80_um": round(y["est_p80_um"], 1),
            "est_conc_cu_pct": round(y["est_conc_cu_pct"], 2),
            "est_tail_cu_pct": round(y["est_tail_cu_pct"], 4),
        }
        self.pending_assays.append({
            "schema": "km.assay.v1",
            "sample_id": f"LAB-{self.sample_seq:06d}",
            "lot_id": self.lot_id,
            "sampled_at_s": round(self.t_s, 1),
            "reported_at_s": round(self.t_s + schema.LAB_REPORT_DELAY_S, 1),
            "delay_s": schema.LAB_REPORT_DELAY_S,
            "values": values,
            "estimates_at_sample": est,
        })

    def _report(self, rec: dict) -> None:
        v, e = rec["values"], rec["estimates_at_sample"]
        res = {
            "p80_um": round(v["lab_p80_um"] - e["est_p80_um"], 2),
            "conc_cu_pct": round(v["lab_conc_cu_pct"] - e["est_conc_cu_pct"], 3),
            "tail_cu_pct": round(v["lab_tail_cu_pct"] - e["est_tail_cu_pct"], 4),
        }
        rec = {**rec, "residuals": res, "thread_link_id": None}
        # Slow reconciliation loop: virtual-sensor bias follows the lab residuals.
        self.bias["p80"] += LAB_BIAS_GAIN * res["p80_um"]
        self.bias["conc"] += LAB_BIAS_GAIN * res["conc_cu_pct"]
        self.bias["tail"] += LAB_BIAS_GAIN * res["tail_cu_pct"]
        self.lab_last = dict(v)
        self.ready_assays.append(rec)
        self._virtual_sensors()

    def drain_assays(self) -> list[dict]:
        out, self.ready_assays = self.ready_assays, []
        return out

    # ------------------------------------------------------------------ sensors

    def noise(self, sigma: float) -> float:
        return self.rng.gauss(0.0, sigma)

    def inventory(self) -> dict[str, float]:
        return {
            "solids_t": self.mill_solids_t + self.sump_solids_t,
            "water_m3": self.sump_water_m3,
            "cu_t": self.mill_cu_t + self.sump_cu_t,
        }


# --------------------------------------------------------------------------- diagnostics


def bearing_rul_h(vib_mm_s: float) -> float:
    """Health-index RUL: quadratic-ish decay from healthy vibration to ISO zone D (11.2 mm/s)."""
    span = PUMP_VIB_ZONE_D_MM_S - (PUMP_VIB_BASE_MM_S + 0.2)
    hi = min(max((PUMP_VIB_ZONE_D_MM_S - vib_mm_s) / span, 0.0), 1.0)
    return PUMP_RUL_HEALTHY_H * hi ** 2.5


def bearing_anomaly(vib_mm_s: float, temp_c: float) -> bool:
    return vib_mm_s >= 4.0 or temp_c >= 70.0


def expected_specific_energy(u: dict[str, float], wi_estimate: float, feed_cu_pct: float) -> float:
    """Reference SEC from the steady-state model with the last lab-confirmed hardness."""
    return float(steady_state(u, wi_estimate, feed_cu_pct)["specific_energy_kwh_t"])


ENERGY_ANOMALY_KWH_T = 0.6
