"""Isolated asyncua OPC UA <-> Stage 2a Safety Gate round-trip on an ephemeral localhost port.

The Stage 2a gateway's real `AsyncuaOpcUaClient` writes through the real `SafetyGate` into
`sim/opcua_sim.py`'s asyncua server. The test checks the OPC UA ack, the engine actuation
and the audit record, including an interlock-clamped write and a PULL read.
"""

from __future__ import annotations

import asyncio
import socket

import pytest

pytest.importorskip("asyncua")

from control_gateway.audit_store import InMemoryAuditStore  # noqa: E402
from control_gateway.models import ControlMode, PullReadCommand, SetpointCommand  # noqa: E402
from control_gateway.opcua_client import AsyncuaOpcUaClient  # noqa: E402
from control_gateway.policy import load_policy_file  # noqa: E402
from control_gateway.safety_gate import SafetyGate  # noqa: E402
from kazakhmys.common import schema  # noqa: E402
from kazakhmys.sim.engine import PlantEngine  # noqa: E402
from kazakhmys.sim.opcua_sim import ACK_NODE, SIM_TIME_NODE, SimOpcUaServer  # noqa: E402

PUMP = schema.thing_id("pump-01")
PUMP_SP = schema.opcua_node_id("pump-01", "speed_sp_rpm")


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _observe(gate: SafetyGate, engine: PlantEngine) -> None:
    for tid, feats in engine.twin_features().items():
        gate.record_observation(tid, feats)


async def _roundtrip(policy_path) -> dict:
    engine = PlantEngine()
    endpoint = f"opc.tcp://127.0.0.1:{_free_port()}/openegiz/shatyrkul/"
    server = SimOpcUaServer(engine, endpoint)
    await server.start()
    client = AsyncuaOpcUaClient(endpoint, timeout=5.0)
    out: dict = {}
    try:
        await client.connect()
        ns_array = await client._client.get_namespace_array()
        out["ns_index"] = ns_array.index(schema.OPCUA_NAMESPACE_URI)
        audit = InMemoryAuditStore()
        gate = SafetyGate(load_policy_file(policy_path), audit, client)
        gate.set_mode(ControlMode.AUTO, actor="test")
        _observe(gate, engine)

        # 1. Plain applied write: 860 -> 835 rpm (one max_step).
        rec = await gate.handle_setpoint_command(SetpointCommand(
            PUMP, "speed_sp_rpm", 835.0, "rt-1", requested_by=schema.GATE_ACTOR_MPC, source="test"))
        out["rec1"] = rec
        out["node_after_1"] = (await client.read_node(PUMP_SP)).value
        out["engine_after_1"] = engine.setpoints()["pump-01.speed_sp_rpm"]
        out["ack_after_1"] = (await client.read_node(ACK_NODE)).value

        # 2. Plant runs; published telemetry moves while setpoint nodes stay untouched by the sim.
        for _ in range(30):
            engine.step()
            await server.publish()
        out["pv_node"] = (await client.read_node(schema.opcua_node_id("pump-01", "pump_speed_rpm"))).value
        out["t_node"] = (await client.read_node(SIM_TIME_NODE)).value
        out["node_after_publish"] = (await client.read_node(PUMP_SP)).value

        # 3. Bearing wear -> interlock: request 900 is clamped by the severe derate to 740.
        engine.set_scenario(schema.SCENARIO_PUMP_WEAR)
        for _ in range(100):
            engine.step()
        await server.publish()
        _observe(gate, engine)
        rec2 = await gate.handle_setpoint_command(SetpointCommand(
            PUMP, "speed_sp_rpm", 900.0, "rt-2", requested_by="portal-operator", source="test"))
        out["rec2"] = rec2
        out["node_after_2"] = (await client.read_node(PUMP_SP)).value
        out["engine_after_2"] = engine.setpoints()["pump-01.speed_sp_rpm"]
        out["ack_after_2"] = (await client.read_node(ACK_NODE)).value

        # 4. On-demand PULL of a read-only field over OPC UA.
        out["pull"] = await gate.handle_pull_read(PullReadCommand(PUMP, ["pump_vib_mm_s"], "pull-1", requested_by="test"))
        out["vib"] = engine.twin_features()[PUMP]["pump_vib_mm_s"]

        # 5. Kill-switch: nothing reaches OPC UA.
        gate.set_kill_switch(True, actor="test")
        rec3 = await gate.handle_setpoint_command(SetpointCommand(PUMP, "speed_sp_rpm", 720.0, "rt-3", source="test"))
        out["rec3"] = rec3
        out["node_after_3"] = (await client.read_node(PUMP_SP)).value
        out["ack_after_3"] = (await client.read_node(ACK_NODE)).value
        out["audit"], out["audit_total"] = audit.query(thing_id=PUMP, limit=50)
    finally:
        await client.disconnect()
        await server.stop()
    return out


def test_opcua_safety_gate_roundtrip(policy_path) -> None:
    out = asyncio.run(asyncio.wait_for(_roundtrip(policy_path), timeout=60))
    assert out["ns_index"] == schema.OPCUA_NAMESPACE_INDEX

    rec1 = out["rec1"]
    assert rec1.status == "applied" and rec1.applied_value == 835.0 and rec1.latency_ms is not None
    assert out["node_after_1"] == 835.0 and out["engine_after_1"] == 835.0
    assert out["ack_after_1"] == 1.0  # the sim acknowledged the gateway write

    assert out["node_after_publish"] == 835.0  # the 1 Hz publisher never overwrites setpoint nodes
    assert out["pv_node"] == pytest.approx(835.0, abs=5.0) and out["t_node"] == 30.0  # PV carries sensor noise

    rec2 = out["rec2"]
    assert rec2.status == "clamped_and_applied" and rec2.applied_value == 740.0
    assert "pump_bearing_vibration_severe_derate" in rec2.interlock_notes
    assert out["node_after_2"] == 740.0 and out["engine_after_2"] == 740.0 and out["ack_after_2"] == 2.0

    (pull,) = out["pull"]
    assert pull.status == "pull_ok" and pull.quality == "GOOD"
    assert pull.value == pytest.approx(out["vib"], abs=1e-9)

    assert out["rec3"].status == "rejected_kill_switch"
    assert out["node_after_3"] == 740.0 and out["ack_after_3"] == 2.0

    statuses = [r.status for r in out["audit"]]
    assert statuses[:4] == ["rejected_kill_switch", "pull_ok", "clamped_and_applied", "applied"]
    assert all(r.id is not None for r in out["audit"])
