"""Immutable command audit storage (PostgreSQL `control_audit.command_log` + in-memory seam)."""

from __future__ import annotations

import logging
import threading
from typing import Any, Protocol

from .models import CommandAuditRecord

log = logging.getLogger("control-gateway.audit")

SCHEMA_SQL = """
CREATE SCHEMA IF NOT EXISTS control_audit;

CREATE TABLE IF NOT EXISTS control_audit.command_log (
    id              bigserial PRIMARY KEY,
    correlation_id  text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    thing_id        text NOT NULL,
    field           text NOT NULL,
    mode            text NOT NULL,
    actor           text NOT NULL,
    source          text NOT NULL,
    requested_value double precision,
    applied_value   double precision,
    clamp_notes     text,
    interlock_notes text,
    status          text NOT NULL,
    latency_ms      double precision,
    error_message   text,
    reason          text,
    proposal_id     text
);

CREATE INDEX IF NOT EXISTS command_log_created_at_idx
    ON control_audit.command_log (created_at DESC);
CREATE INDEX IF NOT EXISTS command_log_thing_created_idx
    ON control_audit.command_log (thing_id, created_at DESC);
CREATE INDEX IF NOT EXISTS command_log_correlation_idx
    ON control_audit.command_log (correlation_id);
"""


class AuditStore(Protocol):
    @property
    def connected(self) -> bool: ...

    def initialize(self) -> None: ...

    def append(self, record: CommandAuditRecord) -> CommandAuditRecord: ...

    def query(
        self,
        *,
        thing_id: str | None = None,
        field: str | None = None,
        status: str | None = None,
        correlation_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[CommandAuditRecord], int]: ...


class InMemoryAuditStore:
    """In-memory append-only audit store for unit tests and local dry runs."""

    def __init__(self) -> None:
        self._records: list[CommandAuditRecord] = []
        self._lock = threading.Lock()

    @property
    def connected(self) -> bool:
        return True

    def initialize(self) -> None:
        return None

    def append(self, record: CommandAuditRecord) -> CommandAuditRecord:
        with self._lock:
            assigned_id = len(self._records) + 1
            stored = CommandAuditRecord(
                id=assigned_id,
                correlation_id=record.correlation_id,
                created_at=record.created_at,
                thing_id=record.thing_id,
                field=record.field,
                mode=record.mode,
                actor=record.actor,
                source=record.source,
                requested_value=record.requested_value,
                applied_value=record.applied_value,
                clamp_notes=record.clamp_notes,
                interlock_notes=record.interlock_notes,
                status=record.status,
                latency_ms=record.latency_ms,
                error_message=record.error_message,
                reason=record.reason,
                proposal_id=record.proposal_id,
            )
            self._records.append(stored)
            return stored

    def query(
        self,
        *,
        thing_id: str | None = None,
        field: str | None = None,
        status: str | None = None,
        correlation_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[CommandAuditRecord], int]:
        with self._lock:
            filtered = list(reversed(self._records))
        if thing_id:
            filtered = [r for r in filtered if r.thing_id == thing_id]
        if field:
            filtered = [r for r in filtered if r.field == field]
        if status:
            filtered = [r for r in filtered if r.status == status]
        if correlation_id:
            filtered = [r for r in filtered if r.correlation_id == correlation_id]
        total = len(filtered)
        return filtered[offset : offset + limit], total


class PostgresAuditStore:
    """PostgreSQL/TimescaleDB immutable command audit store (`control_audit.command_log`).

    Leaves `public.telemetry` and `public.telemetry_latest` (ADR-0009) untouched.
    """

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn
        self._connected = False
        self._lock = threading.Lock()

    @property
    def connected(self) -> bool:
        return self._connected

    def _connect(self) -> Any:
        import psycopg

        return psycopg.connect(self._dsn, autocommit=True)

    def initialize(self) -> None:
        with self._lock:
            with self._connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(SCHEMA_SQL)
            self._connected = True
            log.info("Initialized control_audit.command_log schema in PostgreSQL")

    def append(self, record: CommandAuditRecord) -> CommandAuditRecord:
        sql = """
        INSERT INTO control_audit.command_log (
            correlation_id, created_at, thing_id, field, mode, actor, source,
            requested_value, applied_value, clamp_notes, interlock_notes,
            status, latency_ms, error_message, reason, proposal_id
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        RETURNING id
        """
        params = (
            record.correlation_id,
            record.created_at,
            record.thing_id,
            record.field,
            record.mode,
            record.actor,
            record.source,
            record.requested_value,
            record.applied_value,
            record.clamp_notes,
            record.interlock_notes,
            record.status,
            record.latency_ms,
            record.error_message,
            record.reason,
            record.proposal_id,
        )
        with self._lock:
            try:
                with self._connect() as conn:
                    with conn.cursor() as cur:
                        cur.execute(sql, params)
                        row = cur.fetchone()
                self._connected = True
                assigned_id = int(row[0]) if row else None
                record.id = assigned_id
                return record
            except Exception as exc:
                self._connected = False
                log.error("Failed to append command audit row: %s", exc)
                raise

    def query(
        self,
        *,
        thing_id: str | None = None,
        field: str | None = None,
        status: str | None = None,
        correlation_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[CommandAuditRecord], int]:
        clauses: list[str] = []
        params: list[Any] = []
        if thing_id:
            clauses.append("thing_id = %s")
            params.append(thing_id)
        if field:
            clauses.append("field = %s")
            params.append(field)
        if status:
            clauses.append("status = %s")
            params.append(status)
        if correlation_id:
            clauses.append("correlation_id = %s")
            params.append(correlation_id)

        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        count_sql = f"SELECT COUNT(*) FROM control_audit.command_log {where}"
        select_sql = f"""
        SELECT id, correlation_id, created_at, thing_id, field, mode, actor, source,
               requested_value, applied_value, clamp_notes, interlock_notes,
               status, latency_ms, error_message, reason, proposal_id
        FROM control_audit.command_log
        {where}
        ORDER BY created_at DESC, id DESC
        LIMIT %s OFFSET %s
        """
        with self._lock:
            try:
                with self._connect() as conn:
                    with conn.cursor() as cur:
                        cur.execute(count_sql, params)
                        total = int(cur.fetchone()[0])
                        cur.execute(select_sql, [*params, limit, offset])
                        rows = cur.fetchall()
                self._connected = True
            except Exception as exc:
                self._connected = False
                log.error("Failed to query command audit log: %s", exc)
                raise

        records = [
            CommandAuditRecord(
                id=int(r[0]),
                correlation_id=r[1],
                created_at=r[2],
                thing_id=r[3],
                field=r[4],
                mode=r[5],
                actor=r[6],
                source=r[7],
                requested_value=r[8],
                applied_value=r[9],
                clamp_notes=r[10],
                interlock_notes=r[11],
                status=r[12],
                latency_ms=r[13],
                error_message=r[14],
                reason=r[15],
                proposal_id=r[16],
            )
            for r in rows
        ]
        return records, total
