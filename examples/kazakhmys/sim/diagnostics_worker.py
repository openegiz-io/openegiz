"""Live-mode diagnostics worker: energy anomaly, bearing RUL and Digital Thread lineage.

Every second it reads the plant snapshot (in-process engine or `GET {KM_SIM_URL}/snapshot`) and:

* opens a new thread on every scenario change: `instantiated_from_design`, plus
  `disturbance_observed` for disturbance scenarios;
* links each newly reported lab assay to the latest actuated OPC UA command
  (`verified_by_assay` + `produced_lot`);
* in `pump_bearing_wear`, writes `maintenance_requested` once when the bearing anomaly
  fires (draft work order from the engine). The bearing RUL comes from the vibration
  health index;
* tracks the specific-energy residual against the Bond reference with the last
  lab-confirmed hardness. It flags an energy anomaly while the residual exceeds
  `physics.ENERGY_ANOMALY_KWH_T`, which happens when ore hardens before the lab confirms it.

Links go to extended-api `POST /api/digital-thread/links` via the portal's contract §3.7
`ThreadWriter` (see `live_common.make_thread_writer`).

Run standalone: `python -m kazakhmys.sim.diagnostics_worker` (needs `KM_SIM_URL`).
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from typing import Any

from kazakhmys.common import schema

from . import live_common as lc
from .live_common import make_thread_writer  # re-exported for opcua_sim

__all__ = ["DiagnosticsWorker", "make_thread_writer", "main"]

log = logging.getLogger("kazakhmys.sim.diagnostics")


class DiagnosticsWorker:
    def __init__(self, *, snapshot: Callable[[], Awaitable[dict]], thread: Any = None, period_s: float = 1.0) -> None:
        self.snapshot = snapshot
        self.thread = thread
        self.period_s = period_s
        self._thread_key: str | None = None
        self._seen_assays: set[str] = set()
        self._primed = False
        self.energy_anomaly = False
        self.maintenance_order: str | None = None
        self.events: list[dict] = []

    async def _write(self, name: str, *args: Any, **kwargs: Any) -> Any:
        if self.thread is None:
            return None
        return await self.thread.call(name, *args, **kwargs)

    async def tick(self) -> None:
        snap = await self.snapshot()
        t_s = float(snap.get("t_s", 0.0))
        sc = snap.get("scenario") or {}
        key = sc.get("thread_id") or schema.thread_id_for(sc.get("id", schema.SCENARIO_NORMAL), sc.get("started_at_s", 0.0))
        assays = snap.get("assays") or []
        if not self._primed:  # never backfill assays reported before the worker started
            self._seen_assays.update(a.get("sample_id") for a in assays)
            self._primed = True
        if key != self._thread_key:
            self._thread_key = key
            self.maintenance_order = None
            await self._write("start", sc.get("id", schema.SCENARIO_NORMAL), float(sc.get("started_at_s", 0.0)),
                              lot_id=snap.get("lot_id") or "LOT-0001")
            self.events.append({"t_s": t_s, "event": "thread_started", "thread_id": key})
        for rec in assays:
            sid = rec.get("sample_id")
            if sid in self._seen_assays:
                continue
            self._seen_assays.add(sid)
            link = await self._write("assay", rec, t_s=t_s)
            self.events.append({"t_s": t_s, "event": "assay", "sample_id": sid, "linked": bool(link)})
        diag = snap.get("diagnostics") or {}
        pb = diag.get("pump_bearing") or {}
        if sc.get("id") == schema.SCENARIO_PUMP_WEAR and pb.get("anomaly") and self.maintenance_order is None:
            wo = await self._write("maintenance", t_s=t_s, wo_id=pb.get("maintenance_order"),
                                   detail={"rul_h": pb.get("rul_h"), "vib_mm_s": pb.get("vib_mm_s")})
            self.maintenance_order = wo or pb.get("maintenance_order") or "pending"
            self.events.append({"t_s": t_s, "event": "maintenance_requested", "wo": self.maintenance_order,
                                "rul_h": pb.get("rul_h")})
        energy = diag.get("energy") or {}
        anomaly = bool(energy.get("anomaly"))
        if anomaly != self.energy_anomaly:
            self.energy_anomaly = anomaly
            log.info("energy anomaly %s (residual %.3f kWh/t)", "raised" if anomaly else "cleared",
                     float(energy.get("residual_kwh_t") or 0.0))
            self.events.append({"t_s": t_s, "event": "energy_anomaly", "active": anomaly,
                                "residual_kwh_t": energy.get("residual_kwh_t")})
        del self.events[:-200]

    async def run(self, stop: asyncio.Event) -> None:
        log.info("diagnostics worker started")
        while not stop.is_set():
            try:
                await self.tick()
            except Exception as exc:
                log.exception("diagnostics tick failed: %s", exc)
            try:
                await asyncio.wait_for(stop.wait(), timeout=self.period_s)
            except TimeoutError:
                pass


def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    sim_url = os.environ.get("KM_SIM_URL", "http://shatyrkul-sim:18093").rstrip("/")

    async def snap() -> dict:
        return await asyncio.to_thread(lc.http_json, "GET", f"{sim_url}/snapshot")

    worker = DiagnosticsWorker(snapshot=snap, thread=make_thread_writer())
    asyncio.run(worker.run(asyncio.Event()))


if __name__ == "__main__":
    main()
