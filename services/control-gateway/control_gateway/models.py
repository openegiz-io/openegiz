"""Domain models and enums for the OpenEgiz Control Gateway."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any


class ControlMode(str, Enum):
    MONITOR = "MONITOR"
    ADVISORY = "ADVISORY"
    AUTO = "AUTO"


class CommandStatus(str, Enum):
    APPLIED = "applied"
    CLAMPED_AND_APPLIED = "clamped_and_applied"
    PENDING_APPROVAL = "pending_approval"
    REJECTED_MONITOR = "rejected_monitor"
    REJECTED_ALLOWLIST = "rejected_allowlist"
    REJECTED_VALIDATION = "rejected_validation"
    REJECTED_KILL_SWITCH = "rejected_kill_switch"
    REJECTED_WATCHDOG = "rejected_watchdog"
    REJECTED_TTL = "rejected_ttl"
    REJECTED_INTERLOCK = "rejected_interlock"
    REJECTED_OPERATOR = "rejected_operator"
    FAILED_WRITE = "failed_write"
    MODE_CHANGED = "mode_changed"
    KILL_SWITCH_ENGAGED = "kill_switch_engaged"
    KILL_SWITCH_RELEASED = "kill_switch_released"
    PULL_OK = "pull_ok"
    PULL_FAILED = "pull_failed"


class ProposalStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXPIRED = "expired"
    FAILED = "failed"


def utc_iso(ts: datetime) -> str:
    return ts.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True)
class SetpointCommand:
    thing_id: str
    field: str
    value: Any
    correlation_id: str
    ttl_sec: float | None = None
    requested_by: str = "unknown"
    reason: str | None = None
    source: str = "mqtt"
    issued_at: datetime | None = None
    reply_subject: str | None = None
    reply_channel: str | None = None


@dataclass(frozen=True)
class PullReadCommand:
    thing_id: str
    fields: list[str]
    correlation_id: str
    requested_by: str = "unknown"
    source: str = "mqtt"
    reply_subject: str | None = None


@dataclass(frozen=True)
class OpcUaReading:
    node_id: str
    value: Any
    source_timestamp: str | None
    server_timestamp: str | None
    quality: str
    status_code: str


@dataclass(frozen=True)
class PullFieldOutcome:
    thing_id: str
    field: str
    status: str
    opcua_node: str | None = None
    value: Any = None
    source_timestamp: str | None = None
    server_timestamp: str | None = None
    quality: str | None = None
    status_code: str | None = None
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Proposal:
    id: str
    correlation_id: str
    thing_id: str
    field: str
    requested_value: float
    requested_by: str
    source: str
    reason: str | None
    created_at: datetime
    expires_at: datetime
    status: ProposalStatus = ProposalStatus.PENDING
    decided_at: datetime | None = None
    decided_by: str | None = None
    decision_reason: str | None = None
    applied_value: float | None = None
    outcome_status: str | None = None
    reply_subject: str | None = None
    reply_channel: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "correlation_id": self.correlation_id,
            "thing_id": self.thing_id,
            "field": self.field,
            "requested_value": self.requested_value,
            "requested_by": self.requested_by,
            "source": self.source,
            "reason": self.reason,
            "created_at": utc_iso(self.created_at),
            "expires_at": utc_iso(self.expires_at),
            "status": self.status.value,
            "decided_at": utc_iso(self.decided_at) if self.decided_at else None,
            "decided_by": self.decided_by,
            "decision_reason": self.decision_reason,
            "applied_value": self.applied_value,
            "outcome_status": self.outcome_status,
        }


@dataclass
class CommandAuditRecord:
    correlation_id: str
    created_at: datetime
    thing_id: str
    field: str
    mode: str
    actor: str
    source: str
    requested_value: float | None
    applied_value: float | None
    clamp_notes: str | None
    interlock_notes: str | None
    status: str
    latency_ms: float | None = None
    error_message: str | None = None
    reason: str | None = None
    proposal_id: str | None = None
    id: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "correlation_id": self.correlation_id,
            "created_at": utc_iso(self.created_at),
            "thing_id": self.thing_id,
            "field": self.field,
            "mode": self.mode,
            "actor": self.actor,
            "source": self.source,
            "requested_value": self.requested_value,
            "applied_value": self.applied_value,
            "clamp_notes": self.clamp_notes,
            "interlock_notes": self.interlock_notes,
            "status": self.status,
            "latency_ms": self.latency_ms,
            "error_message": self.error_message,
            "reason": self.reason,
            "proposal_id": self.proposal_id,
        }


@dataclass
class KillSwitchState:
    engaged: bool = False
    actor: str = "system"
    reason: str | None = None
    updated_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))

    def to_dict(self) -> dict[str, Any]:
        return {
            "engaged": self.engaged,
            "actor": self.actor,
            "reason": self.reason,
            "updated_at": utc_iso(self.updated_at),
        }
