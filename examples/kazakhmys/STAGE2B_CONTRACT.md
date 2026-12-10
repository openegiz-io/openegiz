# Stage 2b Interface Contract — Shatyrkul showcase (`kazakhmys.egiz.net`)

Binding API / DOM / token contract between the Phase 1 modules. Constants live in
`examples/kazakhmys/common/schema.py` (import as `from kazakhmys.common import schema`
with `examples/` on `sys.path`); this file fixes the wire formats and seams around them.
Change either only together. Schema version tag: `km.v1`.

Upstream sources: Stage 2b brief §1–§5, Stage 0 contract §2–§5, Stage 2a code on
`7f4d5e4` (`services/control-gateway`, `services/extended-api`).
Design authority: brief §3 (no `PRODUCT.md`/`DESIGN.md` in repo; `impeccable context`
returned `NO_PRODUCT_MD` / `PRODUCT_INIT_REQUIRED`, so the brief is the pinned visual brief
and the hydro portal tokens are the committed world).

Hygiene for every file you author: write `ISO 23247` only (no part numbers), no other
concentrating sites than the five in `sites.json`, no published concentrate grade (the
`СИМ` floor only), compute is `18 узлов NVIDIA GB10`, no lab hostnames or private IPs.

---

## 1. Module ownership (Phase 1)

| Module | Owns (author only these) |
|---|---|
| `contract-harness` | `STAGE2B_CONTRACT.md`, `common/schema.py`, `__init__.py`, `common/__init__.py`, `policy.shatyrkul.json`, `portal/static/data/sites.json`, `.gitignore` entry |
| `sim-backend` | `sim/physics.py`, `sim/mpc.py`, `sim/engine.py` (§2.2 facade), `sim/opcua_sim.py`, `sim/mpc_worker.py`, `sim/diagnostics_worker.py`, `sim/__init__.py`, `sim/Dockerfile`, `sim/requirements.txt`, `twin/twins.json`, `twin/setup_twins.py`, `tests/test_physics.py`, `tests/test_mpc.py`, `tests/test_opcua_roundtrip.py`, `tests/conftest.py` |
| `glb-and-grafana` | `scripts/generate_shatyrkul_glb.py`, `scripts/validate_glb.py`, `portal/static/models/shatyrkul-plant.glb`, `portal/static/js/glb_loader.js`, `grafana/dashboard.json`, `tests/test_glb.py` |
| `cutaway-3d` | `portal/static/js/cutaway3d.js`, `portal/static/js/cutaway2d.js`, `portal/static/js/pins.js`, `portal/static/i18n/stage.{ru,kk,en}.json` |
| `portal-shell-ui` | `portal/static/index.html`, `portal/static/styles.css`, `portal/static/js/{app,store,api,i18n,dock,drawer,chart}.js`, `portal/static/js/drawers/{passport,gate,thread,about}.js`, `portal/static/i18n/core.{ru,kk,en}.json`, `portal/static/img/*`, already-vendored `fonts/`, `vendor/` |
| `map-tour-server` | `portal/server.py`, `portal/backend_standalone.py`, `portal/backend_live.py`, `portal/ledger.py`, `portal/Dockerfile`, `portal/requirements.txt`, `portal/__init__.py`, `portal/static/js/{map,tour}.js`, `portal/static/i18n/{map,tour}.{ru,kk,en}.json`, `portal/static/data/kazakhstan-outline.geojson`, `deploy/compose/docker-compose.example-kazakhmys.yml`, `deploy/compose/docker-compose.example-kazakhmys.prod.yml`, `tests/test_server.py` |
| integration (Phase 2) | `tests/e2e/kazakhmys-e2e.mjs`, `examples/kazakhmys/README*.md`, `.impeccable/kazakhmys-finish-review.md` |

All paths without a prefix are under `examples/kazakhmys/`. Never edit Stage 2a files.

---

## 2. Runtime topology and Python seams

### 2.1 Processes, ports, env

| Process | Listen | Notes |
|---|---|---|
| portal (`server.py`, aiohttp) | `0.0.0.0:8088` in container → host `127.0.0.1:8092` | compose project `openegiz-km` only |
| `shatyrkul-sim` (live mode) | OPC UA `4840` + control HTTP `18093`, internal network only | endpoint `opc.tcp://shatyrkul-sim:4840/openegiz/shatyrkul/` |
| control-gateway (live) | `8091` internal | `SAFETY_POLICY_PATH=/config/policy.json` ← `policy.shatyrkul.json`, `OPCUA_ENDPOINT` = sim endpoint |
| extended-api (live) | `8080` internal | Digital Thread + Twin Sync Health |

Portal env: `KM_BACKEND=standalone|live` (default `standalone`), `KM_PORT=8088`,
`KM_POLICY_PATH` (default `<examples/kazakhmys>/policy.shatyrkul.json`),
`KM_CONTROL_GATEWAY_URL=http://control-gateway:8091`, `KM_EXTENDED_API_URL=http://extended-api:8080`,
`KM_DITTO_URL=http://ditto-nginx:80`, `KM_SIM_URL=http://shatyrkul-sim:18093`,
`KM_GRAFANA_URL` (unset → passport hides the Grafana link), `KM_MAX_SESSIONS=24`.

Container layout: `examples/kazakhmys` → `/app/kazakhmys`, `services/control-gateway/control_gateway`
→ `/app/control_gateway`, `PYTHONPATH=/app`. Standalone imports the Stage 2a gate directly:
`from control_gateway.safety_gate import SafetyGate`, `from control_gateway.policy import load_policy_file`,
`from control_gateway.audit_store import InMemoryAuditStore` (zero duplicated gate rules).

### 2.2 `sim/engine.py` facade (sim-backend implements, server and workers consume)

```python
class PlantEngine:
    def __init__(self, *, seed: int = 23, dt_s: float = 1.0) -> None: ...
    t_s: float                      # simulated seconds since start
    scenario: str                   # schema.SCENARIO_IDS
    scenario_started_at_s: float
    def set_scenario(self, scenario_id: str) -> None   # forks baseline_monitor from the live state now
    def reset(self) -> None                            # normal scenario, nominal setpoints, t_s=0
    def step(self) -> None                             # advances live AND baseline_monitor by dt_s
    def apply_setpoint(self, key: str, value: float) -> None  # ONLY with a gate applied_value
    def setpoints(self) -> dict[str, float]            # live commanded value per setpoint key
    def twin_features(self) -> dict[str, dict[str, float | str]]  # thing_id -> feature -> value (20 DTI twins)
    def series(self) -> dict[str, dict[str, float]]    # {"live": {...}, "baseline_monitor": {...}} over schema.HISTORY_SERIES
    def limits(self) -> dict  # {"power_kw", "power_cap_kw" (None unless power_cap_12), "nominal_power_kw", "conc_grade_floor_pct_sim"}
    def diagnostics(self) -> dict                      # §3.3 "diagnostics"
    def mpc_cycle(self, *, effective_bounds: dict[str, tuple[float, float]]) -> dict  # MpcResult below
    def drain_assays(self) -> list[dict]               # km.assay.v1 records completed since last call
```

`MpcResult`:
```json
{"cycle_id": "mpc-000368", "t_s": 1840.0, "solver": "scipy-slsqp", "solve_ms": 41.7, "status": "optimal",
 "moves": [{"key": "pump-01.speed_sp_rpm", "thing_id": "org.openegiz.shatyrkul:pump-01", "field": "speed_sp_rpm", "value": 835.0}],
 "predicted": {"d_recovery_pct": 1.2, "d_specific_energy_kwh_t": -0.6, "horizon_s": 60}}
```
`status`: `optimal | fallback | infeasible`. `predicted` is MPC horizon outcome minus the
no-move outcome. Moves with `|Δ| < MPC_MOVE_DEADBAND_FRAC × max_step` are omitted.
`effective_bounds` come from the gate's active interlocks (cap_max/cap_min) so the MPC
never proposes into a derate.

Physics obligations fixed here (tuned by sim-backend): nominal `normal` keeps every
interlock inactive (`PUMP_HEALTHY_*`, `MILL_LOAD_NOMINAL_PCT`); `hard_ore_25` ramps Wi
`13.5 → 16.9` over `HARD_ORE_RAMP_S`; `power_cap_12` sets `power_cap_kw = 0.88 × nominal_power_kw`
at scenario start; `pump_bearing_wear` reaches `pump_vib_mm_s ≥ 4.5` by `+20 s` and `≥ 7.1`
by `+90 s`; KPI values stay inside the fixed chart axes of `schema.KPIS` in all scenarios
under both MONITOR and AUTO; AUTO beats the MONITOR baseline on `hard_ore_25` recovery.

### 2.3 Standalone tick loop (server, per session)

Every simulated second: `engine.step()` → `gate.record_observation(thing_id, features)` for
every twin in the policy allowlist (feeds watchdog + interlock cache; setpoint fields are
features, so the rate limiter has a reference) → every `MPC_CADENCE_S` run `mpc_cycle()`
and submit each move as a `SetpointCommand(source="mpc", requested_by="mpc-controller-01",
correlation_id=f"{cycle_id}:{key}", reason=f"MPC {cycle_id}")` to `gate.handle_setpoint_command`;
on `applied|clamped_and_applied` call `engine.apply_setpoint(key, applied_value)`.
MPC runs in all modes (MONITOR rows are `rejected_monitor` = logged recommendation). In
ADVISORY a new cycle is submitted only when no proposal is pending. The gate `OpcUaBackend`
in standalone is an in-process adapter whose `write_node` calls `engine.apply_setpoint`
(node id ↔ key via `schema.opcua_node_id`). Gate clock = session start wall time + `t_s`.
Mode change away from ADVISORY: server rejects every pending proposal (`actor="portal-server"`,
`reason="mode changed to <MODE>"`), live mode included.

**Sessions:** standalone runs one sandbox (engine + gate + audit store + ledger) per visitor,
keyed by cookie `km_session` (random 128-bit, `HttpOnly; SameSite=Lax; Path=/`), LRU-evicted
when idle > 15 min or above `KM_MAX_SESSIONS`. A missing or evicted cookie creates a fresh
sandbox. Live mode is one shared plant (the real gateway); no sandboxes.

### 2.4 Live mode wiring

| Concern | Live source |
|---|---|
| plant state, baseline_monitor, assays, scenario | sim control HTTP: `GET {KM_SIM_URL}/snapshot` (1 Hz; body = engine-derived `twins`, `series`, `limits`, `diagnostics`, `scenario`, `t_s`, `assays[]`), `POST /scenario {"scenario_id"}` |
| mode, kill-switch, proposals, approve/reject, commands, interlocks | control-gateway REST, forwarded 1:1 |
| operator setpoint | Ditto `POST {KM_DITTO_URL}/api/2/things/{thingId}/inbox/messages/setpoint?timeout=0` body `{"field","value","correlation_id","ttl_sec":120,"requested_by":"portal-operator","reason","issued_at"}`; outcome read back via gateway `GET /api/commands?correlation_id=` |
| MPC | `sim/mpc_worker.py` publishes the same body to Ditto live messages, cadence `MPC_CADENCE_S` |
| Digital Thread | extended-api `/api/digital-thread/*`, written by `sim/diagnostics_worker.py` + `mpc_worker.py` |
| sync health | extended-api `GET /api/twins/health?namespace=org.openegiz.shatyrkul` |

---

## 3. Portal REST API (same origin, JSON, `Content-Type: application/json`)

Errors: `{"error": "<message>", "details"?: [...]}` with `400` validation, `404` unknown
id / standalone-only route in live mode, `409` proposal not pending, `502` upstream failure
(live), `503` not ready. Every mutating body accepts `actor` (default `"portal-operator"`) and
optional `reason`.

| Method + path | Request | Response schema |
|---|---|---|
| `GET /health` | – | `km.health.v1` §3.1 |
| `GET /api/meta` | – | `km.meta.v1` §3.2 |
| `GET /api/state` | – | `km.state.v1` §3.3 |
| `GET /api/history?window_s=600` | `60 ≤ window_s ≤ 1800` | `km.history.v1` §3.4 |
| `GET /api/stream` | – | SSE §4 |
| `GET /api/sites` | – | `static/data/sites.json` verbatim |
| `GET /api/twins/{thingId}` | – | `km.passport.v1` §3.5 |
| `POST /api/mode` | `{"mode":"AUTO"}` | gateway shape `{"default_mode","twin_modes","audit":CommandAuditRecord}` |
| `POST /api/kill-switch` | `{"engaged":true}` | `{"kill_switch":KillSwitchState,"audit":CommandAuditRecord}` |
| `POST /api/scenario` | `{"scenario_id":"hard_ore_25"}` | `{"scenario": <state.scenario>}` |
| `POST /api/setpoints` | `{"key":"pump-01.speed_sp_rpm","value":800}` | `km.decision.v1` (200) or `{"correlation_id","status":"submitted"}` (202, live after 3 s) |
| `GET /api/proposals?status=pending&thing_id=` | – | `{"items":[km.proposal.v1],"count"}` |
| `POST /api/proposals/{id}/approve` · `/reject` | `{}` | `{"proposal":km.proposal.v1,"outcome":CommandAuditRecord,"decision":km.decision.v1}` |
| `POST /api/proposals/cycle/{cycleId}/approve` · `/reject` | `{}` | `{"items":[{proposal,outcome,decision}],"count"}` |
| `GET /api/commands?thing_id&field&status&correlation_id&limit=50&offset=0` | – | gateway shape `{"items":[CommandAuditRecord],"total","limit","offset"}` |
| `GET /api/thread/current` · `/api/thread/{threadId}` | – | `km.thread.v1` §3.7 |
| `GET /api/digital-thread/links` · `/lineage/{twinId}` · `/events`, `POST /api/digital-thread/validate` | as extended-api | extended-api shapes verbatim (standalone: in-memory ledger; a twin "exists" iff in `schema.TWIN_IDS`) |
| `POST /api/sim/reset` (standalone only) | `{}` | `km.state.v1` (normal, MONITOR, kill-switch released, empty log/ledger) |
| `POST /api/sim/advance` (standalone only) | `{"seconds":60}` (≤ `SIM_ADVANCE_MAX_S`) | `km.state.v1`; runs ticks synchronously incl. MPC/gate |

`CommandAuditRecord`, `Proposal`, `KillSwitchState` and `active_interlocks` items are the
exact Stage 2a `to_dict()` / `active_interlocks_snapshot()` shapes (`services/control-gateway/control_gateway/models.py`, `safety_gate.py`).

### 3.1 `GET /health` — honest mode

```json
{"schema": "km.health.v1", "status": "ok", "service": "kazakhmys-portal", "backend": "standalone",
 "simulated": true, "data_source": "physics-simulator", "plant_dcs_connected": false,
 "uptime_s": 1850, "sessions": 3,
 "components": {"physics": "ok", "mpc": "ok", "safety_gate": "ok", "digital_thread": "ok",
                "control_gateway": "n/a", "extended_api": "n/a", "ditto": "n/a", "opcua_sim": "n/a"},
 "mpc": {"solver": "scipy-slsqp", "mean_solve_ms": 38.4},
 "policy": {"file": "policy.shatyrkul.json", "allowlisted_twins": 5, "writable_fields": 5}}
```
`status`: `ok | degraded` (HTTP 200) or `down` (HTTP 503). `components.*`: `ok | down | n/a`.
`plant_dcs_connected` is always `false`. In live mode `backend:"live"`, `simulated:true`
(the plant is still `shatyrkul-sim`), and any `down` component makes `status:"degraded"`.

### 3.2 `GET /api/meta`

```json
{"schema": "km.meta.v1", "backend": "standalone",
 "twins": [{"thing_id": "org.openegiz.shatyrkul:pump-01", "name": "pump-01", "ome_category": "equipment",
            "lifecycle_stage": "DTI", "global_id": "urn:openegiz:shatyrkul:pump-01",
            "parent": "org.openegiz.shatyrkul:circuit-comminution",
            "names": {"ru": "Шламовый насос", "kk": "Шлам сорғысы", "en": "Slurry pump"},
            "features": ["pump_speed_rpm", "speed_sp_rpm", "..."], "glb_nodes": ["SlurryPump_01"],
            "setpoints": ["pump-01.speed_sp_rpm"]}],
 "setpoints": [{"key": "pump-01.speed_sp_rpm", "thing_id": "...", "field": "speed_sp_rpm", "min": 550, "max": 980,
                "max_step": 25, "unit": "rpm", "nominal": 860, "pv_feature": "pump_speed_rpm"}],
 "scenarios": [{"id": "hard_ore_25", "labels": {"ru": "Руда +25%", "kk": "Кен +25%", "en": "Ore +25%"}, "disturbance": true}],
 "modes": ["MONITOR", "ADVISORY", "AUTO"],
 "kpis": [{"key": "recovery_pct", "thing_id": "org.openegiz.shatyrkul:plant-01", "feature": "est_recovery_pct",
           "unit": "%", "axis": [78, 94], "delta_eps": 0.3, "higher_is_better": true}],
 "feature_units": {"pump_vib_mm_s": "mm/s"}, "feature_channels": {"pump_vib_mm_s": "sensor"},
 "glb_nodes": {"SlurryPump_01": "org.openegiz.shatyrkul:pump-01"},
 "gate_checks": ["allowlist", "mode", "kill_switch", "watchdog", "guardrails"],
 "interlocks": [{"thing_id": "...pump-01", "field": "speed_sp_rpm", "name": "pump_bearing_vibration_derate",
                 "source_thing_id": "...pump-01", "feature": "pump_vib_mm_s", "operator": "gte", "threshold": 4.5,
                 "action": "cap_max", "cap_value": 820, "reason": "..."}],
 "limits": {"conc_grade_floor_pct_sim": 21.0, "power_cap_fraction": 0.88},
 "mpc": {"cadence_s": 5, "horizon_steps": 12},
 "grafana_base": null,
 "facts": {"plant": "schema.PLANT_FACTS", "lab": "schema.LAB_FACTS"}}
```
All values are generated from `schema.py` + the loaded policy; never hand-written.

### 3.3 `GET /api/state` and SSE `snapshot` — `km.state.v1`

```json
{"schema": "km.state.v1", "seq": 1842, "ts": "2026-12-10T09:30:42.000Z", "t_s": 1842.0,
 "backend": "standalone", "simulated": true,
 "mode": "AUTO",
 "kill_switch": {"engaged": false, "actor": "system", "reason": null, "updated_at": "2026-12-10T09:00:00Z"},
 "scenario": {"id": "hard_ore_25", "started_at_s": 1700.0, "elapsed_s": 142.0, "thread_id": "km:hard_ore_25:1700"},
 "kpis": {
   "recovery_pct":          {"live": 88.6, "baseline": 85.2, "delta": 3.4,  "unit": "%"},
   "p80_um":                {"live": 124.0, "baseline": 158.0, "delta": -34.0, "unit": "µm"},
   "specific_energy_kwh_t": {"live": 15.1, "baseline": 16.4, "delta": -1.3, "unit": "kWh/t"}},
 "setpoints": {
   "pump-01.speed_sp_rpm": {"value": 740.0, "pv": 752.3, "baseline": 860.0, "min": 550, "max": 980,
                            "effective_min": 550, "effective_max": 740, "max_step": 25, "unit": "rpm",
                            "derated": true}},
 "twins": {"org.openegiz.shatyrkul:pump-01": {"pump_speed_rpm": 752.3, "pump_vib_mm_s": 7.4, "state": "derated"}},
 "baseline_monitor": {"recovery_pct": 85.2, "p80_um": 158.0, "specific_energy_kwh_t": 16.4,
                      "power_kw": 2380.0, "throughput_tph": 150.0, "conc_cu_pct": 21.6},
 "limits": {"power_kw": 2050.0, "power_cap_kw": null, "nominal_power_kw": 2400.0, "conc_grade_floor_pct_sim": 21.0},
 "gate": {"active_interlocks": [], "pending_proposals": 0, "watchdog_stale": [],
          "connections": {"mqtt": true, "opcua": true, "db": true}},
 "mpc": {"last_cycle_id": "mpc-000368", "last_cycle_t_s": 1840.0, "solver": "scipy-slsqp",
         "solve_ms": 41.7, "status": "optimal", "state": "idle"},
 "diagnostics": {"pump_bearing": {"anomaly": true, "rul_h": 310.0, "vib_mm_s": 7.4, "bearing_temp_c": 72.0,
                                  "maintenance_order": "wo:WO-0001"},
                 "energy": {"anomaly": false, "residual_kwh_t": 0.1}},
 "sync": {"org.openegiz.shatyrkul:pump-01": {"syncLagMs": 180, "status": "healthy",
          "residuals": [{"feature": "est_p80_um", "actual": 126.0, "predicted": 124.0, "residual": 2.0, "unit": "µm"}]}},
 "last_assay": null}
```

| Field | Rule |
|---|---|
| `seq` | monotonic per session/stream, shared with all SSE event ids |
| `mode` | gateway `default_mode` (portal never sets per-twin modes) |
| `kpis.*.delta` | `live − baseline`; UI shows a delta pill only when `abs(delta) ≥ delta_eps` |
| `setpoints.*` | keyed by `schema.SETPOINTS[].key`; `value` = last applied command (nominal before first), `pv` = `SETPOINT_PV` feature, `baseline` = baseline_monitor setpoint (always nominal), `effective_*` = bounds after active interlocks, `derated` = `effective_max < max` |
| `twins` | all 20 DTI twins, every feature listed in `TwinSpec.features` (DTP twin omitted); `state` strings from `EQUIPMENT_STATES` / `PLANT_STATES` / `MPC_STATES` |
| `baseline_monitor` | shadow integrator values for `schema.HISTORY_SERIES` (same disturbance, no MPC; forked from live at each scenario change) |
| `limits.power_cap_kw` | non-null only in `power_cap_12` |
| `gate.active_interlocks` | Stage 2a `active_interlocks_snapshot()` verbatim |
| `mpc.state` | `schema.MPC_STATES`: `idle`, `solving`, `holding` (ADVISORY pending), `halted` (kill-switch) |
| `sync` | standalone: `syncLagMs` = tick age (≤ 1000), `status:"healthy"`; live: extended-api Twin Sync Health records |
| `last_assay` | most recent `km.assay.v1` or `null` |

### 3.4 `GET /api/history` — `km.history.v1`

```json
{"schema": "km.history.v1", "window_s": 600, "t_s": [1243.0, 1244.0],
 "live": {"recovery_pct": [89.9, 89.8], "p80_um": [121.0, 121.4], "specific_energy_kwh_t": [14.6, 14.7],
          "power_kw": [2390.0, 2391.0], "throughput_tph": [150.0, 150.0], "conc_cu_pct": [22.1, 22.0]},
 "baseline_monitor": {"recovery_pct": [89.9, 89.8]},
 "marks": [{"t_s": 1700.0, "kind": "scenario", "value": "hard_ore_25"},
           {"t_s": 1760.0, "kind": "mode", "value": "AUTO"},
           {"t_s": 1801.0, "kind": "kill_switch", "value": true}]}
```
1 sample per simulated second, equal-length arrays, `null` for gaps. Charts use the fixed
axis from `meta.kpis[].axis` and a fixed x window; out-of-axis values clip to the edge with a
marker. The ghost curve is `baseline_monitor`, drawn dashed in `--ghost`.

### 3.5 `GET /api/twins/{thingId}` — `km.passport.v1`

```json
{"schema": "km.passport.v1", "thing_id": "org.openegiz.shatyrkul:pump-01",
 "names": {"ru": "Шламовый насос", "kk": "Шлам сорғысы", "en": "Slurry pump"},
 "iso23247": {"omeCategory": "equipment", "lifecycleStage": "DTI", "globalId": "urn:openegiz:shatyrkul:pump-01",
              "relationships": [{"type": "partOf", "targetId": "org.openegiz.shatyrkul:circuit-comminution"},
                                {"type": "instanceOf", "targetId": "org.openegiz.shatyrkul:dtp-flowsheet-v1"}]},
 "parent": "org.openegiz.shatyrkul:circuit-comminution",
 "features": {"pump_vib_mm_s": {"value": 7.4, "unit": "mm/s", "channel": "sensor"}},
 "setpoints": [{"key": "pump-01.speed_sp_rpm", "value": 740.0, "pv": 752.3, "min": 550, "max": 980,
                "effective_min": 550, "effective_max": 740, "max_step": 25, "unit": "rpm", "derated": true}],
 "sync": {"syncLagMs": 180, "status": "healthy", "residuals": []},
 "interlocks": [],
 "glb_nodes": ["SlurryPump_01"],
 "grafana_url": null}
```
`iso23247` mirrors `twin/twins.json` (`relationships`: `partOf` → `_parents`; every DTI twin
also `instanceOf` → `dtp-flowsheet-v1`). `grafana_url` =
`{KM_GRAFANA_URL}/d/openegiz-kazakhmys/shatyrkul?orgId=1&var-thing={thingId}` or `null`.

### 3.6 Gate decision — `km.decision.v1` (also SSE `command`)

```json
{"schema": "km.decision.v1", "correlation_id": "mpc-000368:pump-01.speed_sp_rpm",
 "thing_id": "org.openegiz.shatyrkul:pump-01", "field": "speed_sp_rpm", "key": "pump-01.speed_sp_rpm",
 "decision": "applied", "status": "clamped_and_applied", "mode": "AUTO",
 "requested_value": 900.0, "applied_value": 740.0, "proposal_id": null,
 "checks": [{"id": "allowlist", "result": "pass", "notes": null},
            {"id": "mode", "result": "pass", "notes": null},
            {"id": "kill_switch", "result": "pass", "notes": null},
            {"id": "watchdog", "result": "pass", "notes": null},
            {"id": "guardrails", "result": "adjusted", "notes": "cap_max:pump_bearing_vibration_severe_derate<= 740.0 (...)"}],
 "audit": {"id": 41, "correlation_id": "...", "status": "clamped_and_applied", "...": "CommandAuditRecord"}}
```
`decision` = `schema.STATUS_DECISION[status]` (`applied | pending | rejected | failed | info`).
`checks` = `schema.derive_gate_checks(status, clamp_notes, interlock_notes)` (`pass | adjusted |
held | fail | skipped`; empty for `info` rows such as `mode_changed`). `key` is `null` for
`*`-target rows. Stage 2a applies interlock caps after the rate limiter, so a derate is immediate.

Proposal — `km.proposal.v1` = Stage 2a `Proposal.to_dict()` plus:
```json
{"key": "pump-01.speed_sp_rpm",
 "km": {"cycle_id": "mpc-000368", "current_value": 860.0,
        "predicted": {"d_recovery_pct": 1.2, "d_specific_energy_kwh_t": -0.6, "horizon_s": 60}}}
```
`cycle_id` = `correlation_id` before the first `:`.

Lab assay — `km.assay.v1` (SSE `assay`, `state.last_assay`):
```json
{"schema": "km.assay.v1", "sample_id": "LAB-000014", "lot_id": "LOT-0007",
 "sampled_at_s": 1680.0, "reported_at_s": 1770.0, "delay_s": 90.0,
 "values": {"lab_feed_cu_pct": 0.61, "lab_bond_wi_kwh_t": 16.7, "lab_p80_um": 129.0,
            "lab_conc_cu_pct": 21.9, "lab_tail_cu_pct": 0.071},
 "estimates_at_sample": {"est_p80_um": 126.0, "est_conc_cu_pct": 22.1, "est_tail_cu_pct": 0.068},
 "residuals": {"p80_um": 3.0, "conc_cu_pct": -0.2, "tail_cu_pct": 0.003},
 "thread_link_id": "6f1c..."}
```
Sampled every `LAB_SAMPLE_PERIOD_S`, reported `LAB_REPORT_DELAY_S` later. All values are `СИМ`.

### 3.7 Digital Thread DAG — `km.thread.v1`

One thread per scenario run: `thread_id = schema.thread_id_for(scenario_id, started_at_s)`.
Links are ordinary extended-api `DigitalThreadLink`s; artifacts that are not twins are
addressed by `sourceStoreRef` / `targetStoreRef`. Node key = `"{twinId}#{storeRef}"`.

| Node kind | Twin | `storeRef` |
|---|---|---|
| `dtp_flowsheet` | `dtp-flowsheet-v1` | `dtp:flowsheet:v1` |
| `ore_lot` | `ore-blend-current` | `ore-lot:{lot_id}` |
| `disturbance` | `schema.SCENARIO_TWIN[scenario]` | `event:{scenario_id}:{started_at_s}` |
| `mpc_proposal` | `mpc-controller-01` | `mpc:{cycle_id}` |
| `gate_decision` | `mpc-controller-01` | `command_log:{correlation_id}` |
| `opcua_command` | setpoint target twin | `opcua:{node_id}@{correlation_id}` |
| `lab_assay` | `concentrate-lot-active` | `lab:{sample_id}` |
| `concentrate_lot` | `concentrate-lot-active` | `conc-lot:{lot_id}` |
| `maintenance_order` | `pump-01` | `wo:{wo_id}` |

`relationType` and stages: `schema.THREAD_RELATIONS`. Every link carries
`metadata = {"source_kind", "target_kind", "scenario_id", "t_s", ...detail}`; `actor` =
`mpc-controller-01` / `diagnostics-worker` / `portal-operator`.
Write rules: scenario start → `instantiated_from_design` + `disturbance_observed`; the first
3 MPC cycles after start plus every operator approve/reject → `mpc_proposed`, one
`gate_evaluated` per decision, one `actuated` per applied decision; next assay after an
applied command → `verified_by_assay` (from the latest `opcua_command`) + `produced_lot`;
`pump_bearing_wear` anomaly → `maintenance_requested` once. Cap 60 links per thread.
`normal` threads hold only the design link.

```json
{"schema": "km.thread.v1", "thread_id": "km:hard_ore_25:1700", "scenario_id": "hard_ore_25",
 "nodes": [{"key": "org.openegiz.shatyrkul:dtp-flowsheet-v1#dtp:flowsheet:v1", "kind": "dtp_flowsheet",
            "twin_id": "org.openegiz.shatyrkul:dtp-flowsheet-v1", "stage": "design",
            "store_ref": "dtp:flowsheet:v1", "created_at": "2026-12-10T09:28:20Z", "meta": {}}],
 "edges": [{"id": "<link id>", "source": "<node key>", "target": "<node key>",
            "relation_type": "instantiated_from_design", "created_at": "2026-12-10T09:28:20Z"}],
 "links": ["DigitalThreadLink (extended-api shape)"]}
```
Validate button → `POST /api/digital-thread/validate {"threadId": thread_id}`; response is the
extended-api shape (`checkedLinks`, `validLinks`, `brokenLinks`, `missingSource`, `missingTarget`,
`forbiddenOrError`, `validatedAt`).

---

## 4. Stream — Server-Sent Events `GET /api/stream`

`Content-Type: text/event-stream`, first line `retry: 3000`, heartbeat comment `: ping` every
15 s, `id:` = state `seq`. No replay: after reconnect the client refetches `/api/state`,
`/api/proposals?status=pending`, `/api/commands?limit=20`, `/api/thread/current`, `/api/history`.

| `event:` | `data:` | When |
|---|---|---|
| `hello` | `{"schema":"km.hello.v1","backend","simulated":true,"server_time","seq"}` | once on connect |
| `snapshot` | `km.state.v1` | 1 Hz (every simulated second; batched to ≤ 2 Hz during `advance`) |
| `command` | `km.decision.v1` | every audit row appended (MPC, operator, mode, kill-switch) |
| `proposal` | `km.proposal.v1` | proposal created or status changed |
| `assay` | `km.assay.v1` | assay reported |
| `thread` | `{"thread_id","link":DigitalThreadLink,"source_key","target_key"}` | link appended |

---

## 5. Front-end module system

ES modules with an import map (cache-busting `?v=<build>` like hydro). Vendor libraries are
classic scripts exposing `window.THREE` (r149) and `window.maplibregl`; modules read them
lazily and fall back when absent. No other globals except `window.KM`.

```html
<link rel="stylesheet" href="/vendor/maplibre-gl.css?v=B"><link rel="stylesheet" href="/styles.css?v=B">
<script src="/vendor/three.min.js?v=B" defer></script>
<script src="/vendor/maplibre-gl.js?v=B" defer></script>
<script type="importmap">{"imports": {"/js/app.js": "/js/app.js?v=B", "...": "every /js/*.js and /js/drawers/*.js"}}</script>
<script type="module" src="/js/app.js?v=B"></script>
```

URL parameters: `?notour=1` (skip tour), `?lang=ru|kk|en`, `?view=plant|map`,
`?model=glb` (hot-swap GLB), `?renderer=canvas2d` (force fallback), `?preset=<camera preset>`,
`?offline=1` (offline map), `?debug=1` (console diagnostics; otherwise zero console output).

### 5.1 Shell (`portal-shell-ui`)

`store.js`
```js
export const store; // singleton
store.get()                 // -> {meta, snapshot, history, proposals, commands, thread, lang, view, drawer:{kind, thingId}, selected, tourActive, stream}
store.set(patch)            // shallow merge, emits 'change'
store.on(event, fn)         // -> off(); events: 'meta' 'snapshot' 'history' 'command' 'proposal' 'assay' 'thread' 'stream' 'lang' 'view' 'drawer' 'select' 'tour' 'change'
store.emit(event, payload)
```
`stream`: `connecting | open | reconnecting`.

`api.js` (sets `actor:"portal-operator"`, throws `ApiError {status, message, body}`)
```js
getMeta() getState() getHistory(windowS=600) getSites() getTwin(thingId)
getProposals({status='pending'}={}) getCommands(params) getThread(threadId='current')
postMode(mode, reason?) postKillSwitch(engaged, reason?) postScenario(scenarioId)
postSetpoint(key, value, reason?) approveProposal(id, reason?) rejectProposal(id, reason?)
approveCycle(cycleId) rejectCycle(cycleId) validateThread(threadId)
simReset() simAdvance(seconds)                         // standalone only
openStream({onHello, onSnapshot, onCommand, onProposal, onAssay, onThread, onStatus}) // -> {close()}
```

`i18n.js`
```js
initI18n({namespaces: ['core', 'stage', 'map', 'tour']})  // loads /i18n/{ns}.{lang}.json, default 'ru'
t(key, vars?)            // missing key -> ru value -> key; no console output unless ?debug=1
getLang() setLang(lang) onLangChange(fn) /* -> off */ applyTranslations(root)
formatNumber(value, {digits=0, signed=false}={})   // ru/kk: ',' decimal, U+202F grouping, U+2212 minus
formatUnit(unitKey)      // schema unit string -> localized unit (table §9)
```
Lang codes `ru | kk | en`; switch labels `RU · ҚАЗ · EN`; `<html lang>` = code; storage key
`openegiz_km_lang`. DOM: `[data-i18n="core.x"]` text, `[data-i18n-attr="aria-label:core.y;title:core.z"]`.

`app.js` boot: `initI18n` → `getMeta` + `getState` → `createStage` → `openStream` →
`createMap` lazily on first map view → `createTour` and autostart when no `?notour=1` and
`localStorage.openegiz_km_tour_done !== '1'`. Then sets `window.KM` and dispatches
`window` event `km:ready`.

```js
window.KM = {
  version: 'B', ready: Promise<void>, store, api,
  shell: {
    setView(view /* 'plant'|'map' */, {animate=true}={}) : Promise<void>,
    openDrawer(kind /* 'passport'|'gate'|'thread'|'about' */, {thingId}={}) : void,
    closeDrawer() : void,
    setMode(mode) : Promise<object>, setScenario(id) : Promise<void>, setKillSwitch(engaged) : Promise<void>,
    setTourActive(active) : void,          // sets body[data-tour], mutes dock
    getOccluderRects() : DOMRect[],        // visible [data-occluder] elements
    announce(text) : void,                 // #km-live
  },
  stage: StageController | null, map: MapController | null, tour: TourController | null,
};
```
Drawer modules (`js/drawers/*.js`): `export function render(body, ctx) -> {update?(snapshot), dispose()}`
with `ctx = {store, api, shell, t, thingId?}`. `drawer.js` mounts exactly one at a time.
`chart.js`: `renderTrajectoryChart(host, {history, kpi /* meta.kpis[i] */, windowS}) -> {update(history), dispose()}`
(fixed y axis = `kpi.axis`, SVG text ≥ 10 px, ghost dashed).

### 5.2 Stage (`cutaway-3d`, consumes `glb_loader.js`)

```js
// cutaway3d.js
export async function createStage({
  host,              // #km-stage-canvas
  pinLayer,          // #km-pins
  meta, snapshot,    // km.meta.v1, km.state.v1
  model = 'procedural',          // 'procedural' | 'glb'
  glbUrl = '/models/shatyrkul-plant.glb',
  renderer = 'auto',             // 'auto' | 'canvas2d'
  t, reducedMotion,
  onSelect,          // (thingId, nodeName) => void   shell opens passport
  onHover,           // (thingId | null) => void
  getOccluderRects,  // () => DOMRect[]
}) -> Promise<StageController>   // never rejects: WebGL/THREE failure -> canvas2d; GLB failure -> procedural

// cutaway2d.js
export function createCanvas2DStage(sameOptions) -> StageController
```
`StageController`:
```js
{ kind: 'webgl' | 'canvas2d', model: 'procedural' | 'glb',
  update(snapshot), setCameraPreset(name, {animate=true}={}) /* Promise, resolves when settled */,
  getCameraPreset() /* name or null after user orbit */, select(thingId | null), highlight(thingId | null),
  setPinsVisible(bool), relayoutPins(), setPaused(bool), resize(), renderFrame(),
  reframe({animate=true}={}) /* re-fit to the stage minus occluders, e.g. the mobile bottom sheet */,
  getBoundNodeNames() /* 23 for glb */, dispose() }
```
The stage sets on `#km-stage`: `data-renderer="webgl|canvas2d"`, `data-model="procedural|glb"`,
`data-model-error` (GLB failure message, else absent), `data-camera="<preset>"`,
`data-ready="true"` after first frame.

```js
// glb_loader.js (glb-and-grafana)
export const REQUIRED_NODE_NAMES;   // the 23 names, schema.GLB_NODE_NAMES order
export async function loadGlb(url, THREE, {signal}={}) ->
  {root /* THREE.Group */, nodes /* Map<name, Object3D> */, missing: string[], duplicates: string[], triangles, bytes}
```
Supports glTF 2.0 binary only: embedded buffer views, node TRS/matrix + hierarchy, indexed
and non-indexed triangle primitives (`POSITION`, `NORMAL`, `TEXCOORD_0`), PBR metallic-roughness
(base color/metal-rough/normal/emissive textures from PNG/JPEG buffer views). Rejects any
`extensionsRequired` (DRACO/meshopt included) and `missing.length > 0`.

### 5.3 Map and tour (`map-tour-server`)

```js
// map.js
export async function createMap({container /* #km-map-canvas */, sites /* GeoJSON */, t, lang,
                                 onEnterPlant /* (siteId) */, offline = false})
  -> Promise<MapController>   // never rejects; falls back to offline paper-grid outline after 6 s without tiles
MapController = {kind: 'maplibre' | 'offline', setBasemap('relief' | 'satellite'), getBasemap(),
                 flyToOverview({animate=true}={}), focusSite(siteId, {animate=true}={}) /* Promise */,
                 setLang(lang), resize(), whenIdle({timeout=15000}={}) /* Promise<{idle, tilesLoaded}> */,
                 dispose()}
```
Sets `:root[data-basemap]`. Clicking the hero site calls `onEnterPlant('shatyrkul-of')`
(shell → `setView('plant')` + `setCameraPreset('overview')`). Beacons open a small inline
label only. Tiles: Esri World Shaded Relief / World Imagery raster (data, not code).

```js
// tour.js
export function createTour({root /* #km-tour */, shell, store, api, t}) -> TourController
TourController = {start({step=0}={}), stop(reason /* 'done'|'skip'|'esc' */), next(), prev(),
                  pause(), resume(), isActive(), getStep(), stepCount: 6}
```
`stop` stores `openegiz_km_tour_done='1'`. `Esc` → `stop('esc')`. Auto-advance dwell 16 s
per scene unless paused. On `start` in standalone the tour calls `simReset()`.

| # | Scene id | View | Camera | Scenario | Mode |
|---|---|---|---|---|---|
| 1 | `sites` | map → `focusSite('shatyrkul-of')` | – | `normal` | MONITOR |
| 2 | `plant` | plant | `overview` | `normal` | MONITOR |
| 3 | `hard_ore_monitor` | plant | `mill` | `hard_ore_25` | MONITOR |
| 4 | `auto_gate` | plant | `safetyGate` | `hard_ore_25` | AUTO |
| 5 | `energy_pump` | plant | `pump` | `pump_bearing_wear` | AUTO |
| 6 | `thread_cta` | plant | `overview` | unchanged | AUTO |

The tour opens no drawer; scene 6 renders a compact thread preview inside the plate and two
buttons `[data-tour-cta="workbench"]` (stop, keep state) and `[data-tour-cta="pilot"]` (stop,
open `about`).

---

## 6. DOM contract (`index.html`, owned by shell)

```html
<body data-view="plant" data-mode="MONITOR" data-scenario="normal" data-drawer="none" data-tour="off" data-lang="ru">
  <header id="km-header" data-occluder>               <!-- 48 px hairline bar -->
    <a id="km-brand">OpenEgiz</a> <h1 id="km-site-title" data-i18n="core.site.title"></h1>
    <nav id="km-view-switch"><button data-view-target="plant"></button><button data-view-target="map"></button></nav>
    <nav id="km-drawer-buttons"><button data-drawer-open="gate"></button><button data-drawer-open="thread"></button><button data-drawer-open="about"></button></nav>
    <nav id="km-lang"><button data-lang-set="ru">RU</button><button data-lang-set="kk">ҚАЗ</button><button data-lang-set="en">EN</button></nav>
    <button id="km-tour-replay"></button>
  </header>
  <main id="km-workbench">
    <section id="km-stage" data-renderer="" data-model="" data-camera="">
      <div id="km-stage-canvas"></div>        <!-- stage mounts <canvas> here -->
      <div id="km-pins"></div>                <!-- projected HTML pins -->
      <div id="km-stage-status" role="status"></div>
    </section>
    <section id="km-map" hidden>
      <div id="km-map-canvas"></div>
      <div id="km-map-basemap" data-occluder><button data-basemap-set="relief"></button><button data-basemap-set="satellite"></button></div>
    </section>
  </main>
  <nav id="km-dock" data-occluder>
    <div id="km-mode-switch" role="radiogroup"><button data-mode-set="MONITOR"></button><button data-mode-set="ADVISORY"><span id="km-pending-count" hidden></span></button><button data-mode-set="AUTO"></button></div>
    <div id="km-scenarios"><button data-scenario-set="normal"></button><button data-scenario-set="hard_ore_25"></button><button data-scenario-set="power_cap_12"></button><button data-scenario-set="pump_bearing_wear"></button></div>
    <dl id="km-kpis"><div data-kpi="recovery_pct"><dt></dt><dd data-kpi-value></dd><span data-kpi-delta hidden></span></div><!-- p80_um, specific_energy_kwh_t --></dl>
  </nav>
  <aside id="km-drawer" data-occluder data-drawer-kind="" hidden aria-labelledby="km-drawer-title">
    <header><h2 id="km-drawer-title"></h2><button id="km-drawer-close"></button></header>
    <div id="km-drawer-body"></div>
  </aside>
  <section id="km-tour" data-occluder hidden>
    <h2 id="km-tour-title"></h2><div id="km-tour-body"></div><ol id="km-tour-dots"></ol>
    <button data-tour-action="prev"></button><button data-tour-action="next"></button>
    <button data-tour-action="pause"></button><button data-tour-action="skip"></button>
  </section>
  <div id="km-live" class="visually-hidden" aria-live="polite"></div>
</body>
```
State attributes on `<body>` are written only by `app.js`. Selected/active buttons use
`aria-pressed="true"` (switches) or `aria-current="true"` (view). `[data-occluder]` elements
that are visible (not `hidden`, non-zero rect) are what pins avoid. Drawer kinds: `passport`,
`gate`, `thread`, `about` (mutually exclusive; ≤ 400 px desktop, bottom sheet ≤ 600 px wide
viewports). Gate drawer kill-switch control: `button#km-kill-switch[aria-pressed]`; proposal
rows: `[data-proposal-id]` with `button[data-proposal-action="approve|reject"]`; cycle
actions `[data-cycle-id] button[data-cycle-action="approve|reject"]`; command log rows
`[data-command-id]`; chart host `#km-gate-chart`; thread nodes `[data-thread-node="<key>"]`,
validate `button#km-thread-validate`; passport Grafana link `a#km-passport-grafana`.

---

## 7. CSS tokens (`styles.css` `:root`; every module uses these names, never raw hex)

```css
:root {
  /* surfaces */ --paper:#f6f4ee; --paper-raised:#fbfaf6; --paper-sunk:#ece8df; --stage-bg:#e3ded3;
  --hud-bg:rgba(246,244,238,.92); --hud-blur:12px;
  /* rules */ --rule:#d8d2c5; --rule-strong:#b9b09f; --rule-faint:#e6e1d6;
  /* ink (AA on all paper surfaces) */ --ink:#18222b; --ink-2:#3a4650; --ink-3:#55606a; --on-accent:#ffffff;
  /* semantic accents: state only, never decoration */
  --copper:#c84b31; --copper-ink:#a63a22; --copper-soft:rgba(200,75,49,.12);   /* disturbance, attention, hero selection */
  --teal:#1f7a6e;   --teal-ink:#17665c;   --teal-soft:rgba(31,122,110,.10);    /* AUTO, nominal flow, applied */
  --ochre:#9a6b2f;  --ochre-ink:#7d5420;  --ochre-soft:rgba(154,107,47,.12);   /* ADVISORY pending, power cap caution */
  --mode-monitor:var(--ink-3); --mode-advisory:var(--ochre); --mode-auto:var(--teal);
  --ghost:var(--ink-3);        /* MONITOR baseline curve, dashed 4 3 */
  /* type */ --font-sans:"IBM Plex Sans",system-ui,sans-serif; --font-mono:"IBM Plex Mono",ui-monospace,monospace;
  --fs-xs:12px; --fs-s:13px; --fs-m:14px; --fs-l:16px; --fs-xl:18px; --fs-xxl:20px; --fs-display:26px;
  --fs-svg-min:10px; --lh-tight:1.2; --lh-body:1.45; --fw-regular:400; --fw-medium:500; --fw-semibold:600;
  --tracking-tight:-0.01em;
  /* space */ --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:24px; --sp-6:32px;
  /* shape */ --radius-1:2px; --radius-2:3px; --radius-3:4px; --radius-pill:999px;
  /* elevation (border OR shadow per element, not both wide) */
  --shadow-hud:0 1px 2px rgba(24,34,43,.08),0 8px 24px rgba(24,34,43,.10);
  --shadow-edge:0 1px 2px rgba(24,34,43,.10); --shadow-drawer:-10px 0 24px -16px rgba(24,34,43,.28);
  /* geometry */ --header-h:48px; --dock-h:56px; --dock-inset:12px; --drawer-w:400px; --tour-plate-w:420px;
  --pin-dot:10px; --pin-gap:8px; --occluder-margin:8px;
  /* z-layers */ --z-stage:0; --z-pins:10; --z-map-ui:15; --z-dock:20; --z-header:30; --z-tour:40;
  --z-drawer:50; --z-live:70;
  /* motion */ --ease-out:cubic-bezier(.16,1,.3,1); --dur:160ms; --dur-slow:320ms;
  /* 3D material hints (read once by cutaway via getComputedStyle; hex only) */
  --mat-concrete:#c9c2b4; --mat-concrete-dark:#a59d8e; --mat-steel:#8e959b; --mat-steel-dark:#4a5259;
  --mat-brass:#b08d57; --mat-copper-metal:#b5683f; --mat-glass:#dfe7e6; --mat-bedrock-ochre:#a8743a;
  --mat-bedrock-basalt:#3f4144; --mat-chalcopyrite:#c9a43a; --mat-malachite:#2f7f62; --mat-pulp:#6f6a5f;
  --mat-pulp-hard:#4f4a42; --mat-froth:#d9cfa8; --mat-froth-copper:#b77a3c; --mat-gate-monitor:#55606a;
  --mat-gate-advisory:#9a6b2f; --mat-gate-auto:#1f7a6e;
}
:root[data-basemap="satellite"] { --hud-bg:rgba(246,244,238,.96); --rule:#b9b09f; --rule-strong:#8f8676; }
```
Rules: `--font-mono` + `font-variant-numeric: tabular-nums` only for numbers and units; HTML
text ≥ 12 px; no eyebrow labels above headings; no glow, gradient text, side-stripe borders.
`@media (prefers-reduced-motion: reduce)` → stage camera transitions instant, no bead/froth
animation speed-up, tour dwell unchanged.

---

## 8. 3D scene contract (procedural maquette and `.glb`)

### 8.1 Frame and layout

glTF `+Y` up, meters, origin `(0,0,0)` = factory slab top centre, process flow `-X → +X`
(crusher west, thickener east), cutaway face toward `+Z` (default viewer side). Footprint
`|X| ≤ 42`, `|Z| ≤ 16`, height ≤ 18. Reference procedural layout (GLB may differ; every
preset and pin resolves from node world AABBs at runtime, never hard-coded coordinates):

| Zone | X centre (m) | Nodes |
|---|---|---|
| crushing | −34 | `Crusher_01`, `Aspiration_01` (z −10) |
| feed | −30 … −20 | `FeedConveyor_01` (inclined) |
| grinding | −14 | `Mill_01` ⊃ `Mill_01_Drum`, `Mill_01_Drive` (z +6), `WaterPipe_Makeup` |
| classification | −6 … −2 | `Sump_01`, `SlurryPump_01`, `CyclonePack_01` (elevated) |
| gate | 0 (overhead, y ≈ 13) | `FeedbackConduit_01` with Safety Gate arch |
| flotation | +4 … +18 | `ReagentDoser_01` (z −6), `FlotationBank_01`, `FlotationFroth_01`, `AirHeader_Flotation` |
| dewatering | +28 | `Thickener_01` ⊃ `Thickener_01_Rake` |
| services | −36 … +32 (overhead, y ≈ 11, z −8) | `PowerBus_01` |
| pipes | between zones | `SlurryPipe_Feed`, `SlurryPipe_Underflow`, `SlurryPipe_Overflow`, `SlurryPipe_Concentrate`, `SlurryPipe_Tailings` |

### 8.2 `.glb` hot-swap

`?model=glb` loads `/models/shatyrkul-plant.glb` through `loadGlb`. File rules: binary glTF
2.0, no DRACO / meshopt (no `extensionsRequired`), ≤ 150 000 triangles, ≤ 15 MB, textures
≤ 1024 px, the 23 names of `schema.GLB_NODES` present exactly once (case-sensitive), other
helper nodes allowed but unbound. Pivots: `Mill_01_Drum` is a child of `Mill_01`, origin on
the drum roll axis, animated by rotation about local `X`; `Thickener_01_Rake` is a child of
`Thickener_01`, origin on the tank centre axis, rotated about local `Y`. The stage binds
twins via `schema.GLB_NODES` (from `meta.glb_nodes`) and replaces each bound node's
materials only where it needs data-driven tint (emissive / color uniforms); geometry is used
as authored. On failure: procedural maquette + `data-model-error`.

### 8.3 Data-driven visuals (from `km.state.v1`)

| Node(s) | Driver | Visual |
|---|---|---|
| `FeedConveyor_01` ore stream, `Mill_01_Drum` charge | `twins[ore-blend-current].bond_wi_kwh_t` | ore tone `--mat-pulp` → `--mat-pulp-hard` over Wi 13.5 → 16.9 |
| `Mill_01_Drum` | `twins[mill-01].mill_load_pct`, `pv` of feed | drum spin + charge level |
| `Mill_01_Drive` | `twins[mill-drive-01].power_kw` | brushed-copper housing warmth |
| `Sump_01` | `sump_level_pct` | slurry surface height |
| `SlurryPump_01` | `pump_vib_mm_s`, `bearing_temp_c`, `setpoints[pump-01.speed_sp_rpm].derated` | shake amplitude ∝ vib above 2.8; copper rim tint ≥ 4.5; derate ring |
| `CyclonePack_01`, pipes | `est_p80_um`, `throughput_tph` | pulp grain/turbulence and flow speed |
| `FlotationFroth_01` | `est_recovery_pct`, `froth_stability_pct`, `air_flow_m3h` | froth height, bubble turbulence, copper-malachite sheen |
| `Thickener_01_Rake` | `rake_torque_pct` | rake rotation |
| `PowerBus_01` | `limits.power_kw` / `nominal_power_kw`, `power_cap_kw` | load band length; cap mark when non-null |
| `FeedbackConduit_01` + gate arch | `mode`, `kill_switch.engaged`, `gate.pending_proposals`, `command` events | MONITOR retracted slate barrier; ADVISORY ochre hold ring (pulse while pending); AUTO latched teal conduit with beads flowing back to conveyor / water valve / pump / doser / air header on each applied command; kill-switch: all beads stop, barrier closed |
| plinth front datum bar | `mode`, `scenario.id` | subtle state tint |

`hard_ore_25` MONITOR → AUTO must change ≥ 8 % of stage pixels after 60 simulated seconds
in each mode (e2e measures `#km-stage` screenshots).

### 8.4 Camera presets

Look-at = centre of the union AABB of the listed nodes; distance fits that box in a 30° FOV
(section: 18°); azimuth measured from `+Z` toward `+X`, elevation above the slab plane.
Transitions: critically damped, ≤ 1.2 s; `reset` also clears selection and user orbit.

| Preset | Nodes framed | Azimuth | Elevation |
|---|---|---|---|
| `overview` | all 23 | 35° | 28° |
| `mill` | `Mill_01`, `Mill_01_Drive`, `FeedConveyor_01` | 20° | 18° |
| `safetyGate` | `FeedbackConduit_01` | 0° | 12° |
| `flotation` | `FlotationBank_01`, `FlotationFroth_01`, `ReagentDoser_01`, `AirHeader_Flotation` | 25° | 32° |
| `pump` | `SlurryPump_01`, `Sump_01`, `CyclonePack_01` | 40° | 14° |
| `section` | all 23 | 0° | 2° |
| `reset` | = `overview` | 35° | 28° |

### 8.5 Projected callout pins (HTML in `#km-pins`)

```html
<button class="km-pin" data-pin="mill" data-thing-id="org.openegiz.shatyrkul:mill-01" data-node="Mill_01"
        data-side="right" data-hidden="false"><span class="km-pin-label"></span><span class="km-pin-value"></span></button>
```

| `data-pin` | Anchor node | Twin | Content (label · value) |
|---|---|---|---|
| `ore` | `FeedConveyor_01` | `ore-blend-current` | Bond Wi kWh/t · feed t/h |
| `mill` | `Mill_01` | `mill-01` | P80 µm · mill drive kW |
| `pump` | `SlurryPump_01` | `pump-01` | vibration mm/s · RUL h |
| `gate` | `FeedbackConduit_01` (arch apex) | `mpc-controller-01` | mode · pending count |
| `flotation` | `FlotationFroth_01` | `flotation-01` | recovery % |
| `power` | `PowerBus_01` | `power-bus` | kW · cap kW (or nominal) |

Anchor = top centre of the node world AABB + 0.5 m `Y`. A pin is `data-hidden="true"` when
its anchor is behind the camera, outside `#km-stage` minus `--occluder-margin`, or inside any
`shell.getOccluderRects()` rect (+ margin). Visible tags flip `data-side` and shift to stay
fully inside the stage and clear of occluders and each other; none may clip. Clicking a pin
= clicking its node (`onSelect`). `relayoutPins()` runs on every `drawer`, `tour`, `view`
change and on resize.

---

## 9. i18n

Catalogs `/i18n/{ns}.{lang}.json`, flat keys prefixed with the namespace (`core.*` shell,
`stage.*` cutaway, `map.*` and `tour.*` map-tour-server). RU is default and complete; KK and
EN mirror every RU key. Twin names and scenario labels come from `/api/meta`
(`names`, `labels`), not catalogs. Mode names stay `MONITOR / ADVISORY / AUTO` in all
languages. Every simulated figure carries `core.badge.sim` (`СИМ` / `СИМ` / `SIM`);
scenario-driven figures may use `core.badge.scenario` (`СЦЕНАРИЙ` / `СЦЕНАРИЙ` / `SCENARIO`).

| Unit | ru | kk | en |
|---|---|---|---|
| `kWh/t` | кВт·ч/т | кВт·сағ/т | kWh/t |
| `kW` | кВт | кВт | kW |
| `µm` | мкм | мкм | µm |
| `t/h` | т/ч | т/сағ | t/h |
| `m³/h` | м³/ч | м³/сағ | m³/h |
| `g/t` | г/т | г/т | g/t |
| `rpm` | об/мин | айн/мин | rpm |
| `mm/s` | мм/с | мм/с | mm/s |
| `kPa` | кПа | кПа | kPa |
| `h` | ч | сағ | h |
| `ms` | мс | мс | ms |
| `A` | А | А | A |
| `%`, `°C` | unchanged | unchanged | unchanged |

Kazakh labels must wrap only at spaces (`hyphens: manual; overflow-wrap: normal`); size
controls so `Мощность −12%` / `Қуат −12%` / `Power −12%` fit without ellipsis.

---

## 10. Safety Gate policy (`policy.shatyrkul.json`)

Loads unchanged through Stage 2a `control_gateway.policy.load_policy_file`. `default_mode`
MONITOR, `watchdog_sec` 15 (global and per twin), `default_ttl_sec` / field `ttl_sec` 120
(= ADVISORY proposal lifetime), `twin_modes` empty. Allowlist = the 5 setpoint twins; each
writable field matches `schema.SETPOINTS` (min, max, `max_step`, `opcua_node`), plus
read-only PULL fields.

| Setpoint key | Bounds | `max_step` | Nominal (СИМ) | PV feature |
|---|---|---|---|---|
| `conveyor-01.feed_rate_sp_tph` | 90 – 175 t/h | 5 | 150 | `throughput_tph` |
| `mill-01.water_sp_m3h` | 35 – 95 m³/h | 4 | 62 | `makeup_water_m3h` |
| `pump-01.speed_sp_rpm` | 550 – 980 rpm | 25 | 860 | `pump_speed_rpm` |
| `doser-01.collector_sp_gpt` | 15 – 65 g/t | 4 | 32 | `reagent_gpt` |
| `flotation-01.air_sp_m3h` | 180 – 520 m³/h | 25 | 340 | `air_flow_m3h` |

Interlocks (all `cap_max`):

| Field | Rule | Source feature | Trigger | Cap |
|---|---|---|---|---|
| `pump-01.speed_sp_rpm` | `pump_bearing_vibration_derate` | `pump-01.pump_vib_mm_s` | ≥ 4.5 mm/s | 820 rpm |
| `pump-01.speed_sp_rpm` | `pump_bearing_vibration_severe_derate` | `pump-01.pump_vib_mm_s` | ≥ 7.1 mm/s | 740 rpm |
| `pump-01.speed_sp_rpm` | `pump_bearing_temperature_derate` | `pump-01.bearing_temp_c` | ≥ 80 °C | 700 rpm |
| `conveyor-01.feed_rate_sp_tph` | `mill_overload_feed_cap` | `mill-01.mill_load_pct` | ≥ 92 % | 135 t/h |

OPC UA addressing: namespace `urn:openegiz:shatyrkul-sim` at index 2;
`NodeId = ns=2;s=shatyrkul.{twin}.{field}` (`schema.opcua_node_id`), type `Double`, for
every setpoint and every read-only field above.

---

## 11. Acceptance hooks (what e2e will rely on)

- `window.KM.ready` resolves; `#km-stage[data-ready="true"]`; zero console errors.
- `?notour=1`: `body[data-drawer="none"]`, `#km-tour[hidden]`, canvas area ≥ 88 % (1440×900)
  / ≥ 84 % (1024×768) of the viewport after subtracting header, dock and visible occluders.
- Mode/scenario buttons reflect `body[data-mode]` / `body[data-scenario]` within 1 s of the POST.
- ADVISORY approve/reject produce `command` events and rows in `/api/commands` with
  `status` `applied|clamped_and_applied` / `rejected_operator` and the `proposal_id`.
- Kill-switch engaged: next MPC or approved command → `rejected_kill_switch`.
- `pump_bearing_wear` + `/api/sim/advance {"seconds":90}`: `gate.active_interlocks` contains
  the vibration derate rules and `/api/thread/current` has a `maintenance_requested` edge.
- `power_cap_12` in AUTO: after 120 s `limits.power_kw ≤ limits.power_cap_kw × 1.01`.
- Map: 5 site features (ids = `schema.SITE_IDS`); clicking `shatyrkul-of` → `body[data-view="plant"]`.
- `?renderer=canvas2d`: `#km-stage[data-renderer="canvas2d"]`, pins still laid out.
- `?model=glb`: `#km-stage[data-model="glb"]`, `KM.stage.getBoundNodeNames().length === 23`.
