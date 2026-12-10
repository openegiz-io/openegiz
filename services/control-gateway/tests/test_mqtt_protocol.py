"""Unit tests for Ditto Protocol / MQTT 5 message parsing and encoding."""

from __future__ import annotations

import json
from datetime import datetime, timezone

from control_gateway.models import (
    CommandAuditRecord,
    CommandStatus,
    PullFieldOutcome,
    PullReadCommand,
    SetpointCommand,
)
from control_gateway.mqtt_protocol import (
    SOURCE_HEADER_KEY,
    SOURCE_HEADER_VALUE,
    encode_outcome_messages,
    encode_pull_response_messages,
    parse_live_message,
    parse_twin_event,
)


def test_parse_twin_event_features_merge() -> None:
    payload = json.dumps(
        {
            "topic": "org.openegiz.opcua/pump-01/things/twin/events/merged",
            "path": "/features",
            "value": {
                "temperature_c": {"properties": {"value": 64.2, "unit": "°C"}},
                "fault_active": {"properties": {"value": False}},
            },
            "timestamp": "2026-12-09T12:00:00Z",
        }
    )
    obs = parse_twin_event("openegiz/twin/events/org.openegiz.opcua/pump-01", payload)
    assert obs is not None
    assert obs.thing_id == "org.openegiz.opcua:pump-01"
    assert obs.values == {"temperature_c": 64.2, "fault_active": False}
    assert obs.observed_at == datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)


def test_parse_live_message_setpoint_and_pull() -> None:
    sp_payload = json.dumps(
        {
            "topic": "org.openegiz.opcua/pump-01/things/live/messages/setpoint",
            "headers": {"correlation-id": "corr-123", "ditto-originator": "oidc:user:alice"},
            "path": "/inbox/messages/setpoint",
            "value": {"field": "flow_sp_m3h", "value": 135.5, "ttl_sec": 25, "reason": "trim"},
        }
    )
    cmd = parse_live_message("openegiz/live/messages/org.openegiz.opcua/pump-01", sp_payload)
    assert isinstance(cmd, SetpointCommand)
    assert cmd.thing_id == "org.openegiz.opcua:pump-01"
    assert cmd.field == "flow_sp_m3h"
    assert cmd.value == 135.5
    assert cmd.ttl_sec == 25.0
    assert cmd.correlation_id == "corr-123"
    assert cmd.requested_by == "oidc:user:alice"
    assert cmd.reply_subject == "setpoint"

    pull_payload = json.dumps(
        {
            "topic": "org.openegiz.opcua/pump-01/things/live/messages/pull",
            "headers": {"correlation-id": "pull-456"},
            "path": "/inbox/messages/pull",
            "value": {"fields": ["temperature_c", "pressure_bar"]},
        }
    )
    pull_cmd = parse_live_message("openegiz/live/messages/org.openegiz.opcua/pump-01", pull_payload)
    assert isinstance(pull_cmd, PullReadCommand)
    assert pull_cmd.thing_id == "org.openegiz.opcua:pump-01"
    assert pull_cmd.fields == ["temperature_c", "pressure_bar"]
    assert pull_cmd.correlation_id == "pull-456"


def test_parse_live_command_modify_and_retrieve() -> None:
    mod_payload = json.dumps(
        {
            "topic": "org.openegiz.opcua/pump-01/things/live/commands/modify",
            "headers": {"correlation-id": "live-mod-1"},
            "path": "/features/flow_sp_m3h/properties/value",
            "value": 142.0,
        }
    )
    cmd = parse_live_message("openegiz/live/commands/org.openegiz.opcua/pump-01", mod_payload)
    assert isinstance(cmd, SetpointCommand)
    assert cmd.field == "flow_sp_m3h"
    assert cmd.value == 142.0

    ret_payload = json.dumps(
        {
            "topic": "org.openegiz.opcua/pump-01/things/live/commands/retrieve",
            "headers": {"correlation-id": "live-ret-1"},
            "path": "/features/temperature_c/properties/value",
        }
    )
    pull = parse_live_message("openegiz/live/commands/org.openegiz.opcua/pump-01", ret_payload)
    assert isinstance(pull, PullReadCommand)
    assert pull.fields == ["temperature_c"]


def test_loop_prevention_ignores_gateway_responses_and_outbox() -> None:
    record = CommandAuditRecord(
        correlation_id="c-loop",
        created_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc),
        thing_id="org.openegiz.opcua:pump-01",
        field="flow_sp_m3h",
        mode="AUTO",
        actor="optimizer",
        source="mqtt",
        requested_value=120.0,
        applied_value=120.0,
        clamp_notes=None,
        interlock_notes=None,
        status=CommandStatus.APPLIED.value,
    )
    messages = encode_outcome_messages(record, reply_subject="setpoint")
    assert messages[0][0] == "openegiz/control/outcomes/org.openegiz.opcua/pump-01"
    assert messages[1][0] == "telemetry/control/org.openegiz.opcua/pump-01"

    ditto_msg = json.loads(messages[1][1])
    assert ditto_msg["headers"][SOURCE_HEADER_KEY] == SOURCE_HEADER_VALUE
    assert ditto_msg["status"] == 200
    # Must be ignored if echoed back via mosquitto-target-connection
    assert parse_live_message("openegiz/live/messages/org.openegiz.opcua/pump-01", messages[1][1]) is None

    outbox_msgs = encode_outcome_messages(record, reply_subject=None)
    assert parse_live_message("openegiz/live/messages/org.openegiz.opcua/pump-01", outbox_msgs[1][1]) is None


def test_encode_pull_response_messages() -> None:
    cmd = PullReadCommand(
        thing_id="org.openegiz.opcua:pump-01",
        fields=["temperature_c"],
        correlation_id="pull-99",
        reply_subject="pull",
    )
    outcomes = [
        PullFieldOutcome(
            thing_id="org.openegiz.opcua:pump-01",
            field="temperature_c",
            status=CommandStatus.PULL_OK.value,
            opcua_node="ns=2;s=temperature_c",
            value=49.5,
            quality="GOOD",
            status_code="Good",
        )
    ]
    msgs = encode_pull_response_messages(cmd, outcomes, datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc))
    assert msgs[0][0] == "openegiz/control/pull/org.openegiz.opcua/pump-01"
    assert msgs[1][0] == "telemetry/control/org.openegiz.opcua/pump-01"
    body = json.loads(msgs[0][1])
    assert body["status"] == "pull_ok"
    assert body["results"][0]["value"] == 49.5
