"""Live-mode plant: `PlantEngine` behind a real asyncua OPC UA server, MQTT telemetry and control HTTP.

What runs here (container `shatyrkul-sim`, internal network only):

* OPC UA server `opc.tcp://0.0.0.0:4840/openegiz/shatyrkul/`. Namespace
  `urn:openegiz:shatyrkul-sim` is registered first (index 2). Every twin feature is a
  variable `ns=2;s=shatyrkul.{twin}.{field}`. The five setpoint variables are writable.
  The Stage 2a control-gateway writes them after its Safety Gate checks, and a PostWrite
  callback applies each external write to the engine at once and bumps
  `ns=2;s=shatyrkul.sim.ack_seq`. The sim never overwrites a setpoint node after start
  (it re-syncs them only on reset), so client writes cannot race the 1 Hz publisher.
* MQTT telemetry in Ditto Protocol `merge` envelopes on `telemetry/{channel}/{ns}/{name}`,
  picked up by the `mosquitto-source-connection` (`telemetry/#`). Channels: `sensor` and
  `process` every second, `measurement` (lab assay + lot) when an assay is reported.
* Control HTTP `:18093`: `GET /health`, `GET /snapshot` (engine body, contract §2.4),
  `POST /scenario {"scenario_id"}`.
* Optional in-process workers (`KM_SIM_WORKERS=mpc,diagnostics`): `mpc_worker` and
  `diagnostics_worker`. They share one Digital Thread writer, because the contract §3.7
  rules span both.

Run: `python -m kazakhmys.sim.opcua_sim` with `PYTHONPATH` containing `examples/` (or `/app`).
Environment: `KM_SIM_SEED`, `KM_SIM_SPEED` (1.0 = real time), `OPCUA_PORT`, `KM_SIM_HTTP_PORT`,
`MQTT_HOST`, `MQTT_PORT`, `MQTT_USER`, `MQTT_PASSWORD`, `KM_SIM_WORKERS`, plus the worker env.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from kazakhmys.common import schema

from .engine import PlantEngine

log = logging.getLogger("kazakhmys.sim")

DEFAULT_ENDPOINT = "opc.tcp://0.0.0.0:4840/openegiz/shatyrkul/"
ACK_NODE = f"ns={schema.OPCUA_NAMESPACE_INDEX};s=shatyrkul.sim.ack_seq"
SIM_TIME_NODE = f"ns={schema.OPCUA_NAMESPACE_INDEX};s=shatyrkul.sim.t_s"
NODE_TO_KEY = {s.opcua_node: s.key for s in schema.SETPOINTS}
SETPOINT_FIELDS = {(s.twin, s.field) for s in schema.SETPOINTS}


def utc_iso(ts: datetime | None = None) -> str:
    ts = ts or datetime.now(UTC)
    return ts.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# --------------------------------------------------------------------------- OPC UA


class SimOpcUaServer:
    """asyncua server exposing the engine's twin features and writable setpoints."""

    def __init__(self, engine: PlantEngine, endpoint: str = DEFAULT_ENDPOINT,
                 on_setpoint: Callable[[str, float], None] | None = None) -> None:
        self.engine = engine
        self.endpoint = endpoint
        self.on_setpoint = on_setpoint
        self.server: Any = None
        self.ns_index: int | None = None
        self.ack_seq = 0
        self._nodes: dict[str, Any] = {}  # node id string -> Node
        self._types: dict[str, Any] = {}

    async def start(self) -> None:
        from asyncua import Server, ua
        from asyncua.common.callback import CallbackType

        self._ua = ua
        server = Server()
        await server.init()
        server.set_endpoint(self.endpoint)
        server.set_server_name("OpenEgiz Shatyrkul concentrator simulator (СИМ)")
        server.set_security_policy([ua.SecurityPolicyType.NoSecurity])
        idx = await server.register_namespace(schema.OPCUA_NAMESPACE_URI)
        if idx != schema.OPCUA_NAMESPACE_INDEX:
            raise RuntimeError(f"namespace {schema.OPCUA_NAMESPACE_URI} got index {idx}, expected "
                               f"{schema.OPCUA_NAMESPACE_INDEX}")
        self.ns_index = idx
        root = await server.nodes.objects.add_folder(ua.NodeId("shatyrkul", idx), ua.QualifiedName("Shatyrkul", idx))
        features = self.engine.twin_features()
        setpoints = self.engine.setpoints()
        for spec in schema.TWINS:
            if spec.lifecycle_stage != "DTI":
                continue
            obj = await root.add_object(ua.NodeId(f"shatyrkul.{spec.name}", idx), ua.QualifiedName(spec.name, idx))
            values = features.get(spec.thing_id, {})
            for feat in spec.features:
                node_id = schema.opcua_node_id(spec.name, feat)
                value = values.get(feat)
                if (spec.name, feat) in SETPOINT_FIELDS:
                    value = setpoints[f"{spec.name}.{feat}"]
                variant = self._variant(value, feat)
                node = await obj.add_variable(ua.NodeId(f"shatyrkul.{spec.name}.{feat}", idx),
                                              ua.QualifiedName(feat, idx), variant)
                if (spec.name, feat) in SETPOINT_FIELDS:
                    await node.set_writable()
                self._nodes[node_id] = node
                self._types[node_id] = variant.VariantType
        sim = await root.add_object(ua.NodeId("shatyrkul.sim", idx), ua.QualifiedName("sim", idx))
        self._nodes[ACK_NODE] = await sim.add_variable(ua.NodeId("shatyrkul.sim.ack_seq", idx),
                                                       ua.QualifiedName("ack_seq", idx), ua.Variant(0.0, ua.VariantType.Double))
        self._nodes[SIM_TIME_NODE] = await sim.add_variable(ua.NodeId("shatyrkul.sim.t_s", idx),
                                                            ua.QualifiedName("t_s", idx), ua.Variant(0.0, ua.VariantType.Double))
        server.subscribe_server_callback(CallbackType.PostWrite, self._post_write)
        await server.start()
        self.server = server
        log.info("OPC UA server listening on %s (ns=%d %s)", self.endpoint, idx, schema.OPCUA_NAMESPACE_URI)

    async def stop(self) -> None:
        if self.server is not None:
            await self.server.stop()
            self.server = None

    def _variant(self, value: Any, feat: str) -> Any:
        ua = self._ua
        if feat in ("state", "control_mode", "lot_id"):
            return ua.Variant("" if value is None else str(value), ua.VariantType.String)
        if feat == "kill_switch_engaged":
            return ua.Variant(bool(value), ua.VariantType.Boolean)
        return ua.Variant(float(value) if isinstance(value, (int, float)) else 0.0, ua.VariantType.Double)

    async def _post_write(self, event: Any, _dispatcher: Any) -> None:
        """Apply external writes on setpoint nodes to the engine and acknowledge them."""
        if not getattr(event, "is_external", False):
            return
        results = event.response_params or []
        for i, wv in enumerate(event.request_params.NodesToWrite):
            status = results[i] if i < len(results) else None
            if status is not None and hasattr(status, "is_good") and not status.is_good():
                continue
            node_id = wv.NodeId.to_string()
            key = NODE_TO_KEY.get(node_id)
            if key is None:
                continue
            try:
                value = float(wv.Value.Value.Value)
            except (TypeError, ValueError, AttributeError):
                continue
            self.engine.apply_setpoint(key, value)
            self.ack_seq += 1
            await self._write(ACK_NODE, float(self.ack_seq))
            log.info("OPC UA write %s = %.3f applied (ack_seq=%d)", node_id, value, self.ack_seq)
            if self.on_setpoint is not None:
                self.on_setpoint(key, value)

    async def _write(self, node_id: str, value: Any) -> None:
        ua = self._ua
        node = self._nodes[node_id]
        vtype = self._types.get(node_id, ua.VariantType.Double)
        await self.server.write_attribute_value(node.nodeid, ua.DataValue(ua.Variant(value, vtype)))

    async def poll_setpoints(self) -> None:
        """Safety net: adopt any setpoint node value that differs from the engine."""
        current = self.engine.setpoints()
        for spec in schema.SETPOINTS:
            node = self._nodes[spec.opcua_node]
            value = await node.read_value()
            if isinstance(value, (int, float)) and abs(float(value) - current[spec.key]) > 1e-6:
                self.engine.apply_setpoint(spec.key, float(value))

    async def sync_setpoints(self) -> None:
        """Push the engine's setpoints to the nodes (only after reset / at start)."""
        for key, value in self.engine.setpoints().items():
            await self._write(schema.SETPOINT_BY_KEY[key].opcua_node, float(value))

    async def publish(self) -> None:
        """Write every read-only feature of the current tick (setpoint nodes are left alone)."""
        ua = self._ua
        for thing_id, values in self.engine.twin_features().items():
            name = schema.short_name(thing_id)
            for feat, value in values.items():
                if (name, feat) in SETPOINT_FIELDS or value is None:
                    continue
                node_id = schema.opcua_node_id(name, feat)
                vtype = self._types.get(node_id)
                if vtype is None:
                    continue
                if vtype == ua.VariantType.Double:
                    value = float(value)
                elif vtype == ua.VariantType.Boolean:
                    value = bool(value)
                else:
                    value = str(value)
                await self._write(node_id, value)
        await self._write(SIM_TIME_NODE, float(self.engine.t_s))


# --------------------------------------------------------------------------- MQTT telemetry


def build_envelopes(features: dict[str, dict[str, Any]], channel: str, ts: str | None = None) -> list[tuple[str, str]]:
    """Ditto Protocol `merge` envelopes, one per twin, for the features of one logical channel."""
    ts = ts or utc_iso()
    out: list[tuple[str, str]] = []
    for thing_id, values in features.items():
        ns, name = thing_id.split(":", 1)
        feats: dict[str, Any] = {}
        for feat, value in values.items():
            if value is None or schema.feature_channel(feat) != channel:
                continue
            props: dict[str, Any] = {"value": value, "timestamp": ts}
            unit = schema.FEATURE_UNITS.get(feat)
            if unit:
                props["unit"] = unit
            feats[feat] = {"properties": props}
        if not feats:
            continue
        envelope = {
            "topic": f"{ns}/{name}/things/twin/commands/merge",
            "headers": {"content-type": "application/merge-patch+json", "x-openegiz-sim": "shatyrkul"},
            "path": "/features",
            "value": feats,
        }
        out.append((f"telemetry/{channel}/{ns}/{name}", json.dumps(envelope, ensure_ascii=False)))
    return out


class MqttTelemetry:
    """paho-mqtt v5 publisher (background network loop, reconnects on its own)."""

    def __init__(self, host: str, port: int, username: str = "", password: str = "",
                 client_id: str = "shatyrkul-sim") -> None:
        import paho.mqtt.client as mqtt

        self.connected = False
        self.client = mqtt.Client(callback_api_version=mqtt.CallbackAPIVersion.VERSION2, client_id=client_id,
                                  protocol=mqtt.MQTTv5)
        if username:
            self.client.username_pw_set(username, password)
        self.client.reconnect_delay_set(min_delay=1, max_delay=30)
        self.client.on_connect = self._on_connect
        self.client.on_disconnect = self._on_disconnect
        self.host, self.port = host, port
        self.subscriptions: list[tuple[str, Callable[[str, bytes], None]]] = []
        self.client.on_message = self._on_message

    def _on_connect(self, client, _u, _f, reason_code, _p=None) -> None:
        self.connected = reason_code == 0 or getattr(reason_code, "is_failure", False) is False
        if self.connected:
            for topic, _cb in self.subscriptions:
                client.subscribe(topic, qos=1)

    def _on_disconnect(self, *_a: Any) -> None:
        self.connected = False

    def _on_message(self, _client, _u, msg) -> None:
        import paho.mqtt.client as mqtt

        for topic, cb in self.subscriptions:
            if mqtt.topic_matches_sub(topic, msg.topic):
                try:
                    cb(msg.topic, msg.payload)
                except Exception as exc:  # never kill the network thread
                    log.error("MQTT handler for %s failed: %s", topic, exc)

    def subscribe(self, topic: str, callback: Callable[[str, bytes], None]) -> None:
        self.subscriptions.append((topic, callback))
        if self.connected:
            self.client.subscribe(topic, qos=1)

    def start(self) -> None:
        self.client.connect_async(self.host, self.port, keepalive=30)
        self.client.loop_start()

    def stop(self) -> None:
        self.client.loop_stop()
        self.client.disconnect()

    def publish(self, topic: str, payload: str, qos: int = 0) -> None:
        if self.connected:
            self.client.publish(topic, payload, qos=qos)

    def publish_features(self, features: dict[str, dict[str, Any]], channels: tuple[str, ...]) -> int:
        if not self.connected:
            return 0
        ts = utc_iso()
        n = 0
        for channel in channels:
            for topic, payload in build_envelopes(features, channel, ts):
                self.client.publish(topic, payload, qos=0 if channel != schema.CHANNEL_MEASUREMENT else 1)
                n += 1
        return n


# --------------------------------------------------------------------------- control HTTP


def create_control_app(runtime: SimRuntime) -> Any:
    from aiohttp import web

    async def health(_req: web.Request) -> web.Response:
        return web.json_response({
            "status": "ok", "service": "shatyrkul-sim", "simulated": True, "plant_dcs_connected": False,
            "t_s": runtime.engine.t_s, "scenario": runtime.engine.scenario,
            "opcua": {"endpoint": runtime.opc.endpoint if runtime.opc else None, "ack_seq": runtime.opc.ack_seq if runtime.opc else 0},
            "mqtt": bool(runtime.mqtt and runtime.mqtt.connected),
            "mpc": runtime.mpc_info(),
        })

    async def snapshot(_req: web.Request) -> web.Response:
        return web.json_response(runtime.engine.snapshot())

    async def scenario(req: web.Request) -> web.Response:
        try:
            body = await req.json()
        except Exception:
            return web.json_response({"error": "Request body must be valid JSON"}, status=400)
        sid = body.get("scenario_id") if isinstance(body, dict) else None
        if sid not in schema.SCENARIO_IDS:
            return web.json_response({"error": f"scenario_id must be one of {list(schema.SCENARIO_IDS)}"}, status=400)
        runtime.engine.set_scenario(sid)
        return web.json_response({"scenario": runtime.engine.snapshot()["scenario"]})

    app = web.Application()
    app.router.add_get("/health", health)
    app.router.add_get("/snapshot", snapshot)
    app.router.add_post("/scenario", scenario)
    return app


# --------------------------------------------------------------------------- runtime


class SimRuntime:
    """Wires engine, OPC UA, MQTT, control HTTP and optional workers on one asyncio loop."""

    def __init__(self, *, seed: int = 23, speed: float = 1.0, endpoint: str = DEFAULT_ENDPOINT,
                 http_port: int = 18093, mqtt: MqttTelemetry | None = None, workers: tuple[str, ...] = ()) -> None:
        self.engine = PlantEngine(seed=seed)
        self.speed = max(float(speed), 0.01)
        self.opc = SimOpcUaServer(self.engine, endpoint)
        self.http_port = http_port
        self.mqtt = mqtt
        self.workers_wanted = workers
        self.workers: list[Any] = []
        self._stop = asyncio.Event()
        self.on_tick: list[Callable[[], Any]] = []

    def mpc_info(self) -> dict | None:
        for w in self.workers:
            if hasattr(w, "controller"):
                return {"solver": w.controller.solver_name, "mean_solve_ms": w.controller.mean_solve_ms()}
        return None

    async def _start_workers(self) -> None:
        if not self.workers_wanted:
            return
        from .diagnostics_worker import DiagnosticsWorker, make_thread_writer
        from .mpc_worker import MpcWorker

        thread = make_thread_writer()

        async def snap() -> dict:
            return self.engine.snapshot()

        # Worker cadences are in simulated seconds, so they scale with KM_SIM_SPEED.
        if "diagnostics" in self.workers_wanted:
            self.workers.append(DiagnosticsWorker(snapshot=snap, thread=thread, period_s=self.engine.dt_s / self.speed))
        if "mpc" in self.workers_wanted:
            self.workers.append(MpcWorker(snapshot=snap, thread=thread, mqtt=self.mqtt,
                                          cadence_s=schema.MPC_CADENCE_S / self.speed))
        for w in self.workers:
            asyncio.create_task(w.run(self._stop))

    async def run(self) -> None:
        from aiohttp import web

        await self.opc.start()
        if self.mqtt is not None:
            self.mqtt.start()
        runner = web.AppRunner(create_control_app(self))
        await runner.setup()
        await web.TCPSite(runner, "0.0.0.0", self.http_port).start()
        log.info("control HTTP on :%d", self.http_port)
        await self._start_workers()
        loop = asyncio.get_running_loop()
        next_t = loop.time()
        try:
            while not self._stop.is_set():
                await self.opc.poll_setpoints()
                self.engine.step()
                await self.opc.publish()
                feats = self.engine.twin_features()
                if self.mqtt is not None:
                    self.mqtt.publish_features(feats, (schema.CHANNEL_SENSOR, schema.CHANNEL_PROCESS))
                    if self.engine.drain_assays():
                        self.mqtt.publish_features(feats, (schema.CHANNEL_MEASUREMENT,))
                else:
                    self.engine.drain_assays()
                for cb in self.on_tick:
                    cb()
                next_t += self.engine.dt_s / self.speed
                await asyncio.sleep(max(next_t - loop.time(), 0.0))
        finally:
            await runner.cleanup()
            await self.opc.stop()
            if self.mqtt is not None:
                self.mqtt.stop()

    def stop(self) -> None:
        self._stop.set()


def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    port = int(os.environ.get("OPCUA_PORT", "4840"))
    endpoint = os.environ.get("OPCUA_ENDPOINT_BIND", f"opc.tcp://0.0.0.0:{port}/openegiz/shatyrkul/")
    mqtt = None
    if os.environ.get("MQTT_HOST"):
        mqtt = MqttTelemetry(os.environ["MQTT_HOST"], int(os.environ.get("MQTT_PORT", "1883")),
                             os.environ.get("MQTT_USER", ""), os.environ.get("MQTT_PASSWORD", ""))
    workers = tuple(w.strip() for w in os.environ.get("KM_SIM_WORKERS", "mpc,diagnostics").split(",") if w.strip())
    rt = SimRuntime(seed=int(os.environ.get("KM_SIM_SEED", "23")), speed=float(os.environ.get("KM_SIM_SPEED", "1.0")),
                    endpoint=endpoint, http_port=int(os.environ.get("KM_SIM_HTTP_PORT", "18093")), mqtt=mqtt,
                    workers=workers)

    async def _run() -> None:
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, rt.stop)
        await rt.run()

    asyncio.run(_run())


if __name__ == "__main__":
    main()
