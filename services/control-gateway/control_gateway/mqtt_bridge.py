"""MQTT 5 bridge connecting Mosquitto/Ditto to the Safety Gate."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Any

import paho.mqtt.client as mqtt

from .models import CommandAuditRecord, PullFieldOutcome, PullReadCommand, SetpointCommand
from .mqtt_protocol import (
    encode_outcome_messages,
    encode_pull_response_messages,
    parse_live_message,
    parse_twin_event,
)
from .safety_gate import SafetyGate

log = logging.getLogger("control-gateway.mqtt")

SUBSCRIPTION_TOPICS = (
    ("openegiz/twin/events/#", 1),
    ("openegiz/live/commands/#", 1),
    ("openegiz/live/messages/#", 1),
)


class MqttBridge:
    """Background paho-mqtt v5 client dispatching inbound MQTT messages into asyncio."""

    def __init__(
        self,
        *,
        host: str,
        port: int,
        username: str = "",
        password: str = "",
        client_id: str = "openegiz-control-gateway",
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        self._host = host
        self._port = port
        self._loop = loop
        self._gate: SafetyGate | None = None
        self._connected = False

        self._client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=client_id,
            protocol=mqtt.MQTTv5,
        )
        if username:
            self._client.username_pw_set(username, password)
        self._client.reconnect_delay_set(min_delay=1, max_delay=30)
        self._client.on_connect = self._on_connect
        self._client.on_disconnect = self._on_disconnect
        self._client.on_message = self._on_message

    @property
    def connected(self) -> bool:
        return self._connected

    def attach_gate(self, gate: SafetyGate) -> None:
        self._gate = gate

    def start(self) -> None:
        log.info("Connecting MQTT 5 bridge to %s:%d", self._host, self._port)
        self._client.connect_async(self._host, self._port, keepalive=30)
        self._client.loop_start()

    def stop(self) -> None:
        try:
            self._client.loop_stop()
            self._client.disconnect()
        except Exception as exc:
            log.debug("Ignoring MQTT disconnect error: %s", exc)
        self._connected = False

    def publish_outcome(self, record: CommandAuditRecord, reply_subject: str | None = None) -> None:
        if not self._connected:
            log.warning("MQTT disconnected; skipping publish for correlation_id=%s", record.correlation_id)
            return
        for topic, payload in encode_outcome_messages(record, reply_subject=reply_subject):
            self._client.publish(topic, payload=payload, qos=1)

    def publish_pull_response(
        self,
        command: PullReadCommand,
        outcomes: list[PullFieldOutcome],
        timestamp: datetime,
    ) -> None:
        if not self._connected:
            log.warning("MQTT disconnected; skipping PULL response for correlation_id=%s", command.correlation_id)
            return
        for topic, payload in encode_pull_response_messages(command, outcomes, timestamp):
            self._client.publish(topic, payload=payload, qos=1)

    def _on_connect(
        self,
        client: mqtt.Client,
        _userdata: Any,
        _flags: Any,
        reason_code: Any,
        _properties: Any = None,
    ) -> None:
        if reason_code == 0 or getattr(reason_code, "is_failure", False) is False:
            self._connected = True
            log.info("MQTT 5 connected; subscribing to Ditto event and command topics")
            for topic, qos in SUBSCRIPTION_TOPICS:
                client.subscribe(topic, qos=qos)
        else:
            self._connected = False
            log.error("MQTT 5 connection refused: %s", reason_code)

    def _on_disconnect(
        self,
        _client: mqtt.Client,
        _userdata: Any,
        _flags: Any,
        reason_code: Any,
        _properties: Any = None,
    ) -> None:
        self._connected = False
        log.warning("MQTT 5 disconnected (reason=%s)", reason_code)

    def _on_message(self, _client: mqtt.Client, _userdata: Any, msg: mqtt.MQTTMessage) -> None:
        if self._gate is None:
            return
        topic = msg.topic
        payload = msg.payload

        if topic.startswith("openegiz/twin/events/"):
            obs = parse_twin_event(topic, payload)
            if obs is not None:
                self._loop.call_soon_threadsafe(
                    self._gate.record_observation,
                    obs.thing_id,
                    obs.values,
                    obs.observed_at,
                )
            return

        if topic.startswith("openegiz/live/commands/") or topic.startswith("openegiz/live/messages/"):
            parsed = parse_live_message(topic, payload)
            if isinstance(parsed, SetpointCommand):
                asyncio.run_coroutine_threadsafe(self._gate.handle_setpoint_command(parsed), self._loop)
            elif isinstance(parsed, PullReadCommand):
                asyncio.run_coroutine_threadsafe(self._gate.handle_pull_read(parsed), self._loop)
