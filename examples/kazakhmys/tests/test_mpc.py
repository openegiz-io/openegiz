"""Closed-loop MPC behaviour through the real Stage 2a Safety Gate (contract §2.2/§2.3, brief §4)."""

from __future__ import annotations

import os
import re
import statistics

import pytest
from kazakhmys.common import schema
from kazakhmys.sim import mpc as mpc_mod
from kazakhmys.sim import physics as ph

WARMUP_S = 60
PUMP_KEY = "pump-01.speed_sp_rpm"


def _recovery_gain(cl, seconds: int = 600, tail: int = 300) -> tuple[float, float, float]:
    live, base = [], []

    def rec(c) -> None:
        s = c.engine.series()
        live.append(s["live"]["recovery_pct"])
        base.append(s["baseline_monitor"]["recovery_pct"])

    cl.run(seconds, every=rec)
    lv, bv = statistics.fmean(live[-tail:]), statistics.fmean(base[-tail:])
    return lv - bv, lv, bv


def test_auto_beats_the_monitor_baseline_on_hard_ore(closed_loop, record_property) -> None:
    cl = closed_loop(mode=schema.MODE_AUTO)
    cl.run(WARMUP_S)
    cl.engine.set_scenario(schema.SCENARIO_HARD_ORE)
    gain, live, base = _recovery_gain(cl)
    record_property("mpc_gain_recovery_pts", round(gain, 2))
    record_property("mpc_gain_recovery_rel_pct", round(100.0 * gain / base, 2))
    print(f"\nhard_ore_25 recovery AUTO {live:.2f} % vs MONITOR {base:.2f} % -> +{gain:.2f} pts "
          f"({100.0 * gain / base:.2f} % relative)")
    assert gain >= 2.0
    s = cl.engine.series()
    assert s["live"]["p80_um"] < s["baseline_monitor"]["p80_um"]  # finer grind kept under harder ore
    assert s["live"]["throughput_tph"] >= 0.9 * schema.NOMINAL_FEED_TPH  # only a slight feed trim
    assert cl.engine.live.y["mill_load_pct"] < schema.MILL_OVERLOAD_RULE[3] <= cl.engine.baseline.y["mill_load_pct"]
    assert cl.engine.live.y["est_conc_cu_pct"] >= schema.CONC_GRADE_FLOOR_PCT_SIM
    statuses = {r.status for r in cl.records}
    assert statuses <= {"applied", "clamped_and_applied"} and statuses


def test_power_cap_is_enforced_in_auto_and_violated_by_monitor(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_AUTO)
    cl.run(WARMUP_S)
    cl.engine.set_scenario(schema.SCENARIO_POWER_CAP)
    cap = cl.engine.limits()["power_cap_kw"]
    after: list[float] = []
    grade: list[float] = []

    def rec(c) -> None:
        if c.engine.t_s - c.engine.scenario_started_at_s >= 120:
            after.append(c.engine.limits()["power_kw"])
            grade.append(c.engine.live.y["est_conc_cu_pct"])

    cl.run(600, every=rec)
    assert max(after) <= cap * 1.01  # the e2e acceptance hook (contract §11)
    assert statistics.fmean(after) <= cap
    assert min(grade) >= schema.CONC_GRADE_FLOOR_PCT_SIM - 0.1  # СИМ grade floor respected
    assert cl.engine.series()["baseline_monitor"]["power_kw"] > cap * 1.1  # MONITOR ignores the cap
    assert cl.engine.series()["live"]["specific_energy_kwh_t"] < cl.engine.series()["baseline_monitor"]["specific_energy_kwh_t"]


def test_bearing_interlock_derates_the_pump_through_the_gate(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_AUTO)
    cl.run(WARMUP_S)
    cl.engine.set_scenario(schema.SCENARIO_PUMP_WEAR)
    cl.run(120)
    names = {i["name"] for i in cl.gate.active_interlocks_snapshot()}
    assert {"pump_bearing_vibration_derate", "pump_bearing_vibration_severe_derate"} <= names
    assert cl.engine.setpoints()[PUMP_KEY] <= 740.0
    pump_rows = [r for r in cl.records if r.field == "speed_sp_rpm" and r.status in ("applied", "clamped_and_applied")]
    assert pump_rows and pump_rows[-1].applied_value <= 740.0
    assert any(r.interlock_notes and "cap_max:pump_bearing_vibration" in r.interlock_notes for r in pump_rows)
    # the MPC itself plans inside the derated bound (never proposes into the cap)
    assert all(mv["value"] <= 740.0 for res in cl.results[-5:] for mv in res["moves"] if mv["key"] == PUMP_KEY)


def test_effective_bounds_and_step_limits_are_respected() -> None:
    ctl = mpc_mod.MpcController()
    from kazakhmys.sim.engine import PlantEngine

    eng = PlantEngine()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    for _ in range(40):
        eng.step()
    meas = mpc_mod.measurement_from_features(eng.twin_features(), eng.setpoints(), eng.t_s)
    bounds = {PUMP_KEY: (550.0, 740.0), "conveyor-01.feed_rate_sp_tph": (90.0, 135.0)}
    res = ctl.solve(meas, bounds)
    plan = res["plan"]
    for spec in schema.SETPOINTS:
        lo, hi = bounds.get(spec.key, (spec.min, spec.max))
        ref = min(max(meas.setpoints[spec.key], lo), hi)
        prev = ref
        for value in plan[spec.key]:
            assert lo - 1e-6 <= value <= hi + 1e-6
            assert abs(value - prev) <= spec.max_step + 1e-6
            prev = value
    pump = [m for m in res["moves"] if m["key"] == PUMP_KEY]
    assert pump and pump[0]["value"] <= 740.0  # current 860 is outside the derate: jump into the bound


def test_mpc_result_matches_the_contract_shape() -> None:
    from kazakhmys.sim.engine import PlantEngine

    eng = PlantEngine()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    for _ in range(35):
        eng.step()
    res = eng.mpc_cycle(effective_bounds={})
    assert re.fullmatch(r"mpc-\d{6}", res["cycle_id"])
    assert res["t_s"] == eng.t_s
    assert res["status"] in ("optimal", "fallback", "infeasible")
    assert res["solver"] in ("casadi-ipopt", "scipy-slsqp")
    assert isinstance(res["solve_ms"], float) and res["solve_ms"] > 0
    assert set(res["predicted"]) == {"d_recovery_pct", "d_specific_energy_kwh_t", "horizon_s"}
    assert res["predicted"]["horizon_s"] == int(schema.MPC_HORIZON_STEPS * schema.MPC_CADENCE_S)
    assert res["moves"], "a hard-ore cycle must move something"
    for mv in res["moves"]:
        spec = schema.SETPOINT_BY_KEY[mv["key"]]
        assert mv["thing_id"] == spec.thing_id and mv["field"] == spec.field
        assert abs(mv["value"] - eng.setpoints()[mv["key"]]) >= schema.MPC_MOVE_DEADBAND_FRAC * spec.max_step
    assert eng.mpc_cycle()["cycle_id"] == "mpc-000002"
    info = eng.mpc_info()
    assert info["cycles"] == 2 and info["mean_solve_ms"] > 0


def test_normal_operation_is_quiet_in_auto(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_AUTO)
    cl.run(600)
    assert len(cl.records) <= 4  # the design point is the optimum on design ore
    assert all(r["status"] == "optimal" for r in cl.results)


def test_monitor_logs_recommendations_without_actuating(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_MONITOR)
    cl.engine.set_scenario(schema.SCENARIO_HARD_ORE)
    cl.run(60)
    assert cl.records and {r.status for r in cl.records} == {"rejected_monitor"}
    assert cl.engine.setpoints() == ph.NOMINAL_SETPOINTS


def test_kill_switch_halts_auto_actuation(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_AUTO)
    cl.engine.set_scenario(schema.SCENARIO_HARD_ORE)
    cl.run(30)
    before = cl.engine.setpoints()
    cl.gate.set_kill_switch(True, actor="test", reason="operator stop")
    n = len(cl.records)
    cl.run(30)
    new = cl.records[n:]
    assert new and {r.status for r in new} == {"rejected_kill_switch"}
    assert cl.engine.setpoints() == before


def test_advisory_proposals_wait_for_the_operator(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_ADVISORY)
    cl.engine.set_scenario(schema.SCENARIO_HARD_ORE)
    cl.run(40)
    pending = cl.gate.list_proposals(status="pending")
    assert pending and cl.engine.setpoints() == ph.NOMINAL_SETPOINTS
    cycles = {p.correlation_id.split(":")[0] for p in pending}
    assert len(cycles) == 1  # no new cycle while a proposal is pending
    first, *rest = pending
    _p, rec = cl.loop.run_until_complete(cl.gate.approve_proposal(first.id, actor="portal-operator"))
    assert rec.status in ("applied", "clamped_and_applied") and rec.proposal_id == first.id
    key = f"{schema.short_name(first.thing_id)}.{first.field}"
    assert cl.engine.setpoints()[key] == rec.applied_value
    for p in rest:
        _p, rej = cl.gate.reject_proposal(p.id, actor="portal-operator")
        assert rej.status == "rejected_operator"
    cl.run(10)
    assert cl.gate.list_proposals(status="pending")  # the next cycle proposes again


def test_kill_switch_blocks_advisory_approval(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_ADVISORY)
    cl.engine.set_scenario(schema.SCENARIO_HARD_ORE)
    cl.run(10)
    proposal = cl.gate.list_proposals(status="pending")[0]
    cl.gate.set_kill_switch(True, actor="test")
    _p, rec = cl.loop.run_until_complete(cl.gate.approve_proposal(proposal.id, actor="portal-operator"))
    assert rec.status == "rejected_kill_switch"


def test_effective_bounds_from_interlocks_matches_gate_snapshot(closed_loop) -> None:
    cl = closed_loop(mode=schema.MODE_MONITOR)
    cl.engine.set_scenario(schema.SCENARIO_PUMP_WEAR)
    cl.run(100)
    got = mpc_mod.effective_bounds_from_interlocks(cl.gate.active_interlocks_snapshot())
    assert got[PUMP_KEY] == (550.0, 740.0)
    assert got == cl.effective_bounds()


def test_casadi_solver_is_fast() -> None:
    pytest.importorskip("casadi")
    from kazakhmys.sim.engine import PlantEngine

    eng = PlantEngine()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    for i in range(300):
        eng.step()
        if i % 5 == 4:
            eng.mpc_cycle()
    info = eng.mpc_info()
    print(f"\nmpc solver {info['solver']} mean solve {info['mean_solve_ms']} ms over {info['cycles']} cycles")
    assert info["solver"] == "casadi-ipopt"
    assert info["mean_solve_ms"] < 50.0


@pytest.mark.skipif(os.environ.get("KM_SKIP_SLOW") == "1", reason="slow SciPy closed loop")
def test_scipy_fallback_solves_the_same_problem(closed_loop) -> None:
    pytest.importorskip("scipy")
    cl = closed_loop(mode=schema.MODE_AUTO, mpc_backend="scipy")
    cl.run(WARMUP_S)
    cl.engine.set_scenario(schema.SCENARIO_HARD_ORE)
    gain, _live, _base = _recovery_gain(cl, seconds=300, tail=120)
    assert cl.engine.mpc_info()["solver"] == "scipy-slsqp"
    assert gain >= 2.0
