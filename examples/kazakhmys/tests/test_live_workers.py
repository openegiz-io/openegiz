"""Live-mode wiring: MQTT telemetry envelopes, Ditto live setpoint messages into the Stage 2a
parser, control HTTP, and the Digital Thread written by the MPC and diagnostics workers."""

from __future__ import annotations

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from control_gateway.models import SetpointCommand
from control_gateway.mqtt_protocol import parse_live_message, parse_twin_event
from kazakhmys.common import schema
from kazakhmys.sim import live_common as lc
from kazakhmys.sim.diagnostics_worker import DiagnosticsWorker
from kazakhmys.sim.engine import PlantEngine
from kazakhmys.sim.mpc_worker import MpcWorker, ditto_live_message, setpoint_body
from kazakhmys.sim.opcua_sim import build_envelopes

PUMP = schema.thing_id("pump-01")


# --------------------------------------------------------------------------- MQTT telemetry


def test_telemetry_envelopes_split_by_logical_channel() -> None:
    eng = PlantEngine()
    eng.step()
    feats = eng.twin_features()
    seen: dict[str, set[str]] = {}
    for channel in schema.CHANNELS:
        for topic, payload in build_envelopes(feats, channel, "2026-12-10T09:00:00.000Z"):
            env = json.loads(payload)
            ns, name = env["topic"].split("/")[:2]
            assert topic == f"telemetry/{channel}/{ns}/{name}"
            assert env["topic"].endswith("/things/twin/commands/merge") and env["path"] == "/features"
            assert env["headers"]["content-type"] == "application/merge-patch+json"
            for feat, body in env["value"].items():
                assert schema.feature_channel(feat) == channel
                assert body["properties"]["timestamp"] == "2026-12-10T09:00:00.000Z"
                seen.setdefault(channel, set()).add(feat)
            # the Stage 2a gateway can read the same payload as a twin event (watchdog + interlocks)
            obs = parse_twin_event(f"openegiz/twin/events/{ns}/{name}", json.dumps(
                {"topic": f"{ns}/{name}/things/twin/events/merged", "path": "/features", "value": env["value"]}))
            assert obs is not None and obs.thing_id == f"{ns}:{name}"
    assert "pump_vib_mm_s" in seen["sensor"] and "est_p80_um" in seen["process"]
    assert {"lab_conc_cu_pct", "lot_id"} <= seen["measurement"]


# --------------------------------------------------------------------------- MPC -> Ditto live message -> gateway


def test_mpc_live_message_is_parsed_by_the_stage2a_gateway() -> None:
    spec = schema.SETPOINT_BY_KEY["pump-01.speed_sp_rpm"]
    body = setpoint_body(spec, 835.0, "mpc-ab12-000007:pump-01.speed_sp_rpm", "MPC mpc-ab12-000007")
    topic, env = ditto_live_message(spec.thing_id, body)
    assert topic == "openegiz/live/messages/org.openegiz.shatyrkul/pump-01"
    cmd = parse_live_message(topic, json.dumps(env))
    assert isinstance(cmd, SetpointCommand)
    assert (cmd.thing_id, cmd.field, cmd.value) == (PUMP, "speed_sp_rpm", 835.0)
    assert cmd.correlation_id == body["correlation_id"]
    assert cmd.requested_by == schema.GATE_ACTOR_MPC and cmd.ttl_sec == schema.GATE_COMMAND_TTL_S
    assert cmd.issued_at is not None and cmd.reply_subject == "setpoint"


def test_decision_from_record_matches_contract() -> None:
    rec = {"correlation_id": "mpc-000001:pump-01.speed_sp_rpm", "thing_id": PUMP, "field": "speed_sp_rpm",
           "status": "clamped_and_applied", "mode": "AUTO", "requested_value": 900.0, "applied_value": 740.0,
           "clamp_notes": "clamped_max:900.0->740.0", "interlock_notes": "cap_max:x<= 740.0", "proposal_id": None}
    d = lc.decision_from_record(rec)
    assert d["schema"] == "km.decision.v1" and d["key"] == "pump-01.speed_sp_rpm" and d["decision"] == "applied"
    assert [c["id"] for c in d["checks"]] == list(schema.GATE_CHECKS)
    assert d["checks"][-1]["result"] == "adjusted"
    assert lc.decision_from_record({"thing_id": "*", "field": "_mode_change", "status": "mode_changed"})["key"] is None


# --------------------------------------------------------------------------- control HTTP


def test_control_http_snapshot_and_scenario() -> None:
    aiohttp_test = pytest.importorskip("aiohttp.test_utils")
    from kazakhmys.sim.opcua_sim import SimRuntime, create_control_app

    async def go() -> None:
        rt = SimRuntime(endpoint="opc.tcp://127.0.0.1:1/unused/")
        rt.engine.step()
        async with aiohttp_test.TestClient(aiohttp_test.TestServer(create_control_app(rt))) as client:
            snap = await (await client.get("/snapshot")).json()
            assert snap["simulated"] is True and snap["scenario"]["id"] == schema.SCENARIO_NORMAL
            assert set(snap["twins"]) == {t.thing_id for t in schema.TWINS if t.lifecycle_stage == "DTI"}
            assert set(snap["series"]) == {"live", "baseline_monitor"}
            assert {"limits", "diagnostics", "assays", "setpoints", "t_s", "lot_id"} <= set(snap)
            r = await client.post("/scenario", json={"scenario_id": schema.SCENARIO_HARD_ORE})
            assert r.status == 200 and (await r.json())["scenario"]["id"] == schema.SCENARIO_HARD_ORE
            assert (await client.post("/scenario", json={"scenario_id": "nope"})).status == 400
            health = await (await client.get("/health")).json()
            assert health["simulated"] is True and health["plant_dcs_connected"] is False

    asyncio.run(go())


# --------------------------------------------------------------------------- Digital Thread via the portal ThreadWriter


class _FakeMqtt:
    def __init__(self) -> None:
        self.published: list[tuple[str, dict]] = []

    def publish(self, topic: str, payload: str, qos: int = 0) -> None:
        self.published.append((topic, json.loads(payload)))

    def subscribe(self, topic, cb) -> None:  # pragma: no cover - not used in-process
        pass


def _writer():
    ledger_mod = pytest.importorskip("kazakhmys.portal.ledger")
    ledger = ledger_mod.DigitalThreadLedger()
    return ledger, lc.LockedThreadWriter(ledger_mod.ThreadWriter(ledger))


def test_workers_write_the_contract_thread_for_pump_wear() -> None:
    ledger, writer = _writer()
    eng = PlantEngine()

    async def snap() -> dict:
        return eng.snapshot()

    async def go() -> list[dict]:
        diag = DiagnosticsWorker(snapshot=snap, thread=writer)
        mpc = MpcWorker(snapshot=snap, thread=writer, mqtt=_FakeMqtt())

        async def gateway_state():  # what the Stage 2a gateway reports once vibration >= 4.5 mm/s
            return {"default_mode": "AUTO", "active_interlocks": [
                {"thing_id": PUMP, "field": "speed_sp_rpm", "name": "pump_bearing_vibration_derate",
                 "action": "cap_max", "cap_value": 820.0}]}

        async def no_pending():
            return 0

        mpc.gateway_state = gateway_state
        mpc.pending_count = no_pending
        await diag.tick()  # normal thread: design link only
        eng.set_scenario(schema.SCENARIO_PUMP_WEAR)
        res = None
        for i in range(240):
            eng.step()
            eng.drain_assays()  # SimRuntime drains every tick; snapshot() keeps the recent ones
            await diag.tick()
            if i == 30:
                res = await mpc.cycle()
                assert res and res["moves"], "pump wear must trigger a move"
                for topic, env in mpc.mqtt.published:
                    cmd = parse_live_message(topic, json.dumps(env))
                    # the gateway applies the move and publishes the outcome (simulated here)
                    await mpc.on_outcome({"event_type": "control_outcome", "correlation_id": cmd.correlation_id,
                                          "thing_id": cmd.thing_id, "field": cmd.field, "mode": "AUTO",
                                          "status": "applied", "requested_value": cmd.value,
                                          "applied_value": cmd.value, "actor": schema.GATE_ACTOR_MPC})
                    eng.apply_setpoint(f"{schema.short_name(cmd.thing_id)}.{cmd.field}", cmd.value)
        return ledger.thread_links(writer.thread_id)

    links = asyncio.run(go())
    rels = [link["relationType"] for link in links]
    for rel in ("instantiated_from_design", "disturbance_observed", "mpc_proposed", "gate_evaluated", "actuated",
                "verified_by_assay", "produced_lot", "maintenance_requested"):
        assert rel in rels, (rel, rels)
    assert rels.count("maintenance_requested") == 1
    wo = next(link for link in links if link["relationType"] == "maintenance_requested")
    assert wo["targetTwinId"] == PUMP and wo["targetStoreRef"].startswith("wo:WO-")
    assert all(link["threadId"] == f"km:{schema.SCENARIO_PUMP_WEAR}:0" for link in links)


def test_extended_api_ledger_posts_the_extended_api_link_shape() -> None:
    received: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.append({"path": self.path, "body": body})
            out = json.dumps({**body, "id": "11111111-2222-3333-4444-555555555555", "createdAt": "2026-12-10T09:00:00Z"})
            self.send_response(201)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(out.encode())

        def log_message(self, *_a) -> None:
            pass

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        ledger = lc.ExtendedApiLedger(f"http://127.0.0.1:{srv.server_port}")
        link = ledger.create_link(thread_id="km:pump_bearing_wear:0", source_twin_id=PUMP, target_twin_id=PUMP,
                                  source_stage="operations", target_stage="maintenance",
                                  relation_type="maintenance_requested", source_store_ref="event:pump_bearing_wear:0",
                                  target_store_ref="wo:WO-0001", metadata={"t_s": 12.0}, actor="diagnostics-worker")
    finally:
        srv.shutdown()
    assert link["id"] == "11111111-2222-3333-4444-555555555555" and ledger.posted == 1
    (req,) = received
    assert req["path"] == "/api/digital-thread/links"
    assert req["body"] == {"threadId": "km:pump_bearing_wear:0", "sourceTwinId": PUMP, "targetTwinId": PUMP,
                           "sourceStage": "operations", "targetStage": "maintenance",
                           "relationType": "maintenance_requested", "actor": "diagnostics-worker",
                           "sourceStoreRef": "event:pump_bearing_wear:0", "targetStoreRef": "wo:WO-0001",
                           "metadata": {"t_s": 12.0}}
    # unreachable extended-api never raises into the worker
    down = lc.ExtendedApiLedger("http://127.0.0.1:9", timeout=0.5)
    assert down.create_link(thread_id="x", source_twin_id=PUMP, target_twin_id=PUMP, source_stage="design",
                            target_stage="operations", relation_type="r")["id"] is None
    assert down.failed == 1
