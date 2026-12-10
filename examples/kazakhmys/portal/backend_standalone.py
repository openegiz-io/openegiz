"""Standalone backend: one sandboxed plant per visitor (contract §2.3).

Each sandbox owns a `sim.engine.PlantEngine`, the IMPORTED Stage 2a `SafetyGate`
(`services/control-gateway/control_gateway`, zero duplicated gate rules), an in-memory
audit store (`command_log`) and an in-memory Digital Thread ledger. The gate writes
setpoints through an in-process OPC UA adapter that calls `engine.apply_setpoint`.

Nothing here talks to a plant DCS: the plant is the physics simulator.
"""

from __future__ import annotations

import asyncio
import logging
import math
import secrets
import time
import uuid
from collections import OrderedDict, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from control_gateway.audit_store import InMemoryAuditStore
from control_gateway.models import CommandAuditRecord, ControlMode, OpcUaReading, SetpointCommand, utc_iso
from control_gateway.policy import load_policy_file
from control_gateway.safety_gate import ProposalNotFoundError, ProposalStateError, SafetyGate

from kazakhmys.common import schema

from . import views
from .ledger import DigitalThreadLedger, LedgerError, ThreadWriter, build_thread

log = logging.getLogger("kazakhmys.portal.standalone")

SESSION_IDLE_S = 15 * 60
SUBSCRIBER_QUEUE = 512
ADVANCE_BROADCAST_S = 0.5  # snapshots during /api/sim/advance are batched to <= 2 Hz
CYCLE_MEMORY = 240

NODE_TO_KEY: dict[str, str] = {s.opcua_node: s.key for s in schema.SETPOINTS}


class ApiError(Exception):
    """Maps to the contract error body `{"error", "details"?}`."""

    def __init__(self, status: int, message: str, details: list | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.details = details


def default_engine_factory() -> Callable[[], Any]:
    from kazakhmys.sim.engine import PlantEngine  # sim-backend module (contract §2.2)

    return lambda: PlantEngine(seed=23, dt_s=1.0)


class SolveStats:
    """Process-wide rolling MPC solve-time statistics for `/health`."""

    def __init__(self) -> None:
        self._ms: deque[float] = deque(maxlen=200)
        self.solver: str | None = None

    def add(self, solver: str | None, ms: Any) -> None:
        val = views.finite(ms)
        if val is not None:
            self._ms.append(val)
        if solver:
            self.solver = solver

    def mean(self) -> float | None:
        return round(sum(self._ms) / len(self._ms), 1) if self._ms else None


class _NotifyingAuditStore(InMemoryAuditStore):
    """Stage 2a in-memory `command_log` that reports every appended row."""

    def __init__(self, on_append: Callable[[CommandAuditRecord], None]) -> None:
        super().__init__()
        self._on_append = on_append

    def append(self, record: CommandAuditRecord) -> CommandAuditRecord:
        stored = super().append(record)
        try:
            self._on_append(stored)
        except Exception:  # never let a listener break the gate
            log.exception("audit listener failed")
        return stored


class _EngineOpcUa:
    """In-process `OpcUaBackend`: gate writes land in `engine.apply_setpoint`."""

    def __init__(self, sandbox: "Sandbox") -> None:
        self._sb = sandbox

    @property
    def connected(self) -> bool:
        return True

    async def connect(self) -> None:
        return None

    async def disconnect(self) -> None:
        return None

    async def read_node(self, node_id: str) -> OpcUaReading:
        key = NODE_TO_KEY.get(node_id)
        if key is None:
            raise KeyError(f"Unknown OPC UA node {node_id}")
        now = utc_iso(self._sb.clock())
        value = self._sb.engine.setpoints().get(key)
        return OpcUaReading(node_id=node_id, value=value, source_timestamp=now, server_timestamp=now,
                            quality="GOOD", status_code="Good")

    async def write_node(self, node_id: str, value: float, data_type: str = "Double") -> None:
        key = NODE_TO_KEY.get(node_id)
        if key is None:
            raise KeyError(f"Unknown OPC UA node {node_id}")
        self._sb.engine.apply_setpoint(key, float(value))


class Sandbox:
    """One visitor's plant: engine + Safety Gate + command_log + Digital Thread ledger."""

    def __init__(self, sid: str, *, engine_factory: Callable[[], Any], policy_path: Path,
                 stats: SolveStats, grafana_base: str | None) -> None:
        self.sid = sid
        self._engine_factory = engine_factory
        self._policy_path = policy_path
        self._stats = stats
        self._grafana_base = grafana_base
        self.lock = asyncio.Lock()
        self.subscribers: set[asyncio.Queue] = set()
        self.seq = 0
        self.last_active = time.monotonic()
        self.error: str | None = None
        self._task: asyncio.Task | None = None
        self._build()

    # ------------------------------------------------------------------ lifecycle

    def _build(self) -> None:
        self.engine = self._engine_factory()
        self.policy = load_policy_file(self._policy_path)
        self.epoch = datetime.now(timezone.utc) - timedelta(seconds=float(self.engine.t_s))
        self.audit = _NotifyingAuditStore(self._on_audit)
        self.gate = SafetyGate(self.policy, self.audit, _EngineOpcUa(self), clock=self.clock)
        self.ledger = DigitalThreadLedger()
        self.thread = ThreadWriter(self.ledger, on_link=self._on_link)
        self.history = views.History()
        self.cycles: OrderedDict[str, dict] = OrderedDict()
        self.mpc_info: dict[str, Any] = {"last_cycle_id": None, "last_cycle_t_s": None, "solver": None,
                                         "solve_ms": None, "status": None}
        self.last_assay: dict | None = None
        self.work_order: str | None = None
        self._proposal_status: dict[str, str] = {}
        self._solving = False
        self._next_mpc_t = float(self.engine.t_s) + schema.MPC_CADENCE_S
        self._tick_ms = 0.0
        self.thread.start(self.engine.scenario, self.engine.scenario_started_at_s, lot_id=self._lot_id())
        self._observe(self.engine.twin_features())
        self.history.append(self.engine.t_s, self.engine.series())
        self.history.mark(self.engine.t_s, "scenario", self.engine.scenario)
        self.state = self._snapshot()

    def clock(self) -> datetime:
        return self.epoch + timedelta(seconds=float(self.engine.t_s))

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self._run(), name=f"km-sandbox-{self.sid[:6]}")

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
            self._task = None
        for q in list(self.subscribers):
            q.put_nowait(None)
        self.subscribers.clear()

    def touch(self) -> None:
        self.last_active = time.monotonic()

    async def _run(self) -> None:
        dt = 1.0
        next_at = time.monotonic() + dt
        while True:
            await asyncio.sleep(max(0.0, next_at - time.monotonic()))
            next_at += dt
            if next_at < time.monotonic() - 5 * dt:  # fell far behind (suspended host): resync
                next_at = time.monotonic() + dt
            try:
                async with self.lock:
                    await self.tick()
                    # Live 1 Hz stream; advance() calls tick() directly and batches its own
                    # snapshots to <= 2 Hz (ADVANCE_BROADCAST_S), so this is the only
                    # per-tick publish.
                    self.publish("snapshot", self.state)
                self.error = None
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # keep the sandbox alive; report via /health
                self.error = f"{type(exc).__name__}: {exc}"
                log.exception("sandbox tick failed")
            if self.subscribers:
                self.touch()

    # ------------------------------------------------------------------ pub/sub

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=SUBSCRIBER_QUEUE)
        self.subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self.subscribers.discard(q)

    def publish(self, event: str, data: Any) -> None:
        if not self.subscribers:
            return
        payload = views.sse_event(event, data, self.seq)
        for q in list(self.subscribers):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(payload)

    def hello(self) -> dict:
        return {"schema": "km.hello.v1", "backend": schema.BACKEND_STANDALONE, "simulated": True,
                "server_time": views.iso_now(), "seq": self.seq}

    # ------------------------------------------------------------------ gate hooks

    def _on_audit(self, record: CommandAuditRecord) -> None:
        decision = views.decision_from_record(record.to_dict())
        cycle_id = views.cycle_of(record.correlation_id)
        if cycle_id and decision["checks"]:
            self.thread.gate_decision(cycle_id, decision, t_s=self.engine.t_s, actor=record.actor)
        self.publish("command", decision)

    def _on_link(self, thread_id: str, link: dict, source_key: str, target_key: str) -> None:
        self.publish("thread", {"thread_id": thread_id, "link": link,
                                "source_key": source_key, "target_key": target_key})

    def _proposal_dict(self, proposal: Any) -> dict:
        return views.proposal_view(proposal.to_dict(), cycles=self.cycles, current=self.engine.setpoints())

    def _sync_proposals(self) -> None:
        """Emit `proposal` events for created or changed proposals (incl. TTL expiry)."""
        for p in self.gate.list_proposals():
            status = p.status.value
            if self._proposal_status.get(p.id) != status:
                self._proposal_status[p.id] = status
                self.publish("proposal", self._proposal_dict(p))

    # ------------------------------------------------------------------ helpers

    def _lot_id(self) -> str:
        lot = getattr(self.engine, "lot_id", None)
        if isinstance(lot, str) and lot:
            return lot
        feats = self.engine.twin_features().get(schema.thing_id("concentrate-lot-active")) or {}
        lot = feats.get("lot_id")
        if isinstance(lot, str) and lot:
            return lot
        return f"LOT-{int(float(self.engine.t_s) // schema.LAB_SAMPLE_PERIOD_S) + 1:04d}"

    def _observe(self, features: dict[str, dict]) -> None:
        """Feed watchdog + interlock cache (every twin; allowlisted twins are a subset)."""
        now = self.clock()
        for thing_id, values in features.items():
            if isinstance(values, dict):
                self.gate.record_observation(thing_id, dict(values), now)
        for thing_id in self.policy.allowlist:
            if thing_id not in features:
                self.gate.record_observation(thing_id, {}, now)

    def _pending(self) -> list[Any]:
        return self.gate.list_proposals(status="pending")

    @property
    def mode(self) -> str:
        return self.gate.policy.default_mode.value

    def _remember_cycle(self, result: dict, current: dict[str, float]) -> None:
        self.cycles[result["cycle_id"]] = {"predicted": result.get("predicted"), "current": current,
                                           "t_s": result.get("t_s"), "moves": result.get("moves", [])}
        while len(self.cycles) > CYCLE_MEMORY:
            self.cycles.popitem(last=False)

    # ------------------------------------------------------------------ tick

    async def tick(self) -> None:
        t0 = time.perf_counter()
        eng = self.engine
        await asyncio.to_thread(eng.step)
        t_s = float(eng.t_s)
        self._observe(eng.twin_features())
        if t_s + 1e-6 >= self._next_mpc_t:
            self._next_mpc_t = t_s + schema.MPC_CADENCE_S
            await self._run_mpc(t_s)
        for assay in eng.drain_assays() or []:
            assay = dict(assay)
            link = self.thread.assay(assay, t_s=t_s)
            assay["thread_link_id"] = link["id"] if link else assay.get("thread_link_id")
            self.last_assay = views.clean_json(assay)
            self.publish("assay", self.last_assay)
        self._maintenance(t_s)
        self.history.append(t_s, eng.series())
        self._sync_proposals()
        self._tick_ms = (time.perf_counter() - t0) * 1000.0
        self.state = self._snapshot()

    async def _run_mpc(self, t_s: float) -> None:
        if self.mode == schema.MODE_ADVISORY and self._pending():
            return
        bounds = views.effective_bounds(self.gate.active_interlocks_snapshot())
        current = dict(self.engine.setpoints())
        self._solving = True
        try:
            result = await asyncio.to_thread(self.engine.mpc_cycle, effective_bounds=bounds)
        finally:
            self._solving = False
        cycle_id = str(result.get("cycle_id"))
        self._remember_cycle(result, current)
        self.mpc_info = {"last_cycle_id": cycle_id, "last_cycle_t_s": views.finite(result.get("t_s")) or t_s,
                         "solver": result.get("solver"), "solve_ms": views.finite(result.get("solve_ms")),
                         "status": result.get("status")}
        self._stats.add(result.get("solver"), result.get("solve_ms"))
        moves = result.get("moves") or []
        if moves:
            self.thread.mpc_proposed(cycle_id, t_s=t_s, detail={
                "solver": result.get("solver"), "status": result.get("status"),
                "predicted": result.get("predicted"), "moves": len(moves)})
        for move in moves:
            key = move.get("key") or f"{schema.short_name(move['thing_id'])}.{move['field']}"
            spec = schema.SETPOINT_BY_KEY.get(key)
            if spec is None:
                continue
            cmd = SetpointCommand(thing_id=spec.thing_id, field=spec.field, value=float(move["value"]),
                                  correlation_id=f"{cycle_id}:{key}", requested_by=schema.GATE_ACTOR_MPC,
                                  source="mpc", reason=f"MPC {cycle_id}")
            await self.gate.handle_setpoint_command(cmd)

    def _maintenance(self, t_s: float) -> None:
        if self.engine.scenario != schema.SCENARIO_PUMP_WEAR:
            return
        diag = self.engine.diagnostics() or {}
        pb = diag.get("pump_bearing") or {}
        derate = any(i.get("name", "").startswith("pump_bearing") for i in self.gate.active_interlocks_snapshot())
        if pb.get("anomaly") or derate:
            wo = self.thread.maintenance(t_s=t_s, wo_id=pb.get("maintenance_order"), detail={
                "rul_h": views.finite(pb.get("rul_h")), "vib_mm_s": views.finite(pb.get("vib_mm_s"))})
            if wo:
                self.work_order = wo

    # ------------------------------------------------------------------ snapshot

    def _snapshot(self) -> dict:
        eng = self.engine
        gate = self.gate
        feats = eng.twin_features()
        mode = self.mode
        ks = gate.kill_switch
        active = gate.active_interlocks_snapshot()
        bounds = views.effective_bounds(active)
        pending = len(self._pending())
        stale = [tid for tid, w in gate.watchdog_snapshot().items() if w.get("stale")]
        series = eng.series()
        mstate = views.mpc_state(mode=mode, kill_switch=ks.engaged, pending=pending, solving=self._solving)
        lag_ms = round(min(1000.0, self._tick_ms), 1)
        if hasattr(eng, "set_control_context"):  # keeps engine-side twin features consistent
            eng.set_control_context(mode=mode, kill_switch_engaged=ks.engaged, mpc_state=mstate, sync_lag_ms=lag_ms)
            feats = eng.twin_features()

        twins = views.dti_twins_view(feats)
        mpc_tid = schema.thing_id("mpc-controller-01")
        twins[mpc_tid].update({"control_mode": mode, "kill_switch_engaged": ks.engaged, "state": mstate,
                               "sync_lag_ms": lag_ms, "mpc_solve_ms": self.mpc_info.get("solve_ms")})
        twins[schema.thing_id("plant-01")]["control_mode"] = mode

        diag = views.clean_json(eng.diagnostics() or {})
        pb = diag.get("pump_bearing")
        if isinstance(pb, dict) and not pb.get("maintenance_order") and self.work_order:
            pb["maintenance_order"] = f"wo:{self.work_order}"

        residuals = views.assay_residuals(self.last_assay)
        sync = {tid: {"syncLagMs": lag_ms, "status": "healthy", "residuals": residuals.get(tid, [])}
                for tid in views.DTI_TWIN_IDS}
        started = float(eng.scenario_started_at_s)
        self.seq += 1
        return {
            "schema": "km.state.v1",
            "seq": self.seq,
            "ts": self.clock().isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "t_s": float(eng.t_s),
            "backend": schema.BACKEND_STANDALONE,
            "simulated": True,
            "mode": mode,
            "kill_switch": ks.to_dict(),
            "scenario": {"id": eng.scenario, "started_at_s": started, "elapsed_s": float(eng.t_s) - started,
                         "thread_id": schema.thread_id_for(eng.scenario, started)},
            "kpis": views.kpis_view(series),
            "setpoints": views.setpoints_view(eng.setpoints(), feats, bounds),
            "twins": twins,
            "baseline_monitor": {k: views.finite((series.get("baseline_monitor") or {}).get(k))
                                 for k in schema.HISTORY_SERIES},
            "limits": views.clean_json(eng.limits()),
            "gate": {"active_interlocks": views.clean_json(active), "pending_proposals": pending,
                     "watchdog_stale": stale,
                     "connections": {"mqtt": False, "opcua": True, "db": True, "transport": "in-process"}},
            "mpc": {**self.mpc_info, "state": mstate},
            "diagnostics": diag,
            "sync": sync,
            "last_assay": self.last_assay,
        }

    def refresh(self, *, broadcast: bool = True) -> dict:
        self._sync_proposals()
        self.state = self._snapshot()
        if broadcast:
            self.publish("snapshot", self.state)
        return self.state

    # ------------------------------------------------------------------ operations (call under lock)

    def set_mode(self, mode: str, *, actor: str, reason: str | None, broadcast: bool = True) -> dict:
        try:
            cm = ControlMode(str(mode).upper())
        except ValueError as exc:
            raise ApiError(400, f"Invalid mode {mode!r}; expected MONITOR, ADVISORY, or AUTO") from exc
        record = self.gate.set_mode(cm, actor=actor, reason=reason)
        if cm != ControlMode.ADVISORY:
            for p in self._pending():
                try:
                    self.gate.reject_proposal(p.id, actor="portal-server", reason=f"mode changed to {cm.value}")
                except (ProposalNotFoundError, ProposalStateError):
                    pass
        self.history.mark(self.engine.t_s, "mode", cm.value)
        self.refresh(broadcast=broadcast)
        return {"default_mode": self.gate.policy.default_mode.value,
                "twin_modes": {k: v.value for k, v in sorted(self.gate.policy.twin_modes.items())},
                "audit": record.to_dict()}

    def set_kill_switch(self, engaged: Any, *, actor: str, reason: str | None) -> dict:
        if not isinstance(engaged, bool):
            raise ApiError(400, "Field 'engaged' must be a boolean")
        record = self.gate.set_kill_switch(engaged, actor=actor, reason=reason)
        self.history.mark(self.engine.t_s, "kill_switch", engaged)
        self.refresh()
        return {"kill_switch": self.gate.kill_switch.to_dict(), "audit": record.to_dict()}

    def set_scenario(self, scenario_id: Any, *, broadcast: bool = True) -> dict:
        if scenario_id not in schema.SCENARIO_IDS:
            raise ApiError(400, f"Unknown scenario {scenario_id!r}", [{"field": "scenario_id",
                                                                      "allowed": list(schema.SCENARIO_IDS)}])
        self.engine.set_scenario(scenario_id)
        self.work_order = None
        self.thread.start(scenario_id, self.engine.scenario_started_at_s, lot_id=self._lot_id())
        self.history.mark(self.engine.t_s, "scenario", scenario_id)
        state = self.refresh(broadcast=broadcast)
        return {"scenario": state["scenario"]}

    async def post_setpoint(self, key: Any, value: Any, *, actor: str, reason: str | None) -> dict:
        spec = schema.SETPOINT_BY_KEY.get(key) if isinstance(key, str) else None
        if spec is None:
            raise ApiError(400, f"Unknown setpoint key {key!r}", [{"field": "key",
                                                                  "allowed": list(schema.SETPOINT_BY_KEY)}])
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ApiError(400, "Field 'value' must be a finite number")
        cmd = SetpointCommand(thing_id=spec.thing_id, field=spec.field, value=float(value),
                              correlation_id=f"op-{uuid.uuid4().hex[:12]}:{key}", requested_by=actor,
                              source="http", reason=reason or "Operator setpoint")
        record = await self.gate.handle_setpoint_command(cmd)
        self.refresh()
        return views.decision_from_record(record.to_dict())

    def list_proposals(self, *, status: str | None, thing_id: str | None) -> dict:
        items = [self._proposal_dict(p) for p in self.gate.list_proposals(status=status, thing_id=thing_id)]
        return {"items": items, "count": len(items)}

    def _find_proposal(self, proposal_id: str) -> Any:
        for p in self.gate.list_proposals():
            if p.id == proposal_id:
                return p
        raise ApiError(404, f"Proposal {proposal_id} not found")

    async def decide(self, proposal_id: str, approve: bool, *, actor: str, reason: str | None,
                     refresh: bool = True) -> dict:
        p = self._find_proposal(proposal_id)
        cycle_id = views.cycle_of(p.correlation_id)
        if cycle_id and p.status.value == "pending":
            self.thread.mpc_proposed(cycle_id, t_s=self.engine.t_s, actor=actor, operator=True,
                                     detail={"operator_action": "approve" if approve else "reject"})
        try:
            if approve:
                proposal, record = await self.gate.approve_proposal(proposal_id, actor=actor, reason=reason)
            else:
                proposal, record = self.gate.reject_proposal(proposal_id, actor=actor, reason=reason)
        except ProposalNotFoundError as exc:
            raise ApiError(404, f"Proposal {proposal_id} not found") from exc
        except ProposalStateError as exc:
            raise ApiError(409, str(exc)) from exc
        if refresh:
            self.refresh()
        return {"proposal": self._proposal_dict(proposal), "outcome": record.to_dict(),
                "decision": views.decision_from_record(record.to_dict())}

    async def decide_cycle(self, cycle_id: str, approve: bool, *, actor: str, reason: str | None) -> dict:
        matching = [p for p in self.gate.list_proposals() if views.cycle_of(p.correlation_id) == cycle_id]
        if not matching:
            raise ApiError(404, f"Cycle {cycle_id} has no proposals")
        pending = sorted((p for p in matching if p.status.value == "pending"), key=lambda p: p.created_at)
        if not pending:
            raise ApiError(409, f"Cycle {cycle_id} has no pending proposals")
        items = []
        for p in pending:
            try:
                items.append(await self.decide(p.id, approve, actor=actor, reason=reason, refresh=False))
            except ApiError as exc:
                if exc.status != 409:
                    raise
        self.refresh()
        return {"items": items, "count": len(items)}

    def commands(self, query: dict[str, str]) -> dict:
        limit = _int_param(query.get("limit"), 50, 1, 500)
        offset = _int_param(query.get("offset"), 0, 0, 100000)
        items, total = self.audit.query(thing_id=query.get("thing_id") or None, field=query.get("field") or None,
                                        status=query.get("status") or None,
                                        correlation_id=query.get("correlation_id") or None,
                                        limit=limit, offset=offset)
        return {"items": [r.to_dict() for r in items], "total": total, "limit": limit, "offset": offset}

    def thread_view(self, thread_id: str) -> dict:
        if thread_id == "current":
            thread_id = self.thread.thread_id or schema.thread_id_for(self.engine.scenario,
                                                                      self.engine.scenario_started_at_s)
        links = self.ledger.thread_links(thread_id)
        if not links and thread_id != self.thread.thread_id:
            raise ApiError(404, f"Thread {thread_id} not found")
        parts = thread_id.split(":")
        scenario = parts[1] if len(parts) >= 3 else None
        return build_thread(thread_id, scenario, links)

    def digital_thread(self, action: str, query: dict[str, str], body: dict | None = None,
                       twin_id: str | None = None) -> dict:
        try:
            if action == "links":
                return self.ledger.list_links(query)
            if action == "events":
                return self.ledger.list_events(query)
            if action == "lineage":
                return self.ledger.lineage(twin_id or "", query)
            if action == "validate":
                tid = (body or {}).get("threadId") or query.get("threadId")
                tid = tid.strip() if isinstance(tid, str) and tid.strip() else None
                actor = (body or {}).get("actor") or schema.GATE_ACTOR_PORTAL
                return self.ledger.validate(tid, actor=str(actor))
        except LedgerError as exc:
            raise ApiError(400, str(exc), exc.details or None) from exc
        raise ApiError(404, "Unknown digital-thread route")

    def passport(self, thing_id: str) -> dict:
        if thing_id not in schema.TWIN_BY_ID:
            raise ApiError(404, f"Unknown twin {thing_id}")
        interlocks = views.policy_interlocks(self.policy)
        return views.passport(thing_id, self.state, interlocks=interlocks, grafana_base=self._grafana_base)

    async def reset(self) -> dict:
        seq = self.seq
        self._build()
        self.seq = max(self.seq, seq + 1)
        self.state["seq"] = self.seq
        self.publish("snapshot", self.state)
        return self.state

    async def advance(self, seconds: Any) -> dict:
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not math.isfinite(seconds):
            raise ApiError(400, "Field 'seconds' must be a number")
        n = int(seconds)
        if n < 1 or n > schema.SIM_ADVANCE_MAX_S:
            raise ApiError(400, f"Field 'seconds' must be within 1..{schema.SIM_ADVANCE_MAX_S}")
        last = time.monotonic()
        for _ in range(n):
            await self.tick()
            if time.monotonic() - last >= ADVANCE_BROADCAST_S:
                last = time.monotonic()
                self.publish("snapshot", self.state)
        self.publish("snapshot", self.state)
        return self.state

    async def prepare(self, body: dict[str, Any]) -> dict:
        reset = body.get("reset", False)
        if not isinstance(reset, bool):
            raise ApiError(400, "Field 'reset' must be a boolean")
        raw_steps = body.get("steps")
        if raw_steps is None:
            raw_steps = []
        if not isinstance(raw_steps, list) or len(raw_steps) > 8:
            raise ApiError(400, "Field 'steps' must be a list of at most 8 steps")
        parsed: list[tuple[str | None, str | None, int]] = []
        total_s = 0
        max_total = schema.SIM_ADVANCE_MAX_S * 2
        for item in raw_steps:
            if not isinstance(item, dict):
                raise ApiError(400, "Each entry in 'steps' must be an object")
            sc = item.get("scenario")
            if sc is not None and sc not in schema.SCENARIO_IDS:
                raise ApiError(400, f"Unknown scenario {sc!r}", [{"field": "scenario",
                                                                  "allowed": list(schema.SCENARIO_IDS)}])
            mode = item.get("mode")
            if mode is not None:
                try:
                    mode = ControlMode(str(mode).upper()).value
                except ValueError as exc:
                    raise ApiError(400, f"Invalid mode {mode!r}; expected MONITOR, ADVISORY, or AUTO") from exc
            adv = item.get("advance_s", 0)
            if isinstance(adv, bool) or not isinstance(adv, (int, float)) or not math.isfinite(adv):
                raise ApiError(400, "Field 'advance_s' must be a number")
            n = int(adv)
            if n < 0 or n > schema.SIM_ADVANCE_MAX_S:
                raise ApiError(400, f"Field 'advance_s' must be within 0..{schema.SIM_ADVANCE_MAX_S}")
            total_s += n
            if total_s > max_total:
                raise ApiError(400, f"Total 'advance_s' must be <= {max_total}")
            parsed.append((sc, mode, n))
        hist_raw = body.get("history_window_s")
        hist_window: int | None = None
        if hist_raw is not None:
            try:
                hist_window = views.parse_window(str(hist_raw))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from exc
        include_thread = bool(body.get("include_thread", False))

        prev_seq = self.seq
        if reset:
            self._build()
        mode_at_s: float | None = None
        for sc, mode, n in parsed:
            if sc is not None:
                self.set_scenario(sc, broadcast=False)
            if mode is not None:
                mode_at_s = float(self.engine.t_s)
                self.set_mode(mode, actor=schema.GATE_ACTOR_PORTAL, reason="Tour prepare", broadcast=False)
            for _ in range(n):
                await self.tick()
        self.seq = max(self.seq, prev_seq)
        state = self.refresh(broadcast=True)
        out: dict[str, Any] = {"state": state, "mode_at_s": mode_at_s}
        if hist_window is not None:
            out["history"] = self.history.view(hist_window)
        if include_thread:
            out["thread"] = self.thread_view("current")
        return out


def _int_param(raw: str | None, default: int, lo: int, hi: int) -> int:
    if raw is None or raw == "":
        return default
    try:
        val = int(raw)
    except ValueError as exc:
        raise ApiError(400, f"Invalid integer parameter: {raw}") from exc
    if val < lo:
        raise ApiError(400, f"Parameter must be >= {lo}")
    return min(val, hi)


class SessionManager:
    """`km_session` cookie -> Sandbox, LRU-evicted when idle > 15 min or above the cap."""

    def __init__(self, *, engine_factory: Callable[[], Any], policy_path: Path, max_sessions: int,
                 grafana_base: str | None, idle_s: float = SESSION_IDLE_S) -> None:
        self._factory = engine_factory
        self._policy_path = policy_path
        self._max = max(1, int(max_sessions))
        self._idle_s = idle_s
        self._grafana_base = grafana_base
        self.stats = SolveStats()
        self.sessions: OrderedDict[str, Sandbox] = OrderedDict()
        self._sweeper: asyncio.Task | None = None

    def __len__(self) -> int:
        return len(self.sessions)

    def get(self, sid: str | None) -> Sandbox | None:
        if not sid:
            return None
        sb = self.sessions.get(sid)
        if sb is not None:
            self.sessions.move_to_end(sid)
            sb.touch()
        return sb

    async def create(self) -> Sandbox:
        while len(self.sessions) >= self._max:
            _sid, old = self.sessions.popitem(last=False)
            await old.stop()
        sid = secrets.token_hex(16)
        sb = Sandbox(sid, engine_factory=self._factory, policy_path=self._policy_path, stats=self.stats,
                     grafana_base=self._grafana_base)
        self.sessions[sid] = sb
        sb.start()
        return sb

    def start(self) -> None:
        if self._sweeper is None:
            self._sweeper = asyncio.get_running_loop().create_task(self._sweep(), name="km-session-sweeper")

    async def _sweep(self) -> None:
        while True:
            await asyncio.sleep(30)
            now = time.monotonic()
            for sid, sb in list(self.sessions.items()):
                if not sb.subscribers and now - sb.last_active > self._idle_s:
                    self.sessions.pop(sid, None)
                    await sb.stop()

    async def close(self) -> None:
        if self._sweeper is not None:
            self._sweeper.cancel()
            self._sweeper = None
        for sb in list(self.sessions.values()):
            await sb.stop()
        self.sessions.clear()

    def errors(self) -> list[str]:
        return [sb.error for sb in self.sessions.values() if sb.error]
