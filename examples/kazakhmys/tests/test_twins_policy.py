"""`twin/twins.json` ISO 23247 conformance and `policy.shatyrkul.json` through the Stage 2a loader."""

from __future__ import annotations

import asyncio
import json
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest
from control_gateway.audit_store import InMemoryAuditStore
from control_gateway.models import ControlMode, OpcUaReading, SetpointCommand
from control_gateway.policy import load_policy_file
from control_gateway.safety_gate import SafetyGate
from kazakhmys.common import schema
from kazakhmys.twin import setup_twins as st

REPO_ROOT = Path(__file__).resolve().parents[3]
ISO_TS = REPO_ROOT / "services" / "extended-api" / "src" / "auxiliary" / "attributes" / "iso23247.ts"


@pytest.fixture(scope="module")
def twins() -> dict:
    return json.loads(st.TWINS_FILE.read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- twins.json


def test_twins_json_holds_the_21_canonical_twins_in_parent_first_order(twins) -> None:
    assert list(twins) == list(schema.TWIN_IDS) and len(twins) == 21
    seen: set[str] = set()
    for tid, definition in twins.items():
        parent = definition["attributes"].get("_parents")
        assert parent is None or parent in seen, tid
        seen.add(tid)


def test_every_twin_has_a_valid_iso23247_profile(twins) -> None:
    for tid, definition in twins.items():
        spec = schema.TWIN_BY_ID[tid]
        prof = definition["attributes"]["iso23247"]
        assert st.validate_iso23247_profile(prof) == [], tid
        assert prof["omeCategory"] == spec.ome_category
        assert prof["lifecycleStage"] == spec.lifecycle_stage
        assert prof["globalId"] == f"urn:openegiz:shatyrkul:{spec.name}"
        rels = {(r["type"], r["targetId"]) for r in prof["relationships"]}
        if spec.parent:
            assert ("partOf", schema.thing_id(spec.parent)) in rels
            assert definition["attributes"]["_parents"] == schema.thing_id(spec.parent)
        if spec.lifecycle_stage == "DTI":
            assert ("instanceOf", schema.thing_id("dtp-flowsheet-v1")) in rels
        for _type, target in rels:
            assert target in schema.TWIN_IDS


def test_twin_features_match_the_schema_with_units(twins) -> None:
    for tid, definition in twins.items():
        spec = schema.TWIN_BY_ID[tid]
        assert list(definition["features"]) == list(spec.features), tid
        for feat, body in definition["features"].items():
            props = body["properties"]
            assert "value" in props
            assert props["channel"] == schema.feature_channel(feat)
            if schema.FEATURE_UNITS[feat]:
                assert props["unit"] == schema.FEATURE_UNITS[feat]
        assert set(definition["attributes"]["names"]) == {"ru", "kk", "en"}
        assert definition["attributes"]["simulated"] is True


def test_twins_json_is_generated_from_the_schema() -> None:
    assert st.main(["--check"]) == 0


def test_local_validator_mirrors_extended_api_iso23247_ts() -> None:
    src = ISO_TS.read_text(encoding="utf-8")
    cats = re.search(r"ISO_23247_OME_CATEGORIES[^=]*=\s*\[(.*?)\]", src, re.S).group(1)
    stages = re.search(r"ISO_23247_LIFECYCLE_STAGES[^=]*=\s*\[(.*?)\]", src, re.S).group(1)
    assert tuple(re.findall(r"'([a-z_A-Z]+)'", cats)) == schema.OME_CATEGORIES
    assert tuple(re.findall(r"'([A-Z]+)'", stages)) == schema.LIFECYCLE_STAGES
    for name in ("UUID_RE", "URN_RE", "HIERARCHICAL_URI_RE", "OPAQUE_URI_RE"):
        ts_pattern = re.search(rf"const {name} = /(.+?)/i;", src).group(1).replace("\\/", "/")  # JS literal escape
        assert getattr(st, "_" + {"HIERARCHICAL_URI_RE": "HIER_RE", "OPAQUE_URI_RE": "OPAQUE_RE"}.get(name, name)).pattern == ts_pattern, name
    # behaviour on representative ids
    for good in ("urn:openegiz:shatyrkul:pump-01", "https://openegiz.kz/twins/1", "123e4567-e89b-12d3-a456-426614174000"):
        assert st.is_valid_global_id(good)
    for bad in ("", " urn:x:y", "urn:x", "not an id", "urn:a b:c", None, 5):
        assert not st.is_valid_global_id(bad)
    issues = st.validate_iso23247_profile({"omeCategory": "robot", "lifecycleStage": "DTX", "globalId": "x",
                                           "relationships": [{"type": "", "targetId": 1, "metadata": []}]})
    fields = {i["field"] for i in issues}
    assert {"attributes.iso23247.omeCategory", "attributes.iso23247.lifecycleStage", "attributes.iso23247.globalId",
            "attributes.iso23247.relationships[0].type", "attributes.iso23247.relationships[0].targetId",
            "attributes.iso23247.relationships[0].metadata"} <= fields


# --------------------------------------------------------------------------- policy


def test_policy_loads_through_stage2a_and_mirrors_the_schema(policy_path) -> None:
    pol = load_policy_file(policy_path)
    assert pol.default_mode == ControlMode.MONITOR
    assert pol.watchdog_sec == schema.GATE_WATCHDOG_S
    assert pol.default_ttl_sec == schema.GATE_COMMAND_TTL_S
    assert set(pol.allowlist) == {s.thing_id for s in schema.SETPOINTS}
    for spec in schema.SETPOINTS:
        fp = pol.get_field(spec.thing_id, spec.field)
        assert fp is not None and not fp.read_only
        assert (fp.min_value, fp.max_value, fp.max_step) == (spec.min, spec.max, spec.max_step)
        assert fp.opcua_node == spec.opcua_node
        pv = pol.get_field(spec.thing_id, schema.SETPOINT_PV[spec.key])
        assert pv is not None and pv.read_only
    rules = {r.name: r for r in pol.get_field(schema.thing_id("pump-01"), "speed_sp_rpm").interlocks}
    for name, feat, op, thr, cap in schema.PUMP_DERATE_RULES:
        assert (rules[name].feature, rules[name].operator, rules[name].threshold, rules[name].cap_value) == (feat, op, thr, cap)
        assert rules[name].action == "cap_max"
    feed_rules = pol.get_field(schema.thing_id("conveyor-01"), "feed_rate_sp_tph").interlocks
    name, feat, op, thr, cap = schema.MILL_OVERLOAD_RULE
    assert [(r.name, r.source_thing_id, r.feature, r.threshold, r.cap_value) for r in feed_rules] == [
        (name, schema.thing_id("mill-01"), feat, thr, cap)]


class _NullOpcUa:
    def __init__(self) -> None:
        self.writes: list[tuple[str, float]] = []

    @property
    def connected(self) -> bool:
        return True

    async def connect(self) -> None: ...

    async def disconnect(self) -> None: ...

    async def read_node(self, node_id: str) -> OpcUaReading:
        return OpcUaReading(node_id, None, None, None, "GOOD", "Good")

    async def write_node(self, node_id: str, value: float, data_type: str = "Double") -> None:
        self.writes.append((node_id, value))


def test_policy_derates_the_pump_in_the_stage2a_gate(policy_path) -> None:
    now = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
    opc = _NullOpcUa()
    gate = SafetyGate(load_policy_file(policy_path), InMemoryAuditStore(), opc, clock=lambda: now)
    gate.set_mode(ControlMode.AUTO, actor="test")
    pump = schema.thing_id("pump-01")
    gate.record_observation(pump, {"speed_sp_rpm": 860.0, "pump_vib_mm_s": 7.4, "bearing_temp_c": 66.0}, now)
    rec = asyncio.run(gate.handle_setpoint_command(SetpointCommand(pump, "speed_sp_rpm", 900.0, "t-1", source="test")))
    assert rec.status == "clamped_and_applied" and rec.applied_value == 740.0
    assert "pump_bearing_vibration_severe_derate" in rec.interlock_notes
    assert opc.writes == [(schema.opcua_node_id("pump-01", "speed_sp_rpm"), 740.0)]
    checks = schema.derive_gate_checks(rec.status, rec.clamp_notes, rec.interlock_notes)
    assert [c["result"] for c in checks] == ["pass", "pass", "pass", "pass", "adjusted"]
