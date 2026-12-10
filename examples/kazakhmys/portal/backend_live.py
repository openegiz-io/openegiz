"""Live backend: one shared plant behind the real Stage 2a services (contract §2.4).

Sources: `shatyrkul-sim` control HTTP (plant state, baseline, assays, scenario),
control-gateway REST (mode, kill-switch, proposals, command_log, interlocks),
Ditto live messages (operator setpoints, gated by control-gateway) and extended-api
(Digital Thread ledger, Twin Sync Health). The plant is still the physics simulator;
`plant_dcs_connected` is always false.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
import uuid
from typing import Any

import aiohttp

from kazakhmys.common import schema

from . import views
from .backend_standalone import ApiError
from .ledger import build_thread

log = logging.getLogger("kazakhmys.portal.live")

POLL_S = 1.0
THREAD_POLL_S = 2.0
HEALTH_POLL_S = 5.0
SETPOINT_WAIT_S = 3.0


class LiveBackend:
    def __init__(self, *, sim_url: str, gateway_url: str, extended_api_url: str, ditto_url: str,
                 ditto_user: str | None, ditto_password: str | None, policy: Any,
                 grafana_base: str | None) -> None:
        self.sim_url = sim_url.rstrip("/")
        self.gw_url = gateway_url.rstrip("/")
        self.ext_url = extended_api_url.rstrip("/")
        self.ditto_url = ditto_url.rstrip("/")
        self._auth = aiohttp.BasicAuth(ditto_user, ditto_password or "") if ditto_user else None
        self.policy = policy
        self._grafana_base = grafana_base
        self.subscribers: set[asyncio.Queue] = set()
        self.seq = 0
        self.state: dict | None = None
        self.history = views.History()
        self.components = {"physics": "n/a", "mpc": "n/a", "safety_gate": "n/a", "digital_thread": "n/a",
                           "control_gateway": "down", "extended_api": "down", "ditto": "down", "opcua_sim": "down"}
        self._session: aiohttp.ClientSession | None = None
        self._task: asyncio.Task | None = None
        self._sim: dict = {}
        self._gw: dict = {}
        self._proposals: list[dict] = []
        self._proposal_status: dict[str, str] = {}
        self._last_command_id = 0
        self._last_mpc: dict[str, Any] = {"last_cycle_id": None, "last_cycle_t_s": None, "solver": None,
                                          "solve_ms": None, "status": None}
        self._assays_seen: set[str] = set()
        self.last_assay: dict | None = None
        self._thread_links: dict[str, set[str]] = {}
        self._health: dict[str, dict] = {}
        self._last_scenario: str | None = None
        self._last_mode: str | None = None
        self._last_ks: bool | None = None

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        timeout = aiohttp.ClientTimeout(total=5)
        self._session = aiohttp.ClientSession(timeout=timeout)
        self._task = asyncio.get_running_loop().create_task(self._poll(), name="km-live-poll")

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
        if self._session is not None:
            await self._session.close()
        for q in list(self.subscribers):
            q.put_nowait(None)

    # ------------------------------------------------------------------ pub/sub (same API as Sandbox)

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=512)
        self.subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self.subscribers.discard(q)

    def publish(self, event: str, data: Any) -> None:
        payload = views.sse_event(event, data, self.seq)
        for q in list(self.subscribers):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(payload)

    def hello(self) -> dict:
        return {"schema": "km.hello.v1", "backend": schema.BACKEND_LIVE, "simulated": True,
                "server_time": views.iso_now(), "seq": self.seq}

    # ------------------------------------------------------------------ HTTP helpers

    async def _req(self, method: str, url: str, *, json_body: Any = None, auth: bool = False,
                   params: dict | None = None) -> tuple[int, Any]:
        assert self._session is not None
        try:
            async with self._session.request(method, url, json=json_body, params=params,
                                             auth=self._auth if auth else None) as resp:
                try:
                    body = await resp.json(content_type=None)
                except Exception:
                    body = {"error": (await resp.text())[:400]}
                return resp.status, body
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise ApiError(502, f"Upstream unavailable: {type(exc).__name__}") from exc

    async def _ok(self, method: str, url: str, **kw: Any) -> Any:
        status, body = await self._req(method, url, **kw)
        if status >= 400:
            if status in (400, 404, 409):
                msg = body.get("error") if isinstance(body, dict) else str(body)
                raise ApiError(status, msg or f"Upstream returned {status}")
            raise ApiError(502, f"Upstream returned {status}")
        return body

    # ------------------------------------------------------------------ polling

    async def _poll(self) -> None:
        last_thread = last_health = 0.0
        while True:
            started = time.monotonic()
            try:
                await self._poll_once()
                now = time.monotonic()
                if now - last_thread >= THREAD_POLL_S:
                    last_thread = now
                    await self._poll_thread()
                if now - last_health >= HEALTH_POLL_S:
                    last_health = now
                    await self._poll_health()
                self.state = self._snapshot()
                self.publish("snapshot", self.state)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("live poll failed")
            await asyncio.sleep(max(0.05, POLL_S - (time.monotonic() - started)))

    async def _poll_once(self) -> None:
        try:
            self._sim = await self._ok("GET", f"{self.sim_url}/snapshot")
            self.components["opcua_sim"] = "ok"
        except ApiError:
            self.components["opcua_sim"] = "down"
        try:
            self._gw = await self._ok("GET", f"{self.gw_url}/api/state")
            props = await self._ok("GET", f"{self.gw_url}/api/proposals")
            cmds = await self._ok("GET", f"{self.gw_url}/api/commands", params={"limit": "50"})
            self.components["control_gateway"] = "ok"
        except ApiError:
            self.components["control_gateway"] = "down"
            return
        self._proposals = list(props.get("items") or [])
        for p in self._proposals:
            if self._proposal_status.get(p["id"]) != p.get("status"):
                self._proposal_status[p["id"]] = p.get("status")
                self.publish("proposal", self._proposal_view(p))
        rows = sorted(cmds.get("items") or [], key=lambda r: r.get("id") or 0)
        for row in rows:
            rid = row.get("id") or 0
            if rid > self._last_command_id:
                self._last_command_id = rid
                if row.get("actor") == schema.GATE_ACTOR_MPC:
                    self._last_mpc["last_cycle_id"] = views.cycle_of(row.get("correlation_id"))
                self.publish("command", views.decision_from_record(row))
        t_s = views.finite(self._sim.get("t_s"))
        if t_s is not None:
            self.history.append(t_s, self._sim.get("series") or {})
            self._marks(t_s)
        for assay in self._sim.get("assays") or []:
            sid = assay.get("sample_id")
            if sid and sid not in self._assays_seen:
                self._assays_seen.add(sid)
                self.last_assay = views.clean_json(assay)
                self.publish("assay", self.last_assay)

    def _marks(self, t_s: float) -> None:
        scen = self._scenario()["id"]
        mode = self._gw.get("default_mode")
        ks = (self._gw.get("kill_switch") or {}).get("engaged")
        if scen != self._last_scenario:
            self._last_scenario = scen
            self.history.mark(t_s, "scenario", scen)
        if mode and mode != self._last_mode:
            if self._last_mode is not None:
                self.history.mark(t_s, "mode", mode)
            self._last_mode = mode
        if ks is not None and ks != self._last_ks:
            if self._last_ks is not None:
                self.history.mark(t_s, "kill_switch", ks)
            self._last_ks = ks

    async def _poll_thread(self) -> None:
        tid = self._scenario()["thread_id"]
        try:
            body = await self._ok("GET", f"{self.ext_url}/api/digital-thread/links",
                                  params={"threadId": tid, "limit": "500"}, auth=True)
            self.components["extended_api"] = "ok"
        except ApiError:
            self.components["extended_api"] = "down"
            return
        seen = self._thread_links.setdefault(tid, set())
        for link in sorted(body.get("items") or [], key=lambda x: x.get("createdAt") or ""):
            if link["id"] in seen:
                continue
            seen.add(link["id"])
            src = f"{link['sourceTwinId']}#{link['sourceStoreRef']}" if link.get("sourceStoreRef") else link["sourceTwinId"]
            tgt = f"{link['targetTwinId']}#{link['targetStoreRef']}" if link.get("targetStoreRef") else link["targetTwinId"]
            self.publish("thread", {"thread_id": tid, "link": link, "source_key": src, "target_key": tgt})

    async def _poll_health(self) -> None:
        try:
            body = await self._ok("GET", f"{self.ext_url}/api/twins/health",
                                  params={"namespace": schema.NAMESPACE}, auth=True)
            items = body.get("items") if isinstance(body, dict) else body
            self._health = {i.get("thingId"): i for i in (items or []) if isinstance(i, dict)}
        except ApiError:
            pass
        try:
            status, _ = await self._req("GET", f"{self.ditto_url}/health")
            self.components["ditto"] = "ok" if status < 400 else "down"
        except ApiError:
            self.components["ditto"] = "down"

    # ------------------------------------------------------------------ state assembly

    def _scenario(self) -> dict:
        raw = self._sim.get("scenario")
        if isinstance(raw, dict):
            sid = raw.get("id") or schema.SCENARIO_NORMAL
            started = views.finite(raw.get("started_at_s")) or 0.0
        else:
            sid = raw if raw in schema.SCENARIO_IDS else schema.SCENARIO_NORMAL
            started = views.finite(self._sim.get("scenario_started_at_s")) or 0.0
        t_s = views.finite(self._sim.get("t_s")) or 0.0
        return {"id": sid, "started_at_s": started, "elapsed_s": max(0.0, t_s - started),
                "thread_id": schema.thread_id_for(sid, started)}

    def _setpoint_values(self) -> dict[str, float]:
        explicit = self._sim.get("setpoints") or {}
        twins = self._sim.get("twins") or {}
        out = {}
        for s in schema.SETPOINTS:
            val = explicit.get(s.key)
            if isinstance(val, dict):
                val = val.get("value")
            if views.finite(val) is None:
                val = (twins.get(s.thing_id) or {}).get(s.field)
            out[s.key] = views.finite(val) if views.finite(val) is not None else s.nominal
        return out

    def _proposal_view(self, p: dict) -> dict:
        return views.proposal_view(p, cycles={}, current=self._setpoint_values())

    def _snapshot(self) -> dict:
        sim, gw = self._sim, self._gw
        feats = sim.get("twins") or {}
        series = sim.get("series") or {}
        mode = gw.get("default_mode") or schema.DEFAULT_MODE
        ks = gw.get("kill_switch") or {"engaged": False, "actor": "system", "reason": None, "updated_at": None}
        active = gw.get("active_interlocks") or []
        pending = sum(1 for p in self._proposals if p.get("status") == "pending")
        stale = sorted(tid for tid, w in (gw.get("watchdog") or {}).items() if w.get("stale"))
        mstate = views.mpc_state(mode=mode, kill_switch=bool(ks.get("engaged")), pending=pending)
        mpc_twin = feats.get(schema.thing_id("mpc-controller-01")) or {}
        mpc = {**self._last_mpc, "solve_ms": views.finite(mpc_twin.get("mpc_solve_ms")), "state": mstate}
        last = (sim.get("mpc") or {}).get("last") or {}
        if last:
            mpc.update({"last_cycle_id": last.get("cycle_id") or mpc["last_cycle_id"],
                        "last_cycle_t_s": views.finite(last.get("t_s")), "solver": last.get("solver"),
                        "solve_ms": views.finite(last.get("solve_ms")), "status": last.get("status")})
        sync = {}
        for tid in views.DTI_TWIN_IDS:
            rec = self._health.get(tid)
            if rec:
                sync[tid] = {"syncLagMs": rec.get("syncLagMs"), "status": rec.get("status", "unknown"),
                             "residuals": rec.get("residuals") or []}
            else:
                sync[tid] = {"syncLagMs": None, "status": "unknown", "residuals": []}
        self.seq += 1
        return {
            "schema": "km.state.v1",
            "seq": self.seq,
            "ts": views.iso_now(),
            "t_s": views.finite(sim.get("t_s")) or 0.0,
            "backend": schema.BACKEND_LIVE,
            "simulated": True,
            "mode": mode,
            "kill_switch": ks,
            "scenario": self._scenario(),
            "kpis": views.kpis_view(series),
            "setpoints": views.setpoints_view(self._setpoint_values(), feats, views.effective_bounds(active)),
            "twins": views.dti_twins_view(feats),
            "baseline_monitor": {k: views.finite((series.get("baseline_monitor") or {}).get(k))
                                 for k in schema.HISTORY_SERIES},
            "limits": views.clean_json(sim.get("limits") or {}),
            "gate": {"active_interlocks": active, "pending_proposals": pending, "watchdog_stale": stale,
                     "connections": gw.get("connections") or {"mqtt": False, "opcua": False, "db": False}},
            "mpc": mpc,
            "diagnostics": views.clean_json(sim.get("diagnostics") or {}),
            "sync": sync,
            "last_assay": self.last_assay,
        }

    def current_state(self) -> dict:
        if self.state is None:
            if not self._sim:
                raise ApiError(503, "Live plant state not available yet")
            self.state = self._snapshot()
        return self.state

    # ------------------------------------------------------------------ operations

    async def set_mode(self, mode: str, *, actor: str, reason: str | None) -> dict:
        body = await self._ok("POST", f"{self.gw_url}/api/mode", json_body={"mode": mode, "actor": actor, "reason": reason})
        if str(mode).upper() != schema.MODE_ADVISORY:
            props = await self._ok("GET", f"{self.gw_url}/api/proposals", params={"status": "pending"})
            for p in props.get("items") or []:
                try:
                    await self._ok("POST", f"{self.gw_url}/api/proposals/{p['id']}/reject",
                                   json_body={"actor": "portal-server", "reason": f"mode changed to {str(mode).upper()}"})
                except ApiError as exc:
                    if exc.status != 409:
                        raise
        return body

    async def set_kill_switch(self, engaged: Any, *, actor: str, reason: str | None) -> dict:
        if not isinstance(engaged, bool):
            raise ApiError(400, "Field 'engaged' must be a boolean")
        return await self._ok("POST", f"{self.gw_url}/api/kill-switch",
                              json_body={"engaged": engaged, "actor": actor, "reason": reason})

    async def set_scenario(self, scenario_id: Any) -> dict:
        if scenario_id not in schema.SCENARIO_IDS:
            raise ApiError(400, f"Unknown scenario {scenario_id!r}")
        await self._ok("POST", f"{self.sim_url}/scenario", json_body={"scenario_id": scenario_id})
        self._sim = await self._ok("GET", f"{self.sim_url}/snapshot")
        return {"scenario": self._scenario()}

    async def post_setpoint(self, key: Any, value: Any, *, actor: str, reason: str | None) -> tuple[int, dict]:
        spec = schema.SETPOINT_BY_KEY.get(key) if isinstance(key, str) else None
        if spec is None:
            raise ApiError(400, f"Unknown setpoint key {key!r}")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ApiError(400, "Field 'value' must be a finite number")
        corr = f"op-{uuid.uuid4().hex[:12]}:{key}"
        msg = {"field": spec.field, "value": float(value), "correlation_id": corr, "ttl_sec": 120,
               "requested_by": actor or schema.GATE_ACTOR_PORTAL, "reason": reason or "Operator setpoint",
               "issued_at": views.iso_now()}
        await self._ok("POST", f"{self.ditto_url}/api/2/things/{spec.thing_id}/inbox/messages/setpoint",
                       params={"timeout": "0"}, json_body=msg, auth=True)
        deadline = time.monotonic() + SETPOINT_WAIT_S
        while time.monotonic() < deadline:
            await asyncio.sleep(0.25)
            body = await self._ok("GET", f"{self.gw_url}/api/commands", params={"correlation_id": corr, "limit": "1"})
            items = body.get("items") or []
            if items:
                return 200, views.decision_from_record(items[0])
        return 202, {"correlation_id": corr, "status": "submitted"}

    async def list_proposals(self, *, status: str | None, thing_id: str | None) -> dict:
        params = {k: v for k, v in (("status", status), ("thing_id", thing_id)) if v}
        body = await self._ok("GET", f"{self.gw_url}/api/proposals", params=params)
        items = [self._proposal_view(p) for p in body.get("items") or []]
        return {"items": items, "count": len(items)}

    async def decide(self, proposal_id: str, approve: bool, *, actor: str, reason: str | None) -> dict:
        action = "approve" if approve else "reject"
        body = await self._ok("POST", f"{self.gw_url}/api/proposals/{proposal_id}/{action}",
                              json_body={"actor": actor, "reason": reason})
        return {"proposal": self._proposal_view(body["proposal"]), "outcome": body["outcome"],
                "decision": views.decision_from_record(body["outcome"])}

    async def decide_cycle(self, cycle_id: str, approve: bool, *, actor: str, reason: str | None) -> dict:
        body = await self._ok("GET", f"{self.gw_url}/api/proposals")
        matching = [p for p in body.get("items") or [] if views.cycle_of(p.get("correlation_id")) == cycle_id]
        if not matching:
            raise ApiError(404, f"Cycle {cycle_id} has no proposals")
        pending = [p for p in matching if p.get("status") == "pending"]
        if not pending:
            raise ApiError(409, f"Cycle {cycle_id} has no pending proposals")
        items = []
        for p in sorted(pending, key=lambda x: x.get("created_at") or ""):
            try:
                items.append(await self.decide(p["id"], approve, actor=actor, reason=reason))
            except ApiError as exc:
                if exc.status != 409:
                    raise
        return {"items": items, "count": len(items)}

    async def commands(self, query: dict[str, str]) -> dict:
        params = {k: v for k, v in query.items() if k in ("thing_id", "field", "status", "correlation_id",
                                                          "limit", "offset") and v}
        return await self._ok("GET", f"{self.gw_url}/api/commands", params=params)

    async def thread_view(self, thread_id: str) -> dict:
        if thread_id == "current":
            thread_id = self._scenario()["thread_id"]
        body = await self._ok("GET", f"{self.ext_url}/api/digital-thread/links",
                              params={"threadId": thread_id, "limit": "500"}, auth=True)
        parts = thread_id.split(":")
        return build_thread(thread_id, parts[1] if len(parts) >= 3 else None, list(body.get("items") or []))

    async def digital_thread(self, method: str, path: str, query: dict[str, str], body: Any) -> tuple[int, Any]:
        """Forward `/api/digital-thread/*` to extended-api verbatim."""
        status, data = await self._req(method, f"{self.ext_url}/api/digital-thread/{path}", params=dict(query),
                                       json_body=body if method == "POST" else None, auth=True)
        if status >= 500:
            raise ApiError(502, f"Upstream returned {status}")
        return status, data

    def passport(self, thing_id: str) -> dict:
        if thing_id not in schema.TWIN_BY_ID:
            raise ApiError(404, f"Unknown twin {thing_id}")
        return views.passport(thing_id, self.current_state(), interlocks=views.policy_interlocks(self.policy),
                              grafana_base=self._grafana_base)

    def health_components(self) -> dict:
        return dict(self.components)
