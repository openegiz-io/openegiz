"""Portal server contract tests (standalone backend, contract §3–§4, §11).

Runs the real aiohttp app with the IMPORTED Stage 2a Safety Gate. The plant is a small
deterministic stand-in engine that implements the `sim/engine.py` facade (contract §2.2),
so these tests pin the server's wire formats independently of physics tuning. When the
real `kazakhmys.sim.engine.PlantEngine` is importable, `test_real_engine_smoke` also runs
the acceptance path against it.

Run: `python -m pytest examples/kazakhmys/tests/test_server.py` (stdlib asyncio, no plugin).
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import pytest

KM_ROOT = Path(__file__).resolve().parents[1]
REPO = KM_ROOT.parents[1]
for p in (str(KM_ROOT.parent), str(REPO / "services" / "control-gateway")):
    if p not in sys.path:
        sys.path.insert(0, p)

from aiohttp.test_utils import TestClient, TestServer  # noqa: E402

from kazakhmys.common import schema  # noqa: E402
from kazakhmys.portal import server  # noqa: E402

# Hygiene terms, split so the repository-wide hygiene grep does not match this file itself.
FORBIDDEN = tuple(a + b for a, b in (("akto", "gay"), ("акто", "гай"), ("kaz min", "erals"), ("23247", "-"),
                                     ("part", " 6"), ("часть", " 6"), ("8 супер", "комп")))


class FakeEngine:
    """Minimal deterministic implementation of the contract §2.2 facade."""

    def __init__(self, *, seed: int = 23, dt_s: float = 1.0) -> None:
        self.dt_s = dt_s
        self.reset()

    def reset(self) -> None:
        self.t_s = 0.0
        self.scenario = schema.SCENARIO_NORMAL
        self.scenario_started_at_s = 0.0
        self._sp = {s.key: s.nominal for s in schema.SETPOINTS}
        self._pv = dict(self._sp)
        self._cycle = 0
        self._assays: list[dict] = []
        self._sample = 0

    def set_scenario(self, scenario_id: str) -> None:
        self.scenario = scenario_id
        self.scenario_started_at_s = self.t_s

    def _elapsed(self) -> float:
        return self.t_s - self.scenario_started_at_s

    def step(self) -> None:
        self.t_s += self.dt_s
        for k, v in self._sp.items():
            self._pv[k] += (v - self._pv[k]) * 0.5
        if int(self.t_s) % int(schema.LAB_SAMPLE_PERIOD_S) == 0:
            self._sample += 1
            self._assays.append({
                "schema": "km.assay.v1", "sample_id": f"LAB-{self._sample:06d}", "lot_id": f"LOT-{self._sample:04d}",
                "sampled_at_s": self.t_s - schema.LAB_REPORT_DELAY_S, "reported_at_s": self.t_s,
                "delay_s": schema.LAB_REPORT_DELAY_S,
                "values": {"lab_feed_cu_pct": 0.6, "lab_bond_wi_kwh_t": 13.6, "lab_p80_um": 121.0,
                           "lab_conc_cu_pct": 22.0, "lab_tail_cu_pct": 0.07},
                "estimates_at_sample": {"est_p80_um": 120.0, "est_conc_cu_pct": 22.1, "est_tail_cu_pct": 0.068},
                "residuals": {"p80_um": 1.0, "conc_cu_pct": -0.1, "tail_cu_pct": 0.002}, "thread_link_id": None})

    def apply_setpoint(self, key: str, value: float) -> None:
        self._sp[key] = float(value)

    def setpoints(self) -> dict[str, float]:
        return dict(self._sp)

    def _wi(self) -> float:
        if self.scenario == schema.SCENARIO_HARD_ORE:
            return 13.5 + 3.4 * min(1.0, self._elapsed() / schema.HARD_ORE_RAMP_S)
        return 13.5

    def _vib(self) -> float:
        if self.scenario == schema.SCENARIO_PUMP_WEAR:
            return 2.0 + 0.08 * self._elapsed()
        return 2.0

    def _power(self, feed: float) -> float:
        return 16.0 * self._wi() / 13.5 * feed

    def twin_features(self) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        for t in schema.TWINS:
            feats: dict[str, Any] = {}
            for f in t.features:
                unit = schema.FEATURE_UNITS.get(f, "")
                feats[f] = "running" if f == "state" else ("LOT-0001" if f == "lot_id" else (None if not unit and f != "zhaisan_frac" else 1.0))
            out[t.thing_id] = feats
        feed = self._pv["conveyor-01.feed_rate_sp_tph"]
        out[schema.thing_id("pump-01")].update({"pump_vib_mm_s": self._vib(), "bearing_temp_c": 50.0,
                                                 "pump_speed_rpm": self._pv["pump-01.speed_sp_rpm"],
                                                 "speed_sp_rpm": self._sp["pump-01.speed_sp_rpm"]})
        out[schema.thing_id("mill-01")].update({"mill_load_pct": 78.0, "makeup_water_m3h": self._pv["mill-01.water_sp_m3h"]})
        out[schema.thing_id("conveyor-01")].update({"throughput_tph": feed})
        out[schema.thing_id("ore-blend-current")].update({"bond_wi_kwh_t": self._wi()})
        out[schema.thing_id("power-bus")].update({"power_kw": self._power(feed)})
        return out

    def series(self) -> dict[str, dict[str, float]]:
        feed = self._pv["conveyor-01.feed_rate_sp_tph"]
        live = {"recovery_pct": 88.0 - (self._wi() - 13.5) * (0.2 if feed < 150 else 1.0), "p80_um": 120.0 + (self._wi() - 13.5) * 8,
                "specific_energy_kwh_t": 16.0 * self._wi() / 13.5, "power_kw": self._power(feed),
                "throughput_tph": feed, "conc_cu_pct": 22.0}
        base = dict(live, recovery_pct=88.0 - (self._wi() - 13.5), power_kw=self._power(150.0), throughput_tph=150.0)
        return {"live": live, "baseline_monitor": base}

    def limits(self) -> dict:
        nominal = self._power(150.0) if self.scenario != schema.SCENARIO_HARD_ORE else 2400.0
        cap = 0.88 * 2400.0 if self.scenario == schema.SCENARIO_POWER_CAP else None
        return {"power_kw": self._power(self._pv["conveyor-01.feed_rate_sp_tph"]), "power_cap_kw": cap,
                "nominal_power_kw": nominal, "conc_grade_floor_pct_sim": schema.CONC_GRADE_FLOOR_PCT_SIM}

    def diagnostics(self) -> dict:
        vib = self._vib()
        return {"pump_bearing": {"anomaly": vib >= 4.5, "rul_h": max(0.0, 900 - 10 * vib), "vib_mm_s": vib,
                                 "bearing_temp_c": 50.0, "maintenance_order": None},
                "energy": {"anomaly": False, "residual_kwh_t": 0.0}}

    def mpc_cycle(self, *, effective_bounds: dict[str, tuple[float, float]]) -> dict:
        self._cycle += 1
        moves = []
        if self.scenario != schema.SCENARIO_NORMAL:
            for key, target in (("conveyor-01.feed_rate_sp_tph", 140.0), ("pump-01.speed_sp_rpm", 900.0)):
                spec = schema.SETPOINT_BY_KEY[key]
                lo, hi = effective_bounds[key]
                cur = self._sp[key]
                val = max(lo, min(hi, cur + max(-spec.max_step, min(spec.max_step, target - cur))))
                if abs(val - cur) >= schema.MPC_MOVE_DEADBAND_FRAC * spec.max_step:
                    moves.append({"key": key, "thing_id": spec.thing_id, "field": spec.field, "value": val})
        return {"cycle_id": f"mpc-{self._cycle:06d}", "t_s": self.t_s, "solver": "fake", "solve_ms": 1.0,
                "status": "optimal", "moves": moves,
                "predicted": {"d_recovery_pct": 0.5, "d_specific_energy_kwh_t": -0.2, "horizon_s": 60}}

    def drain_assays(self) -> list[dict]:
        out, self._assays = self._assays, []
        return out


def _cfg(**over: Any) -> dict:
    cfg = server.load_config({"KM_BACKEND": "standalone", "KM_MAX_SESSIONS": "3"})
    cfg.update(over)
    return cfg


def run(coro_fn, *, engine_factory=FakeEngine, **cfg_over):
    async def _main():
        app = server.create_app(_cfg(**cfg_over), engine_factory=engine_factory)
        async with TestClient(TestServer(app)) as client:
            return await coro_fn(client)
    return asyncio.run(_main())


async def _json(resp) -> Any:
    assert resp.headers["Content-Type"].startswith("application/json"), resp.headers["Content-Type"]
    return await resp.json()


# --------------------------------------------------------------------------- tests


def test_health_is_honest():
    async def body(c):
        r = await c.get("/health")
        assert r.status == 200
        h = await _json(r)
        assert h["schema"] == "km.health.v1" and h["backend"] == "standalone"
        assert h["simulated"] is True and h["plant_dcs_connected"] is False
        assert h["data_source"] == "physics-simulator"
        assert h["policy"] == {"file": "policy.shatyrkul.json", "allowlisted_twins": 5, "writable_fields": 5}
        assert set(h["components"]) == {"physics", "mpc", "safety_gate", "digital_thread", "control_gateway",
                                        "extended_api", "ditto", "opcua_sim"}
    run(body)


def test_health_down_without_engine():
    def broken():
        raise ImportError("no sim")

    async def body(c):
        r = await c.get("/health")
        assert r.status == 503
        assert (await r.json())["status"] == "down"
        r = await c.get("/api/state")
        assert r.status == 503 and "error" in await r.json()
    run(body, engine_factory=broken)


def test_meta_generated_from_schema():
    async def body(c):
        m = await _json(await c.get("/api/meta"))
        assert m["schema"] == "km.meta.v1"
        assert len(m["twins"]) == 21 and len(m["setpoints"]) == 5 and len(m["glb_nodes"]) == 23
        assert [s["id"] for s in m["scenarios"]] == list(schema.SCENARIO_IDS)
        assert m["gate_checks"] == list(schema.GATE_CHECKS)
        assert {i["name"] for i in m["interlocks"]} >= {"pump_bearing_vibration_derate", "mill_overload_feed_cap"}
        pump = next(t for t in m["twins"] if t["name"] == "pump-01")
        assert pump["glb_nodes"] == ["SlurryPump_01"] and pump["setpoints"] == ["pump-01.speed_sp_rpm"]
        assert m["grafana_base"] is None
        text = json.dumps(m, ensure_ascii=False).lower()
        assert not any(f in text for f in FORBIDDEN)
    run(body)


def test_state_shape_and_session_cookie():
    async def body(c):
        r = await c.get("/api/state")
        assert "km_session" in r.cookies
        cookie = r.headers.get("Set-Cookie", "")
        assert "HttpOnly" in cookie and "SameSite=Lax" in cookie and "Path=/" in cookie
        s = await _json(r)
        assert s["schema"] == "km.state.v1" and s["backend"] == "standalone" and s["simulated"] is True
        assert s["mode"] == "MONITOR" and s["kill_switch"]["engaged"] is False
        assert s["scenario"]["id"] == "normal" and s["scenario"]["thread_id"] == "km:normal:0"
        assert set(s["kpis"]) == set(schema.KPIS)
        assert set(s["setpoints"]) == set(schema.SETPOINT_BY_KEY)
        assert len(s["twins"]) == 20 and schema.thing_id("dtp-flowsheet-v1") not in s["twins"]
        sp = s["setpoints"]["pump-01.speed_sp_rpm"]
        assert sp["value"] == 860 and sp["derated"] is False and sp["effective_max"] == 980
        assert s["gate"]["active_interlocks"] == [] and s["mpc"]["state"] == "idle"
        seq = s["seq"]
        s2 = await _json(await c.get("/api/state"))  # same cookie -> same sandbox
        assert s2["seq"] >= seq
    run(body)


def test_validation_errors():
    async def body(c):
        assert (await c.post("/api/mode", json={"mode": "TURBO"})).status == 400
        assert (await c.post("/api/kill-switch", json={"engaged": "yes"})).status == 400
        assert (await c.post("/api/scenario", json={"scenario_id": "meteor"})).status == 400
        assert (await c.post("/api/setpoints", json={"key": "pump-01.nope", "value": 1})).status == 400
        assert (await c.post("/api/setpoints", json={"key": "pump-01.speed_sp_rpm", "value": "x"})).status == 400
        assert (await c.get("/api/history?window_s=5")).status == 400
        assert (await c.post("/api/sim/advance", json={"seconds": 99999})).status == 400
        assert (await c.post("/api/proposals/nope/approve", json={})).status == 404
        assert (await c.get("/api/twins/org.openegiz.shatyrkul:nope")).status == 404
        r = await c.post("/api/mode", data=b"{not json", headers={"Content-Type": "application/json"})
        assert r.status == 400 and "error" in await r.json()
        assert (await c.get("/api/unknown")).status == 404
    run(body)


def test_auto_mpc_applies_through_gate_and_threads():
    async def body(c):
        await c.post("/api/scenario", json={"scenario_id": "hard_ore_25"})
        await c.post("/api/mode", json={"mode": "AUTO"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 30}))
        assert s["mode"] == "AUTO" and s["scenario"]["id"] == "hard_ore_25"
        assert s["setpoints"]["conveyor-01.feed_rate_sp_tph"]["value"] < 150
        cmds = await _json(await c.get("/api/commands?limit=200"))
        statuses = {r["status"] for r in cmds["items"]}
        assert statuses & {"applied", "clamped_and_applied"}
        assert "mode_changed" in statuses
        th = await _json(await c.get("/api/thread/current"))
        rels = [e["relation_type"] for e in th["edges"]]
        assert th["thread_id"] == s["scenario"]["thread_id"]
        for rel in ("instantiated_from_design", "disturbance_observed", "mpc_proposed", "gate_evaluated", "actuated"):
            assert rel in rels, rels
        assert rels.count("mpc_proposed") <= 3
        keys = {n["key"] for n in th["nodes"]}
        assert all(e["source"] in keys and e["target"] in keys for e in th["edges"])
        h = await _json(await c.get("/api/history?window_s=60"))
        assert h["schema"] == "km.history.v1"
        n = len(h["t_s"])
        assert n > 0 and all(len(v) == n for v in h["live"].values())
        assert {m["kind"] for m in h["marks"]} >= {"scenario", "mode"}
        v = await _json(await c.post("/api/digital-thread/validate", json={"threadId": th["thread_id"]}))
        assert v["checkedLinks"] == len(th["edges"]) and v["brokenLinks"] == 0
        lin = await _json(await c.get(f"/api/digital-thread/lineage/{schema.thing_id('mpc-controller-01')}"))
        assert lin["edges"]
        ev = await _json(await c.get("/api/digital-thread/events?eventType=validation_run"))
        assert ev["count"] == 1
    run(body)


def test_monitor_logs_recommendations_only():
    async def body(c):
        await c.post("/api/scenario", json={"scenario_id": "hard_ore_25"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 20}))
        assert s["setpoints"]["conveyor-01.feed_rate_sp_tph"]["value"] == 150
        cmds = await _json(await c.get("/api/commands?status=rejected_monitor"))
        assert cmds["total"] > 0
    run(body)


def test_advisory_approve_reject_and_mode_change_rejects_pending():
    async def body(c):
        await c.post("/api/scenario", json={"scenario_id": "hard_ore_25"})
        await c.post("/api/mode", json={"mode": "ADVISORY"})
        await c.post("/api/sim/advance", json={"seconds": 5})
        props = await _json(await c.get("/api/proposals?status=pending"))
        assert props["count"] == 2
        p0, p1 = props["items"]
        assert p0["key"] in schema.SETPOINT_BY_KEY and p0["km"]["cycle_id"].startswith("mpc-")
        assert p0["km"]["predicted"]["horizon_s"] == 60 and p0["km"]["current_value"] is not None
        r = await _json(await c.post(f"/api/proposals/{p0['id']}/approve", json={}))
        assert r["decision"]["decision"] == "applied" and r["outcome"]["proposal_id"] == p0["id"]
        assert r["outcome"]["actor"] == "portal-operator" and r["proposal"]["status"] == "approved"
        assert len(r["decision"]["checks"]) == 5
        r = await _json(await c.post(f"/api/proposals/{p1['id']}/reject", json={"reason": "test"}))
        assert r["outcome"]["status"] == "rejected_operator"
        assert (await c.post(f"/api/proposals/{p1['id']}/reject", json={})).status == 409
        # holding: no new cycle while pending; after decisions a new cycle arrives
        await c.post("/api/sim/advance", json={"seconds": 5})
        props = await _json(await c.get("/api/proposals?status=pending"))
        assert props["count"] >= 1
        cycle = props["items"][0]["km"]["cycle_id"]
        r = await _json(await c.post(f"/api/proposals/cycle/{cycle}/approve", json={}))
        assert r["count"] == props["count"]
        await c.post("/api/sim/advance", json={"seconds": 5})
        assert (await _json(await c.get("/api/proposals?status=pending")))["count"] >= 1
        await c.post("/api/mode", json={"mode": "MONITOR"})
        assert (await _json(await c.get("/api/proposals?status=pending")))["count"] == 0
        rej = await _json(await c.get("/api/commands?status=rejected_operator&limit=100"))
        assert any(r["actor"] == "portal-server" and r["reason"] == "mode changed to MONITOR" for r in rej["items"])
    run(body)


def test_kill_switch_blocks_auto_and_approval():
    async def body(c):
        await c.post("/api/scenario", json={"scenario_id": "hard_ore_25"})
        await c.post("/api/mode", json={"mode": "ADVISORY"})
        await c.post("/api/sim/advance", json={"seconds": 5})
        pid = (await _json(await c.get("/api/proposals?status=pending")))["items"][0]["id"]
        ks = await _json(await c.post("/api/kill-switch", json={"engaged": True}))
        assert ks["kill_switch"]["engaged"] is True and ks["audit"]["status"] == "kill_switch_engaged"
        r = await _json(await c.post(f"/api/proposals/{pid}/approve", json={}))
        assert r["outcome"]["status"] == "rejected_kill_switch"
        await c.post("/api/mode", json={"mode": "AUTO"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 10}))
        assert s["mpc"]["state"] == "halted"
        rows = await _json(await c.get("/api/commands?status=rejected_kill_switch&limit=100"))
        assert any(r["actor"] == "mpc-controller-01" for r in rows["items"])
    run(body)


def test_pump_wear_interlock_and_maintenance_link():
    async def body(c):
        await c.post("/api/scenario", json={"scenario_id": "pump_bearing_wear"})
        await c.post("/api/mode", json={"mode": "AUTO"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 90}))
        names = {i["name"] for i in s["gate"]["active_interlocks"]}
        assert {"pump_bearing_vibration_derate", "pump_bearing_vibration_severe_derate"} <= names
        sp = s["setpoints"]["pump-01.speed_sp_rpm"]
        assert sp["derated"] is True and sp["effective_max"] == 740 and sp["value"] <= 740
        th = await _json(await c.get("/api/thread/current"))
        assert "maintenance_requested" in [e["relation_type"] for e in th["edges"]]
        assert s["diagnostics"]["pump_bearing"]["maintenance_order"].startswith("wo:")
        pp = await _json(await c.get(f"/api/twins/{schema.thing_id('pump-01')}"))
        assert pp["schema"] == "km.passport.v1" and pp["setpoints"][0]["derated"] is True
        assert pp["iso23247"]["relationships"][1]["type"] == "instanceOf"
    run(body)


def test_reset_and_assay_verification():
    async def body(c):
        await c.post("/api/scenario", json={"scenario_id": "hard_ore_25"})
        await c.post("/api/mode", json={"mode": "AUTO"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 130}))
        assert s["last_assay"] is not None and s["last_assay"]["thread_link_id"]
        rels = [e["relation_type"] for e in (await _json(await c.get("/api/thread/current")))["edges"]]
        assert "verified_by_assay" in rels and "produced_lot" in rels
        seq = s["seq"]
        s = await _json(await c.post("/api/sim/reset", json={}))
        assert s["scenario"]["id"] == "normal" and s["mode"] == "MONITOR" and s["seq"] > seq
        assert (await _json(await c.get("/api/commands")))["total"] == 0
        assert (await _json(await c.get("/api/digital-thread/links")))["count"] == 1
    run(body)


def test_sse_stream_hello_and_snapshot():
    async def body(c):
        await c.get("/api/state")
        r = await c.get("/api/stream")
        assert r.headers["Content-Type"].startswith("text/event-stream")
        buf = b""
        while buf.count(b"\n\n") < 3:
            buf += await asyncio.wait_for(r.content.readany(), 5)
        text = buf.decode()
        assert text.startswith("retry: 3000\n\n")
        assert "event: hello" in text and "event: snapshot" in text
        hello = json.loads(text.split("event: hello\ndata: ", 1)[1].split("\n", 1)[0])
        assert hello["schema"] == "km.hello.v1" and hello["simulated"] is True
        r.close()
    run(body)


def test_session_isolation_and_eviction():
    async def body(c):
        await c.post("/api/mode", json={"mode": "AUTO"})
        assert (await _json(await c.get("/api/state")))["mode"] == "AUTO"
        c.session.cookie_jar.clear()
        assert (await _json(await c.get("/api/state")))["mode"] == "MONITOR"
        for _ in range(4):
            c.session.cookie_jar.clear()
            await c.get("/api/state")
        h = await _json(await c.get("/health"))
        assert h["sessions"] <= 3
    run(body)


def test_static_mime_and_sites():
    async def body(c):
        r = await c.get("/api/sites")
        sites = await r.json()
        assert [f["id"] for f in sites["features"]] == list(schema.SITE_IDS)
        r = await c.get("/data/sites.json")
        assert r.status == 200 and r.headers["Content-Type"].startswith("application/json")
        r = await c.get("/vendor/three.min.js")
        assert r.status == 200 and r.headers["Content-Type"].startswith("text/javascript")
        r = await c.get("/fonts/plex-sans-latin.woff2")
        assert r.status == 200 and r.headers["Content-Type"] == "font/woff2"
        glb = KM_ROOT / "portal" / "static" / "models" / "shatyrkul-plant.glb"
        if glb.is_file():
            r = await c.get("/models/shatyrkul-plant.glb")
            assert r.status == 200 and r.headers["Content-Type"] == "model/gltf-binary"
        assert (await c.get("/../policy.shatyrkul.json")).status == 404
        assert (await c.get("/nope.js")).status == 404
    run(body)


def test_real_engine_smoke():
    try:
        from kazakhmys.sim.engine import PlantEngine  # noqa: F401
    except Exception as exc:  # pragma: no cover - depends on sim-backend module
        pytest.skip(f"real engine not importable: {exc}")

    async def body(c):
        h = await _json(await c.get("/health"))
        assert h["status"] == "ok", h
        await c.post("/api/scenario", json={"scenario_id": "pump_bearing_wear"})
        await c.post("/api/mode", json={"mode": "AUTO"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 90}))
        names = {i["name"] for i in s["gate"]["active_interlocks"]}
        assert "pump_bearing_vibration_derate" in names
        th = await _json(await c.get("/api/thread/current"))
        assert "maintenance_requested" in [e["relation_type"] for e in th["edges"]]
        await c.post("/api/sim/reset", json={})
        await c.post("/api/scenario", json={"scenario_id": "power_cap_12"})
        await c.post("/api/mode", json={"mode": "AUTO"})
        s = await _json(await c.post("/api/sim/advance", json={"seconds": 120}))
        lim = s["limits"]
        assert lim["power_cap_kw"] is not None and lim["power_kw"] <= lim["power_cap_kw"] * 1.01
    run(body, engine_factory=None)


def test_sim_prepare_batches_steps_and_validates():
    async def body(c):
        assert (await c.post("/api/sim/prepare", json={"reset": "yes"})).status == 400
        assert (await c.post("/api/sim/prepare", json={"steps": [{"scenario": "meteor"}]})).status == 400
        assert (await c.post("/api/sim/prepare", json={"steps": [{"mode": "TURBO"}]})).status == 400
        assert (await c.post("/api/sim/prepare", json={"steps": [{"advance_s": 99999}]})).status == 400
        before = await _json(await c.get("/api/state"))
        res = await _json(await c.post("/api/sim/prepare", json={
            "reset": True,
            "steps": [
                {"scenario": "hard_ore_25", "mode": "MONITOR", "advance_s": 30},
                {"mode": "AUTO", "advance_s": 45},
            ],
            "history_window_s": 240,
            "include_thread": True,
        }))
        st = res["state"]
        assert st["scenario"]["id"] == "hard_ore_25"
        assert st["mode"] == "AUTO"
        assert st["seq"] > before["seq"]
        assert res["mode_at_s"] == 30.0
        assert len(res["history"]["t_s"]) >= 30
        assert "nodes" in res["thread"]
    run(body)
