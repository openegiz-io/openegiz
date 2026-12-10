"""MQTT 5 and Eclipse Ditto Protocol message parsing and encoding.

Matches the topics configured in `deploy/compose/init/mosquitto-target-connection.json`
(`openegiz/{{ topic:channel }}/{{ topic:criterion }}/{{ thing:namespace }}/{{ thing:name }}`)
and `deploy/compose/init/mosquitto-source-connection.json` (`telemetry/#`).
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from .models import (
    CommandAuditRecord,
    CommandStatus,
    PullFieldOutcome,
    PullReadCommand,
    SetpointCommand,
    utc_iso,
)

SOURCE_HEADER_KEY = "x-openegiz-source"
SOURCE_HEADER_VALUE = "control-gateway"

PULL_SUBJECTS = frozenset({"pull", "read", "pull_read"})
SETPOINT_SUBJECTS = frozenset({"setpoint", "actuate", "set_setpoint", "command"})


@dataclass(frozen=True)
class TelemetryObservation:
    thing_id: str
    values: dict[str, Any]
    observed_at: datetime | None


def split_thing_id(thing_id: str) -> tuple[str, str]:
    if ":" in thing_id:
        ns, name = thing_id.split(":", 1)
        return ns, name
    return "default", thing_id


def parse_iso_timestamp(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _thing_id_from_mqtt_topic(mqtt_topic: str) -> str | None:
    parts = mqtt_topic.split("/")
    # openegiz/<channel>/<criterion>/<namespace>/<name>
    if len(parts) >= 5 and parts[0] == "openegiz":
        return f"{parts[3]}:{'/'.join(parts[4:])}"
    return None


def _thing_id_from_ditto_topic(ditto_topic: Any) -> str | None:
    if not isinstance(ditto_topic, str):
        return None
    parts = ditto_topic.split("/")
    if len(parts) >= 2 and parts[0] and parts[1]:
        return f"{parts[0]}:{parts[1]}"
    return None


def _extract_feature_values(path: str, value: Any) -> dict[str, Any]:
    """Extract flat feature -> scalar mappings from a Ditto Twin Event path/value."""
    result: dict[str, Any] = {}
    clean_path = (path or "/").rstrip("/") or "/"

    def extract_feature_obj(fname: str, fobj: Any) -> None:
        if not isinstance(fobj, dict):
            return
        props = fobj.get("properties")
        if isinstance(props, dict):
            extract_props(fname, props)

    def extract_props(fname: str, props: dict[str, Any]) -> None:
        if "value" in props and not isinstance(props["value"], (dict, list)):
            result[fname] = props["value"]
        for key, val in props.items():
            if key in {"value", "unit", "timestamp"}:
                continue
            if not isinstance(val, (dict, list)):
                result[f"{fname}/{key}"] = val

    if clean_path == "/" and isinstance(value, dict):
        features = value.get("features")
        if isinstance(features, dict):
            for fname, fobj in features.items():
                extract_feature_obj(fname, fobj)
    elif clean_path == "/features" and isinstance(value, dict):
        for fname, fobj in value.items():
            extract_feature_obj(fname, fobj)
    elif clean_path.startswith("/features/"):
        parts = clean_path.split("/")
        # ['', 'features', '<fname>', ...]
        fname = parts[2]
        if len(parts) == 3:
            extract_feature_obj(fname, value)
        elif len(parts) == 4 and parts[3] == "properties" and isinstance(value, dict):
            extract_props(fname, value)
        elif len(parts) >= 5 and parts[3] == "properties":
            prop_key = "/".join(parts[4:])
            if prop_key == "value" and not isinstance(value, (dict, list)):
                result[fname] = value
            elif prop_key not in {"unit", "timestamp"} and not isinstance(value, (dict, list)):
                result[f"{fname}/{prop_key}"] = value
    return result


def parse_twin_event(mqtt_topic: str, raw_payload: bytes | str) -> TelemetryObservation | None:
    """Parse an inbound Ditto Twin Event from `openegiz/twin/events/#`."""
    try:
        payload = json.loads(raw_payload.decode("utf-8") if isinstance(raw_payload, bytes) else raw_payload)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict):
        return None

    ditto_topic = payload.get("topic", "")
    # Ignore deletion events for telemetry freshness.
    if isinstance(ditto_topic, str) and ditto_topic.endswith("/deleted"):
        return None

    thing_id = (
        (payload.get("extra") or {}).get("thingId")
        if isinstance(payload.get("extra"), dict)
        else None
    ) or _thing_id_from_ditto_topic(ditto_topic) or _thing_id_from_mqtt_topic(mqtt_topic)
    if not thing_id:
        return None

    path = payload.get("path", "/")
    value = payload.get("value")
    values = _extract_feature_values(path, value)
    observed_at = parse_iso_timestamp(payload.get("timestamp"))
    return TelemetryObservation(thing_id=thing_id, values=values, observed_at=observed_at)


def _is_loop_or_response(payload: dict[str, Any]) -> bool:
    """Prevent feedback loops from outbound messages or Ditto responses."""
    if "status" in payload:
        return True
    path = payload.get("path")
    if isinstance(path, str) and path.startswith("/outbox/"):
        return True
    headers = payload.get("headers")
    if isinstance(headers, dict) and headers.get(SOURCE_HEADER_KEY) == SOURCE_HEADER_VALUE:
        return True
    return False


def _extract_subject(ditto_topic: str, path: str) -> str | None:
    if isinstance(path, str) and path.startswith("/inbox/messages/"):
        return path[len("/inbox/messages/") :].strip("/")
    parts = ditto_topic.split("/")
    # <ns>/<name>/things/live/messages/<subject>
    if len(parts) >= 6 and parts[3] == "live" and parts[4] == "messages":
        return "/".join(parts[5:])
    return None


def _extract_feature_from_command_path(path: str) -> str | None:
    if not isinstance(path, str) or not path.startswith("/features/"):
        return None
    parts = path.split("/")
    if len(parts) >= 3 and parts[2]:
        return parts[2]
    return None


def parse_live_message(
    mqtt_topic: str,
    raw_payload: bytes | str,
) -> SetpointCommand | PullReadCommand | None:
    """Parse an inbound Ditto live command/message on `openegiz/live/{commands,messages}/#`."""
    try:
        payload = json.loads(raw_payload.decode("utf-8") if isinstance(raw_payload, bytes) else raw_payload)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict) or _is_loop_or_response(payload):
        return None

    headers = payload.get("headers") if isinstance(payload.get("headers"), dict) else {}
    ditto_topic = payload.get("topic") if isinstance(payload.get("topic"), str) else ""
    path = payload.get("path") if isinstance(payload.get("path"), str) else ""

    value_obj = payload.get("value")
    body: dict[str, Any] = value_obj if isinstance(value_obj, dict) else payload

    thing_id = (
        body.get("thing_id")
        or payload.get("thing_id")
        or _thing_id_from_ditto_topic(ditto_topic)
        or _thing_id_from_mqtt_topic(mqtt_topic)
    )
    if not isinstance(thing_id, str) or not thing_id.strip():
        return None
    thing_id = thing_id.strip()

    correlation_id = (
        headers.get("correlation-id")
        or body.get("correlation_id")
        or payload.get("correlation_id")
        or str(uuid.uuid4())
    )
    correlation_id = str(correlation_id)

    requested_by = str(
        body.get("requested_by")
        or headers.get("ditto-originator")
        or "mqtt-client"
    )
    reason = body.get("reason") if isinstance(body.get("reason"), str) else None
    issued_at = parse_iso_timestamp(body.get("issued_at") or payload.get("timestamp"))
    ttl_raw = body.get("ttl_sec")
    ttl_sec = float(ttl_raw) if isinstance(ttl_raw, (int, float)) and not isinstance(ttl_raw, bool) else None

    subject = _extract_subject(ditto_topic, path)
    action = str(body.get("action", "")).lower()

    # 1. On-demand PULL read via live/messages or live/commands/retrieve
    is_live_retrieve = ditto_topic.endswith("/things/live/commands/retrieve")
    if is_live_retrieve or (subject and subject.lower() in PULL_SUBJECTS) or action in {"pull", "read"}:
        fields: list[str] = []
        if isinstance(body.get("fields"), list):
            fields = [str(f) for f in body["fields"] if isinstance(f, str) and f.strip()]
        elif isinstance(body.get("field"), str) and body["field"].strip():
            fields = [body["field"].strip()]
        else:
            path_field = _extract_feature_from_command_path(path)
            if path_field:
                fields = [path_field]
        if not fields:
            return None
        return PullReadCommand(
            thing_id=thing_id,
            fields=fields,
            correlation_id=correlation_id,
            requested_by=requested_by,
            source="mqtt",
            reply_subject=subject or "pull",
        )

    # 2. Setpoint actuation via live/messages or live/commands/(modify|merge) or direct payload
    is_live_write_cmd = any(
        ditto_topic.endswith(suffix)
        for suffix in ("/things/live/commands/modify", "/things/live/commands/merge")
    )

    if isinstance(body.get("field"), str) and "value" in body:
        return SetpointCommand(
            thing_id=thing_id,
            field=body["field"].strip(),
            value=body["value"],
            correlation_id=correlation_id,
            ttl_sec=ttl_sec,
            requested_by=requested_by,
            reason=reason,
            source="mqtt",
            issued_at=issued_at,
            reply_subject=subject if (subject and subject.lower() in SETPOINT_SUBJECTS) else subject,
            reply_channel="live/messages" if subject else "live/commands",
        )

    if is_live_write_cmd:
        cmd_field = _extract_feature_from_command_path(path)
        if cmd_field:
            raw_val = value_obj.get("value") if isinstance(value_obj, dict) and "value" in value_obj else value_obj
            return SetpointCommand(
                thing_id=thing_id,
                field=cmd_field,
                value=raw_val,
                correlation_id=correlation_id,
                ttl_sec=ttl_sec,
                requested_by=requested_by,
                reason=reason,
                source="mqtt",
                issued_at=issued_at,
                reply_subject=None,
                reply_channel="live/commands",
            )

    return None


def _http_status_for_outcome(status: str) -> int:
    if status in {CommandStatus.APPLIED.value, CommandStatus.CLAMPED_AND_APPLIED.value}:
        return 200
    if status == CommandStatus.PENDING_APPROVAL.value:
        return 202
    if status in {
        CommandStatus.REJECTED_MONITOR.value,
        CommandStatus.REJECTED_ALLOWLIST.value,
        CommandStatus.REJECTED_KILL_SWITCH.value,
        CommandStatus.REJECTED_INTERLOCK.value,
        CommandStatus.REJECTED_OPERATOR.value,
    }:
        return 403
    if status in {
        CommandStatus.REJECTED_VALIDATION.value,
        CommandStatus.REJECTED_TTL.value,
        CommandStatus.REJECTED_WATCHDOG.value,
    }:
        return 422
    return 502


def encode_outcome_messages(
    record: CommandAuditRecord,
    *,
    reply_subject: str | None = None,
) -> list[tuple[str, str]]:
    """Build outbound `(mqtt_topic, json_payload)` messages for a control decision.

    1. Direct structured outcome event on `openegiz/control/outcomes/<ns>/<name>`.
    2. Ditto Protocol envelope on `telemetry/control/<ns>/<name>` (ingested by
       `mosquitto-source-connection` on `telemetry/#`).
    """
    ns, name = split_thing_id(record.thing_id)
    outcome_body = {
        "event_type": "control_outcome",
        "correlation_id": record.correlation_id,
        "thing_id": record.thing_id,
        "field": record.field,
        "mode": record.mode,
        "status": record.status,
        "requested_value": record.requested_value,
        "applied_value": record.applied_value,
        "clamp_notes": record.clamp_notes,
        "interlock_notes": record.interlock_notes,
        "reason": record.reason,
        "error_message": record.error_message,
        "proposal_id": record.proposal_id,
        "actor": record.actor,
        "latency_ms": record.latency_ms,
        "timestamp": utc_iso(record.created_at),
    }

    direct_topic = f"openegiz/control/outcomes/{ns}/{name}"
    ditto_topic = f"telemetry/control/{ns}/{name}"

    if reply_subject:
        ditto_envelope: dict[str, Any] = {
            "topic": f"{ns}/{name}/things/live/messages/{reply_subject}",
            "headers": {
                "correlation-id": record.correlation_id,
                "content-type": "application/json",
                SOURCE_HEADER_KEY: SOURCE_HEADER_VALUE,
            },
            "path": f"/inbox/messages/{reply_subject}",
            "status": _http_status_for_outcome(record.status),
            "value": outcome_body,
        }
    else:
        ditto_envelope = {
            "topic": f"{ns}/{name}/things/live/messages/control_outcome",
            "headers": {
                "correlation-id": record.correlation_id,
                "content-type": "application/json",
                "response-required": False,
                SOURCE_HEADER_KEY: SOURCE_HEADER_VALUE,
            },
            "path": "/outbox/messages/control_outcome",
            "value": outcome_body,
        }

    return [
        (direct_topic, json.dumps(outcome_body)),
        (ditto_topic, json.dumps(ditto_envelope)),
    ]


def encode_pull_response_messages(
    command: PullReadCommand,
    outcomes: list[PullFieldOutcome],
    timestamp: datetime,
) -> list[tuple[str, str]]:
    """Build outbound MQTT + Ditto Protocol envelopes for an on-demand PULL read."""
    ns, name = split_thing_id(command.thing_id)
    all_ok = all(item.status == CommandStatus.PULL_OK.value for item in outcomes)
    response_body = {
        "event_type": "pull_response",
        "correlation_id": command.correlation_id,
        "thing_id": command.thing_id,
        "status": CommandStatus.PULL_OK.value if all_ok else CommandStatus.PULL_FAILED.value,
        "results": [item.to_dict() for item in outcomes],
        "timestamp": utc_iso(timestamp),
    }

    subject = command.reply_subject or "pull"
    ditto_envelope = {
        "topic": f"{ns}/{name}/things/live/messages/{subject}",
        "headers": {
            "correlation-id": command.correlation_id,
            "content-type": "application/json",
            SOURCE_HEADER_KEY: SOURCE_HEADER_VALUE,
        },
        "path": f"/inbox/messages/{subject}",
        "status": 200 if all_ok else 400,
        "value": response_body,
    }

    return [
        (f"openegiz/control/pull/{ns}/{name}", json.dumps(response_body)),
        (f"telemetry/control/{ns}/{name}", json.dumps(ditto_envelope)),
    ]
