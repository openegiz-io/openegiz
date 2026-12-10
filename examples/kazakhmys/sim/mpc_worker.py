"""Live-mode MPC worker: solve `sim/mpc.py` on live telemetry, actuate only through the Safety Gate.

Every `schema.MPC_CADENCE_S` seconds the worker:

1. reads the plant snapshot (in-process engine or `GET {KM_SIM_URL}/snapshot`) and the
   gateway state `GET {KM_CONTROL_GATEWAY_URL}/api/state` (mode, kill-switch, active interlocks);
2. skips the cycle in ADVISORY while a proposal is pending (contract §2.3);
3. solves the MPC with the interlock-tightened bounds;
4. sends each move as a Ditto Protocol live message `setpoint`. The default transport is
   MQTT on `openegiz/live/messages/{ns}/{name}`, the topic the Stage 2a gateway subscribes
   to. `KM_MPC_TRANSPORT=ditto` instead POSTs to Ditto
   `/api/2/things/{id}/inbox/messages/setpoint?timeout=0`. The worker never writes OPC UA;
   the gateway applies or rejects each command and records it in `command_log`.

Gate outcomes (`openegiz/control/outcomes/{ns}/+`) drive the Digital Thread links
`mpc_proposed`, `gate_evaluated` and `actuated` through the shared `ThreadWriter`,
including operator approvals and rejections of earlier proposals.

Run standalone: `python -m kazakhmys.sim.mpc_worker` (needs `KM_SIM_URL`, `MQTT_HOST`).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from kazakhmys.common import schema

from . import live_common as lc
from .mpc import MpcController, effective_bounds_from_interlocks, measurement_from_features

log = logging.getLogger("kazakhmys.sim.mpc_worker")

OUTCOME_TOPIC = f"openegiz/control/outcomes/{schema.NAMESPACE}/+"


def setpoint_body(spec: Any, value: float, correlation_id: str, reason: str,
                  requested_by: str = schema.GATE_ACTOR_MPC) -> dict:
    """Body shared with the portal operator path (contract §2.4)."""
    return {
        "field": spec.field,
        "value": float(value),
        "correlation_id": correlation_id,
        "ttl_sec": int(schema.GATE_COMMAND_TTL_S),
        "requested_by": requested_by,
        "reason": reason,
        "issued_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
    }


def ditto_live_message(thing_id: str, body: dict) -> tuple[str, dict]:
    """(MQTT topic, Ditto Protocol envelope) for a `setpoint` live message to a twin inbox."""
    ns, name = thing_id.split(":", 1)
    envelope = {
        "topic": f"{ns}/{name}/things/live/messages/setpoint",
        "headers": {"correlation-id": body["correlation_id"], "content-type": "application/json",
                    "ditto-originator": schema.GATE_ACTOR_MPC},
        "path": "/inbox/messages/setpoint",
        "value": body,
    }
    return f"openegiz/live/messages/{ns}/{name}", envelope


class MpcWorker:
    def __init__(self, *, snapshot: Callable[[], Awaitable[dict]], thread: Any = None, mqtt: Any = None,
                 transport: str | None = None, gateway_url: str = lc.GATEWAY_URL, ditto_url: str = lc.DITTO_URL,
                 cadence_s: float = schema.MPC_CADENCE_S) -> None:
        self.snapshot = snapshot
        self.thread = thread
        self.mqtt = mqtt
        self.transport = (transport or os.environ.get("KM_MPC_TRANSPORT", "mqtt")).lower()
        self.gateway_url = gateway_url.rstrip("/")
        self.ditto_url = ditto_url.rstrip("/")
        self.ditto_auth = (os.environ.get("DITTO_USER", "ditto"), os.environ.get("DITTO_PASSWORD", ""))
        self.cadence_s = cadence_s
        self.controller = MpcController()
        self.seq = 0
        self.last_t_s = 0.0
        self.last_result: dict | None = None
        self.sent = 0
        self._loop: asyncio.AbstractEventLoop | None = None
        # Cycle id prefix keeps live ids unique across restarts (mpc-<run>-000001).
        self.run_tag = uuid.uuid4().hex[:4]

    # ------------------------------------------------------------------ gateway

    async def gateway_state(self) -> dict | None:
        try:
            return await asyncio.to_thread(lc.http_json, "GET", f"{self.gateway_url}/api/state")
        except Exception as exc:
            log.warning("control-gateway unreachable (%s); MPC cycle skipped", exc)
            return None

    async def pending_count(self) -> int:
        try:
            body = await asyncio.to_thread(lc.http_json, "GET", f"{self.gateway_url}/api/proposals?status=pending")
            return len((body or {}).get("items", []))
        except Exception:
            return 0

    # ------------------------------------------------------------------ cycle

    async def cycle(self) -> dict | None:
        snap = await self.snapshot()
        state = await self.gateway_state()
        if state is None:
            return None
        mode = state.get("default_mode", schema.MODE_MONITOR)
        if mode == schema.MODE_ADVISORY and await self.pending_count() > 0:
            return None
        bounds = effective_bounds_from_interlocks(state.get("active_interlocks") or [])
        limits = snap.get("limits") or {}
        meas = measurement_from_features(snap.get("twins") or {}, snap.get("setpoints"), float(snap.get("t_s", 0.0)),
                                         limits.get("power_cap_kw"))
        res = await asyncio.to_thread(self.controller.solve, meas, bounds)
        self.seq += 1
        cycle_id = f"mpc-{self.run_tag}-{self.seq:06d}"
        res = {"cycle_id": cycle_id, "t_s": meas.t_s, **res}
        self.last_result = res
        self.last_t_s = meas.t_s
        if self.thread is not None and res["moves"]:
            await self.thread.call("mpc_proposed", cycle_id, t_s=meas.t_s, detail={
                "solver": res["solver"], "status": res["status"], "predicted": res["predicted"], "moves": len(res["moves"])})
        for mv in res["moves"]:
            spec = schema.SETPOINT_BY_KEY[mv["key"]]
            body = setpoint_body(spec, mv["value"], f"{cycle_id}:{mv['key']}", f"MPC {cycle_id}")
            await self.send(spec.thing_id, body)
        return res

    async def send(self, thing_id: str, body: dict) -> None:
        if self.transport == "ditto":
            url = f"{self.ditto_url}/api/2/things/{thing_id}/inbox/messages/setpoint?timeout=0"
            try:
                await asyncio.to_thread(lc.http_json, "POST", url, body, auth=self.ditto_auth)
                self.sent += 1
            except Exception as exc:
                log.warning("Ditto live message for %s failed: %s", thing_id, exc)
            return
        if self.mqtt is None:
            log.warning("no MQTT client; dropping MPC move %s", body["correlation_id"])
            return
        topic, envelope = ditto_live_message(thing_id, body)
        self.mqtt.publish(topic, json.dumps(envelope), qos=1)
        self.sent += 1

    # ------------------------------------------------------------------ outcomes -> Digital Thread

    def _on_outcome_threadsafe(self, _topic: str, payload: bytes) -> None:
        if self._loop is None:
            return
        try:
            body = json.loads(payload)
        except ValueError:
            return
        if isinstance(body, dict) and body.get("event_type") == "control_outcome":
            asyncio.run_coroutine_threadsafe(self.on_outcome(body), self._loop)

    async def on_outcome(self, body: dict) -> None:
        corr = str(body.get("correlation_id") or "")
        if self.thread is None or not corr.startswith("mpc-") or ":" not in corr:
            return
        cycle_id = corr.split(":", 1)[0]
        decision = lc.decision_from_record(body)
        actor = body.get("actor") or schema.GATE_ACTOR_MPC
        operator = actor != schema.GATE_ACTOR_MPC
        if operator:
            await self.thread.call("mpc_proposed", cycle_id, t_s=self.last_t_s, actor=actor, operator=True)
        await self.thread.call("gate_decision", cycle_id, decision, t_s=self.last_t_s, actor=actor)

    # ------------------------------------------------------------------ loop

    async def run(self, stop: asyncio.Event) -> None:
        self._loop = asyncio.get_running_loop()
        if self.mqtt is not None:
            self.mqtt.subscribe(OUTCOME_TOPIC, self._on_outcome_threadsafe)
        log.info("MPC worker started (solver=%s, transport=%s)", self.controller.solver_name, self.transport)
        while not stop.is_set():
            try:
                await self.cycle()
            except Exception as exc:
                log.exception("MPC cycle failed: %s", exc)
            try:
                await asyncio.wait_for(stop.wait(), timeout=self.cadence_s)
            except TimeoutError:
                pass


def main() -> None:
    from .opcua_sim import MqttTelemetry

    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    sim_url = os.environ.get("KM_SIM_URL", "http://shatyrkul-sim:18093").rstrip("/")

    async def snap() -> dict:
        return await asyncio.to_thread(lc.http_json, "GET", f"{sim_url}/snapshot")

    mqtt = None
    if os.environ.get("MQTT_HOST"):
        mqtt = MqttTelemetry(os.environ["MQTT_HOST"], int(os.environ.get("MQTT_PORT", "1883")),
                             os.environ.get("MQTT_USER", ""), os.environ.get("MQTT_PASSWORD", ""), client_id="shatyrkul-mpc")
        mqtt.start()
    worker = MpcWorker(snapshot=snap, thread=lc.make_thread_writer(), mqtt=mqtt)
    asyncio.run(worker.run(asyncio.Event()))


if __name__ == "__main__":
    main()
