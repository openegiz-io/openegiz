"""Service entrypoint for the OpenEgiz Control Gateway Capability Overlay."""

from __future__ import annotations

import asyncio
import logging
import os
import signal
from urllib.parse import quote_plus

from aiohttp import web

from .api import create_http_app
from .audit_store import AuditStore, InMemoryAuditStore, PostgresAuditStore
from .mqtt_bridge import MqttBridge
from .opcua_client import AsyncuaOpcUaClient
from .policy import load_policy_file
from .safety_gate import SafetyGate

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("control-gateway")


def _build_audit_store() -> AuditStore:
    if os.environ.get("CONTROL_AUDIT_STORE", "postgres").lower() == "memory":
        log.info("Using in-memory command audit store")
        return InMemoryAuditStore()

    dsn = os.environ.get("CONTROL_AUDIT_DSN", "").strip()
    if not dsn:
        host = os.environ.get("PGHOST", "timescaledb")
        port = os.environ.get("PGPORT", "5432")
        dbname = os.environ.get("PGDATABASE", "openegiz")
        user = quote_plus(os.environ.get("PGUSER", "postgres"))
        password = quote_plus(os.environ.get("PGPASSWORD", ""))
        dsn = f"postgresql://{user}:{password}@{host}:{port}/{dbname}"
    return PostgresAuditStore(dsn)


async def _init_audit_store_with_retry(store: AuditStore, attempts: int = 10, delay: float = 2.0) -> None:
    for attempt in range(1, attempts + 1):
        try:
            store.initialize()
            return
        except Exception as exc:
            if attempt == attempts:
                log.error("Audit store initialization failed after %d attempts: %s", attempts, exc)
                raise
            log.warning("Waiting for audit database (attempt %d/%d): %s", attempt, attempts, exc)
            await asyncio.sleep(delay)


async def run() -> None:
    policy_path = os.environ.get("SAFETY_POLICY_PATH", "/config/policy.json")
    policy = load_policy_file(policy_path)
    log.info(
        "Loaded Safety Gate policy from %s (default_mode=%s, allowlisted_twins=%d)",
        policy_path,
        policy.default_mode.value,
        len(policy.allowlist),
    )

    audit_store = _build_audit_store()
    await _init_audit_store_with_retry(audit_store)

    opcua_endpoint = os.environ.get("OPCUA_ENDPOINT", "opc.tcp://opcua-simulator:4840/freeopcua/server/")
    opcua_timeout = float(os.environ.get("OPCUA_TIMEOUT_SEC", "5.0"))
    opcua_client = AsyncuaOpcUaClient(opcua_endpoint, timeout=opcua_timeout)
    try:
        await opcua_client.connect()
    except Exception as exc:
        log.warning("Initial OPC UA connection deferred (%s): %s", opcua_endpoint, exc)

    loop = asyncio.get_running_loop()
    mqtt_bridge = MqttBridge(
        host=os.environ.get("MQTT_HOST", "mosquitto"),
        port=int(os.environ.get("MQTT_PORT", "1883")),
        username=os.environ.get("MQTT_USERNAME", ""),
        password=os.environ.get("MQTT_PASSWORD", ""),
        client_id=os.environ.get("MQTT_CLIENT_ID", "openegiz-control-gateway"),
        loop=loop,
    )

    gate = SafetyGate(
        policy=policy,
        audit_store=audit_store,
        opcua=opcua_client,
        on_outcome=mqtt_bridge.publish_outcome,
        on_pull_response=mqtt_bridge.publish_pull_response,
    )
    mqtt_bridge.attach_gate(gate)
    mqtt_bridge.start()

    http_host = os.environ.get("HTTP_HOST", "0.0.0.0")
    http_port = int(os.environ.get("HTTP_PORT", "8091"))
    app = create_http_app(gate, mqtt_connected_fn=lambda: mqtt_bridge.connected)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, host=http_host, port=http_port)
    await site.start()
    log.info("Control Gateway HTTP API listening on %s:%d", http_host, http_port)

    stop_event = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    await stop_event.wait()
    log.info("Shutting down Control Gateway...")
    mqtt_bridge.stop()
    await opcua_client.disconnect()
    await runner.cleanup()


def main() -> None:
    asyncio.run(run())


if __name__ == "__main__":
    main()
