"""Comprehensive unit tests for the ISO 23247 Safety Gate engine."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from control_gateway.audit_store import InMemoryAuditStore
from control_gateway.models import (
    CommandAuditRecord,
    CommandStatus,
    ControlMode,
    OpcUaReading,
    ProposalStatus,
    PullReadCommand,
    SetpointCommand,
)
from control_gateway.policy import PolicyConfigError, load_policy_file, parse_policy
from control_gateway.safety_gate import ProposalNotFoundError, ProposalStateError, SafetyGate


class FakeOpcUaBackend:
    def __init__(self, initial_values: dict[str, Any] | None = None) -> None:
        self.connected = True
        self.values: dict[str, Any] = dict(initial_values or {})
        self.writes: list[tuple[str, float, str]] = []
        self.fail_write: Exception | None = None
        self.fail_read: Exception | None = None

    async def connect(self) -> None:
        self.connected = True

    async def disconnect(self) -> None:
        self.connected = False

    async def read_node(self, node_id: str) -> OpcUaReading:
        if self.fail_read is not None:
            raise self.fail_read
        return OpcUaReading(
            node_id=node_id,
            value=self.values.get(node_id),
            source_timestamp="2026-12-09T12:00:00Z",
            server_timestamp="2026-12-09T12:00:00Z",
            quality="GOOD",
            status_code="Good",
        )

    async def write_node(self, node_id: str, value: float, data_type: str = "Double") -> None:
        if self.fail_write is not None:
            raise self.fail_write
        self.writes.append((node_id, value, data_type))
        self.values[node_id] = value


class FakeClock:
    def __init__(self, start: datetime | None = None) -> None:
        self.current = start or datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.current

    def advance(self, seconds: float) -> None:
        self.current = self.current + timedelta(seconds=seconds)


def make_policy(default_mode: str = "MONITOR") -> dict[str, Any]:
    return {
        "default_mode": default_mode,
        "watchdog_sec": 20,
        "default_ttl_sec": 30,
        "twin_modes": {},
        "allowlist": {
            "org.openegiz.test:pump-01": {
                "watchdog_sec": 15,
                "fields": {
                    "speed_sp_rpm": {
                        "opcua_node": "ns=2;s=speed_sp_rpm",
                        "min": 500.0,
                        "max": 1000.0,
                        "max_step": 25.0,
                        "ttl_sec": 20,
                        "data_type": "Double",
                        "read_only": False,
                        "interlocks": [
                            {
                                "name": "bearing_overtemp_block",
                                "source_thing_id": "org.openegiz.test:pump-01",
                                "feature": "bearing_temp_c",
                                "operator": "gt",
                                "threshold": 90.0,
                                "action": "block",
                                "reason": "Bearing overtemperature trip",
                            },
                            {
                                "name": "high_vibration_cap",
                                "source_thing_id": "org.openegiz.test:pump-01",
                                "feature": "vibration_mm_s",
                                "operator": "gte",
                                "threshold": 7.5,
                                "action": "cap_max",
                                "cap_value": 760.0,
                                "reason": "High vibration derating cap",
                            },
                            {
                                "name": "fault_flag_block",
                                "source_thing_id": "org.openegiz.test:pump-01",
                                "feature": "fault_active",
                                "operator": "eq",
                                "threshold": True,
                                "action": "block",
                                "reason": "Active equipment fault",
                            },
                        ],
                    },
                    "bearing_temp_c": {
                        "opcua_node": "ns=2;s=bearing_temp_c",
                        "read_only": True,
                    },
                },
            }
        },
    }


def make_gate(default_mode: str = "AUTO") -> tuple[SafetyGate, FakeOpcUaBackend, FakeClock, InMemoryAuditStore, list[CommandAuditRecord]]:
    policy = parse_policy(make_policy(default_mode))
    audit = InMemoryAuditStore()
    opcua = FakeOpcUaBackend({"ns=2;s=speed_sp_rpm": 700.0, "ns=2;s=bearing_temp_c": 52.3})
    clock = FakeClock()
    emitted: list[CommandAuditRecord] = []
    gate = SafetyGate(
        policy=policy,
        audit_store=audit,
        opcua=opcua,
        clock=clock,
        on_outcome=lambda rec, _subj: emitted.append(rec),
    )
    return gate, opcua, clock, audit, emitted


def test_example_policy_file_is_valid() -> None:
    example_path = Path(__file__).resolve().parent.parent / "policy.example.json"
    policy = load_policy_file(example_path)
    assert policy.default_mode == ControlMode.MONITOR
    assert "org.openegiz.opcua:pump-01" in policy.allowlist


def test_invalid_policy_rejected() -> None:
    with pytest.raises(PolicyConfigError):
        parse_policy({"default_mode": "UNKNOWN"})
    with pytest.raises(PolicyConfigError):
        parse_policy(
            {
                "allowlist": {
                    "ns:a": {
                        "fields": {
                            "sp": {"opcua_node": "ns=2;s=sp", "min": 100, "max": 50},
                        }
                    }
                }
            }
        )


@pytest.mark.asyncio
async def test_allowlist_and_readonly_rejection() -> None:
    gate, opcua, _clock, _audit, emitted = make_gate("AUTO")

    # Unknown twin
    rec1 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:unknown", field="speed_sp_rpm", value=710, correlation_id="c1")
    )
    assert rec1.status == CommandStatus.REJECTED_ALLOWLIST.value

    # Unknown field on allowlisted twin
    rec2 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="unknown_field", value=710, correlation_id="c2")
    )
    assert rec2.status == CommandStatus.REJECTED_ALLOWLIST.value

    # Read-only field
    rec3 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="bearing_temp_c", value=60.0, correlation_id="c3")
    )
    assert rec3.status == CommandStatus.REJECTED_ALLOWLIST.value
    assert opcua.writes == []
    assert len(emitted) == 3


@pytest.mark.asyncio
async def test_monitor_mode_shadow_rejection() -> None:
    gate, opcua, _clock, audit, emitted = make_gate("MONITOR")
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 55.0})

    rec = await gate.handle_setpoint_command(
        SetpointCommand(
            thing_id="org.openegiz.test:pump-01",
            field="speed_sp_rpm",
            value=720.0,
            correlation_id="mon-1",
            requested_by="optimizer",
        )
    )
    assert rec.status == CommandStatus.REJECTED_MONITOR.value
    assert rec.requested_value == 720.0
    assert rec.applied_value is None
    assert opcua.writes == []
    assert len(emitted) == 1
    rows, total = audit.query(correlation_id="mon-1")
    assert total == 1
    assert rows[0].status == CommandStatus.REJECTED_MONITOR.value


@pytest.mark.asyncio
async def test_advisory_proposal_approve_reject_revalidation_and_ttl() -> None:
    gate, opcua, clock, _audit, _emitted = make_gate("ADVISORY")
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 55.0, "vibration_mm_s": 3.0})

    # 1. Queue & approve normally
    rec = await gate.handle_setpoint_command(
        SetpointCommand(
            thing_id="org.openegiz.test:pump-01",
            field="speed_sp_rpm",
            value=720.0,
            correlation_id="adv-1",
            requested_by="optimizer",
        )
    )
    assert rec.status == CommandStatus.PENDING_APPROVAL.value
    assert rec.proposal_id is not None
    assert opcua.writes == []

    proposal, outcome = await gate.approve_proposal(rec.proposal_id, actor="operator-1", reason="looks good")
    assert proposal.status == ProposalStatus.APPROVED
    assert outcome.status == CommandStatus.APPLIED.value
    assert outcome.applied_value == 720.0
    assert opcua.writes[-1] == ("ns=2;s=speed_sp_rpm", 720.0, "Double")

    # Double-approve must fail
    with pytest.raises(ProposalStateError):
        await gate.approve_proposal(rec.proposal_id, actor="operator-1")

    # 2. Queue & reject by operator
    rec2 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=730.0, correlation_id="adv-2")
    )
    assert rec2.proposal_id is not None
    p2, out2 = gate.reject_proposal(rec2.proposal_id, actor="operator-1", reason="hold steady")
    assert p2.status == ProposalStatus.REJECTED
    assert out2.status == CommandStatus.REJECTED_OPERATOR.value
    assert len(opcua.writes) == 1

    # 3. Queue & TTL expire before approval
    rec3 = await gate.handle_setpoint_command(
        SetpointCommand(
            thing_id="org.openegiz.test:pump-01",
            field="speed_sp_rpm",
            value=735.0,
            ttl_sec=10,
            correlation_id="adv-3",
        )
    )
    assert rec3.proposal_id is not None
    clock.advance(11)
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 55.0})
    p3, out3 = await gate.approve_proposal(rec3.proposal_id, actor="operator-1")
    assert p3.status == ProposalStatus.EXPIRED
    assert out3.status == CommandStatus.REJECTED_TTL.value
    assert len(opcua.writes) == 1

    # 4. Re-validation on approve: interlock activates after queueing
    rec4 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=740.0, correlation_id="adv-4")
    )
    assert rec4.proposal_id is not None
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 95.0})
    p4, out4 = await gate.approve_proposal(rec4.proposal_id, actor="operator-1")
    assert p4.status == ProposalStatus.REJECTED
    assert out4.status == CommandStatus.REJECTED_INTERLOCK.value
    assert len(opcua.writes) == 1

    # 5. Re-validation on approve: kill-switch engaged after queueing
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 55.0})
    rec5 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=740.0, correlation_id="adv-5")
    )
    assert rec5.proposal_id is not None
    gate.set_kill_switch(True, actor="safety-officer", reason="emergency stop")
    p5, out5 = await gate.approve_proposal(rec5.proposal_id, actor="operator-1")
    assert p5.status == ProposalStatus.REJECTED
    assert out5.status == CommandStatus.REJECTED_KILL_SWITCH.value
    assert len(opcua.writes) == 1

    with pytest.raises(ProposalNotFoundError):
        await gate.approve_proposal("missing-id", actor="operator-1")


@pytest.mark.asyncio
async def test_auto_apply_clamp_and_rate_limit() -> None:
    gate, opcua, _clock, _audit, _emitted = make_gate("AUTO")
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 55.0, "vibration_mm_s": 3.0})

    # Normal apply within max_step (700 -> 720, delta 20 <= 25)
    rec1 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=720.0, correlation_id="auto-1")
    )
    assert rec1.status == CommandStatus.APPLIED.value
    assert rec1.applied_value == 720.0

    # Rate-limited upward (720 -> 900 clamped to 720 + 25 = 745)
    rec2 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=900.0, correlation_id="auto-2")
    )
    assert rec2.status == CommandStatus.CLAMPED_AND_APPLIED.value
    assert rec2.applied_value == 745.0
    assert rec2.clamp_notes and "rate_limited" in rec2.clamp_notes

    # Min/max clamp + rate-limit downward (745 -> 100 clamped to min 500, then rate limited to 745 - 25 = 720)
    rec3 = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=100.0, correlation_id="auto-3")
    )
    assert rec3.status == CommandStatus.CLAMPED_AND_APPLIED.value
    assert rec3.applied_value == 720.0
    assert rec3.clamp_notes and "clamped_min" in rec3.clamp_notes and "rate_limited" in rec3.clamp_notes
    assert len(opcua.writes) == 3


@pytest.mark.asyncio
async def test_interlock_cap_and_block() -> None:
    gate, opcua, _clock, _audit, _emitted = make_gate("AUTO")
    # Set current applied ref to 755 and vibration >= 7.5 -> cap_max 760
    gate.record_observation(
        "org.openegiz.test:pump-01",
        {"bearing_temp_c": 55.0, "vibration_mm_s": 8.1, "speed_sp_rpm": 755.0, "fault_active": False},
    )

    rec_cap = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=780.0, correlation_id="il-cap")
    )
    assert rec_cap.status == CommandStatus.CLAMPED_AND_APPLIED.value
    assert rec_cap.applied_value == 760.0
    assert rec_cap.interlock_notes and "high_vibration_cap" in rec_cap.interlock_notes

    # Boolean fault flag blocks write completely
    gate.record_observation("org.openegiz.test:pump-01", {"fault_active": True})
    rec_fault = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=750.0, correlation_id="il-fault")
    )
    assert rec_fault.status == CommandStatus.REJECTED_INTERLOCK.value
    assert rec_fault.applied_value is None
    assert rec_fault.interlock_notes and "fault_flag_block" in rec_fault.interlock_notes
    assert len(opcua.writes) == 1


@pytest.mark.asyncio
async def test_watchdog_stale_telemetry_and_command_ttl_blocks() -> None:
    gate, opcua, clock, _audit, _emitted = make_gate("AUTO")

    # Never seen telemetry -> watchdog blocks
    rec_none = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=710.0, correlation_id="wd-1")
    )
    assert rec_none.status == CommandStatus.REJECTED_WATCHDOG.value

    # Fresh telemetry -> succeeds, then advances past 15s twin watchdog -> blocked
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 50.0})
    clock.advance(16)
    rec_stale = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=710.0, correlation_id="wd-2")
    )
    assert rec_stale.status == CommandStatus.REJECTED_WATCHDOG.value

    # Expired inbound command TTL -> rejected_ttl even when telemetry is fresh
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 50.0})
    rec_ttl = await gate.handle_setpoint_command(
        SetpointCommand(
            thing_id="org.openegiz.test:pump-01",
            field="speed_sp_rpm",
            value=710.0,
            ttl_sec=5,
            issued_at=clock() - timedelta(seconds=10),
            correlation_id="ttl-1",
        )
    )
    assert rec_ttl.status == CommandStatus.REJECTED_TTL.value
    assert opcua.writes == []


@pytest.mark.asyncio
async def test_kill_switch_block_and_release() -> None:
    gate, opcua, _clock, _audit, _emitted = make_gate("AUTO")
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 50.0})

    gate.set_kill_switch(True, actor="ops-lead", reason="line maintenance")
    rec_blocked = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=715.0, correlation_id="ks-1")
    )
    assert rec_blocked.status == CommandStatus.REJECTED_KILL_SWITCH.value
    assert opcua.writes == []

    gate.set_kill_switch(False, actor="ops-lead", reason="maintenance complete")
    rec_ok = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=715.0, correlation_id="ks-2")
    )
    assert rec_ok.status == CommandStatus.APPLIED.value
    assert rec_ok.applied_value == 715.0
    assert len(opcua.writes) == 1


@pytest.mark.asyncio
async def test_opcua_write_failure_logged() -> None:
    gate, opcua, _clock, audit, _emitted = make_gate("AUTO")
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 50.0})
    opcua.fail_write = ConnectionError("OPC UA session dropped")

    rec = await gate.handle_setpoint_command(
        SetpointCommand(thing_id="org.openegiz.test:pump-01", field="speed_sp_rpm", value=710.0, correlation_id="err-1")
    )
    assert rec.status == CommandStatus.FAILED_WRITE.value
    assert rec.applied_value is None
    assert rec.error_message == "OPC UA session dropped"
    assert rec.latency_ms is not None
    rows, total = audit.query(correlation_id="err-1")
    assert total == 1
    assert rows[0].error_message == "OPC UA session dropped"


@pytest.mark.asyncio
async def test_pull_read_dispatch_and_error_handling() -> None:
    gate, opcua, _clock, _audit, _emitted = make_gate("MONITOR")
    pull_events: list[tuple[Any, Any]] = []
    gate._on_pull_response = lambda cmd, outs, ts: pull_events.append((cmd, outs))

    outcomes = await gate.handle_pull_read(
        PullReadCommand(
            thing_id="org.openegiz.test:pump-01",
            fields=["bearing_temp_c", "speed_sp_rpm", "not_allowed"],
            correlation_id="pull-1",
            requested_by="diag-worker",
        )
    )
    assert len(outcomes) == 3
    assert outcomes[0].status == CommandStatus.PULL_OK.value
    assert outcomes[0].value == 52.3
    assert outcomes[0].quality == "GOOD"
    assert outcomes[1].status == CommandStatus.PULL_OK.value
    assert outcomes[1].value == 700.0
    assert outcomes[2].status == CommandStatus.REJECTED_ALLOWLIST.value
    assert len(pull_events) == 1

    # OPC UA read failure
    opcua.fail_read = TimeoutError("read timed out")
    fail_outcomes = await gate.handle_pull_read(
        PullReadCommand(
            thing_id="org.openegiz.test:pump-01",
            fields=["bearing_temp_c"],
            correlation_id="pull-2",
        )
    )
    assert fail_outcomes[0].status == CommandStatus.PULL_FAILED.value
    assert "read timed out" in (fail_outcomes[0].error or "")
