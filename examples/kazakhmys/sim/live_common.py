"""Helpers shared by the live-mode workers (`mpc_worker`, `diagnostics_worker`).

* `http_json`: a tiny stdlib JSON client (no extra dependency in the sim image).
* `ExtendedApiLedger`: the `create_link(...)` seam of `portal/ledger.ThreadWriter`, backed by
  extended-api `POST /api/digital-thread/links`. The contract §3.7 write rules therefore
  live in one place (the portal's `ThreadWriter`) for both standalone and live mode.
* `LockedThreadWriter`: serialises the writer, and its blocking HTTP calls, across workers.
* `decision_from_record`: a Stage 2a outcome/audit row mapped to `km.decision.v1`.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import threading
import urllib.error
import urllib.request
from typing import Any

from kazakhmys.common import schema

log = logging.getLogger("kazakhmys.sim.live")

EXTENDED_API_URL = os.environ.get("KM_EXTENDED_API_URL", "http://extended-api:8080").rstrip("/")
GATEWAY_URL = os.environ.get("KM_CONTROL_GATEWAY_URL", "http://control-gateway:8091").rstrip("/")
DITTO_URL = os.environ.get("KM_DITTO_URL", "http://ditto-nginx:80").rstrip("/")


class HttpError(RuntimeError):
    def __init__(self, status: int, body: Any) -> None:
        super().__init__(f"HTTP {status}: {body}")
        self.status = status
        self.body = body


def http_json(method: str, url: str, body: Any = None, *, timeout: float = 3.0,
              auth: tuple[str, str] | None = None, headers: dict[str, str] | None = None) -> Any:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if auth:
        req.add_header("Authorization", "Basic " + base64.b64encode(f"{auth[0]}:{auth[1]}".encode()).decode())
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 (internal service URLs)
            raw = resp.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw.decode("utf-8", "replace")
        raise HttpError(exc.code, parsed) from exc


class ExtendedApiLedger:
    """`DigitalThreadLedger.create_link` signature, persisted by extended-api."""

    def __init__(self, base_url: str = EXTENDED_API_URL, *, timeout: float = 3.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.posted = 0
        self.failed = 0

    def create_link(self, *, thread_id: str, source_twin_id: str, target_twin_id: str, source_stage: str,
                    target_stage: str, relation_type: str, source_store_ref: str | None = None,
                    target_store_ref: str | None = None, metadata: dict | None = None,
                    actor: str = "service") -> dict:
        body: dict[str, Any] = {
            "threadId": thread_id, "sourceTwinId": source_twin_id, "targetTwinId": target_twin_id,
            "sourceStage": source_stage, "targetStage": target_stage, "relationType": relation_type,
            "actor": actor,
        }
        if source_store_ref:
            body["sourceStoreRef"] = source_store_ref
        if target_store_ref:
            body["targetStoreRef"] = target_store_ref
        if metadata is not None:
            body["metadata"] = metadata
        try:
            saved = http_json("POST", f"{self.base_url}/api/digital-thread/links", body, timeout=self.timeout)
            self.posted += 1
            return saved
        except Exception as exc:
            self.failed += 1
            log.warning("Digital Thread link %s not stored: %s", relation_type, exc)
            return {**body, "id": None, "error": str(exc)}


def make_thread_writer(base_url: str = EXTENDED_API_URL) -> LockedThreadWriter | None:
    """The portal's contract §3.7 `ThreadWriter` over extended-api, or None if unavailable."""
    try:
        from kazakhmys.portal.ledger import ThreadWriter
    except Exception as exc:  # portal package not shipped in this image
        log.warning("Digital Thread writer unavailable (%s); links will not be written", exc)
        return None
    return LockedThreadWriter(ThreadWriter(ExtendedApiLedger(base_url)))


class LockedThreadWriter:
    """Serialises a `ThreadWriter` and runs its blocking HTTP writes off the event loop."""

    def __init__(self, writer: Any) -> None:
        self.writer = writer
        self._lock = threading.Lock()

    def _call(self, name: str, *args: Any, **kwargs: Any) -> Any:
        with self._lock:
            return getattr(self.writer, name)(*args, **kwargs)

    async def call(self, name: str, *args: Any, **kwargs: Any) -> Any:
        return await asyncio.to_thread(self._call, name, *args, **kwargs)

    @property
    def thread_id(self) -> str | None:
        return self.writer.thread_id


def decision_from_record(rec: dict) -> dict:
    """Stage 2a `CommandAuditRecord.to_dict()` or MQTT outcome body -> `km.decision.v1`."""
    status = rec.get("status", "")
    thing_id = rec.get("thing_id") or ""
    field_name = rec.get("field") or ""
    key = f"{schema.short_name(thing_id)}.{field_name}"
    key = key if key in schema.SETPOINT_BY_KEY else None
    return {
        "schema": "km.decision.v1",
        "correlation_id": rec.get("correlation_id"),
        "thing_id": thing_id,
        "field": field_name,
        "key": key,
        "decision": schema.STATUS_DECISION.get(status, schema.DECISION_INFO),
        "status": status,
        "mode": rec.get("mode"),
        "requested_value": rec.get("requested_value"),
        "applied_value": rec.get("applied_value"),
        "proposal_id": rec.get("proposal_id"),
        "checks": schema.derive_gate_checks(status, rec.get("clamp_notes"), rec.get("interlock_notes")),
        "audit": rec,
    }
