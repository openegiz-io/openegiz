# OpenEgiz × Kazakhmys: Shatyrkul closed-loop showcase

[Русская версия](README.ru.md)

A digital twin of the **Shatyrkul Concentrating Plant** (Shu District, Zhambyl Region) for
`kazakhmys.egiz.net`. It shows the full loop: a physics model of the plant, a constrained MPC,
the OpenEgiz **Safety Gate** that checks every setpoint before it reaches an actuator, an
audited `command_log`, and an **ISO 23247** Digital Thread from the design flowsheet to the
concentrate lot or the pump work order.

**What runs today.** The plant is a real-time physics simulator. OpenEgiz is not connected to
the plant DCS; `/health` always reports `"simulated": true` and `"plant_dcs_connected": false`.
In a pilot the same gate and twins connect to the plant over OPC UA. The architecture is built
in accordance with ISO 23247; it is not a certification claim.

Published plant facts (no badge in the UI): technical launch July 2024, 1.2 Mt/yr of
copper-sulfide ore from the Shatyrkul and Zhaisan deposits, about 98.6 kt/yr of copper
concentrate. Every other number (150 t/h feed, Bond Wi 13.5 → 16.9 kWh/t, the −12 % power cap,
pump vibration and RUL, setpoint bounds, the concentrate grade floor) is a simulator parameter
and is labelled `СИМ` / `SIM` or `СЦЕНАРИЙ` / `SCENARIO`.

## Run it

Standalone, isolated Compose project `openegiz-km`, portal on loopback port 8092:

```bash
docker compose -p openegiz-km -f deploy/compose/docker-compose.example-kazakhmys.yml \
  up -d --build kazakhmys-portal
curl -fsS http://127.0.0.1:8092/health
# open http://127.0.0.1:8092/   (?notour=1 skips the tour)
```

The same from the repository root with make: `make example-kazakhmys` (build and start),
`make e2e-kazakhmys` (browser E2E against `http://127.0.0.1:8092`) and
`make example-kazakhmys-down` (removes the `openegiz-km` containers only).

Without Docker (Python 3.12):

```bash
python3 -m venv /tmp/km-venv && /tmp/km-venv/bin/pip install -r examples/kazakhmys/portal/requirements.txt
KM_PORT=8092 /tmp/km-venv/bin/python examples/kazakhmys/portal/server.py
```

Tests (simulator, MPC, OPC UA round-trip, portal, GLB): `/tmp/km-venv/bin/pip install -r examples/kazakhmys/sim/requirements-dev.txt && /tmp/km-venv/bin/python -m pytest examples/kazakhmys/tests`
(`KM_SKIP_SLOW=1` skips the SciPy fallback solver test).

URL parameters: `?notour=1`, `?lang=ru|kk|en`, `?view=plant|map`, `?model=glb`,
`?renderer=canvas2d`, `?preset=<camera>`, `?offline=1` (paper-grid map, no tiles), `?debug=1`.

## Standalone and live

| | `KM_BACKEND=standalone` (default) | `KM_BACKEND=live` (Compose profile `live`) |
|---|---|---|
| Plant | `sim/engine.py` in the portal process | `shatyrkul-sim` OPC UA server (asyncua) |
| MPC | in-process, every 5 simulated seconds | `kazakhmys-mpc-worker` via Ditto live messages |
| Safety Gate | Stage 2a `SafetyGate` imported from `services/control-gateway` | the `control-gateway` service |
| `command_log` | in-memory, per visitor | PostgreSQL `control_audit.command_log` |
| Digital Thread | in-memory ledger, extended-api shapes | extended-api `/api/digital-thread/*` |
| Visitors | one sandboxed plant per `km_session` cookie (max 24, idle 15 min) | one shared plant |

Standalone needs nothing else: each visitor gets their own plant, so one visitor's kill-switch
or mode change never affects another. Live mode layers on the core stack and the
control-gateway overlay; the commands are in the header of
`deploy/compose/docker-compose.example-kazakhmys.yml`. The Production Profile overlay
`docker-compose.example-kazakhmys.prod.yml` removes the host port.

## Architecture

```
browser (ES modules, no CDN)                       portal/server.py (aiohttp :8088)
  app.js  store  dock  drawer  chart               ├─ static/  (IBM Plex, three.js r149, MapLibre)
  cutaway3d (pins, Canvas2D) / glb_loader         ├─ REST /api/*  + SSE /api/stream
  map.js (5 sites, relief / satellite / offline)   ├─ standalone: Sandbox per visitor
  tour.js (6 scenes)                               │    PlantEngine ─ MPC ─ SafetyGate ─ in-proc OPC UA
                                                   │    command_log (InMemoryAuditStore) ─ Digital Thread ledger
                                                   └─ live: control-gateway + extended-api + Ditto + shatyrkul-sim
```

- `common/schema.py`: the single source of twins, setpoints, scenarios, KPIs, node names.
- `policy.shatyrkul.json`: Safety Gate policy (5 writable setpoints, pump-bearing speed
  derate and mill-overload feed cap interlocks), loaded unchanged by Stage 2a.
- `sim/`: physics, MPC, engine facade, OPC UA simulator and live-mode workers.
- `portal/`: `server.py` (HTTP, sessions, static), `backend_standalone.py`,
  `backend_live.py`, `ledger.py` (Digital Thread), `views.py` (wire formats).
- `STAGE2B_CONTRACT.md`: the binding API, stream, DOM and token contract.

Main endpoints: `GET /health`, `/api/meta`, `/api/state`, `/api/history`, `/api/stream` (SSE),
`/api/twins/{thingId}`, `/api/commands`, `/api/proposals`, `/api/thread/current`;
`POST /api/mode`, `/api/kill-switch`, `/api/scenario`, `/api/setpoints`,
`/api/proposals/{id}/approve|reject`; standalone only: `POST /api/sim/reset`, `/api/sim/advance`.

## Sites on the map

Five Kazakhmys concentrating plants from `portal/static/data/sites.json`: Shatyrkul (hero),
Zhezkazgan, Balkhash, Nurkazgan and Karagaily. Pin positions are approximate district
centroids. The relief and satellite basemaps (Esri) are optional data; without network
access the map falls back to an offline paper-grid outline of Kazakhstan.

DigitalEgiz Lab, Al-Farabi Kazakh National University (Almaty). Core licensed MIT / Apache 2.0.
