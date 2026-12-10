"""Canonical constants for the OpenEgiz x Kazakhmys (Shatyrkul) Stage 2b showcase.

Single source of truth shared by `sim/`, `twin/`, `portal/server.py`, the GLB tooling
and tests. Binding prose lives in `examples/kazakhmys/STAGE2B_CONTRACT.md`; when the two
disagree, fix both in the same change.

Import with `examples/` on `sys.path`:

    from kazakhmys.common import schema

Every numeric plant parameter here is a simulator parameter (label it `СИМ` in the UI),
except the published plant facts in `PLANT_FACTS`. Stdlib only, no side effects.
Run `python3 -m kazakhmys.common.schema` (from `examples/`) for a self-check.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Final

SCHEMA_VERSION: Final = "km.v1"

# --------------------------------------------------------------------------- namespace

NAMESPACE: Final = "org.openegiz.shatyrkul"
GLOBAL_ID_PREFIX: Final = "urn:openegiz:shatyrkul:"
HERO_SITE_ID: Final = "shatyrkul-of"


def thing_id(name: str) -> str:
    """`mill-01` -> `org.openegiz.shatyrkul:mill-01`."""
    return f"{NAMESPACE}:{name}"


def short_name(tid: str) -> str:
    """`org.openegiz.shatyrkul:mill-01` -> `mill-01`."""
    return tid.split(":", 1)[1] if ":" in tid else tid


# --------------------------------------------------------------------------- modes

MODE_MONITOR: Final = "MONITOR"
MODE_ADVISORY: Final = "ADVISORY"
MODE_AUTO: Final = "AUTO"
MODES: Final = (MODE_MONITOR, MODE_ADVISORY, MODE_AUTO)
DEFAULT_MODE: Final = MODE_MONITOR

# Backend kinds reported honestly by `GET /health` and every snapshot.
BACKEND_STANDALONE: Final = "standalone"
BACKEND_LIVE: Final = "live"
BACKENDS: Final = (BACKEND_STANDALONE, BACKEND_LIVE)

# --------------------------------------------------------------------------- twins

OME_CATEGORIES: Final = (
    "personnel",
    "equipment",
    "material",
    "process",
    "facility",
    "environment",
    "product",
    "supporting_document",
)
LIFECYCLE_STAGES: Final = ("DTP", "DTI")


@dataclass(frozen=True)
class TwinSpec:
    name: str  # short name, e.g. "mill-01"
    ome_category: str  # attributes.iso23247.omeCategory
    lifecycle_stage: str  # attributes.iso23247.lifecycleStage
    parent: str | None  # short name of attributes._parents, None for roots
    names: dict[str, str]  # {"ru", "kk", "en"} display names (title-first in passports)
    features: tuple[str, ...]  # Ditto feature names carried by this twin (properties.value)

    @property
    def thing_id(self) -> str:
        return thing_id(self.name)

    @property
    def global_id(self) -> str:
        return GLOBAL_ID_PREFIX + self.name


TWINS: Final[tuple[TwinSpec, ...]] = (
    TwinSpec(
        "plant-01", "facility", "DTI", None,
        {"ru": "Шатыркульская обогатительная фабрика", "kk": "Шатыркөл байыту фабрикасы",
         "en": "Shatyrkul Concentrating Plant"},
        ("state", "control_mode", "throughput_tph", "specific_energy_kwh_t", "est_recovery_pct", "est_conc_cu_pct"),
    ),
    TwinSpec(
        "circuit-comminution", "process", "DTI", "plant-01",
        {"ru": "Контур дробления и измельчения", "kk": "Ұсату және ұнтақтау контуры", "en": "Comminution circuit"},
        ("throughput_tph", "circulating_load_pct", "est_p80_um", "target_p80_um", "specific_energy_kwh_t"),
    ),
    TwinSpec(
        "circuit-flotation", "process", "DTI", "plant-01",
        {"ru": "Флотационный контур", "kk": "Флотация контуры", "en": "Flotation circuit"},
        ("est_recovery_pct", "est_conc_cu_pct", "air_flow_m3h", "reagent_gpt"),
    ),
    TwinSpec(
        "circuit-dewatering", "process", "DTI", "plant-01",
        {"ru": "Контур сгущения и водооборота", "kk": "Қоюлату және су айналымы контуры",
         "en": "Dewatering and water circuit"},
        ("makeup_water_m3h", "return_water_m3h", "underflow_density_pct"),
    ),
    TwinSpec(
        "power-bus", "process", "DTI", "plant-01",
        {"ru": "Шина электропитания фабрики", "kk": "Фабриканың электр қуаты шинасы", "en": "Plant power bus"},
        ("power_kw", "power_cap_kw", "specific_energy_kwh_t"),
    ),
    TwinSpec(
        "crusher-01", "equipment", "DTI", "circuit-comminution",
        {"ru": "Дробилка", "kk": "Ұсатқыш", "en": "Crusher"},
        ("state", "power_kw", "throughput_tph"),
    ),
    TwinSpec(
        "conveyor-01", "equipment", "DTI", "circuit-comminution",
        {"ru": "Питающий конвейер мельницы", "kk": "Диірменді қоректендіру конвейері", "en": "Mill feed conveyor"},
        ("throughput_tph", "feed_rate_sp_tph"),
    ),
    TwinSpec(
        "mill-01", "equipment", "DTI", "circuit-comminution",
        {"ru": "Мельница", "kk": "Диірмен", "en": "Grinding mill"},
        ("mill_load_pct", "makeup_water_m3h", "water_sp_m3h", "pulp_density_pct", "liner_wear_pct"),
    ),
    TwinSpec(
        "mill-drive-01", "equipment", "DTI", "mill-01",
        {"ru": "Привод мельницы", "kk": "Диірмен жетегі", "en": "Mill drive"},
        ("power_kw", "current_a", "bearing_temp_c"),
    ),
    TwinSpec(
        "sump-01", "equipment", "DTI", "circuit-comminution",
        {"ru": "Зумпф разгрузки мельницы", "kk": "Диірмен төгіндісінің зумпфы", "en": "Mill discharge sump"},
        ("sump_level_pct", "pulp_density_pct"),
    ),
    TwinSpec(
        "pump-01", "equipment", "DTI", "circuit-comminution",
        {"ru": "Шламовый насос", "kk": "Шлам сорғысы", "en": "Slurry pump"},
        ("pump_speed_rpm", "speed_sp_rpm", "pump_pressure_kpa", "pump_vib_mm_s", "bearing_temp_c", "pump_rul_h"),
    ),
    TwinSpec(
        "cyclone-01", "equipment", "DTI", "circuit-comminution",
        {"ru": "Батарея гидроциклонов", "kk": "Гидроциклондар батареясы", "en": "Hydrocyclone cluster"},
        ("cyclone_pressure_kpa", "est_p80_um", "circulating_load_pct", "lab_p80_um"),
    ),
    TwinSpec(
        "doser-01", "equipment", "DTI", "circuit-flotation",
        {"ru": "Дозатор реагентов", "kk": "Реагент мөлшерлегіші", "en": "Reagent doser"},
        ("reagent_gpt", "collector_sp_gpt"),
    ),
    TwinSpec(
        "flotation-01", "equipment", "DTI", "circuit-flotation",
        {"ru": "Флотомашины", "kk": "Флотация машиналары", "en": "Flotation cell bank"},
        ("air_flow_m3h", "air_sp_m3h", "froth_stability_pct", "cell_level_pct", "est_recovery_pct"),
    ),
    TwinSpec(
        "thickener-01", "equipment", "DTI", "circuit-dewatering",
        {"ru": "Сгуститель", "kk": "Қоюлатқыш", "en": "Thickener"},
        ("rake_torque_pct", "underflow_density_pct"),
    ),
    TwinSpec(
        "aspiration-01", "equipment", "DTI", "plant-01",
        {"ru": "Аспирационная установка", "kk": "Аспирация қондырғысы", "en": "Dust aspiration unit"},
        ("state", "power_kw"),
    ),
    TwinSpec(
        "ore-blend-current", "material", "DTI", "circuit-comminution",
        {"ru": "Текущая шихта руды", "kk": "Ағымдағы кен қоспасы", "en": "Current ore blend"},
        ("bond_wi_kwh_t", "feed_cu_pct", "zhaisan_frac", "lab_feed_cu_pct", "lab_bond_wi_kwh_t"),
    ),
    TwinSpec(
        "concentrate-lot-active", "product", "DTI", "circuit-flotation",
        {"ru": "Текущая партия концентрата", "kk": "Ағымдағы концентрат партиясы", "en": "Active concentrate lot"},
        ("lot_id", "conc_tph", "est_conc_cu_pct", "lab_conc_cu_pct"),
    ),
    TwinSpec(
        "tailings-stream", "material", "DTI", "circuit-dewatering",
        {"ru": "Хвостовой поток", "kk": "Қалдық ағыны", "en": "Tailings stream"},
        ("est_tail_cu_pct", "lab_tail_cu_pct", "return_water_m3h"),
    ),
    TwinSpec(
        "dtp-flowsheet-v1", "supporting_document", "DTP", None,
        {"ru": "Проектная технологическая схема", "kk": "Жобалық технологиялық сұлба", "en": "Design flowsheet"},
        (),
    ),
    TwinSpec(
        "mpc-controller-01", "process", "DTI", "plant-01",
        {"ru": "Супервизорный контроллер MPC", "kk": "MPC супервизорлық контроллері", "en": "Supervisory MPC controller"},
        ("control_mode", "state", "kill_switch_engaged", "sync_lag_ms", "mpc_solve_ms"),
    ),
)

TWIN_BY_NAME: Final[dict[str, TwinSpec]] = {t.name: t for t in TWINS}
TWIN_BY_ID: Final[dict[str, TwinSpec]] = {t.thing_id: t for t in TWINS}
TWIN_IDS: Final[tuple[str, ...]] = tuple(t.thing_id for t in TWINS)

# --------------------------------------------------------------------------- telemetry

# Logical channels (contract §4.1). MQTT/Ditto feature names are identical to these keys.
CHANNEL_SENSOR: Final = "sensor"
CHANNEL_PROCESS: Final = "process"
CHANNEL_MEASUREMENT: Final = "measurement"
CHANNELS: Final = (CHANNEL_SENSOR, CHANNEL_PROCESS, CHANNEL_MEASUREMENT)

FEATURE_UNITS: Final[dict[str, str]] = {
    # sensor (1 Hz)
    "power_kw": "kW",
    "current_a": "A",
    "mill_load_pct": "%",
    "throughput_tph": "t/h",
    "sump_level_pct": "%",
    "pump_speed_rpm": "rpm",
    "pump_pressure_kpa": "kPa",
    "pump_vib_mm_s": "mm/s",
    "bearing_temp_c": "°C",
    "makeup_water_m3h": "m³/h",
    "reagent_gpt": "g/t",
    "air_flow_m3h": "m³/h",
    "pulp_density_pct": "%",
    "cyclone_pressure_kpa": "kPa",
    "cell_level_pct": "%",
    "rake_torque_pct": "%",
    "underflow_density_pct": "%",
    "return_water_m3h": "m³/h",
    "conc_tph": "t/h",
    "power_cap_kw": "kW",
    # process / virtual sensor (1 Hz)
    "state": "",
    "control_mode": "",
    "kill_switch_engaged": "",
    "specific_energy_kwh_t": "kWh/t",
    "circulating_load_pct": "%",
    "est_p80_um": "µm",
    "est_recovery_pct": "%",
    "est_conc_cu_pct": "%",
    "est_tail_cu_pct": "%",
    "liner_wear_pct": "%",
    "pump_rul_h": "h",
    "target_p80_um": "µm",
    "froth_stability_pct": "%",
    "bond_wi_kwh_t": "kWh/t",
    "feed_cu_pct": "%",
    "zhaisan_frac": "",
    "sync_lag_ms": "ms",
    "mpc_solve_ms": "ms",
    # setpoints (mirrored as features so the gateway rate limiter has a reference value)
    "feed_rate_sp_tph": "t/h",
    "water_sp_m3h": "m³/h",
    "speed_sp_rpm": "rpm",
    "collector_sp_gpt": "g/t",
    "air_sp_m3h": "m³/h",
    # measurement / lab assay (periodic, delayed)
    "lab_feed_cu_pct": "%",
    "lab_bond_wi_kwh_t": "kWh/t",
    "lab_p80_um": "µm",
    "lab_conc_cu_pct": "%",
    "lab_tail_cu_pct": "%",
    "lot_id": "",
}

SENSOR_FEATURES: Final = (
    "power_kw", "current_a", "mill_load_pct", "throughput_tph", "sump_level_pct", "pump_speed_rpm",
    "pump_pressure_kpa", "pump_vib_mm_s", "bearing_temp_c", "makeup_water_m3h", "reagent_gpt",
    "air_flow_m3h", "pulp_density_pct",
)
PROCESS_FEATURES: Final = (
    "state", "control_mode", "specific_energy_kwh_t", "circulating_load_pct", "est_p80_um",
    "est_recovery_pct", "est_conc_cu_pct", "liner_wear_pct", "pump_rul_h", "target_p80_um",
)
MEASUREMENT_FEATURES: Final = (
    "lab_feed_cu_pct", "lab_bond_wi_kwh_t", "lab_p80_um", "lab_conc_cu_pct", "lab_tail_cu_pct", "lot_id",
)

_PROCESS_EXTRAS: Final = (
    "kill_switch_engaged", "froth_stability_pct", "bond_wi_kwh_t", "feed_cu_pct", "zhaisan_frac",
    "est_tail_cu_pct", "sync_lag_ms", "mpc_solve_ms", "power_cap_kw",
)


def feature_channel(name: str) -> str:
    """Logical channel of a feature; setpoint mirrors and extra physical sensors are `sensor`."""
    if name in MEASUREMENT_FEATURES or name.startswith("lab_"):
        return CHANNEL_MEASUREMENT
    if name in PROCESS_FEATURES or name in _PROCESS_EXTRAS:
        return CHANNEL_PROCESS
    return CHANNEL_SENSOR


# Allowed string values of `state` features.
EQUIPMENT_STATES: Final = ("running", "derated", "alarm", "stopped")
PLANT_STATES: Final = ("steady", "disturbed", "recovering")
MPC_STATES: Final = ("idle", "solving", "holding", "halted")  # holding = ADVISORY pending, halted = kill-switch

# Lab assay stream cadence (simulated seconds; compressed vs. a real plant lab).
LAB_SAMPLE_PERIOD_S: Final = 120.0
LAB_REPORT_DELAY_S: Final = 90.0

# --------------------------------------------------------------------------- setpoints


@dataclass(frozen=True)
class SetpointSpec:
    twin: str  # short twin name
    field: str  # Ditto feature + Safety Gate field name
    min: float
    max: float
    max_step: float  # per gate command (MPC issues at most one command per field per cycle)
    unit: str
    nominal: float  # initial / MONITOR-baseline value (simulator parameter)
    actuator_tau_s: float  # first-order actuator lag (simulator parameter)

    @property
    def thing_id(self) -> str:
        return thing_id(self.twin)

    @property
    def key(self) -> str:
        """Stable key used in JSON payloads and DOM data-attributes: `pump-01.speed_sp_rpm`."""
        return f"{self.twin}.{self.field}"

    @property
    def opcua_node(self) -> str:
        return opcua_node_id(self.twin, self.field)


SETPOINTS: Final[tuple[SetpointSpec, ...]] = (
    SetpointSpec("conveyor-01", "feed_rate_sp_tph", 90.0, 175.0, 5.0, "t/h", 150.0, 8.0),
    SetpointSpec("mill-01", "water_sp_m3h", 35.0, 95.0, 4.0, "m³/h", 62.0, 6.0),
    SetpointSpec("pump-01", "speed_sp_rpm", 550.0, 980.0, 25.0, "rpm", 860.0, 4.0),
    SetpointSpec("doser-01", "collector_sp_gpt", 15.0, 65.0, 4.0, "g/t", 32.0, 10.0),
    SetpointSpec("flotation-01", "air_sp_m3h", 180.0, 520.0, 25.0, "m³/h", 340.0, 5.0),
)
SETPOINT_BY_KEY: Final[dict[str, SetpointSpec]] = {s.key: s for s in SETPOINTS}
# Setpoint key -> measured process value (same twin) that follows it through the actuator lag.
SETPOINT_PV: Final[dict[str, str]] = {
    "conveyor-01.feed_rate_sp_tph": "throughput_tph",
    "mill-01.water_sp_m3h": "makeup_water_m3h",
    "pump-01.speed_sp_rpm": "pump_speed_rpm",
    "doser-01.collector_sp_gpt": "reagent_gpt",
    "flotation-01.air_sp_m3h": "air_flow_m3h",
}
# MPC skips a move smaller than this fraction of max_step (avoids trivial proposals/audit rows).
MPC_MOVE_DEADBAND_FRAC: Final = 0.1

# OPC UA addressing on the `shatyrkul-sim` asyncua server (namespace index 2 =
# `urn:openegiz:shatyrkul-sim`, the first namespace the sim registers).
OPCUA_NAMESPACE_URI: Final = "urn:openegiz:shatyrkul-sim"
OPCUA_NAMESPACE_INDEX: Final = 2
OPCUA_ENDPOINT_DEFAULT: Final = "opc.tcp://shatyrkul-sim:4840/openegiz/shatyrkul/"


def opcua_node_id(twin: str, field_name: str) -> str:
    """String NodeId for a twin field: `ns=2;s=shatyrkul.pump-01.speed_sp_rpm`."""
    return f"ns={OPCUA_NAMESPACE_INDEX};s=shatyrkul.{twin}.{field_name}"


# Pump bearing speed-derating interlock tiers (mirrored 1:1 in policy.shatyrkul.json).
PUMP_DERATE_RULES: Final = (
    # (rule name, feature on pump-01, operator, threshold, cap_max rpm)
    ("pump_bearing_vibration_derate", "pump_vib_mm_s", "gte", 4.5, 820.0),
    ("pump_bearing_vibration_severe_derate", "pump_vib_mm_s", "gte", 7.1, 740.0),
    ("pump_bearing_temperature_derate", "bearing_temp_c", "gte", 80.0, 700.0),
)
# Healthy operating envelope the simulator must hold in `normal` (no interlock may fire).
PUMP_HEALTHY_VIB_MM_S: Final = 2.8
PUMP_HEALTHY_BEARING_TEMP_C: Final = 58.0
MILL_LOAD_NOMINAL_PCT: Final = 78.0
MILL_OVERLOAD_RULE: Final = ("mill_overload_feed_cap", "mill_load_pct", "gte", 92.0, 135.0)

# --------------------------------------------------------------------------- MPC + gate timing

MPC_CADENCE_S: Final = 5.0  # one MPC cycle (one command per setpoint) every 5 simulated seconds
MPC_HORIZON_STEPS: Final = 12
GATE_WATCHDOG_S: Final = 15.0
GATE_COMMAND_TTL_S: Final = 120.0  # also the ADVISORY proposal lifetime
GATE_ACTOR_MPC: Final = "mpc-controller-01"
GATE_ACTOR_PORTAL: Final = "portal-operator"

# Five Safety Gate checks shown in the UI, in evaluation order of Stage 2a `safety_gate.py`.
GATE_CHECKS: Final = ("allowlist", "mode", "kill_switch", "watchdog", "guardrails")
CHECK_PASS: Final = "pass"
CHECK_ADJUSTED: Final = "adjusted"
CHECK_HELD: Final = "held"
CHECK_FAIL: Final = "fail"
CHECK_SKIPPED: Final = "skipped"

DECISION_APPLIED: Final = "applied"
DECISION_PENDING: Final = "pending"
DECISION_REJECTED: Final = "rejected"
DECISION_FAILED: Final = "failed"
DECISION_INFO: Final = "info"

# Stage 2a `CommandStatus` value -> UI decision.
STATUS_DECISION: Final[dict[str, str]] = {
    "applied": DECISION_APPLIED,
    "clamped_and_applied": DECISION_APPLIED,
    "pending_approval": DECISION_PENDING,
    "rejected_monitor": DECISION_REJECTED,
    "rejected_allowlist": DECISION_REJECTED,
    "rejected_validation": DECISION_REJECTED,
    "rejected_kill_switch": DECISION_REJECTED,
    "rejected_watchdog": DECISION_REJECTED,
    "rejected_ttl": DECISION_REJECTED,
    "rejected_interlock": DECISION_REJECTED,
    "rejected_operator": DECISION_REJECTED,
    "failed_write": DECISION_FAILED,
    "mode_changed": DECISION_INFO,
    "kill_switch_engaged": DECISION_INFO,
    "kill_switch_released": DECISION_INFO,
    "pull_ok": DECISION_INFO,
    "pull_failed": DECISION_INFO,
}

# Index of the first check that did not pass, per terminal status.
_FAIL_AT: Final[dict[str, tuple[int, str]]] = {
    "rejected_allowlist": (0, CHECK_FAIL),
    "rejected_validation": (0, CHECK_FAIL),
    "rejected_ttl": (0, CHECK_FAIL),
    "rejected_monitor": (1, CHECK_FAIL),
    "pending_approval": (1, CHECK_HELD),
    "rejected_operator": (1, CHECK_FAIL),
    "rejected_kill_switch": (2, CHECK_FAIL),
    "rejected_watchdog": (3, CHECK_FAIL),
    "rejected_interlock": (4, CHECK_FAIL),
}


def derive_gate_checks(status: str, clamp_notes: str | None = None, interlock_notes: str | None = None) -> list[dict]:
    """Map a Stage 2a audit record to the five UI checks.

    Returns `[{"id": <GATE_CHECKS[i]>, "result": pass|adjusted|held|fail|skipped, "notes": str|None}]`.
    Info statuses (mode/kill-switch/pull rows) return an empty list.
    """
    if STATUS_DECISION.get(status) == DECISION_INFO or status not in STATUS_DECISION:
        return []
    results = [CHECK_PASS] * len(GATE_CHECKS)
    notes: list[str | None] = [None] * len(GATE_CHECKS)
    if status in _FAIL_AT:
        idx, res = _FAIL_AT[status]
        results[idx] = res
        for j in range(idx + 1, len(GATE_CHECKS)):
            results[j] = CHECK_SKIPPED
        if idx == 4:
            notes[4] = interlock_notes
    else:  # applied, clamped_and_applied, failed_write: all five checks ran
        joined = "; ".join(n for n in (interlock_notes, clamp_notes) if n)
        notes[4] = joined or None
        if status == "clamped_and_applied" or clamp_notes:
            results[4] = CHECK_ADJUSTED
    return [{"id": cid, "result": results[i], "notes": notes[i]} for i, cid in enumerate(GATE_CHECKS)]


# --------------------------------------------------------------------------- scenarios

SCENARIO_NORMAL: Final = "normal"
SCENARIO_HARD_ORE: Final = "hard_ore_25"
SCENARIO_POWER_CAP: Final = "power_cap_12"
SCENARIO_PUMP_WEAR: Final = "pump_bearing_wear"
DISTURBANCE_SCENARIOS: Final = (SCENARIO_HARD_ORE, SCENARIO_POWER_CAP, SCENARIO_PUMP_WEAR)
SCENARIO_IDS: Final = (SCENARIO_NORMAL, *DISTURBANCE_SCENARIOS)

SCENARIO_LABELS: Final[dict[str, dict[str, str]]] = {
    SCENARIO_NORMAL: {"ru": "Норма", "kk": "Қалыпты", "en": "Normal"},
    SCENARIO_HARD_ORE: {"ru": "Руда +25%", "kk": "Кен +25%", "en": "Ore +25%"},
    SCENARIO_POWER_CAP: {"ru": "Мощность −12%", "kk": "Қуат −12%", "en": "Power −12%"},
    SCENARIO_PUMP_WEAR: {"ru": "Насос", "kk": "Сорғы", "en": "Pump"},
}

# Twin that the disturbance event is attached to in the Digital Thread.
SCENARIO_TWIN: Final[dict[str, str]] = {
    SCENARIO_HARD_ORE: "ore-blend-current",
    SCENARIO_POWER_CAP: "power-bus",
    SCENARIO_PUMP_WEAR: "pump-01",
}

BOND_WI_NOMINAL_KWH_T: Final = 13.5
BOND_WI_HARD_KWH_T: Final = 16.9  # +25 percent
POWER_CAP_FRACTION: Final = 0.88  # cap = 0.88 x plant power at normal steady state (-12 percent)
NOMINAL_FEED_TPH: Final = 150.0  # derived from 1.2 Mt/yr at 8000 h/yr; simulator only
CONC_GRADE_FLOOR_PCT_SIM: Final = 21.0  # simulator constraint, always labelled СИМ, never a plant claim
TARGET_P80_UM: Final = 120.0
PUMP_WEAR_RAMP_S: Final = 600.0  # vibration/temperature ramp duration in pump_bearing_wear
# Demo pacing milestones (simulated seconds after scenario start) the sim must meet so the
# tour and e2e see the interlock without waiting for the full ramp.
PUMP_WEAR_DERATE1_BY_S: Final = 20.0  # pump_vib_mm_s >= 4.5 no later than this
PUMP_WEAR_DERATE2_BY_S: Final = 90.0  # pump_vib_mm_s >= 7.1 no later than this
HARD_ORE_RAMP_S: Final = 30.0  # Bond Wi 13.5 -> 16.9 linear ramp
SIM_ADVANCE_MAX_S: Final = 900  # cap for standalone-only POST /api/sim/advance

# --------------------------------------------------------------------------- KPIs / chart axes

# Headline KPIs: key -> (source twin, feature, unit, fixed chart axis [lo, hi], delta-pill epsilon,
# "higher is better").
KPIS: Final[dict[str, tuple[str, str, str, tuple[float, float], float, bool]]] = {
    "recovery_pct": ("plant-01", "est_recovery_pct", "%", (78.0, 94.0), 0.3, True),
    "p80_um": ("circuit-comminution", "est_p80_um", "µm", (80.0, 200.0), 3.0, False),
    "specific_energy_kwh_t": ("power-bus", "specific_energy_kwh_t", "kWh/t", (8.0, 24.0), 0.2, False),
}
# Extra trajectory series kept in history / baseline (not dock KPIs).
HISTORY_SERIES: Final = (*KPIS.keys(), "power_kw", "throughput_tph", "conc_cu_pct")
HISTORY_MAX_S: Final = 1800
HISTORY_DEFAULT_S: Final = 600

# --------------------------------------------------------------------------- Digital Thread

THREAD_STAGES: Final = ("design", "engineering", "operations", "validation", "maintenance")

# Ordered node kinds of the showcase lineage DAG.
THREAD_NODE_KINDS: Final = (
    "dtp_flowsheet",
    "ore_lot",
    "disturbance",
    "mpc_proposal",
    "gate_decision",
    "opcua_command",
    "lab_assay",
    "concentrate_lot",
    "maintenance_order",
)

# relationType -> (source kind, target kind, source stage, target stage)
THREAD_RELATIONS: Final[dict[str, tuple[str, str, str, str]]] = {
    "instantiated_from_design": ("dtp_flowsheet", "ore_lot", "design", "operations"),
    "disturbance_observed": ("ore_lot", "disturbance", "operations", "operations"),
    "mpc_proposed": ("disturbance", "mpc_proposal", "operations", "operations"),
    "gate_evaluated": ("mpc_proposal", "gate_decision", "operations", "validation"),
    "actuated": ("gate_decision", "opcua_command", "validation", "operations"),
    "verified_by_assay": ("opcua_command", "lab_assay", "operations", "validation"),
    "produced_lot": ("lab_assay", "concentrate_lot", "validation", "operations"),
    "maintenance_requested": ("disturbance", "maintenance_order", "operations", "maintenance"),
}


def thread_id_for(scenario_id: str, started_at_s: float) -> str:
    return f"km:{scenario_id}:{int(started_at_s)}"


# --------------------------------------------------------------------------- 3D / GLB

GLB_PATH: Final = "portal/static/models/shatyrkul-plant.glb"  # relative to examples/kazakhmys/
GLB_MAX_TRIANGLES: Final = 150_000
GLB_MAX_BYTES: Final = 15 * 1024 * 1024
GLB_MAX_TEXTURE_PX: Final = 1024

# Canonical node name -> bound twin short name (contract §5, verbatim, case-sensitive).
GLB_NODES: Final[dict[str, str]] = {
    "Crusher_01": "crusher-01",
    "FeedConveyor_01": "conveyor-01",
    "Mill_01": "mill-01",
    "Mill_01_Drum": "mill-01",
    "Mill_01_Drive": "mill-drive-01",
    "Sump_01": "sump-01",
    "SlurryPump_01": "pump-01",
    "CyclonePack_01": "cyclone-01",
    "ReagentDoser_01": "doser-01",
    "FlotationBank_01": "flotation-01",
    "FlotationFroth_01": "flotation-01",
    "Thickener_01": "thickener-01",
    "Thickener_01_Rake": "thickener-01",
    "Aspiration_01": "aspiration-01",
    "PowerBus_01": "power-bus",
    "SlurryPipe_Feed": "circuit-comminution",
    "SlurryPipe_Underflow": "circuit-comminution",
    "SlurryPipe_Overflow": "circuit-flotation",
    "SlurryPipe_Concentrate": "concentrate-lot-active",
    "SlurryPipe_Tailings": "tailings-stream",
    "WaterPipe_Makeup": "mill-01",
    "AirHeader_Flotation": "flotation-01",
    "FeedbackConduit_01": "mpc-controller-01",
}
GLB_NODE_NAMES: Final[tuple[str, ...]] = tuple(GLB_NODES)
# Child node -> required parent node and local rotation axis of its pivot.
GLB_PIVOTS: Final[dict[str, tuple[str, str]]] = {
    "Mill_01_Drum": ("Mill_01", "X"),
    "Thickener_01_Rake": ("Thickener_01", "Y"),
}

# --------------------------------------------------------------------------- sites + facts

SITE_IDS: Final = ("shatyrkul-of", "zhezkazgan-of", "balkhash-of", "nurkazgan-of", "karagaily-of")

# Published Shatyrkul facts (the only non-simulated plant numbers allowed in UI copy).
PLANT_FACTS: Final[dict[str, object]] = {
    "district": "Shu District, Zhambyl Region",
    "distance_from_shu_km": 45,
    "deposits": ("Shatyrkul", "Zhaisan"),
    "technical_launch": "2024-07",
    "ore_mt_per_year": 1.2,
    "concentrate_kt_per_year": 98.6,
}

# DigitalEgiz Lab verified facts (About drawer, tour scene 6).
LAB_FACTS: Final[dict[str, object]] = {
    "university": "Al-Farabi Kazakh National University",
    "city": "Almaty",
    "gb10_nodes": 18,
    "patents_rk_min": 10,
    "software_certificates": 12,
    "bakery_pilot_monitoring_nodes": 19,
    "licenses": ("MIT", "Apache-2.0"),
    "urls": ("openegiz.kz", "digitalegiz.kz", "hydro.egiz.net", "kazakhmys.egiz.net"),
}


# --------------------------------------------------------------------------- self-check

@dataclass
class _Report:
    errors: list[str] = field(default_factory=list)

    def check(self, cond: bool, msg: str) -> None:
        if not cond:
            self.errors.append(msg)


def self_check() -> list[str]:
    r = _Report()
    r.check(len(TWINS) == 21, f"expected 21 twins, got {len(TWINS)}")
    r.check(len(set(TWIN_IDS)) == len(TWIN_IDS), "duplicate twin ids")
    for t in TWINS:
        r.check(t.ome_category in OME_CATEGORIES, f"{t.name}: bad omeCategory")
        r.check(t.lifecycle_stage in LIFECYCLE_STAGES, f"{t.name}: bad lifecycleStage")
        r.check(t.parent is None or t.parent in TWIN_BY_NAME, f"{t.name}: unknown parent {t.parent}")
        r.check(set(t.names) == {"ru", "kk", "en"}, f"{t.name}: names must be ru/kk/en")
        for f in t.features:
            r.check(f in FEATURE_UNITS, f"{t.name}: feature {f} has no unit entry")
    r.check(len(SETPOINTS) == 5, "expected 5 setpoints")
    for s in SETPOINTS:
        r.check(s.twin in TWIN_BY_NAME, f"setpoint twin {s.twin} unknown")
        r.check(s.field in TWIN_BY_NAME[s.twin].features, f"{s.key} not mirrored as a twin feature")
        r.check(s.min <= s.nominal <= s.max, f"{s.key} nominal outside bounds")
    for key, pv in SETPOINT_PV.items():
        r.check(key in SETPOINT_BY_KEY, f"SETPOINT_PV key {key} unknown")
        r.check(pv in TWIN_BY_NAME[SETPOINT_BY_KEY[key].twin].features, f"{key} pv {pv} not on twin")
    r.check(len(DISTURBANCE_SCENARIOS) == 3, "expected 3 disturbance scenarios")
    r.check(len(GLB_NODES) == 23, f"expected 23 glb nodes, got {len(GLB_NODES)}")
    for node, twin in GLB_NODES.items():
        r.check(twin in TWIN_BY_NAME, f"glb node {node} bound to unknown twin {twin}")
    for feat in (*SENSOR_FEATURES, *PROCESS_FEATURES, *MEASUREMENT_FEATURES):
        r.check(feat in FEATURE_UNITS, f"channel feature {feat} missing unit")
    for key, (twin, feat, *_rest) in KPIS.items():
        r.check(feat in TWIN_BY_NAME[twin].features, f"KPI {key} source {twin}.{feat} missing")
    for rel, (sk, tk, ss, ts) in THREAD_RELATIONS.items():
        r.check(sk in THREAD_NODE_KINDS and tk in THREAD_NODE_KINDS, f"{rel}: unknown node kind")
        r.check(ss in THREAD_STAGES and ts in THREAD_STAGES, f"{rel}: unknown stage")
    r.check(len(SITE_IDS) == 5 and SITE_IDS[0] == HERO_SITE_ID, "sites")
    return r.errors


if __name__ == "__main__":
    problems = self_check()
    if problems:
        raise SystemExit("schema self-check FAILED:\n  " + "\n  ".join(problems))
    print(f"schema self-check OK: {len(TWINS)} twins, {len(SETPOINTS)} setpoints, "
          f"{len(DISTURBANCE_SCENARIOS)} disturbance scenarios, {len(GLB_NODES)} glb nodes")
