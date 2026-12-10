"""Unit tests for the Control Gateway HTTP control and audit API."""

from __future__ import annotations

import pytest
from aiohttp.test_utils import TestClient, TestServer

from control_gateway.api import create_http_app
from control_gateway.models import SetpointCommand

from .test_safety_gate import make_gate


@pytest.mark.asyncio
async def test_http_control_and_audit_endpoints() -> None:
    gate, opcua, _clock, _audit, _emitted = make_gate("ADVISORY")
    gate.record_observation("org.openegiz.test:pump-01", {"bearing_temp_c": 52.0, "vibration_mm_s": 3.0})
    app = create_http_app(gate, mqtt_connected_fn=lambda: True)

    async with TestClient(TestServer(app)) as client:
        # 1. Health & State
        res = await client.get("/health")
        assert res.status == 200
        health = await res.json()
        assert health == {
            "status": "ok",
            "service": "control-gateway",
            "mqtt_connected": True,
            "opcua_connected": True,
            "db_connected": True,
        }

        res = await client.get("/api/state")
        assert res.status == 200
        state = await res.json()
        assert state["default_mode"] == "ADVISORY"
        assert state["kill_switch"]["engaged"] is False
        assert state["watchdog"]["org.openegiz.test:pump-01"]["stale"] is False

        # 2. Mode transition (per-twin + invalid input)
        bad_mode = await client.post("/api/mode", json={"mode": "INVALID", "actor": "ops"})
        assert bad_mode.status == 400

        ok_mode = await client.post(
            "/api/mode",
            json={"mode": "ADVISORY", "thing_id": "org.openegiz.test:pump-01", "actor": "ops-1", "reason": "shift start"},
        )
        assert ok_mode.status == 200
        mode_body = await ok_mode.json()
        assert mode_body["twin_modes"]["org.openegiz.test:pump-01"] == "ADVISORY"

        # 3. Queue a proposal and list/approve via HTTP
        queued = await gate.handle_setpoint_command(
            SetpointCommand(
                thing_id="org.openegiz.test:pump-01",
                field="speed_sp_rpm",
                value=718.0,
                correlation_id="http-p1",
                requested_by="mpc",
            )
        )
        assert queued.proposal_id is not None

        prop_list = await client.get("/api/proposals?status=pending")
        assert prop_list.status == 200
        props_data = await prop_list.json()
        assert props_data["count"] == 1
        assert props_data["items"][0]["id"] == queued.proposal_id

        approve = await client.post(
            f"/api/proposals/{queued.proposal_id}/approve",
            json={"actor": "operator-a", "reason": "verified"},
        )
        assert approve.status == 200
        approve_data = await approve.json()
        assert approve_data["proposal"]["status"] == "approved"
        assert approve_data["outcome"]["applied_value"] == 718.0
        assert opcua.writes[-1][1] == 718.0

        # Repeat approve -> 409 Conflict
        dup = await client.post(f"/api/proposals/{queued.proposal_id}/approve", json={"actor": "operator-a"})
        assert dup.status == 409

        # Queue a second proposal and reject via HTTP
        queued2 = await gate.handle_setpoint_command(
            SetpointCommand(
                thing_id="org.openegiz.test:pump-01",
                field="speed_sp_rpm",
                value=730.0,
                correlation_id="http-p2",
            )
        )
        rej = await client.post(
            f"/api/proposals/{queued2.proposal_id}/reject",
            json={"actor": "operator-a", "reason": "not needed"},
        )
        assert rej.status == 200
        assert (await rej.json())["proposal"]["status"] == "rejected"

        # 4. Kill-switch engage & release
        ks = await client.post("/api/kill-switch", json={"engaged": True, "actor": "safety-1", "reason": "test stop"})
        assert ks.status == 200
        assert (await ks.json())["kill_switch"]["engaged"] is True

        # 5. Query immutable audit log with filtering & pagination
        cmds = await client.get("/api/commands?thing_id=org.openegiz.test:pump-01&limit=2&offset=0")
        assert cmds.status == 200
        cmds_data = await cmds.json()
        assert len(cmds_data["items"]) == 2
        assert cmds_data["total"] >= 4
        assert cmds_data["limit"] == 2

        corr_cmds = await client.get("/api/commands?correlation_id=http-p1")
        assert corr_cmds.status == 200
        corr_data = await corr_cmds.json()
        assert corr_data["total"] == 2  # pending_approval + applied
