"""`PlantEngine`: the contract §2.2 facade over the physics plant, its MONITOR shadow and the MPC.

Consumers: `portal/backend_standalone.py` (one engine per visitor sandbox) and
`sim/opcua_sim.py` (one shared engine behind OPC UA, MQTT and the control HTTP API).

The engine never decides whether a command is allowed. Callers pass every MPC move
through the Stage 2a Safety Gate and call `apply_setpoint` only with the gate's
`applied_value`.

Additions beyond §2.2 (all optional for callers):
`set_control_context()` lets the host stamp the gate mode and kill-switch into the twin
features. `mpc_info()` reports the solver name and mean solve time for `/health`.
`lot_id` gives the active ore/concentrate lot, and `snapshot()` returns the live-mode
`GET /snapshot` body.
"""

from __future__ import annotations

import math
import random
from collections import deque
from typing import Any

from kazakhmys.common import schema

from . import mpc as mpc_mod
from . import physics as ph

KPI_SOURCES = {
    "recovery_pct": "est_recovery_pct",
    "p80_um": "est_p80_um",
    "specific_energy_kwh_t": "specific_energy_kwh_t",
    "power_kw": "power_kw",
    "throughput_tph": "feed_tph",
    "conc_cu_pct": "est_conc_cu_pct",
}

# Sensor noise (1 sigma) on the published sensor channel; virtual sensors stay smooth.
SENSOR_NOISE = {
    "power_kw": 0.002, "current_a": 0.002, "mill_load_pct": 0.15, "throughput_tph": 0.3, "sump_level_pct": 0.2,
    "pump_speed_rpm": 1.0, "pump_pressure_kpa": 0.4, "pump_vib_mm_s": 0.03, "bearing_temp_c": 0.1,
    "makeup_water_m3h": 0.2, "reagent_gpt": 0.1, "air_flow_m3h": 1.0, "pulp_density_pct": 0.1,
}
RELATIVE_NOISE = {"power_kw", "current_a"}


def _r(v: float, nd: int = 2) -> float:
    return round(float(v), nd)


class PlantEngine:
    """Live plant + parallel `baseline_monitor` shadow + MPC, stepped together at `dt_s`."""

    def __init__(self, *, seed: int = 23, dt_s: float = 1.0, mpc_backend: str = "auto") -> None:
        self.seed = int(seed)
        self.dt_s = float(dt_s)
        self._mpc_backend = mpc_backend
        self.nominal_power_kw = float(ph.NOMINAL_STEADY["power_kw"])
        self.recent_assays: deque[dict] = deque(maxlen=20)
        self.reset()

    # ------------------------------------------------------------------ lifecycle

    def reset(self) -> None:
        """`normal` scenario, nominal setpoints, `t_s = 0`, fresh shadow, MPC observer and lab."""
        self.t_s = 0.0
        self.scenario = schema.SCENARIO_NORMAL
        self.scenario_started_at_s = 0.0
        self.power_cap_kw: float | None = None
        self.live = ph.Plant(seed=self.seed)
        self.baseline = ph.Plant(seed=self.seed)
        self.controller = mpc_mod.MpcController(backend=self._mpc_backend)
        self._noise = random.Random(self.seed + 1)
        self._cycle_seq = 0
        self._last_mpc: dict | None = None
        self._wo_seq = 0
        self._wo: str | None = None
        self._features_cache: tuple[float, dict] | None = None
        self.control_mode = schema.DEFAULT_MODE
        self.kill_switch_engaged = False
        self.mpc_state = "idle"
        self.sync_lag_ms: float = 0.0
        self.recent_assays.clear()
        d = self._dist()
        self.live._substep(0.0, d)
        self.live._virtual_sensors()
        self.baseline._substep(0.0, d)
        self.baseline._virtual_sensors()

    def set_scenario(self, scenario_id: str) -> None:
        """Switch the disturbance now and fork `baseline_monitor` from the live state."""
        if scenario_id not in schema.SCENARIO_IDS:
            raise ValueError(f"unknown scenario {scenario_id!r}; expected one of {schema.SCENARIO_IDS}")
        self.scenario = scenario_id
        self.scenario_started_at_s = self.t_s
        self.power_cap_kw = (
            round(schema.POWER_CAP_FRACTION * self.nominal_power_kw, 1)
            if scenario_id == schema.SCENARIO_POWER_CAP else None
        )
        self.baseline = self.live.fork()
        self.baseline.sp = dict(ph.NOMINAL_SETPOINTS)
        self.baseline.rng = random.Random(self.seed + 7)
        self.baseline.ready_assays = []
        self._wo = None
        self._features_cache = None

    def _dist(self, at_s: float | None = None) -> ph.Disturbance:
        t = self.t_s if at_s is None else at_s
        return ph.disturbance_at(self.scenario, t - self.scenario_started_at_s, t, self.power_cap_kw)

    def step(self) -> None:
        """Advance the live plant AND the MONITOR shadow by `dt_s` under the same disturbance.

        Boundary conditions are taken at the end of the interval, so the state reported at
        `t_s` reflects the scenario at `t_s` (e.g. Bond Wi halfway up the ramp at +15 s).
        """
        d = self._dist(self.t_s + self.dt_s)
        self.live.step(self.dt_s, d)
        self.baseline.step(self.dt_s, d)
        self.baseline.ready_assays.clear()
        self.t_s = round(self.t_s + self.dt_s, 6)
        self._features_cache = None
        diag = self.diagnostics()
        if self.scenario == schema.SCENARIO_PUMP_WEAR and diag["pump_bearing"]["anomaly"] and self._wo is None:
            self._wo_seq += 1
            self._wo = f"wo:WO-{self._wo_seq:04d}"

    # ------------------------------------------------------------------ control

    def apply_setpoint(self, key: str, value: float) -> None:
        """Apply a Safety Gate `applied_value` (never call with an unchecked request)."""
        if key not in schema.SETPOINT_BY_KEY:
            raise KeyError(key)
        self.live.set_setpoint(key, float(value))
        self._features_cache = None

    def setpoints(self) -> dict[str, float]:
        return {k: float(v) for k, v in self.live.sp.items()}

    def set_control_context(
        self, *, mode: str | None = None, kill_switch_engaged: bool | None = None,
        mpc_state: str | None = None, sync_lag_ms: float | None = None,
    ) -> None:
        if mode is not None:
            self.control_mode = mode
        if kill_switch_engaged is not None:
            self.kill_switch_engaged = bool(kill_switch_engaged)
        if mpc_state is not None:
            self.mpc_state = mpc_state
        if sync_lag_ms is not None:
            self.sync_lag_ms = float(sync_lag_ms)
        self._features_cache = None

    @property
    def lot_id(self) -> str:
        return self.live.lot_id

    # ------------------------------------------------------------------ views

    def _sensor(self, name: str, value: float) -> float:
        sigma = SENSOR_NOISE.get(name)
        if not sigma:
            return value
        if name in RELATIVE_NOISE:
            return value * (1.0 + self._noise.gauss(0.0, sigma))
        return value + self._noise.gauss(0.0, sigma)

    def _plant_state(self) -> str:
        if self.scenario == schema.SCENARIO_NORMAL:
            return "steady"
        y = self.live.y
        nominal = ph.NOMINAL_STEADY
        if (
            y["est_recovery_pct"] < nominal["recovery_pct"] - 1.5
            or (self.power_cap_kw is not None and y["power_kw"] > self.power_cap_kw * 1.01)
            or y["pump_vib_mm_s"] >= schema.PUMP_DERATE_RULES[0][3]
            or y["mill_load_pct"] >= schema.MILL_OVERLOAD_RULE[3]
        ):
            return "disturbed"
        return "recovering"

    def twin_features(self) -> dict[str, dict[str, float | str]]:
        """thing_id -> feature -> value for the 20 DTI twins (stable within one tick)."""
        if self._features_cache is not None and self._features_cache[0] == self.t_s:
            return {k: dict(v) for k, v in self._features_cache[1].items()}
        y = self.live.y
        lab = self.live.lab_last
        sp = self.live.sp
        # Noise is a pure function of (seed, tick): re-rendering within a tick (after a setpoint
        # write or a context change) never redraws sensor values.
        self._noise = random.Random(self.seed * 1_000_003 + int(round(self.t_s / self.dt_s)))
        n = self._sensor
        vib = n("pump_vib_mm_s", y["pump_vib_mm_s"])
        temp = n("bearing_temp_c", y["pump_bearing_temp_c"])
        pump_state = "running"
        if any(
            (y["pump_vib_mm_s"] if feat == "pump_vib_mm_s" else y["pump_bearing_temp_c"]) >= thr
            for _name, feat, _op, thr, _cap in schema.PUMP_DERATE_RULES
        ):
            pump_state = "derated"
        if y["pump_vib_mm_s"] >= ph.PUMP_VIB_ZONE_D_MM_S:
            pump_state = "alarm"
        mill_state = "alarm" if y["mill_load_pct"] >= schema.MILL_OVERLOAD_RULE[3] else "running"
        throughput = n("throughput_tph", y["feed_tph"])
        se = y["specific_energy_kwh_t"]
        f: dict[str, dict[str, Any]] = {
            "plant-01": {
                "state": self._plant_state(), "control_mode": self.control_mode,
                "throughput_tph": _r(throughput, 1), "specific_energy_kwh_t": _r(se, 3),
                "est_recovery_pct": _r(y["est_recovery_pct"], 2), "est_conc_cu_pct": _r(y["est_conc_cu_pct"], 2),
            },
            "circuit-comminution": {
                "throughput_tph": _r(throughput, 1), "circulating_load_pct": _r(y["circulating_load_pct"], 1),
                "est_p80_um": _r(y["est_p80_um"], 1), "target_p80_um": schema.TARGET_P80_UM,
                "specific_energy_kwh_t": _r(y["comminution_power_kw"] / max(y["feed_tph"], 1.0), 3),
            },
            "circuit-flotation": {
                "est_recovery_pct": _r(y["est_recovery_pct"], 2), "est_conc_cu_pct": _r(y["est_conc_cu_pct"], 2),
                "air_flow_m3h": _r(n("air_flow_m3h", y["air_m3h"]), 1), "reagent_gpt": _r(n("reagent_gpt", y["collector_gpt"]), 2),
            },
            "circuit-dewatering": {
                "makeup_water_m3h": _r(y["makeup_net_m3h"], 1), "return_water_m3h": _r(y["return_water_m3h"], 1),
                "underflow_density_pct": _r(y["thickener_uf_pct"], 2),
            },
            "power-bus": {
                "power_kw": _r(n("power_kw", y["power_kw"]), 1), "power_cap_kw": self.power_cap_kw,
                "specific_energy_kwh_t": _r(se, 3),
            },
            "crusher-01": {"state": "running", "power_kw": _r(n("power_kw", y["crusher_power_kw"]), 1),
                           "throughput_tph": _r(throughput, 1)},
            "conveyor-01": {"throughput_tph": _r(throughput, 1), "feed_rate_sp_tph": _r(sp[ph.KEY_FEED], 2)},
            "mill-01": {
                "mill_load_pct": _r(n("mill_load_pct", y["mill_load_pct"]), 2),
                "makeup_water_m3h": _r(n("makeup_water_m3h", y["mill_water_m3h"]), 2),
                "water_sp_m3h": _r(sp[ph.KEY_WATER], 2),
                "pulp_density_pct": _r(n("pulp_density_pct", y["mill_rho_pct"]), 2),
                "liner_wear_pct": _r(y["liner_wear_pct"], 3), "state": mill_state,
            },
            "mill-drive-01": {
                "power_kw": _r(n("power_kw", y["mill_power_kw"]), 1), "current_a": _r(n("current_a", y["mill_current_a"]), 1),
                "bearing_temp_c": _r(n("bearing_temp_c", y["mill_bearing_temp_c"]), 2),
            },
            "sump-01": {"sump_level_pct": _r(n("sump_level_pct", y["sump_level_pct"]), 2),
                        "pulp_density_pct": _r(n("pulp_density_pct", y["sump_rho_pct"]), 2)},
            "pump-01": {
                "pump_speed_rpm": _r(n("pump_speed_rpm", y["pump_rpm"]), 1), "speed_sp_rpm": _r(sp[ph.KEY_PUMP], 2),
                "pump_pressure_kpa": _r(n("pump_pressure_kpa", y["cyclone_pressure_kpa"] + ph.PUMP_STATIC_HEAD_KPA), 1),
                "pump_vib_mm_s": _r(vib, 3), "bearing_temp_c": _r(temp, 2),
                "pump_rul_h": _r(ph.bearing_rul_h(y["pump_vib_mm_s"]), 0), "state": pump_state,
            },
            "cyclone-01": {
                "cyclone_pressure_kpa": _r(y["cyclone_pressure_kpa"], 1), "est_p80_um": _r(y["est_p80_um"], 1),
                "circulating_load_pct": _r(y["circulating_load_pct"], 1), "lab_p80_um": lab.get("lab_p80_um"),
            },
            "doser-01": {"reagent_gpt": _r(n("reagent_gpt", y["collector_gpt"]), 2), "collector_sp_gpt": _r(sp[ph.KEY_COLLECTOR], 2)},
            "flotation-01": {
                "air_flow_m3h": _r(n("air_flow_m3h", y["air_m3h"]), 1), "air_sp_m3h": _r(sp[ph.KEY_AIR], 2),
                "froth_stability_pct": _r(y["froth_stability_pct"], 1), "cell_level_pct": _r(y["cell_level_pct"], 1),
                "est_recovery_pct": _r(y["est_recovery_pct"], 2),
            },
            "thickener-01": {"rake_torque_pct": _r(y["rake_torque_pct"], 1), "underflow_density_pct": _r(y["thickener_uf_pct"], 2)},
            "aspiration-01": {"state": "running", "power_kw": _r(n("power_kw", ph.ASPIRATION_KW), 1)},
            "ore-blend-current": {
                "bond_wi_kwh_t": _r(y["bond_wi"], 2), "feed_cu_pct": _r(y["feed_cu_pct"], 3),
                "zhaisan_frac": _r(y["zhaisan_frac"], 3), "lab_feed_cu_pct": lab.get("lab_feed_cu_pct"),
                "lab_bond_wi_kwh_t": lab.get("lab_bond_wi_kwh_t"),
            },
            "concentrate-lot-active": {
                "lot_id": self.live.lot_id, "conc_tph": _r(y["conc_tph"], 2),
                "est_conc_cu_pct": _r(y["est_conc_cu_pct"], 2), "lab_conc_cu_pct": lab.get("lab_conc_cu_pct"),
            },
            "tailings-stream": {
                "est_tail_cu_pct": _r(y["est_tail_cu_pct"], 4), "lab_tail_cu_pct": lab.get("lab_tail_cu_pct"),
                "return_water_m3h": _r(y["return_water_m3h"], 1),
            },
            "mpc-controller-01": {
                "control_mode": self.control_mode, "state": self.mpc_state,
                "kill_switch_engaged": self.kill_switch_engaged, "sync_lag_ms": _r(self.sync_lag_ms, 1),
                "mpc_solve_ms": (self._last_mpc or {}).get("solve_ms"),
            },
        }
        out: dict[str, dict[str, Any]] = {}
        for spec in schema.TWINS:
            if spec.lifecycle_stage != "DTI":
                continue
            src = f[spec.name]
            out[spec.thing_id] = {feat: src.get(feat) for feat in spec.features}
        self._features_cache = (self.t_s, out)
        return {k: dict(v) for k, v in out.items()}

    def _series_of(self, plant: ph.Plant) -> dict[str, float]:
        return {k: _r(plant.y[src], 3) for k, src in KPI_SOURCES.items()}

    def series(self) -> dict[str, dict[str, float]]:
        return {"live": self._series_of(self.live), "baseline_monitor": self._series_of(self.baseline)}

    def limits(self) -> dict:
        return {
            "power_kw": _r(self.live.y["power_kw"], 1),
            "power_cap_kw": self.power_cap_kw,
            "nominal_power_kw": _r(self.nominal_power_kw, 1),
            "conc_grade_floor_pct_sim": schema.CONC_GRADE_FLOOR_PCT_SIM,
        }

    def diagnostics(self) -> dict:
        y = self.live.y
        vib, temp = y["pump_vib_mm_s"], y["pump_bearing_temp_c"]
        wi_lab = self.live.lab_last.get("lab_bond_wi_kwh_t") or schema.BOND_WI_NOMINAL_KWH_T
        expected = ph.expected_specific_energy(dict(self.live.pv), float(wi_lab), y["feed_cu_pct"])
        residual = y["specific_energy_kwh_t"] - expected
        return {
            "pump_bearing": {
                "anomaly": ph.bearing_anomaly(vib, temp),
                "rul_h": _r(ph.bearing_rul_h(vib), 0),
                "vib_mm_s": _r(vib, 3),
                "bearing_temp_c": _r(temp, 2),
                "maintenance_order": self._wo,
            },
            "energy": {
                "anomaly": abs(residual) >= ph.ENERGY_ANOMALY_KWH_T,
                "residual_kwh_t": _r(residual, 3),
                "expected_kwh_t": _r(expected, 3),
                "wi_reference_kwh_t": _r(float(wi_lab), 2),
            },
        }

    # ------------------------------------------------------------------ MPC + lab

    def mpc_cycle(self, *, effective_bounds: dict[str, tuple[float, float]] | None = None) -> dict:
        """Solve one MPC cycle on the live telemetry. Returns the contract `MpcResult`."""
        meas = mpc_mod.measurement_from_features(self.twin_features(), self.setpoints(), self.t_s, self.power_cap_kw)
        res = self.controller.solve(meas, effective_bounds)
        self._cycle_seq += 1
        out = {"cycle_id": f"mpc-{self._cycle_seq:06d}", "t_s": self.t_s, **res}
        self._last_mpc = out
        self._features_cache = None
        return out

    def mpc_info(self) -> dict:
        return {
            "solver": self.controller.solver_name,
            "mean_solve_ms": self.controller.mean_solve_ms(),
            "cycles": self._cycle_seq,
            "last": None if self._last_mpc is None else {
                k: self._last_mpc[k] for k in ("cycle_id", "t_s", "solver", "solve_ms", "status")
            },
        }

    def drain_assays(self) -> list[dict]:
        """`km.assay.v1` records reported since the last call (live plant only)."""
        out = self.live.drain_assays()
        self.recent_assays.extend(out)
        return out

    # ------------------------------------------------------------------ live-mode snapshot

    def snapshot(self) -> dict:
        """Body of the sim control HTTP `GET /snapshot` (contract §2.4)."""
        return {
            "schema": "km.sim.snapshot.v1",
            "t_s": self.t_s,
            "scenario": {"id": self.scenario, "started_at_s": self.scenario_started_at_s,
                         "elapsed_s": round(self.t_s - self.scenario_started_at_s, 1),
                         "thread_id": schema.thread_id_for(self.scenario, self.scenario_started_at_s)},
            "twins": self.twin_features(),
            "setpoints": self.setpoints(),
            "series": self.series(),
            "limits": self.limits(),
            "diagnostics": self.diagnostics(),
            "assays": list(self.recent_assays),
            "lot_id": self.lot_id,
            "mpc": self.mpc_info(),
            "simulated": True,
        }


def finite_or_none(v: Any) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
