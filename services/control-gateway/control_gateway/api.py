"""HTTP control and audit API for the OpenEgiz Control Gateway."""

from __future__ import annotations

import logging
from typing import Any, Callable

from aiohttp import web

from .models import ControlMode
from .safety_gate import ProposalNotFoundError, ProposalStateError, SafetyGate

log = logging.getLogger("control-gateway.api")


async def _parse_json_body(request: web.Request) -> dict[str, Any]:
    try:
        data = await request.json()
    except Exception as exc:
        raise web.HTTPBadRequest(text='{"error": "Request body must be valid JSON"}', content_type="application/json") from exc
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text='{"error": "Request body must be a JSON object"}', content_type="application/json")
    return data


def _parse_positive_int(raw: str | None, default: int, *, min_val: int = 0, max_val: int = 500) -> int:
    if raw is None or raw == "":
        return default
    try:
        val = int(raw)
    except ValueError as exc:
        raise web.HTTPBadRequest(
            text=f'{{"error": "Invalid integer parameter: {raw}"}}',
            content_type="application/json",
        ) from exc
    if val < min_val:
        raise web.HTTPBadRequest(
            text=f'{{"error": "Parameter must be >= {min_val}"}}',
            content_type="application/json",
        )
    return min(val, max_val)


def create_http_app(
    gate: SafetyGate,
    *,
    mqtt_connected_fn: Callable[[], bool] = lambda: False,
) -> web.Application:
    app = web.Application()

    async def handle_health(_request: web.Request) -> web.Response:
        return web.json_response(
            {
                "status": "ok",
                "service": "control-gateway",
                "mqtt_connected": bool(mqtt_connected_fn()),
                "opcua_connected": bool(gate.opcua.connected),
                "db_connected": bool(gate.audit_store.connected),
            }
        )

    async def handle_state(_request: web.Request) -> web.Response:
        return web.json_response(
            {
                "default_mode": gate.policy.default_mode.value,
                "twin_modes": {k: v.value for k, v in sorted(gate.policy.twin_modes.items())},
                "kill_switch": gate.kill_switch.to_dict(),
                "connections": {
                    "mqtt": bool(mqtt_connected_fn()),
                    "opcua": bool(gate.opcua.connected),
                    "db": bool(gate.audit_store.connected),
                },
                "active_interlocks": gate.active_interlocks_snapshot(),
                "watchdog": gate.watchdog_snapshot(),
                "allowlisted_twins": sorted(gate.policy.allowlist.keys()),
            }
        )

    async def handle_mode(request: web.Request) -> web.Response:
        body = await _parse_json_body(request)
        raw_mode = body.get("mode")
        actor = body.get("actor")
        thing_id = body.get("thing_id")
        reason = body.get("reason")

        if not isinstance(raw_mode, str):
            return web.json_response({"error": "Field 'mode' must be MONITOR, ADVISORY, or AUTO"}, status=400)
        try:
            mode = ControlMode(raw_mode.upper())
        except ValueError:
            return web.json_response(
                {"error": f"Invalid mode {raw_mode!r}; expected MONITOR, ADVISORY, or AUTO"},
                status=400,
            )
        if not isinstance(actor, str) or not actor.strip():
            return web.json_response({"error": "Field 'actor' must be a non-empty string"}, status=400)
        if thing_id is not None and (not isinstance(thing_id, str) or not thing_id.strip()):
            return web.json_response({"error": "Field 'thing_id' must be a non-empty string when provided"}, status=400)
        if reason is not None and not isinstance(reason, str):
            return web.json_response({"error": "Field 'reason' must be a string"}, status=400)

        record = gate.set_mode(
            mode,
            actor=actor.strip(),
            thing_id=thing_id.strip() if isinstance(thing_id, str) else None,
            reason=reason,
        )
        return web.json_response(
            {
                "default_mode": gate.policy.default_mode.value,
                "twin_modes": {k: v.value for k, v in sorted(gate.policy.twin_modes.items())},
                "audit": record.to_dict(),
            }
        )

    async def handle_kill_switch(request: web.Request) -> web.Response:
        body = await _parse_json_body(request)
        engaged = body.get("engaged")
        actor = body.get("actor")
        reason = body.get("reason")

        if not isinstance(engaged, bool):
            return web.json_response({"error": "Field 'engaged' must be a boolean"}, status=400)
        if not isinstance(actor, str) or not actor.strip():
            return web.json_response({"error": "Field 'actor' must be a non-empty string"}, status=400)
        if reason is not None and not isinstance(reason, str):
            return web.json_response({"error": "Field 'reason' must be a string"}, status=400)

        record = gate.set_kill_switch(engaged, actor=actor.strip(), reason=reason)
        return web.json_response(
            {
                "kill_switch": gate.kill_switch.to_dict(),
                "audit": record.to_dict(),
            }
        )

    async def handle_list_proposals(request: web.Request) -> web.Response:
        status = request.query.get("status") or None
        thing_id = request.query.get("thing_id") or None
        proposals = gate.list_proposals(status=status, thing_id=thing_id)
        return web.json_response(
            {
                "items": [p.to_dict() for p in proposals],
                "count": len(proposals),
            }
        )

    async def handle_approve_proposal(request: web.Request) -> web.Response:
        proposal_id = request.match_info["id"]
        body = await _parse_json_body(request)
        actor = body.get("actor")
        reason = body.get("reason")

        if not isinstance(actor, str) or not actor.strip():
            return web.json_response({"error": "Field 'actor' must be a non-empty string"}, status=400)
        if reason is not None and not isinstance(reason, str):
            return web.json_response({"error": "Field 'reason' must be a string"}, status=400)

        try:
            proposal, record = await gate.approve_proposal(proposal_id, actor=actor.strip(), reason=reason)
        except ProposalNotFoundError:
            return web.json_response({"error": f"Proposal {proposal_id} not found"}, status=404)
        except ProposalStateError as exc:
            return web.json_response({"error": str(exc)}, status=409)

        return web.json_response({"proposal": proposal.to_dict(), "outcome": record.to_dict()})

    async def handle_reject_proposal(request: web.Request) -> web.Response:
        proposal_id = request.match_info["id"]
        body = await _parse_json_body(request)
        actor = body.get("actor")
        reason = body.get("reason")

        if not isinstance(actor, str) or not actor.strip():
            return web.json_response({"error": "Field 'actor' must be a non-empty string"}, status=400)
        if reason is not None and not isinstance(reason, str):
            return web.json_response({"error": "Field 'reason' must be a string"}, status=400)

        try:
            proposal, record = gate.reject_proposal(proposal_id, actor=actor.strip(), reason=reason)
        except ProposalNotFoundError:
            return web.json_response({"error": f"Proposal {proposal_id} not found"}, status=404)
        except ProposalStateError as exc:
            return web.json_response({"error": str(exc)}, status=409)

        return web.json_response({"proposal": proposal.to_dict(), "outcome": record.to_dict()})

    async def handle_list_commands(request: web.Request) -> web.Response:
        thing_id = request.query.get("thing_id") or None
        field = request.query.get("field") or None
        status = request.query.get("status") or None
        correlation_id = request.query.get("correlation_id") or None
        limit = _parse_positive_int(request.query.get("limit"), 50, min_val=1, max_val=500)
        offset = _parse_positive_int(request.query.get("offset"), 0, min_val=0, max_val=100000)

        items, total = gate.audit_store.query(
            thing_id=thing_id,
            field=field,
            status=status,
            correlation_id=correlation_id,
            limit=limit,
            offset=offset,
        )
        return web.json_response(
            {
                "items": [r.to_dict() for r in items],
                "total": total,
                "limit": limit,
                "offset": offset,
            }
        )

    app.router.add_get("/health", handle_health)
    app.router.add_get("/api/state", handle_state)
    app.router.add_post("/api/mode", handle_mode)
    app.router.add_post("/api/kill-switch", handle_kill_switch)
    app.router.add_get("/api/proposals", handle_list_proposals)
    app.router.add_post("/api/proposals/{id}/approve", handle_approve_proposal)
    app.router.add_post("/api/proposals/{id}/reject", handle_reject_proposal)
    app.router.add_get("/api/commands", handle_list_commands)
    return app
