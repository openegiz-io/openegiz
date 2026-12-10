"""Physics invariants and contract §2.2 obligations of the Shatyrkul simulator."""

from __future__ import annotations

import math

import pytest
from kazakhmys.common import schema
from kazakhmys.sim import physics as ph
from kazakhmys.sim.engine import PlantEngine

WI_NOM, WI_HARD = schema.BOND_WI_NOMINAL_KWH_T, schema.BOND_WI_HARD_KWH_T


def _closure(plant: ph.Plant, inv0: dict[str, float]) -> dict[str, float]:
    t, inv = plant.totals, plant.inventory()
    return {
        "solids": t.solids_in - t.solids_out - (inv["solids_t"] - inv0["solids_t"]),
        "water": t.water_in - t.water_out - (inv["water_m3"] - inv0["water_m3"]),
        "cu": t.cu_in - t.cu_out - (inv["cu_t"] - inv0["cu_t"]),
    }


# --------------------------------------------------------------------------- design point


def test_design_point_matches_schema() -> None:
    ss = ph.NOMINAL_STEADY
    assert ss["mill_load_pct"] == pytest.approx(schema.MILL_LOAD_NOMINAL_PCT, abs=0.01)
    assert ss["p80_um"] == pytest.approx(schema.TARGET_P80_UM, abs=3.0)
    assert 88.0 <= ss["recovery_pct"] <= 91.0
    assert schema.CONC_GRADE_FLOOR_PCT_SIM < ss["conc_cu_pct"] < 23.0
    assert ss["dilution_m3h"] > 50.0
    for key, (_twin, _feat, _unit, (lo, hi), _eps, _hib) in schema.KPIS.items():
        value = {"recovery_pct": ss["recovery_pct"], "p80_um": ss["p80_um"],
                 "specific_energy_kwh_t": ss["specific_energy_kwh_t"]}[key]
        assert lo < value < hi, key


def test_dynamic_plant_holds_the_analytic_steady_state() -> None:
    plant = ph.Plant(seed=1)
    d = ph.disturbance_at(schema.SCENARIO_NORMAL, 0.0, 0.0, None)
    for _ in range(300):
        plant.step(1.0, d)
    for key in ("mill_load_pct", "p80_um", "recovery_pct", "power_kw", "circulating_load_pct"):
        assert plant.y[key] == pytest.approx(ph.NOMINAL_STEADY[key], rel=2e-3), key
    assert plant.y["sump_level_pct"] == pytest.approx(ph.SUMP_LEVEL_SP_PCT, abs=0.5)


# --------------------------------------------------------------------------- conservation


@pytest.mark.parametrize("scenario", schema.SCENARIO_IDS)
def test_solids_water_and_copper_balances_close(scenario: str) -> None:
    eng = PlantEngine(seed=5)
    inv_live = eng.live.inventory()
    eng.set_scenario(scenario)
    inv_base = eng.baseline.inventory()
    # Aggressive setpoint moves (including a sump overflow-prone pump cut) stress every inventory.
    moves = {30: ("conveyor-01.feed_rate_sp_tph", 175.0), 60: ("pump-01.speed_sp_rpm", 550.0),
             90: ("mill-01.water_sp_m3h", 95.0), 140: ("pump-01.speed_sp_rpm", 980.0),
             200: ("conveyor-01.feed_rate_sp_tph", 90.0), 260: ("flotation-01.air_sp_m3h", 520.0)}
    for i in range(1, 401):
        if i in moves:
            eng.apply_setpoint(*moves[i])
        eng.step()
    for plant, inv0 in ((eng.live, inv_live), (eng.baseline, inv_base)):
        res = _closure(plant, inv0)
        assert abs(res["solids"]) < 1e-9 * max(plant.totals.solids_in, 1.0), res
        assert abs(res["water"]) < 1e-9 * max(plant.totals.water_in, 1.0), res
        assert abs(res["cu"]) < 1e-9 * max(plant.totals.cu_in, 1.0), res
        assert plant.totals.solids_in > 10.0 and plant.totals.water_in > 10.0


def test_water_streams_are_physical() -> None:
    eng = PlantEngine()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    for _ in range(300):
        eng.step()
        y = eng.live.y
        assert y["return_water_m3h"] >= 0.0 and y["dilution_m3h"] >= 0.0
        assert 0.0 < y["sump_level_pct"] <= 100.0
        assert 50.0 < y["mill_rho_pct"] < 90.0


# --------------------------------------------------------------------------- monotonicity


def test_bond_law_monotonicity() -> None:
    assert ph.bond_specific_energy(WI_HARD, 120.0) > ph.bond_specific_energy(WI_NOM, 120.0)
    assert ph.bond_specific_energy(WI_NOM, 90.0) > ph.bond_specific_energy(WI_NOM, 150.0)
    e = 10.7
    assert ph.bond_p80_um(e, WI_HARD) > ph.bond_p80_um(e, WI_NOM)  # same energy, harder ore -> coarser
    assert ph.bond_p80_um(12.0, WI_NOM) < ph.bond_p80_um(10.0, WI_NOM)
    # inverse consistency
    assert ph.bond_p80_um(ph.bond_specific_energy(WI_NOM, 120.0), WI_NOM) == pytest.approx(120.0, rel=1e-9)


def test_plitt_cut_size_monotonicity() -> None:
    q0 = ph.PUMP_FLOW_NOMINAL_M3H
    assert ph.plitt_d50c_um(q0 * 1.2, 30.0) < ph.plitt_d50c_um(q0, 30.0) < ph.plitt_d50c_um(q0 * 0.8, 30.0)
    assert ph.plitt_d50c_um(q0, 25.0) < ph.plitt_d50c_um(q0, 30.0) < ph.plitt_d50c_um(q0, 35.0)
    assert ph.plitt_d50c_um(q0, ph.CV_REF_PCT) == pytest.approx(ph.D50_REF_UM)
    # finer cut -> more of the mill discharge returns to the mill
    assert ph.cyclone_underflow_split(80.0, 120.0) > ph.cyclone_underflow_split(120.0, 120.0)


def test_flotation_kinetics_and_grade_recovery_tradeoff() -> None:
    base = ph.flotation(120.0, 32.0, 340.0, 18.0, ph.FEED_CU_PCT_NOMINAL)
    coarse = ph.flotation(170.0, 32.0, 340.0, 18.0, ph.FEED_CU_PCT_NOMINAL)
    more_coll = ph.flotation(120.0, 45.0, 340.0, 18.0, ph.FEED_CU_PCT_NOMINAL)
    more_air = ph.flotation(120.0, 32.0, 420.0, 18.0, ph.FEED_CU_PCT_NOMINAL)
    longer = ph.flotation(120.0, 32.0, 340.0, 24.0, ph.FEED_CU_PCT_NOMINAL)
    assert coarse["r_v"] < base["r_v"]
    assert more_coll["r_v"] > base["r_v"] and more_coll["conc_cu_pct"] < base["conc_cu_pct"]
    assert more_air["r_v"] > base["r_v"] and more_air["conc_cu_pct"] < base["conc_cu_pct"]
    assert longer["r_v"] > base["r_v"]
    for res in (base, coarse, more_coll, more_air):
        assert 0.0 < res["r_v"] < ph.FLOT_RMAX
        # copper balance of the two-product split
        mp = res["mass_pull"]
        assert mp * res["conc_cu_pct"] + (1 - mp) * res["tail_cu_pct"] == pytest.approx(ph.FEED_CU_PCT_NOMINAL, rel=1e-9)


def test_harder_ore_coarsens_grind_and_costs_recovery_at_fixed_setpoints() -> None:
    prev = None
    for wi in (13.5, 14.5, 15.5, 16.9):
        ss = ph.steady_state(ph.NOMINAL_SETPOINTS, wi, ph.FEED_CU_PCT_NOMINAL, iterations=40)
        if prev is not None:
            assert ss["p80_um"] > prev["p80_um"]
            assert ss["recovery_pct"] < prev["recovery_pct"]
            assert ss["mill_load_pct"] > prev["mill_load_pct"]
        prev = ss


def test_steady_state_fixed_point_converges_with_mpc_iterations() -> None:
    """Warm-started from the current split, the MPC's unrolled fixed point matches the exact one
    for every move the MPC can make in one horizon (+-3 max steps) inside the mill-load envelope."""
    import random

    from kazakhmys.sim.mpc import SS_ITERATIONS

    rng = random.Random(2)
    checked = 0
    for _ in range(600):
        u0 = [rng.uniform(s.min + 0.2 * (s.max - s.min), s.max - 0.2 * (s.max - s.min)) for s in schema.SETPOINTS]
        wi = rng.choice((WI_NOM, 15.0, WI_HARD))
        base = ph.steady_state(tuple(u0), wi, ph.FEED_CU_PCT_NOMINAL, iterations=300)
        u = tuple(u0[i] + rng.uniform(-3, 3) * s.max_step for i, s in enumerate(schema.SETPOINTS))
        exact = ph.steady_state(u, wi, ph.FEED_CU_PCT_NOMINAL, iterations=300)
        if max(base["mill_load_pct"], exact["mill_load_pct"]) > schema.MILL_OVERLOAD_RULE[3]:
            continue  # beyond the overload tipping point the MPC is already penalised away
        fast = ph.steady_state(u, wi, ph.FEED_CU_PCT_NOMINAL, iterations=SS_ITERATIONS, ru0=base["ru"])
        assert fast["recovery_pct"] == pytest.approx(exact["recovery_pct"], abs=0.1)
        assert fast["p80_um"] == pytest.approx(exact["p80_um"], rel=5e-3)
        assert fast["power_kw"] == pytest.approx(exact["power_kw"], rel=2e-3)
        checked += 1
    assert checked > 300


def test_steady_state_fixed_point_converges_everywhere() -> None:
    import random

    rng = random.Random(1)
    for _ in range(300):
        u = tuple(rng.uniform(s.min, s.max) for s in schema.SETPOINTS)
        wi = rng.choice((WI_NOM, 15.0, WI_HARD))
        a = ph.steady_state(u, wi, ph.FEED_CU_PCT_NOMINAL, iterations=400)
        b = ph.steady_state(u, wi, ph.FEED_CU_PCT_NOMINAL, iterations=401)
        assert a["ru"] == pytest.approx(b["ru"], abs=1e-6)


# --------------------------------------------------------------------------- scenario obligations


@pytest.mark.parametrize("mode", [schema.MODE_MONITOR, schema.MODE_AUTO])
def test_normal_keeps_every_interlock_inactive(closed_loop, mode: str) -> None:
    cl = closed_loop(mode=mode)

    def check(c) -> None:
        assert c.gate.active_interlocks_snapshot() == []
        pump = c.engine.twin_features()[schema.thing_id("pump-01")]
        assert pump["pump_vib_mm_s"] <= schema.PUMP_HEALTHY_VIB_MM_S
        assert pump["bearing_temp_c"] <= schema.PUMP_HEALTHY_BEARING_TEMP_C
        assert c.engine.live.y["mill_load_pct"] < schema.MILL_OVERLOAD_RULE[3]

    cl.run(900, every=check)


def test_hard_ore_ramps_bond_wi_over_the_ramp() -> None:
    eng = PlantEngine()
    eng.step()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    wi = []
    for _ in range(60):
        wi.append(eng.twin_features()[schema.thing_id("ore-blend-current")]["bond_wi_kwh_t"])
        eng.step()
    assert wi[0] == pytest.approx(WI_NOM, abs=0.01)
    assert wi[int(schema.HARD_ORE_RAMP_S / 2)] == pytest.approx((WI_NOM + WI_HARD) / 2, abs=0.02)
    assert all(w == pytest.approx(WI_HARD, abs=0.01) for w in wi[int(schema.HARD_ORE_RAMP_S):])
    assert all(b >= a for a, b in zip(wi, wi[1:], strict=False))


def test_power_cap_is_twelve_percent_below_nominal_from_scenario_start() -> None:
    eng = PlantEngine()
    assert eng.limits()["power_cap_kw"] is None
    eng.set_scenario(schema.SCENARIO_POWER_CAP)
    lim = eng.limits()
    assert lim["power_cap_kw"] == pytest.approx(schema.POWER_CAP_FRACTION * lim["nominal_power_kw"], abs=0.1)
    assert eng.twin_features()[schema.thing_id("power-bus")]["power_cap_kw"] == lim["power_cap_kw"]
    eng.set_scenario(schema.SCENARIO_NORMAL)
    assert eng.limits()["power_cap_kw"] is None


@pytest.mark.parametrize("mode", [schema.MODE_MONITOR, schema.MODE_AUTO])
def test_pump_bearing_wear_meets_the_derate_milestones(closed_loop, mode: str) -> None:
    cl = closed_loop(mode=mode)
    cl.run(30)
    cl.engine.set_scenario(schema.SCENARIO_PUMP_WEAR)
    vib: dict[int, float] = {}

    def rec(c) -> None:
        el = int(round(c.engine.t_s - c.engine.scenario_started_at_s))
        vib[el] = c.engine.twin_features()[schema.thing_id("pump-01")]["pump_vib_mm_s"]

    cl.run(120, every=rec)
    first = schema.PUMP_DERATE_RULES[0][3]
    severe = schema.PUMP_DERATE_RULES[1][3]
    assert max(v for t, v in vib.items() if t <= schema.PUMP_WEAR_DERATE1_BY_S) >= first
    assert max(v for t, v in vib.items() if t <= schema.PUMP_WEAR_DERATE2_BY_S) >= severe
    names = {i["name"] for i in cl.gate.active_interlocks_snapshot()}
    assert {"pump_bearing_vibration_derate", "pump_bearing_vibration_severe_derate"} <= names
    diag = cl.engine.diagnostics()["pump_bearing"]
    assert diag["anomaly"] is True
    assert diag["maintenance_order"] and diag["maintenance_order"].startswith("wo:WO-")
    assert diag["rul_h"] < 0.5 * ph.PUMP_RUL_HEALTHY_H


@pytest.mark.parametrize("scenario", schema.SCENARIO_IDS)
@pytest.mark.parametrize("mode", [schema.MODE_MONITOR, schema.MODE_AUTO])
def test_kpis_stay_inside_the_fixed_chart_axes(closed_loop, scenario: str, mode: str) -> None:
    cl = closed_loop(mode=mode)
    cl.run(20)
    cl.engine.set_scenario(scenario)

    def check(c) -> None:
        s = c.engine.series()
        for series in (s["live"], s["baseline_monitor"]):
            for key, (_t, _f, _u, (lo, hi), _e, _h) in schema.KPIS.items():
                assert lo <= series[key] <= hi, (scenario, mode, key, series[key], c.engine.t_s)

    cl.run(900, every=check)


# --------------------------------------------------------------------------- engine views


def test_twin_features_cover_every_dti_twin_and_feature() -> None:
    eng = PlantEngine()
    eng.step()
    feats = eng.twin_features()
    dti = [t for t in schema.TWINS if t.lifecycle_stage == "DTI"]
    assert set(feats) == {t.thing_id for t in dti} and len(feats) == 20
    for spec in dti:
        assert list(feats[spec.thing_id]) == list(spec.features)
        for name, value in feats[spec.thing_id].items():
            if name == "power_cap_kw":
                assert value is None
            elif name == "state":
                assert value in (*schema.EQUIPMENT_STATES, *schema.PLANT_STATES, *schema.MPC_STATES)
            elif name in ("control_mode",):
                assert value in schema.MODES
            elif name == "lot_id":
                assert isinstance(value, str) and value.startswith("LOT-")
            elif name == "kill_switch_engaged":
                assert value is False
            elif name == "mpc_solve_ms":
                assert value is None
            else:
                assert isinstance(value, (int, float)) and math.isfinite(value), (spec.name, name)
    # stable within one tick (noise is drawn once per tick)
    assert eng.twin_features() == feats
    assert set(eng.series()["live"]) == set(schema.HISTORY_SERIES)
    assert set(eng.series()["baseline_monitor"]) == set(schema.HISTORY_SERIES)
    assert set(eng.limits()) == {"power_kw", "power_cap_kw", "nominal_power_kw", "conc_grade_floor_pct_sim"}


def test_setpoint_pvs_follow_applied_setpoints_through_actuator_lag() -> None:
    eng = PlantEngine()
    eng.apply_setpoint("pump-01.speed_sp_rpm", 800.0)
    assert eng.setpoints()["pump-01.speed_sp_rpm"] == 800.0
    eng.step()
    pv1 = eng.live.pv["pump-01.speed_sp_rpm"]
    assert 800.0 < pv1 < 860.0
    for _ in range(30):
        eng.step()
    assert eng.live.pv["pump-01.speed_sp_rpm"] == pytest.approx(800.0, abs=0.1)
    assert eng.baseline.sp["pump-01.speed_sp_rpm"] == 860.0  # shadow never takes commands


def test_baseline_monitor_is_a_shadow_forked_at_scenario_start() -> None:
    eng = PlantEngine()
    for _ in range(40):
        eng.step()
    eng.apply_setpoint("conveyor-01.feed_rate_sp_tph", 140.0)
    for _ in range(40):
        eng.step()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    assert eng.baseline.mill_solids_t == eng.live.mill_solids_t  # forked from live state
    assert eng.baseline.sp == ph.NOMINAL_SETPOINTS  # ... but runs the MONITOR (design) setpoints
    ref = PlantEngine()  # a pure MONITOR plant through the same disturbance history
    for _ in range(80):
        ref.step()
    ref.set_scenario(schema.SCENARIO_HARD_ORE)
    for _ in range(600):
        eng.step()
        ref.step()
    assert eng.series()["baseline_monitor"]["power_kw"] == pytest.approx(ref.series()["live"]["power_kw"], rel=1e-3)
    assert eng.series()["baseline_monitor"]["recovery_pct"] == pytest.approx(ref.series()["live"]["recovery_pct"], abs=0.5)


def test_lab_assays_are_periodic_and_delayed() -> None:
    eng = PlantEngine()
    got: list[tuple[float, dict]] = []
    for _ in range(700):
        eng.step()
        for a in eng.drain_assays():
            got.append((eng.t_s, a))
    assert [t for t, _ in got] == [210.0, 330.0, 450.0, 570.0, 690.0]
    for t, a in got:
        assert a["schema"] == "km.assay.v1"
        assert a["reported_at_s"] == t and a["reported_at_s"] - a["sampled_at_s"] == schema.LAB_REPORT_DELAY_S
        assert a["delay_s"] == schema.LAB_REPORT_DELAY_S
        assert set(a["values"]) == {"lab_feed_cu_pct", "lab_bond_wi_kwh_t", "lab_p80_um", "lab_conc_cu_pct", "lab_tail_cu_pct"}
        assert set(a["estimates_at_sample"]) == {"est_p80_um", "est_conc_cu_pct", "est_tail_cu_pct"}
        assert a["residuals"]["p80_um"] == pytest.approx(a["values"]["lab_p80_um"] - a["estimates_at_sample"]["est_p80_um"], abs=0.01)
        assert a["sample_id"].startswith("LAB-") and a["lot_id"].startswith("LOT-")
    assert eng.drain_assays() == []
    lab = eng.twin_features()[schema.thing_id("concentrate-lot-active")]["lab_conc_cu_pct"]
    assert lab == got[-1][1]["values"]["lab_conc_cu_pct"]


def test_energy_anomaly_flags_hard_ore_until_the_lab_confirms_it() -> None:
    eng = PlantEngine()
    eng.set_scenario(schema.SCENARIO_HARD_ORE)
    flags = []
    for _ in range(500):
        eng.step()
        flags.append(eng.diagnostics()["energy"]["anomaly"])
    assert any(flags[20:120])  # raised once the mill feels the harder ore
    assert not flags[-1]  # cleared after lab Bond Wi assays reach the reference model
    assert eng.diagnostics()["energy"]["wi_reference_kwh_t"] == pytest.approx(WI_HARD, abs=0.5)


def test_engine_is_deterministic_for_a_seed() -> None:
    def run(seed: int) -> dict:
        eng = PlantEngine(seed=seed)
        eng.set_scenario(schema.SCENARIO_PUMP_WEAR)
        for _ in range(150):
            eng.step()
        return {"f": eng.twin_features(), "s": eng.series(), "a": eng.drain_assays()}

    assert run(11) == run(11)
    assert run(11)["f"] != run(12)["f"]


def test_reset_restores_design_state() -> None:
    eng = PlantEngine()
    eng.set_scenario(schema.SCENARIO_POWER_CAP)
    eng.apply_setpoint("pump-01.speed_sp_rpm", 700.0)
    for _ in range(50):
        eng.step()
    eng.reset()
    assert eng.t_s == 0.0 and eng.scenario == schema.SCENARIO_NORMAL
    assert eng.setpoints() == ph.NOMINAL_SETPOINTS
    assert eng.limits()["power_cap_kw"] is None
    with pytest.raises(ValueError):
        eng.set_scenario("no_such_scenario")
