"""Shared fixtures for the Shatyrkul showcase tests.

Puts `examples/` (for `kazakhmys.*`) and `services/control-gateway/` (for the Stage 2a
`control_gateway` package) on `sys.path`, mirroring the container layout
`/app/kazakhmys` + `/app/control_gateway` with `PYTHONPATH=/app`.
"""

from __future__ import annotations

import asyncio
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

HERE = Path(__file__).resolve()
KM_DIR = HERE.parents[1]
EXAMPLES_DIR = HERE.parents[2]
REPO_ROOT = HERE.parents[3]
GATEWAY_DIR = REPO_ROOT / "services" / "control-gateway"
for p in (EXAMPLES_DIR, GATEWAY_DIR):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from control_gateway.audit_store import InMemoryAuditStore  # noqa: E402
from control_gateway.models import ControlMode, OpcUaReading, SetpointCommand  # noqa: E402
from control_gateway.policy import load_policy_file  # noqa: E402
from control_gateway.safety_gate import SafetyGate  # noqa: E402
from kazakhmys.common import schema  # noqa: E402
from kazakhmys.sim.engine import PlantEngine  # noqa: E402

POLICY_PATH = KM_DIR / "policy.shatyrkul.json"
NODE_TO_KEY = {s.opcua_node: s.key for s in schema.SETPOINTS}


class EngineOpcUa:
    """In-process `OpcUaBackend`: gate writes land in `engine.apply_setpoint` (contract §2.3)."""

    def __init__(self, engine: PlantEngine) -> None:
        self.engine = engine
        self.writes: list[tuple[str, float]] = []

    @property
    def connected(self) -> bool:
        return True

    async def connect(self) -> None:
        return None

    async def disconnect(self) -> None:
        return None

    async def read_node(self, node_id: str) -> OpcUaReading:
        key = NODE_TO_KEY.get(node_id)
        value = self.engine.setpoints().get(key) if key else None
        return OpcUaReading(node_id, value, None, None, "GOOD", "Good")

    async def write_node(self, node_id: str, value: float, data_type: str = "Double") -> None:
        self.writes.append((node_id, float(value)))
        self.engine.apply_setpoint(NODE_TO_KEY[node_id], float(value))


class ClosedLoop:
    """Engine + Stage 2a SafetyGate stepped like the standalone server tick loop."""

    def __init__(self, *, mode: str = schema.MODE_MONITOR, seed: int = 23, mpc_backend: str = "auto") -> None:
        self.engine = PlantEngine(seed=seed, mpc_backend=mpc_backend)
        self.epoch = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
        self.opcua = EngineOpcUa(self.engine)
        self.gate = SafetyGate(load_policy_file(POLICY_PATH), InMemoryAuditStore(), self.opcua, clock=self.now)
        self.loop = asyncio.new_event_loop()
        self.records: list = []
        self.results: list[dict] = []
        self.next_mpc = schema.MPC_CADENCE_S
        self.observe()
        if mode != schema.MODE_MONITOR:
            self.gate.set_mode(ControlMode(mode), actor="test")

    def now(self) -> datetime:
        return self.epoch + timedelta(seconds=self.engine.t_s)

    def observe(self) -> None:
        now = self.now()
        for tid, feats in self.engine.twin_features().items():
            self.gate.record_observation(tid, feats, now)

    def effective_bounds(self) -> dict[str, tuple[float, float]]:
        out: dict[str, tuple[float, float]] = {}
        for item in self.gate.active_interlocks_snapshot():
            key = f"{schema.short_name(item['thing_id'])}.{item['field']}"
            spec = schema.SETPOINT_BY_KEY.get(key)
            if spec is None:
                continue
            lo, hi = out.get(key, (spec.min, spec.max))
            if item["action"] == "cap_max":
                hi = min(hi, item["cap_value"])
            elif item["action"] == "cap_min":
                lo = max(lo, item["cap_value"])
            out[key] = (lo, hi)
        return out

    def mpc(self) -> dict:
        res = self.engine.mpc_cycle(effective_bounds=self.effective_bounds())
        self.results.append(res)
        for mv in res["moves"]:
            cmd = SetpointCommand(
                thing_id=mv["thing_id"], field=mv["field"], value=mv["value"],
                correlation_id=f"{res['cycle_id']}:{mv['key']}", requested_by=schema.GATE_ACTOR_MPC,
                source="mpc", reason=f"MPC {res['cycle_id']}",
            )
            self.records.append(self.loop.run_until_complete(self.gate.handle_setpoint_command(cmd)))
        return res

    def tick(self) -> None:
        self.engine.step()
        self.observe()
        if self.engine.t_s + 1e-6 >= self.next_mpc:
            self.next_mpc = self.engine.t_s + schema.MPC_CADENCE_S
            if not (self.gate.policy.default_mode == ControlMode.ADVISORY and self.gate.list_proposals(status="pending")):
                self.mpc()

    def run(self, seconds: int, every=None) -> None:
        for _ in range(int(seconds)):
            self.tick()
            if every is not None:
                every(self)

    def close(self) -> None:
        self.loop.close()


@pytest.fixture
def closed_loop():
    loops: list[ClosedLoop] = []

    def make(**kw) -> ClosedLoop:
        cl = ClosedLoop(**kw)
        loops.append(cl)
        return cl

    yield make
    for cl in loops:
        cl.close()


@pytest.fixture(scope="session")
def policy_path() -> Path:
    return POLICY_PATH
