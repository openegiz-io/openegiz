"""In-memory Digital Thread ledger and `km.thread.v1` DAG builder (contract §3.7).

The ledger mirrors the Stage 2a extended-api Digital Thread routes (`DigitalThreadLink`,
`DigitalThreadEvent`, lineage BFS, validate) so standalone mode answers with the same
shapes. A twin "exists" for validation iff it is one of `schema.TWIN_IDS`.

`ThreadWriter` applies the showcase write rules (scenario start, first MPC cycles, gate
decisions, actuation, assay verification, maintenance). It is used by the standalone
sandbox; live mode builds the same DAG from extended-api links with `build_thread`.
"""

from __future__ import annotations

import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable

from kazakhmys.common import schema

MAX_LINKS_PER_THREAD = 60
MPC_CYCLES_PER_THREAD = 3
DEFAULT_LIMIT = 100
MAX_LIMIT = 500
DEFAULT_MAX_DEPTH = 6
MAX_DEPTH_CAP = 20

# Twin / storeRef per node kind (contract §3.7 table).
KIND_TWIN: dict[str, str] = {
    "dtp_flowsheet": "dtp-flowsheet-v1",
    "ore_lot": "ore-blend-current",
    "mpc_proposal": "mpc-controller-01",
    "gate_decision": "mpc-controller-01",
    "lab_assay": "concentrate-lot-active",
    "concentrate_lot": "concentrate-lot-active",
    "maintenance_order": "pump-01",
}


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def node_key(twin_id: str, store_ref: str | None) -> str:
    return f"{twin_id}#{store_ref}" if store_ref else twin_id


class LedgerError(ValueError):
    """Invalid Digital Thread request (maps to HTTP 400)."""

    def __init__(self, message: str, details: list[dict] | None = None) -> None:
        super().__init__(message)
        self.details = details or []


def _parse_limit(raw: Any, default: int, lo: int, hi: int, name: str) -> int:
    if raw is None or raw == "":
        return default
    text = str(raw).strip()
    if not text.isdigit():
        raise LedgerError(f"Query parameter '{name}' must be a positive integer")
    val = int(text)
    if val < lo:
        raise LedgerError(f"Query parameter '{name}' must be >= {lo}")
    return min(val, hi)


class DigitalThreadLedger:
    """Append-only link + event store with extended-api compatible queries."""

    def __init__(self, *, known_twins: tuple[str, ...] = schema.TWIN_IDS) -> None:
        self._links: list[dict] = []
        self._events: list[dict] = []
        self._known = set(known_twins)

    # ------------------------------------------------------------------ writes

    def create_link(
        self,
        *,
        thread_id: str,
        source_twin_id: str,
        target_twin_id: str,
        source_stage: str,
        target_stage: str,
        relation_type: str,
        source_store_ref: str | None = None,
        target_store_ref: str | None = None,
        metadata: dict | None = None,
        actor: str = "service",
    ) -> dict:
        issues = []
        for name, val in (("threadId", thread_id), ("sourceTwinId", source_twin_id),
                          ("targetTwinId", target_twin_id), ("relationType", relation_type)):
            if not isinstance(val, str) or not val.strip():
                issues.append({"field": name, "message": "must be a non-empty string"})
        for name, val in (("sourceStage", source_stage), ("targetStage", target_stage)):
            if val not in schema.THREAD_STAGES:
                issues.append({"field": name, "message": f"must be one of: {', '.join(schema.THREAD_STAGES)}"})
        if issues:
            raise LedgerError("Invalid Digital Thread link payload", issues)
        now = iso_now()
        link: dict[str, Any] = {
            "id": str(uuid.uuid4()),
            "threadId": thread_id,
            "sourceTwinId": source_twin_id,
            "targetTwinId": target_twin_id,
            "sourceStage": source_stage,
            "targetStage": target_stage,
            "relationType": relation_type,
        }
        if source_store_ref:
            link["sourceStoreRef"] = source_store_ref
        if target_store_ref:
            link["targetStoreRef"] = target_store_ref
        if metadata is not None:
            link["metadata"] = dict(metadata)
        link["createdAt"] = now
        link["actor"] = actor
        self._links.append(link)
        self._events.append({
            "id": str(uuid.uuid4()),
            "eventType": "link_created",
            "threadId": thread_id,
            "linkId": link["id"],
            "actor": actor,
            "createdAt": now,
            "details": {
                "sourceTwinId": source_twin_id,
                "targetTwinId": target_twin_id,
                "sourceStage": source_stage,
                "targetStage": target_stage,
                "relationType": relation_type,
            },
        })
        return dict(link)

    # ------------------------------------------------------------------ reads

    def thread_links(self, thread_id: str) -> list[dict]:
        """Links of one thread in creation order (oldest first)."""
        return [dict(link) for link in self._links if link["threadId"] == thread_id]

    def list_links(self, query: dict[str, str]) -> dict:
        thread_id = (query.get("threadId") or "").strip() or None
        twin_id = (query.get("twinId") or "").strip() or None
        relation = (query.get("relationType") or "").strip() or None
        stage = (query.get("stage") or "").strip() or None
        if stage and stage not in schema.THREAD_STAGES:
            raise LedgerError(
                f"Invalid stage '{stage}'; must be one of: {', '.join(schema.THREAD_STAGES)}")
        limit = _parse_limit(query.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT, "limit")
        items = list(reversed(self._links))
        if thread_id:
            items = [x for x in items if x["threadId"] == thread_id]
        if twin_id:
            items = [x for x in items if twin_id in (x["sourceTwinId"], x["targetTwinId"])]
        if stage:
            items = [x for x in items if stage in (x["sourceStage"], x["targetStage"])]
        if relation:
            items = [x for x in items if x["relationType"] == relation]
        items = [dict(x) for x in items[:limit]]
        return {"items": items, "count": len(items), "limit": limit}

    def list_events(self, query: dict[str, str]) -> dict:
        thread_id = (query.get("threadId") or "").strip() or None
        event_type = (query.get("eventType") or "").strip() or None
        limit = _parse_limit(query.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT, "limit")
        items = list(reversed(self._events))
        if thread_id:
            items = [x for x in items if x.get("threadId") == thread_id]
        if event_type:
            items = [x for x in items if x["eventType"] == event_type]
        items = [dict(x) for x in items[:limit]]
        return {"items": items, "count": len(items), "limit": limit}

    def lineage(self, root: str, query: dict[str, str]) -> dict:
        root = (root or "").strip()
        if not root:
            raise LedgerError("twinId path parameter is required")
        direction = (query.get("direction") or "both").strip().lower()
        if direction not in ("upstream", "downstream", "both"):
            raise LedgerError(f"Invalid direction '{direction}'; expected upstream, downstream, or both")
        max_depth = _parse_limit(query.get("maxDepth"), DEFAULT_MAX_DEPTH, 1, MAX_DEPTH_CAP, "maxDepth")

        def adjacent(twin: str) -> list[dict]:
            if direction == "downstream":
                return [x for x in self._links if x["sourceTwinId"] == twin]
            if direction == "upstream":
                return [x for x in self._links if x["targetTwinId"] == twin]
            return [x for x in self._links if twin in (x["sourceTwinId"], x["targetTwinId"])]

        nodes: dict[str, dict] = {root: {"twinId": root, "depth": 0, "stages": set()}}
        seen: set[str] = set()
        edges: list[dict] = []
        queue: deque[tuple[str, int]] = deque([(root, 0)])
        truncated = False
        while queue:
            twin, depth = queue.popleft()
            for link in adjacent(twin):
                neighbours = []
                if direction in ("downstream", "both") and link["sourceTwinId"] == twin:
                    neighbours.append(link["targetTwinId"])
                if direction in ("upstream", "both") and link["targetTwinId"] == twin:
                    neighbours.append(link["sourceTwinId"])
                if not neighbours:
                    continue
                if depth >= max_depth:
                    if link["id"] not in seen:
                        truncated = True
                    continue
                if link["id"] not in seen:
                    seen.add(link["id"])
                    edges.append(dict(link))
                if link["sourceTwinId"] in nodes:
                    nodes[link["sourceTwinId"]]["stages"].add(link["sourceStage"])
                if link["targetTwinId"] in nodes:
                    nodes[link["targetTwinId"]]["stages"].add(link["targetStage"])
                for nb in neighbours:
                    if nb not in nodes:
                        stages = set()
                        if nb == link["sourceTwinId"]:
                            stages.add(link["sourceStage"])
                        if nb == link["targetTwinId"]:
                            stages.add(link["targetStage"])
                        nodes[nb] = {"twinId": nb, "depth": depth + 1, "stages": stages}
                        queue.append((nb, depth + 1))
                    else:
                        if nb == link["sourceTwinId"]:
                            nodes[nb]["stages"].add(link["sourceStage"])
                        if nb == link["targetTwinId"]:
                            nodes[nb]["stages"].add(link["targetStage"])
        out_nodes = sorted(nodes.values(), key=lambda n: (n["depth"], n["twinId"]))
        return {
            "rootTwinId": root,
            "direction": direction,
            "maxDepth": max_depth,
            "truncated": truncated,
            "nodes": [{"twinId": n["twinId"], "depth": n["depth"], "stages": sorted(n["stages"])} for n in out_nodes],
            "edges": edges,
        }

    def validate(self, thread_id: str | None, actor: str = "service") -> dict:
        links = [x for x in self._links if not thread_id or x["threadId"] == thread_id]
        missing_source, missing_target = [], []
        valid = 0
        for link in links:
            broken = False
            if link["sourceTwinId"] not in self._known:
                broken = True
                missing_source.append({"linkId": link["id"], "threadId": link["threadId"],
                                       "sourceTwinId": link["sourceTwinId"]})
            if link["targetTwinId"] not in self._known:
                broken = True
                missing_target.append({"linkId": link["id"], "threadId": link["threadId"],
                                       "targetTwinId": link["targetTwinId"]})
            if not broken:
                valid += 1
        validated_at = iso_now()
        result = {
            "threadId": thread_id or None,
            "checkedLinks": len(links),
            "validLinks": valid,
            "brokenLinks": len(links) - valid,
            "missingSource": missing_source,
            "missingTarget": missing_target,
            "forbiddenOrError": [],
            "validatedAt": validated_at,
        }
        event = {
            "id": str(uuid.uuid4()),
            "eventType": "validation_run",
            "actor": actor,
            "createdAt": validated_at,
            "details": {
                "checkedLinks": len(links),
                "validLinks": valid,
                "brokenLinks": len(links) - valid,
                "missingSourceCount": len(missing_source),
                "missingTargetCount": len(missing_target),
                "forbiddenOrErrorCount": 0,
            },
        }
        if thread_id:
            event["threadId"] = thread_id
        self._events.append(event)
        return result


# --------------------------------------------------------------------------- DAG builder


def build_thread(thread_id: str, scenario_id: str | None, links: list[dict]) -> dict:
    """Assemble `km.thread.v1` from extended-api shaped links (any order)."""
    ordered = sorted(links, key=lambda x: (x.get("createdAt") or ""))
    nodes: dict[str, dict] = {}
    edges: list[dict] = []
    relations = schema.THREAD_RELATIONS

    def add_node(twin: str, ref: str | None, kind: str | None, stage: str, created: str, meta: dict) -> str:
        key = node_key(twin, ref)
        if key not in nodes:
            nodes[key] = {"key": key, "kind": kind, "twin_id": twin, "stage": stage,
                          "store_ref": ref, "created_at": created, "meta": meta}
        elif meta:
            merged = dict(nodes[key]["meta"])
            merged.update(meta)
            nodes[key]["meta"] = merged
        return key

    for link in ordered:
        md = link.get("metadata") or {}
        rel = relations.get(link.get("relationType", ""))
        s_kind = md.get("source_kind") or (rel[0] if rel else None)
        t_kind = md.get("target_kind") or (rel[1] if rel else None)
        detail = {k: v for k, v in md.items() if k not in ("source_kind", "target_kind")}
        created = link.get("createdAt") or ""
        s_key = add_node(link["sourceTwinId"], link.get("sourceStoreRef"), s_kind,
                         link.get("sourceStage", ""), created, {})
        t_key = add_node(link["targetTwinId"], link.get("targetStoreRef"), t_kind,
                         link.get("targetStage", ""), created, detail)
        edges.append({"id": link.get("id"), "source": s_key, "target": t_key,
                      "relation_type": link.get("relationType"), "created_at": created})
    if scenario_id is None:
        parts = thread_id.split(":")
        scenario_id = parts[1] if len(parts) >= 3 else None
    return {
        "schema": "km.thread.v1",
        "thread_id": thread_id,
        "scenario_id": scenario_id,
        "nodes": list(nodes.values()),
        "edges": edges,
        "links": ordered,
    }


# --------------------------------------------------------------------------- write rules


class ThreadWriter:
    """Applies the contract §3.7 write rules for one sandbox.

    `on_link(thread_id, link, source_key, target_key)` is called for every appended link
    (the server turns it into an SSE `thread` event).
    """

    def __init__(self, ledger: DigitalThreadLedger,
                 on_link: Callable[[str, dict, str, str], None] | None = None) -> None:
        self.ledger = ledger
        self._on_link = on_link
        self.thread_id: str | None = None
        self.scenario_id: str = schema.SCENARIO_NORMAL
        self.started_at_s: float = 0.0
        self._disturbance_key: tuple[str, str] | None = None
        self._mpc_cycles: list[str] = []  # cycle ids that got an mpc_proposed link
        self._edge_keys: set[tuple[str, str, str]] = set()
        self._count = 0
        self._pending_verify: tuple[str, str, str] | None = None  # (twin, store_ref, correlation)
        self._maintenance_written = False
        self._wo_seq = 0

    # ------------------------------------------------------------------ helpers

    def _write(self, relation: str, src: tuple[str, str], tgt: tuple[str, str], *, t_s: float,
               actor: str, detail: dict | None = None) -> dict | None:
        if self.thread_id is None or self._count >= MAX_LINKS_PER_THREAD:
            return None
        s_kind, t_kind, s_stage, t_stage = schema.THREAD_RELATIONS[relation]
        s_twin, s_ref = src
        t_twin, t_ref = tgt
        edge = (relation, node_key(s_twin, s_ref), node_key(t_twin, t_ref))
        if edge in self._edge_keys:
            return None
        metadata = {"source_kind": s_kind, "target_kind": t_kind, "scenario_id": self.scenario_id,
                    "t_s": round(float(t_s), 1)}
        if detail:
            metadata.update(detail)
        link = self.ledger.create_link(
            thread_id=self.thread_id, source_twin_id=s_twin, target_twin_id=t_twin,
            source_stage=s_stage, target_stage=t_stage, relation_type=relation,
            source_store_ref=s_ref, target_store_ref=t_ref, metadata=metadata, actor=actor)
        self._edge_keys.add(edge)
        self._count += 1
        if self._on_link is not None:
            self._on_link(self.thread_id, link, edge[1], edge[2])
        return link

    @staticmethod
    def _tid(short: str) -> str:
        return schema.thing_id(short)

    @property
    def is_disturbance(self) -> bool:
        return self.scenario_id in schema.DISTURBANCE_SCENARIOS

    # ------------------------------------------------------------------ rules

    def start(self, scenario_id: str, started_at_s: float, *, lot_id: str) -> None:
        """Scenario start → `instantiated_from_design` (+ `disturbance_observed`)."""
        self.scenario_id = scenario_id
        self.started_at_s = float(started_at_s)
        self.thread_id = schema.thread_id_for(scenario_id, started_at_s)
        self._disturbance_key = None
        self._mpc_cycles = []
        self._edge_keys = set()
        self._count = 0
        self._pending_verify = None
        self._maintenance_written = False
        ore = (self._tid("ore-blend-current"), f"ore-lot:{lot_id}")
        self._write("instantiated_from_design",
                    (self._tid("dtp-flowsheet-v1"), "dtp:flowsheet:v1"), ore,
                    t_s=started_at_s, actor=schema.GATE_ACTOR_PORTAL,
                    detail={"lot_id": lot_id})
        if self.is_disturbance:
            twin = self._tid(schema.SCENARIO_TWIN[scenario_id])
            ref = f"event:{scenario_id}:{int(started_at_s)}"
            self._disturbance_key = (twin, ref)
            self._write("disturbance_observed", ore, self._disturbance_key, t_s=started_at_s,
                        actor="diagnostics-worker", detail={"event": scenario_id})

    def wants_cycle(self, cycle_id: str, *, operator: bool = False) -> bool:
        if not self.is_disturbance or self._disturbance_key is None:
            return False
        if cycle_id in self._mpc_cycles:
            return True
        return operator or len(self._mpc_cycles) < MPC_CYCLES_PER_THREAD

    def mpc_proposed(self, cycle_id: str, *, t_s: float, actor: str = schema.GATE_ACTOR_MPC,
                     detail: dict | None = None, operator: bool = False) -> bool:
        if not self.wants_cycle(cycle_id, operator=operator):
            return False
        if cycle_id not in self._mpc_cycles:
            self._mpc_cycles.append(cycle_id)
        self._write("mpc_proposed", self._disturbance_key, (self._tid("mpc-controller-01"), f"mpc:{cycle_id}"),
                    t_s=t_s, actor=actor, detail={"cycle_id": cycle_id, **(detail or {})})
        return True

    def gate_decision(self, cycle_id: str, decision: dict, *, t_s: float, actor: str) -> None:
        """`gate_evaluated` for a decision of a tracked cycle, plus `actuated` when applied."""
        if cycle_id not in self._mpc_cycles:
            return
        corr = decision["correlation_id"]
        proposal_node = (self._tid("mpc-controller-01"), f"mpc:{cycle_id}")
        gate_node = (self._tid("mpc-controller-01"), f"command_log:{corr}")
        self._write("gate_evaluated", proposal_node, gate_node, t_s=t_s, actor=actor, detail={
            "correlation_id": corr, "key": decision.get("key"), "status": decision.get("status"),
            "requested_value": decision.get("requested_value"), "applied_value": decision.get("applied_value"),
            "mode": decision.get("mode")})
        if decision.get("decision") == schema.DECISION_APPLIED and decision.get("key"):
            spec = schema.SETPOINT_BY_KEY[decision["key"]]
            cmd_node = (spec.thing_id, f"opcua:{spec.opcua_node}@{corr}")
            self._write("actuated", gate_node, cmd_node, t_s=t_s, actor=actor, detail={
                "node_id": spec.opcua_node, "value": decision.get("applied_value"), "correlation_id": corr})
            self._pending_verify = (cmd_node[0], cmd_node[1], corr)

    def assay(self, record: dict, *, t_s: float) -> dict | None:
        """Next assay after an applied command → `verified_by_assay` + `produced_lot`."""
        if self._pending_verify is None:
            return None
        twin, ref, corr = self._pending_verify
        lab = (self._tid("concentrate-lot-active"), f"lab:{record.get('sample_id')}")
        link = self._write("verified_by_assay", (twin, ref), lab, t_s=t_s, actor="diagnostics-worker", detail={
            "sample_id": record.get("sample_id"), "residuals": record.get("residuals"), "correlation_id": corr})
        self._write("produced_lot", lab, (self._tid("concentrate-lot-active"), f"conc-lot:{record.get('lot_id')}"),
                    t_s=t_s, actor="diagnostics-worker", detail={"lot_id": record.get("lot_id")})
        self._pending_verify = None
        return link

    def maintenance(self, *, t_s: float, wo_id: str | None, detail: dict | None = None) -> str | None:
        """`pump_bearing_wear` anomaly → one `maintenance_requested` link per thread."""
        if (self._maintenance_written or self.scenario_id != schema.SCENARIO_PUMP_WEAR
                or self._disturbance_key is None):
            return None
        if not wo_id:
            self._wo_seq += 1
            wo_id = f"WO-{self._wo_seq:04d}"
        wo_id = wo_id[3:] if wo_id.startswith("wo:") else wo_id
        link = self._write("maintenance_requested", self._disturbance_key, (self._tid("pump-01"), f"wo:{wo_id}"),
                           t_s=t_s, actor="diagnostics-worker", detail={"wo_id": wo_id, **(detail or {})})
        if link is not None:
            self._maintenance_written = True
        return wo_id
