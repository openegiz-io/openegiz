"""Deterministic ISO 23247 Safety Gate engine for closed-loop actuation."""

from __future__ import annotations

import logging
import math
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .audit_store import AuditStore
from .models import (
    CommandAuditRecord,
    CommandStatus,
    ControlMode,
    KillSwitchState,
    Proposal,
    ProposalStatus,
    PullFieldOutcome,
    PullReadCommand,
    SetpointCommand,
    utc_iso,
)
from .opcua_client import OpcUaBackend
from .policy import FieldPolicy, SafetyPolicy

log = logging.getLogger("control-gateway.safety-gate")

OutcomeCallback = Callable[[CommandAuditRecord, str | None], None]
PullCallback = Callable[[PullReadCommand, list[PullFieldOutcome], datetime], None]


def _default_clock() -> datetime:
    return datetime.now(timezone.utc)


def _is_valid_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


class ProposalNotFoundError(KeyError):
    """Raised when a proposal ID does not exist."""


class ProposalStateError(ValueError):
    """Raised when a proposal is no longer pending."""


class SafetyGate:
    """Evaluates setpoint commands, proposals, interlocks, watchdogs, and PULL reads."""

    def __init__(
        self,
        policy: SafetyPolicy,
        audit_store: AuditStore,
        opcua: OpcUaBackend,
        *,
        clock: Callable[[], datetime] = _default_clock,
        on_outcome: OutcomeCallback | None = None,
        on_pull_response: PullCallback | None = None,
    ) -> None:
        self.policy = policy
        self.audit_store = audit_store
        self.opcua = opcua
        self._clock = clock
        self._on_outcome = on_outcome
        self._on_pull_response = on_pull_response

        self.kill_switch = KillSwitchState(engaged=False, actor="system", reason=None, updated_at=self._now())
        self._last_observation_ts: dict[str, datetime] = {}
        self._feature_cache: dict[tuple[str, str], Any] = {}
        self._last_applied: dict[tuple[str, str], float] = {}
        self._proposals: dict[str, Proposal] = {}

    def _now(self) -> datetime:
        return self._clock()

    def _emit_outcome(self, record: CommandAuditRecord, reply_subject: str | None = None) -> None:
        if self._on_outcome is not None:
            try:
                self._on_outcome(record, reply_subject)
            except Exception as exc:
                log.error("Failed to publish control outcome: %s", exc)

    def _record_and_emit(
        self,
        record: CommandAuditRecord,
        *,
        reply_subject: str | None = None,
        emit_mqtt: bool = True,
    ) -> CommandAuditRecord:
        stored = self.audit_store.append(record)
        if emit_mqtt:
            self._emit_outcome(stored, reply_subject)
        return stored

    # ------------------------------------------------------------------ telemetry tracking

    def record_observation(
        self,
        thing_id: str,
        values: dict[str, Any],
        observed_at: datetime | None = None,
    ) -> None:
        """Update watchdog freshness timestamp and cached feature values for interlocks."""
        ts = observed_at or self._now()
        existing = self._last_observation_ts.get(thing_id)
        if existing is None or ts >= existing:
            self._last_observation_ts[thing_id] = ts
        for feature_name, val in values.items():
            self._feature_cache[(thing_id, feature_name)] = val

    # ------------------------------------------------------------------ mode & kill-switch

    def set_mode(
        self,
        mode: ControlMode,
        *,
        actor: str,
        thing_id: str | None = None,
        reason: str | None = None,
    ) -> CommandAuditRecord:
        now = self._now()
        if thing_id:
            self.policy.twin_modes[thing_id] = mode
            target = thing_id
        else:
            self.policy.default_mode = mode
            target = "*"

        record = CommandAuditRecord(
            correlation_id=str(uuid.uuid4()),
            created_at=now,
            thing_id=target,
            field="_mode_change",
            mode=mode.value,
            actor=actor,
            source="http",
            requested_value=None,
            applied_value=None,
            clamp_notes=None,
            interlock_notes=None,
            status=CommandStatus.MODE_CHANGED.value,
            reason=reason or f"Mode changed to {mode.value}",
        )
        return self._record_and_emit(record, emit_mqtt=False)

    def set_kill_switch(
        self,
        engaged: bool,
        *,
        actor: str,
        reason: str | None = None,
    ) -> CommandAuditRecord:
        now = self._now()
        self.kill_switch = KillSwitchState(
            engaged=engaged,
            actor=actor,
            reason=reason,
            updated_at=now,
        )
        status = CommandStatus.KILL_SWITCH_ENGAGED.value if engaged else CommandStatus.KILL_SWITCH_RELEASED.value
        record = CommandAuditRecord(
            correlation_id=str(uuid.uuid4()),
            created_at=now,
            thing_id="*",
            field="_kill_switch",
            mode=self.policy.default_mode.value,
            actor=actor,
            source="http",
            requested_value=None,
            applied_value=None,
            clamp_notes=None,
            interlock_notes=None,
            status=status,
            reason=reason or ("Kill-switch engaged" if engaged else "Kill-switch released"),
        )
        return self._record_and_emit(record, emit_mqtt=False)

    # ------------------------------------------------------------------ guardrail helpers

    def _check_watchdog(self, thing_id: str, now: datetime) -> tuple[bool, str | None]:
        limit = self.policy.get_watchdog_sec(thing_id)
        if limit <= 0:
            return True, None
        last_seen = self._last_observation_ts.get(thing_id)
        if last_seen is None:
            return False, f"No telemetry observation received for {thing_id} (watchdog {limit:.1f}s)"
        age = (now - last_seen).total_seconds()
        if age > limit:
            return False, f"Telemetry stale for {thing_id}: age {age:.1f}s exceeds watchdog {limit:.1f}s"
        return True, None

    def _evaluate_interlocks(
        self,
        thing_id: str,
        field_policy: FieldPolicy,
    ) -> tuple[bool, float, float, list[str], str | None]:
        """Evaluate all interlocks for a field.

        Returns `(allowed, effective_min, effective_max, notes, block_reason)`.
        """
        eff_min = field_policy.min_value if field_policy.min_value is not None else -math.inf
        eff_max = field_policy.max_value if field_policy.max_value is not None else math.inf
        notes: list[str] = []

        for rule in field_policy.interlocks:
            src_thing = rule.source_thing_id or thing_id
            observed = self._feature_cache.get((src_thing, rule.feature))
            if not rule.matches(observed):
                continue

            desc = rule.reason or f"{rule.name} ({src_thing}.{rule.feature}={observed!r} {rule.operator} {rule.threshold!r})"
            if rule.action == "block":
                notes.append(f"block:{rule.name} ({desc})")
                return False, eff_min, eff_max, notes, desc
            if rule.action == "cap_max" and rule.cap_value is not None:
                eff_max = min(eff_max, rule.cap_value)
                notes.append(f"cap_max:{rule.name}<= {rule.cap_value} ({desc})")
            elif rule.action == "cap_min" and rule.cap_value is not None:
                eff_min = max(eff_min, rule.cap_value)
                notes.append(f"cap_min:{rule.name}>= {rule.cap_value} ({desc})")

        if eff_min > eff_max:
            msg = f"Conflicting interlock bounds: effective_min ({eff_min}) > effective_max ({eff_max})"
            notes.append(msg)
            return False, eff_min, eff_max, notes, msg

        return True, eff_min, eff_max, notes, None

    def active_interlocks_snapshot(self) -> list[dict[str, Any]]:
        active: list[dict[str, Any]] = []
        for thing_id, twin_policy in self.policy.allowlist.items():
            for field_name, field_policy in twin_policy.fields.items():
                for rule in field_policy.interlocks:
                    src_thing = rule.source_thing_id or thing_id
                    observed = self._feature_cache.get((src_thing, rule.feature))
                    if rule.matches(observed):
                        active.append(
                            {
                                "thing_id": thing_id,
                                "field": field_name,
                                "name": rule.name,
                                "source_thing_id": src_thing,
                                "feature": rule.feature,
                                "observed": observed,
                                "operator": rule.operator,
                                "threshold": rule.threshold,
                                "action": rule.action,
                                "cap_value": rule.cap_value,
                                "reason": rule.reason,
                            }
                        )
        return active

    def watchdog_snapshot(self) -> dict[str, dict[str, Any]]:
        now = self._now()
        snapshot: dict[str, dict[str, Any]] = {}
        for thing_id in sorted(self.policy.allowlist.keys()):
            limit = self.policy.get_watchdog_sec(thing_id)
            last_seen = self._last_observation_ts.get(thing_id)
            age_sec = (now - last_seen).total_seconds() if last_seen is not None else None
            stale = limit > 0 and (age_sec is None or age_sec > limit)
            snapshot[thing_id] = {
                "last_seen": utc_iso(last_seen) if last_seen else None,
                "age_sec": round(age_sec, 3) if age_sec is not None else None,
                "watchdog_sec": limit,
                "stale": stale,
            }
        return snapshot

    async def _resolve_reference_value(self, thing_id: str, field_name: str, field_policy: FieldPolicy) -> float | None:
        key = (thing_id, field_name)
        if key in self._last_applied:
            return self._last_applied[key]
        cached = self._feature_cache.get(key)
        if _is_valid_number(cached):
            return float(cached)
        if self.opcua.connected:
            try:
                reading = await self.opcua.read_node(field_policy.opcua_node)
                if _is_valid_number(reading.value):
                    return float(reading.value)
            except Exception as exc:
                log.debug("Could not read current OPC UA value for %s.%s: %s", thing_id, field_name, exc)
        return None

    async def _execute_guarded_write(
        self,
        *,
        thing_id: str,
        field_name: str,
        requested_value: float,
        field_policy: FieldPolicy,
        mode: ControlMode,
        actor: str,
        source: str,
        correlation_id: str,
        reason: str | None,
        proposal_id: str | None = None,
        reply_subject: str | None = None,
    ) -> CommandAuditRecord:
        now = self._now()

        # 1. Kill-switch check
        if self.kill_switch.engaged:
            rec = CommandAuditRecord(
                correlation_id=correlation_id,
                created_at=now,
                thing_id=thing_id,
                field=field_name,
                mode=mode.value,
                actor=actor,
                source=source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_KILL_SWITCH.value,
                reason=self.kill_switch.reason or "Software kill-switch is engaged",
                proposal_id=proposal_id,
            )
            return self._record_and_emit(rec, reply_subject=reply_subject)

        # 2. Telemetry watchdog freshness check
        fresh, watchdog_reason = self._check_watchdog(thing_id, now)
        if not fresh:
            rec = CommandAuditRecord(
                correlation_id=correlation_id,
                created_at=now,
                thing_id=thing_id,
                field=field_name,
                mode=mode.value,
                actor=actor,
                source=source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_WATCHDOG.value,
                reason=watchdog_reason,
                proposal_id=proposal_id,
            )
            return self._record_and_emit(rec, reply_subject=reply_subject)

        # 3. Interlock evaluation
        allowed, eff_min, eff_max, interlock_notes_list, block_reason = self._evaluate_interlocks(thing_id, field_policy)
        interlock_notes = "; ".join(interlock_notes_list) if interlock_notes_list else None
        if not allowed:
            rec = CommandAuditRecord(
                correlation_id=correlation_id,
                created_at=now,
                thing_id=thing_id,
                field=field_name,
                mode=mode.value,
                actor=actor,
                source=source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=interlock_notes,
                status=CommandStatus.REJECTED_INTERLOCK.value,
                reason=block_reason,
                proposal_id=proposal_id,
            )
            return self._record_and_emit(rec, reply_subject=reply_subject)

        # 4. Min/max clamp + max_step rate limiting
        target = requested_value
        clamp_notes_list: list[str] = []

        if target < eff_min:
            clamp_notes_list.append(f"clamped_min:{requested_value}->{eff_min}")
            target = eff_min
        elif target > eff_max:
            clamp_notes_list.append(f"clamped_max:{requested_value}->{eff_max}")
            target = eff_max

        if field_policy.max_step is not None:
            ref = await self._resolve_reference_value(thing_id, field_name, field_policy)
            if ref is not None:
                delta = target - ref
                if abs(delta) > field_policy.max_step:
                    limited = ref + math.copysign(field_policy.max_step, delta)
                    limited = max(eff_min, min(eff_max, limited))
                    clamp_notes_list.append(
                        f"rate_limited:ref={ref},max_step={field_policy.max_step},{target}->{limited}"
                    )
                    target = limited

        clamp_notes = "; ".join(clamp_notes_list) if clamp_notes_list else None

        # 5. Execute OPC UA write
        t0 = time.perf_counter()
        try:
            await self.opcua.write_node(field_policy.opcua_node, target, field_policy.data_type)
        except Exception as exc:
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
            rec = CommandAuditRecord(
                correlation_id=correlation_id,
                created_at=now,
                thing_id=thing_id,
                field=field_name,
                mode=mode.value,
                actor=actor,
                source=source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=clamp_notes,
                interlock_notes=interlock_notes,
                status=CommandStatus.FAILED_WRITE.value,
                latency_ms=latency_ms,
                error_message=str(exc),
                reason=reason,
                proposal_id=proposal_id,
            )
            return self._record_and_emit(rec, reply_subject=reply_subject)

        latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        self._last_applied[(thing_id, field_name)] = target
        self._feature_cache[(thing_id, field_name)] = target
        was_clamped = len(clamp_notes_list) > 0 or not math.isclose(target, requested_value, rel_tol=1e-9, abs_tol=1e-12)
        status = CommandStatus.CLAMPED_AND_APPLIED.value if was_clamped else CommandStatus.APPLIED.value

        rec = CommandAuditRecord(
            correlation_id=correlation_id,
            created_at=now,
            thing_id=thing_id,
            field=field_name,
            mode=mode.value,
            actor=actor,
            source=source,
            requested_value=requested_value,
            applied_value=target,
            clamp_notes=clamp_notes,
            interlock_notes=interlock_notes,
            status=status,
            latency_ms=latency_ms,
            reason=reason,
            proposal_id=proposal_id,
        )
        return self._record_and_emit(rec, reply_subject=reply_subject)

    # ------------------------------------------------------------------ setpoint command entry

    async def handle_setpoint_command(self, cmd: SetpointCommand) -> CommandAuditRecord:
        now = self._now()
        mode = self.policy.get_mode(cmd.thing_id)

        # 1. Allowlist & writability check
        field_policy = self.policy.get_field(cmd.thing_id, cmd.field)
        if field_policy is None or field_policy.read_only:
            reason = (
                f"Field {cmd.thing_id}.{cmd.field} is read-only"
                if field_policy is not None
                else f"Target {cmd.thing_id}.{cmd.field} is not in Safety Gate allowlist"
            )
            req_val = float(cmd.value) if _is_valid_number(cmd.value) else None
            rec = CommandAuditRecord(
                correlation_id=cmd.correlation_id,
                created_at=now,
                thing_id=cmd.thing_id,
                field=cmd.field,
                mode=mode.value,
                actor=cmd.requested_by,
                source=cmd.source,
                requested_value=req_val,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_ALLOWLIST.value,
                reason=reason,
            )
            return self._record_and_emit(rec, reply_subject=cmd.reply_subject)

        # 2. Numeric value validation
        if not _is_valid_number(cmd.value):
            rec = CommandAuditRecord(
                correlation_id=cmd.correlation_id,
                created_at=now,
                thing_id=cmd.thing_id,
                field=cmd.field,
                mode=mode.value,
                actor=cmd.requested_by,
                source=cmd.source,
                requested_value=None,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_VALIDATION.value,
                reason=f"Setpoint value must be a finite number, got {cmd.value!r}",
            )
            return self._record_and_emit(rec, reply_subject=cmd.reply_subject)

        requested_value = float(cmd.value)

        # 3. Command TTL check (for inbound commands with explicit issued_at)
        ttl_sec = cmd.ttl_sec or field_policy.ttl_sec or self.policy.default_ttl_sec
        if cmd.issued_at is not None and (now - cmd.issued_at).total_seconds() > ttl_sec:
            rec = CommandAuditRecord(
                correlation_id=cmd.correlation_id,
                created_at=now,
                thing_id=cmd.thing_id,
                field=cmd.field,
                mode=mode.value,
                actor=cmd.requested_by,
                source=cmd.source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_TTL.value,
                reason=f"Command expired before evaluation (ttl_sec={ttl_sec})",
            )
            return self._record_and_emit(rec, reply_subject=cmd.reply_subject)

        # 4. Operating mode dispatch
        if mode == ControlMode.MONITOR:
            rec = CommandAuditRecord(
                correlation_id=cmd.correlation_id,
                created_at=now,
                thing_id=cmd.thing_id,
                field=cmd.field,
                mode=mode.value,
                actor=cmd.requested_by,
                source=cmd.source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_MONITOR.value,
                reason=cmd.reason or "Twin is in MONITOR mode; recommendation logged for shadow comparison",
            )
            return self._record_and_emit(rec, reply_subject=cmd.reply_subject)

        if mode == ControlMode.ADVISORY:
            proposal_id = str(uuid.uuid4())
            expires_at = now + timedelta(seconds=ttl_sec)
            proposal = Proposal(
                id=proposal_id,
                correlation_id=cmd.correlation_id,
                thing_id=cmd.thing_id,
                field=cmd.field,
                requested_value=requested_value,
                requested_by=cmd.requested_by,
                source=cmd.source,
                reason=cmd.reason,
                created_at=now,
                expires_at=expires_at,
                status=ProposalStatus.PENDING,
                reply_subject=cmd.reply_subject,
                reply_channel=cmd.reply_channel,
            )
            self._proposals[proposal_id] = proposal
            rec = CommandAuditRecord(
                correlation_id=cmd.correlation_id,
                created_at=now,
                thing_id=cmd.thing_id,
                field=cmd.field,
                mode=mode.value,
                actor=cmd.requested_by,
                source=cmd.source,
                requested_value=requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.PENDING_APPROVAL.value,
                reason=cmd.reason or f"Held for operator approval until {utc_iso(expires_at)}",
                proposal_id=proposal_id,
            )
            return self._record_and_emit(rec, reply_subject=cmd.reply_subject)

        # Mode == AUTO
        return await self._execute_guarded_write(
            thing_id=cmd.thing_id,
            field_name=cmd.field,
            requested_value=requested_value,
            field_policy=field_policy,
            mode=mode,
            actor=cmd.requested_by,
            source=cmd.source,
            correlation_id=cmd.correlation_id,
            reason=cmd.reason,
            reply_subject=cmd.reply_subject,
        )

    # ------------------------------------------------------------------ proposals lifecycle

    def _expire_stale_proposals(self, now: datetime) -> None:
        for proposal in self._proposals.values():
            if proposal.status == ProposalStatus.PENDING and now > proposal.expires_at:
                proposal.status = ProposalStatus.EXPIRED

    def list_proposals(
        self,
        *,
        status: str | None = None,
        thing_id: str | None = None,
    ) -> list[Proposal]:
        now = self._now()
        self._expire_stale_proposals(now)
        items = list(self._proposals.values())
        items.sort(key=lambda p: p.created_at, reverse=True)
        if status:
            items = [p for p in items if p.status.value == status]
        if thing_id:
            items = [p for p in items if p.thing_id == thing_id]
        return items

    async def approve_proposal(
        self,
        proposal_id: str,
        *,
        actor: str,
        reason: str | None = None,
    ) -> tuple[Proposal, CommandAuditRecord]:
        proposal = self._proposals.get(proposal_id)
        if proposal is None:
            raise ProposalNotFoundError(proposal_id)

        now = self._now()
        if proposal.status != ProposalStatus.PENDING:
            raise ProposalStateError(f"Proposal {proposal_id} is already {proposal.status.value}")

        # Re-check TTL at approval time
        if now > proposal.expires_at:
            proposal.status = ProposalStatus.EXPIRED
            proposal.decided_at = now
            proposal.decided_by = actor
            proposal.decision_reason = reason or "Proposal expired before approval"
            proposal.outcome_status = CommandStatus.REJECTED_TTL.value
            rec = CommandAuditRecord(
                correlation_id=proposal.correlation_id,
                created_at=now,
                thing_id=proposal.thing_id,
                field=proposal.field,
                mode=self.policy.get_mode(proposal.thing_id).value,
                actor=actor,
                source="http_approval",
                requested_value=proposal.requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_TTL.value,
                reason=proposal.decision_reason,
                proposal_id=proposal.id,
            )
            stored = self._record_and_emit(rec, reply_subject=proposal.reply_subject)
            return proposal, stored

        field_policy = self.policy.get_field(proposal.thing_id, proposal.field)
        if field_policy is None or field_policy.read_only:
            proposal.status = ProposalStatus.REJECTED
            proposal.decided_at = now
            proposal.decided_by = actor
            proposal.decision_reason = "Target field is no longer allowlisted"
            proposal.outcome_status = CommandStatus.REJECTED_ALLOWLIST.value
            rec = CommandAuditRecord(
                correlation_id=proposal.correlation_id,
                created_at=now,
                thing_id=proposal.thing_id,
                field=proposal.field,
                mode=self.policy.get_mode(proposal.thing_id).value,
                actor=actor,
                source="http_approval",
                requested_value=proposal.requested_value,
                applied_value=None,
                clamp_notes=None,
                interlock_notes=None,
                status=CommandStatus.REJECTED_ALLOWLIST.value,
                reason=proposal.decision_reason,
                proposal_id=proposal.id,
            )
            stored = self._record_and_emit(rec, reply_subject=proposal.reply_subject)
            return proposal, stored

        record = await self._execute_guarded_write(
            thing_id=proposal.thing_id,
            field_name=proposal.field,
            requested_value=proposal.requested_value,
            field_policy=field_policy,
            mode=self.policy.get_mode(proposal.thing_id),
            actor=actor,
            source="http_approval",
            correlation_id=proposal.correlation_id,
            reason=reason or proposal.reason,
            proposal_id=proposal.id,
            reply_subject=proposal.reply_subject,
        )

        proposal.decided_at = now
        proposal.decided_by = actor
        proposal.decision_reason = reason
        proposal.applied_value = record.applied_value
        proposal.outcome_status = record.status
        if record.status in {CommandStatus.APPLIED.value, CommandStatus.CLAMPED_AND_APPLIED.value}:
            proposal.status = ProposalStatus.APPROVED
        elif record.status == CommandStatus.FAILED_WRITE.value:
            proposal.status = ProposalStatus.FAILED
        else:
            proposal.status = ProposalStatus.REJECTED
        return proposal, record

    def reject_proposal(
        self,
        proposal_id: str,
        *,
        actor: str,
        reason: str | None = None,
    ) -> tuple[Proposal, CommandAuditRecord]:
        proposal = self._proposals.get(proposal_id)
        if proposal is None:
            raise ProposalNotFoundError(proposal_id)

        now = self._now()
        self._expire_stale_proposals(now)
        if proposal.status != ProposalStatus.PENDING:
            raise ProposalStateError(f"Proposal {proposal_id} is already {proposal.status.value}")

        proposal.status = ProposalStatus.REJECTED
        proposal.decided_at = now
        proposal.decided_by = actor
        proposal.decision_reason = reason or "Rejected by operator"
        proposal.outcome_status = CommandStatus.REJECTED_OPERATOR.value

        rec = CommandAuditRecord(
            correlation_id=proposal.correlation_id,
            created_at=now,
            thing_id=proposal.thing_id,
            field=proposal.field,
            mode=self.policy.get_mode(proposal.thing_id).value,
            actor=actor,
            source="http_rejection",
            requested_value=proposal.requested_value,
            applied_value=None,
            clamp_notes=None,
            interlock_notes=None,
            status=CommandStatus.REJECTED_OPERATOR.value,
            reason=proposal.decision_reason,
            proposal_id=proposal.id,
        )
        stored = self._record_and_emit(rec, reply_subject=proposal.reply_subject)
        return proposal, stored

    # ------------------------------------------------------------------ on-demand PULL reads

    async def handle_pull_read(self, cmd: PullReadCommand) -> list[PullFieldOutcome]:
        now = self._now()
        mode = self.policy.get_mode(cmd.thing_id)
        outcomes: list[PullFieldOutcome] = []

        for field_name in cmd.fields:
            field_policy = self.policy.get_field(cmd.thing_id, field_name)
            if field_policy is None:
                outcome = PullFieldOutcome(
                    thing_id=cmd.thing_id,
                    field=field_name,
                    status=CommandStatus.REJECTED_ALLOWLIST.value,
                    error=f"Target {cmd.thing_id}.{field_name} is not in Safety Gate allowlist",
                )
                outcomes.append(outcome)
                self.audit_store.append(
                    CommandAuditRecord(
                        correlation_id=cmd.correlation_id,
                        created_at=now,
                        thing_id=cmd.thing_id,
                        field=field_name,
                        mode=mode.value,
                        actor=cmd.requested_by,
                        source=f"{cmd.source}_pull",
                        requested_value=None,
                        applied_value=None,
                        clamp_notes=None,
                        interlock_notes=None,
                        status=CommandStatus.REJECTED_ALLOWLIST.value,
                        error_message=outcome.error,
                    )
                )
                continue

            t0 = time.perf_counter()
            try:
                reading = await self.opcua.read_node(field_policy.opcua_node)
                latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                outcome = PullFieldOutcome(
                    thing_id=cmd.thing_id,
                    field=field_name,
                    status=CommandStatus.PULL_OK.value,
                    opcua_node=field_policy.opcua_node,
                    value=reading.value,
                    source_timestamp=reading.source_timestamp,
                    server_timestamp=reading.server_timestamp,
                    quality=reading.quality,
                    status_code=reading.status_code,
                )
                outcomes.append(outcome)
                if reading.value is not None:
                    self.record_observation(cmd.thing_id, {field_name: reading.value}, now)
                num_val = float(reading.value) if _is_valid_number(reading.value) else None
                self.audit_store.append(
                    CommandAuditRecord(
                        correlation_id=cmd.correlation_id,
                        created_at=now,
                        thing_id=cmd.thing_id,
                        field=field_name,
                        mode=mode.value,
                        actor=cmd.requested_by,
                        source=f"{cmd.source}_pull",
                        requested_value=None,
                        applied_value=num_val,
                        clamp_notes=None,
                        interlock_notes=None,
                        status=CommandStatus.PULL_OK.value,
                        latency_ms=latency_ms,
                    )
                )
            except Exception as exc:
                latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                outcome = PullFieldOutcome(
                    thing_id=cmd.thing_id,
                    field=field_name,
                    status=CommandStatus.PULL_FAILED.value,
                    opcua_node=field_policy.opcua_node,
                    error=str(exc),
                )
                outcomes.append(outcome)
                self.audit_store.append(
                    CommandAuditRecord(
                        correlation_id=cmd.correlation_id,
                        created_at=now,
                        thing_id=cmd.thing_id,
                        field=field_name,
                        mode=mode.value,
                        actor=cmd.requested_by,
                        source=f"{cmd.source}_pull",
                        requested_value=None,
                        applied_value=None,
                        clamp_notes=None,
                        interlock_notes=None,
                        status=CommandStatus.PULL_FAILED.value,
                        latency_ms=latency_ms,
                        error_message=str(exc),
                    )
                )

        if self._on_pull_response is not None:
            try:
                self._on_pull_response(cmd, outcomes, now)
            except Exception as exc:
                log.error("Failed to publish PULL response: %s", exc)
        return outcomes
