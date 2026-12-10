# OpenEgiz Control Gateway (`control-gateway`)

Opt-in bidirectional Capability Overlay aligning OpenEgiz closed-loop control with **ISO 23247** ([ADR-0012](../../docs/adr/0012-iso-23247-alignment-and-control-loop.md)).

## Responsibilities

- Subscribes to Eclipse Ditto MQTT 5 topics emitted by `mosquitto-target-connection`:
  - `openegiz/twin/events/#` — updates telemetry freshness watchdogs and live interlock inputs.
  - `openegiz/live/commands/#` and `openegiz/live/messages/#` — handles inbound setpoint actuation commands and on-demand `PULL` reads.
- Enforces the config-driven **Safety Gate** (`MONITOR` / `ADVISORY` / `AUTO`, per-`(thing_id, field)` allowlist, software kill-switch, telemetry watchdog freshness, command TTL, interlock blocks/caps, numeric clamping, and `max_step` rate limiting) before executing any OPC UA write via `asyncua`.
- Emits structured outcome events on `openegiz/control/outcomes/<namespace>/<name>` (and `openegiz/control/pull/<namespace>/<name>` for `PULL` reads), plus Ditto Protocol responses on `telemetry/control/<namespace>/<name>` (ingested by `mosquitto-source-connection`).
- Persists an immutable audit trail in PostgreSQL/TimescaleDB under `control_audit.command_log`, leaving `public.telemetry` and `public.telemetry_latest` ([ADR-0009](../../docs/adr/0009-normalized-telemetry-on-timescaledb.md)) untouched.

## Compose overlays

Dev Profile (binds HTTP control API on loopback `127.0.0.1:8091`):

```bash
docker compose \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.control-gateway.yml \
  up -d --build
```

Production Profile (zero host ports published, authenticated MQTT):

```bash
docker compose \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.prod.yml \
  -f deploy/compose/docker-compose.control-gateway.yml \
  -f deploy/compose/docker-compose.control-gateway.prod.yml \
  up -d --build
```

Mount a custom policy file read-only via `CONTROL_GATEWAY_POLICY_FILE=/path/to/policy.json` (defaults to [policy.example.json](policy.example.json)).

## HTTP control & audit API

- `GET /health` — liveness and MQTT / OPC UA / DB connectivity flags.
- `GET /api/state` — global & per-twin operating modes, kill-switch state, active interlocks, watchdog freshness, and allowlisted twins.
- `POST /api/mode` — change global or per-twin mode (`MONITOR` | `ADVISORY` | `AUTO`) with `actor` and optional `thing_id`, `reason`.
- `POST /api/kill-switch` — engage or release software kill-switch (`engaged`, `actor`, optional `reason`).
- `GET /api/proposals` — list proposals (filterable by `?status=` and `?thing_id=`).
- `POST /api/proposals/{id}/approve` — approve a pending `ADVISORY` proposal (re-evaluates all guardrails at approval time).
- `POST /api/proposals/{id}/reject` — reject a pending `ADVISORY` proposal.
- `GET /api/commands` — paginated/filtered immutable audit history (`?thing_id=`, `?field=`, `?status=`, `?correlation_id=`, `?limit=`, `?offset=`).

## Running unit tests

```bash
python3 -m pytest services/control-gateway/tests -v
```
