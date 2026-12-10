"""Wire-format builders shared by the standalone and live portal backends.

Every response shape here is fixed by `examples/kazakhmys/STAGE2B_CONTRACT.md` §3–§4.
All values derive from `schema.py`, the loaded Safety Gate policy and the plant state;
nothing is hand-written.
"""

from __future__ import annotations

import json
import math
from collections import deque
from datetime import datetime, timezone
from typing import Any, Iterable

from kazakhmys.common import schema

DTI_TWINS: tuple[schema.TwinSpec, ...] = tuple(t for t in schema.TWINS if t.lifecycle_stage == "DTI")
DTI_TWIN_IDS: tuple[str, ...] = tuple(t.thing_id for t in DTI_TWINS)
KPI_KEYS: tuple[str, ...] = tuple(schema.KPIS.keys())


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def finite(value: Any) -> float | None:
    """Float or None (JSON has no NaN/inf)."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def clean_json(value: Any) -> Any:
    """Recursively replace non-finite floats with None so `json.dumps` stays strict."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {k: clean_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean_json(v) for v in value]
    return value


def dumps(value: Any) -> str:
    return json.dumps(clean_json(value), ensure_ascii=False, separators=(",", ":"))


def setpoint_key(thing_id: str, field: str) -> str | None:
    key = f"{schema.short_name(thing_id)}.{field}"
    return key if key in schema.SETPOINT_BY_KEY else None


def cycle_of(correlation_id: str | None) -> str | None:
    if not correlation_id:
        return None
    return correlation_id.split(":", 1)[0]


# --------------------------------------------------------------------------- policy-derived


def policy_interlocks(policy: Any) -> list[dict]:
    items = []
    for thing_id, twin_policy in policy.allowlist.items():
        for field_name, fp in twin_policy.fields.items():
            for rule in fp.interlocks:
                items.append({
                    "thing_id": thing_id, "field": field_name, "name": rule.name,
                    "source_thing_id": rule.source_thing_id or thing_id, "feature": rule.feature,
                    "operator": rule.operator, "threshold": rule.threshold, "action": rule.action,
                    "cap_value": rule.cap_value, "reason": rule.reason,
                })
    return items


def policy_summary(policy: Any, file_name: str) -> dict:
    writable = sum(1 for tp in policy.allowlist.values() for fp in tp.fields.values() if not fp.read_only)
    return {"file": file_name, "allowlisted_twins": len(policy.allowlist), "writable_fields": writable}


def effective_bounds(active_interlocks: Iterable[dict]) -> dict[str, tuple[float, float]]:
    """Setpoint key -> (effective_min, effective_max) after active cap interlocks."""
    bounds = {s.key: (s.min, s.max) for s in schema.SETPOINTS}
    for item in active_interlocks:
        key = setpoint_key(item.get("thing_id", ""), item.get("field", ""))
        cap = finite(item.get("cap_value"))
        if key is None or cap is None:
            continue
        lo, hi = bounds[key]
        if item.get("action") == "cap_max":
            hi = min(hi, cap)
        elif item.get("action") == "cap_min":
            lo = max(lo, cap)
        bounds[key] = (lo, hi)
    return bounds


# --------------------------------------------------------------------------- meta


def build_meta(*, policy: Any, backend: str, grafana_base: str | None) -> dict:
    nodes_by_twin: dict[str, list[str]] = {}
    for node, twin in schema.GLB_NODES.items():
        nodes_by_twin.setdefault(twin, []).append(node)
    sp_by_twin: dict[str, list[str]] = {}
    for sp in schema.SETPOINTS:
        sp_by_twin.setdefault(sp.twin, []).append(sp.key)
    twins = [{
        "thing_id": t.thing_id, "name": t.name, "ome_category": t.ome_category,
        "lifecycle_stage": t.lifecycle_stage, "global_id": t.global_id,
        "parent": schema.thing_id(t.parent) if t.parent else None,
        "names": dict(t.names), "features": list(t.features),
        "glb_nodes": nodes_by_twin.get(t.name, []), "setpoints": sp_by_twin.get(t.name, []),
    } for t in schema.TWINS]
    setpoints = [{
        "key": s.key, "thing_id": s.thing_id, "field": s.field, "min": s.min, "max": s.max,
        "max_step": s.max_step, "unit": s.unit, "nominal": s.nominal, "pv_feature": schema.SETPOINT_PV[s.key],
    } for s in schema.SETPOINTS]
    scenarios = [{"id": sid, "labels": dict(schema.SCENARIO_LABELS[sid]),
                  "disturbance": sid in schema.DISTURBANCE_SCENARIOS} for sid in schema.SCENARIO_IDS]
    kpis = [{
        "key": key, "thing_id": schema.thing_id(twin), "feature": feat, "unit": unit,
        "axis": list(axis), "delta_eps": eps, "higher_is_better": hib,
    } for key, (twin, feat, unit, axis, eps, hib) in schema.KPIS.items()]
    features = sorted(schema.FEATURE_UNITS)
    return {
        "schema": "km.meta.v1",
        "backend": backend,
        "twins": twins,
        "setpoints": setpoints,
        "scenarios": scenarios,
        "modes": list(schema.MODES),
        "kpis": kpis,
        "feature_units": dict(schema.FEATURE_UNITS),
        "feature_channels": {f: schema.feature_channel(f) for f in features},
        "glb_nodes": {node: schema.thing_id(twin) for node, twin in schema.GLB_NODES.items()},
        "gate_checks": list(schema.GATE_CHECKS),
        "interlocks": policy_interlocks(policy),
        "limits": {"conc_grade_floor_pct_sim": schema.CONC_GRADE_FLOOR_PCT_SIM,
                   "power_cap_fraction": schema.POWER_CAP_FRACTION},
        "mpc": {"cadence_s": schema.MPC_CADENCE_S, "horizon_steps": schema.MPC_HORIZON_STEPS},
        "grafana_base": grafana_base or None,
        "facts": {"plant": clean_json(dict(schema.PLANT_FACTS)), "lab": clean_json(dict(schema.LAB_FACTS))},
    }


# --------------------------------------------------------------------------- decisions / proposals


def decision_from_record(rec: dict) -> dict:
    """Stage 2a `CommandAuditRecord.to_dict()` -> `km.decision.v1`."""
    status = rec.get("status") or ""
    key = setpoint_key(rec.get("thing_id") or "", rec.get("field") or "")
    return {
        "schema": "km.decision.v1",
        "correlation_id": rec.get("correlation_id"),
        "thing_id": rec.get("thing_id"),
        "field": rec.get("field"),
        "key": key,
        "decision": schema.STATUS_DECISION.get(status, schema.DECISION_INFO),
        "status": status,
        "mode": rec.get("mode"),
        "requested_value": rec.get("requested_value"),
        "applied_value": rec.get("applied_value"),
        "proposal_id": rec.get("proposal_id"),
        "checks": schema.derive_gate_checks(status, rec.get("clamp_notes"), rec.get("interlock_notes")),
        "audit": rec,
    }


def proposal_view(prop: dict, *, cycles: dict[str, dict], current: dict[str, float]) -> dict:
    """Stage 2a `Proposal.to_dict()` + `key` + `km` extension (`km.proposal.v1`)."""
    out = dict(prop)
    key = setpoint_key(prop.get("thing_id") or "", prop.get("field") or "")
    cycle_id = cycle_of(prop.get("correlation_id"))
    meta = cycles.get(cycle_id or "", {})
    cur = meta.get("current", {}).get(key) if key else None
    if cur is None and key:
        cur = current.get(key)
    out["key"] = key
    out["km"] = {"cycle_id": cycle_id, "current_value": cur, "predicted": meta.get("predicted")}
    return out


# --------------------------------------------------------------------------- state pieces


def kpis_view(series: dict) -> dict:
    live = series.get("live") or {}
    base = series.get("baseline_monitor") or {}
    out = {}
    for key, (_twin, _feat, unit, _axis, _eps, _hib) in schema.KPIS.items():
        lv, bv = finite(live.get(key)), finite(base.get(key))
        delta = round(lv - bv, 4) if lv is not None and bv is not None else None
        out[key] = {"live": lv, "baseline": bv, "delta": delta, "unit": unit}
    return out


def setpoints_view(values: dict[str, float], twins: dict[str, dict],
                   bounds: dict[str, tuple[float, float]]) -> dict:
    out = {}
    for s in schema.SETPOINTS:
        lo, hi = bounds.get(s.key, (s.min, s.max))
        val = finite(values.get(s.key))
        pv = finite((twins.get(s.thing_id) or {}).get(schema.SETPOINT_PV[s.key]))
        out[s.key] = {
            "value": val if val is not None else s.nominal, "pv": pv, "baseline": s.nominal,
            "min": s.min, "max": s.max, "effective_min": lo, "effective_max": hi,
            "max_step": s.max_step, "unit": s.unit, "derated": hi < s.max,
        }
    return out


def dti_twins_view(features: dict[str, dict]) -> dict[str, dict]:
    """All 20 DTI twins with exactly their `TwinSpec.features` (missing -> None)."""
    out = {}
    for t in DTI_TWINS:
        src = features.get(t.thing_id) or {}
        out[t.thing_id] = {f: clean_json(src.get(f)) for f in t.features}
    return out


ASSAY_RESIDUAL_TWINS = {
    "p80_um": ("cyclone-01", "est_p80_um", "lab_p80_um", "µm"),
    "conc_cu_pct": ("concentrate-lot-active", "est_conc_cu_pct", "lab_conc_cu_pct", "%"),
    "tail_cu_pct": ("tailings-stream", "est_tail_cu_pct", "lab_tail_cu_pct", "%"),
}


def assay_residuals(assay: dict | None) -> dict[str, list[dict]]:
    """Twin id -> model residual records derived from the latest lab assay."""
    if not assay:
        return {}
    out: dict[str, list[dict]] = {}
    values = assay.get("values") or {}
    est = assay.get("estimates_at_sample") or {}
    for _name, (twin, est_f, lab_f, unit) in ASSAY_RESIDUAL_TWINS.items():
        actual, predicted = finite(values.get(lab_f)), finite(est.get(est_f))
        if actual is None or predicted is None:
            continue
        out.setdefault(schema.thing_id(twin), []).append({
            "feature": est_f, "actual": actual, "predicted": predicted,
            "residual": round(actual - predicted, 6), "unit": unit})
    return out


def passport(thing_id: str, state: dict, *, interlocks: list[dict], grafana_base: str | None) -> dict:
    spec = schema.TWIN_BY_ID[thing_id]
    twin_values = (state.get("twins") or {}).get(thing_id) or {}
    features = {}
    for f in spec.features:
        features[f] = {"value": twin_values.get(f), "unit": schema.FEATURE_UNITS.get(f, ""),
                       "channel": schema.feature_channel(f)}
    sps = []
    for key, sp in (state.get("setpoints") or {}).items():
        if schema.SETPOINT_BY_KEY[key].thing_id == thing_id:
            sps.append({"key": key, **{k: sp[k] for k in ("value", "pv", "min", "max", "effective_min",
                                                          "effective_max", "max_step", "unit", "derated")}})
    rels = []
    if spec.parent:
        rels.append({"type": "partOf", "targetId": schema.thing_id(spec.parent)})
    if spec.lifecycle_stage == "DTI":
        rels.append({"type": "instanceOf", "targetId": schema.thing_id("dtp-flowsheet-v1")})
    sync = (state.get("sync") or {}).get(thing_id) or {"syncLagMs": None, "status": "unknown", "residuals": []}
    grafana = None
    if grafana_base:
        grafana = f"{grafana_base.rstrip('/')}/d/openegiz-kazakhmys/shatyrkul?orgId=1&var-thing={thing_id}"
    return {
        "schema": "km.passport.v1",
        "thing_id": thing_id,
        "names": dict(spec.names),
        "iso23247": {"omeCategory": spec.ome_category, "lifecycleStage": spec.lifecycle_stage,
                     "globalId": spec.global_id, "relationships": rels},
        "parent": schema.thing_id(spec.parent) if spec.parent else None,
        "features": features,
        "setpoints": sps,
        "sync": sync,
        "interlocks": [i for i in interlocks if i.get("thing_id") == thing_id or i.get("source_thing_id") == thing_id],
        "glb_nodes": [n for n, tw in schema.GLB_NODES.items() if tw == spec.name],
        "grafana_url": grafana,
    }


def mpc_state(*, mode: str, kill_switch: bool, pending: int, solving: bool = False) -> str:
    if kill_switch:
        return "halted"
    if solving:
        return "solving"
    if mode == schema.MODE_ADVISORY and pending > 0:
        return "holding"
    return "idle"


# --------------------------------------------------------------------------- history


class History:
    """1 Hz ring buffer of `schema.HISTORY_SERIES` (live + baseline_monitor) plus marks."""

    def __init__(self, max_s: int = schema.HISTORY_MAX_S) -> None:
        self._t: deque[float] = deque(maxlen=max_s)
        self._live: dict[str, deque] = {k: deque(maxlen=max_s) for k in schema.HISTORY_SERIES}
        self._base: dict[str, deque] = {k: deque(maxlen=max_s) for k in schema.HISTORY_SERIES}
        self._marks: deque[dict] = deque(maxlen=200)

    def clear(self) -> None:
        self._t.clear()
        for d in (*self._live.values(), *self._base.values()):
            d.clear()
        self._marks.clear()

    def append(self, t_s: float, series: dict) -> None:
        if self._t and t_s <= self._t[-1]:
            return
        live = series.get("live") or {}
        base = series.get("baseline_monitor") or {}
        self._t.append(float(t_s))
        for k in schema.HISTORY_SERIES:
            self._live[k].append(finite(live.get(k)))
            self._base[k].append(finite(base.get(k)))

    def mark(self, t_s: float, kind: str, value: Any) -> None:
        self._marks.append({"t_s": float(t_s), "kind": kind, "value": value})

    def view(self, window_s: int) -> dict:
        n = len(self._t)
        start = 0
        if n:
            lo = self._t[-1] - window_s
            while start < n and self._t[start] <= lo:
                start += 1
        t = list(self._t)[start:]
        first = t[0] if t else None
        return {
            "schema": "km.history.v1",
            "window_s": window_s,
            "t_s": t,
            "live": {k: list(v)[start:] for k, v in self._live.items()},
            "baseline_monitor": {k: list(v)[start:] for k, v in self._base.items()},
            "marks": [m for m in self._marks if first is None or m["t_s"] >= first],
        }


def parse_window(raw: str | None) -> int:
    if raw is None or raw == "":
        return schema.HISTORY_DEFAULT_S
    try:
        val = int(float(raw))
    except ValueError as exc:
        raise ValueError("window_s must be an integer") from exc
    if val < 60 or val > schema.HISTORY_MAX_S:
        raise ValueError(f"window_s must be within 60..{schema.HISTORY_MAX_S}")
    return val


# --------------------------------------------------------------------------- SSE


def sse_event(event: str, data: Any, seq: int | None = None) -> bytes:
    lines = []
    if seq is not None:
        lines.append(f"id: {seq}")
    lines.append(f"event: {event}")
    lines.append(f"data: {dumps(data)}")
    return ("\n".join(lines) + "\n\n").encode("utf-8")
