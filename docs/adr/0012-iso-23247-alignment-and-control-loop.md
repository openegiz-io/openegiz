---
status: accepted
---

# ISO 23247 architectural alignment and bidirectional closed-loop control

> Note: `ADR-0011` is reserved for the pending Composable Capability Overlays and Geospatial Stack ADR to avoid numbering collisions across parallel workstreams.

OpenEgiz Core models physical assets, ingests live telemetry, persists normalized time-series history, and renders operational state in 2D and 3D ([ADR-0009](0009-normalized-telemetry-on-timescaledb.md), [ADR-0010](0010-per-user-oidc-and-ditto-policy-enforcement.md)). To support closed-loop industrial optimization, predictive diagnostics, and cross-lifecycle traceability without bloating the core stack or locking deployments to a single domain, OpenEgiz aligns its architecture with **ISO 23247** through a strict separation between the domain-agnostic core and opt-in **Capability Overlays**.

## Architectural mapping to ISO 23247

### Logical domains and communication networks

OpenEgiz maps its core services and opt-in Capability Overlays across the four logical domains and four communication networks described in **ISO 23247**:

| Logical domain | Communication network | OpenEgiz Core & opt-in Capability Overlays |
|---|---|---|
| **Observable physical layer** | **Proximity network** | Field sensors, variable-speed drives, valves, PLCs, lab analyzers, and OPC UA / Modbus endpoints representing physical manufacturing assets. |
| **Device communication layer** | **Access network** | Unidirectional telemetry ingestion (`telegraf-gateway` overlay) and bidirectional actuation/polling (`control-gateway` overlay) bridging OPC UA / Modbus and MQTT 5 on Mosquitto. |
| **Digital Twin layer** | **Service network** | Core state and history (`Eclipse Ditto`, `MongoDB`, `TimescaleDB`, `Telegraf`), `Extended API` (opt-in ISO 23247 Twin Profile validation, **Twin Sync Health**, and **Digital Thread Ledger**), Per-User OIDC and Ditto Policies ([ADR-0010](0010-per-user-oidc-and-ditto-policy-enforcement.md)), plus opt-in analytics, simulation, optimization, and reporting Capability Overlays. |
| **User layer** | **User network** | Grafana (`openegiz-app`, `openegiz-gltf-panel`), custom operational web portals, and external MES / ERP / CMMS REST consumers. |

### Transaction patterns

The Access and Service networks support three complementary data-exchange patterns over the unified MQTT 5 and HTTP bus:

- **`PUBLISH` (streaming telemetry):** Continuous sensor and process measurements published via plain-JSON MQTT (`devices/<namespace>/<name>/telemetry`) or Ditto Protocol (`telemetry/#`), normalized into `public.telemetry` and `public.telemetry_latest` ([ADR-0009](0009-normalized-telemetry-on-timescaledb.md)).
- **`PUSH` (event- and command-driven notifications):** State-change Twin Events (`openegiz/twin/events/<namespace>/<name>`), threshold/fault notifications, setpoint actuation commands (`openegiz/live/commands/<namespace>/<name>`, `openegiz/live/messages/<namespace>/<name>`), and structured actuation outcome acknowledgments (`openegiz/control/outcomes/<namespace>/<name>`).
- **`PULL` (on-demand reads):** Targeted read requests dispatched through `control-gateway` to allowlisted OPC UA nodes when an operator, reconciliation loop, or diagnostic overlay requires a fresh synchronous reading with source timestamp and quality metadata.

### Functional capabilities

| Capability area | OpenEgiz implementation |
|---|---|
| **Data collection** | `Mosquitto` + `mosquitto-plain-json-source-connection` / `mosquitto-source-connection` + `telegraf-gateway` (OPC UA / Modbus). |
| **Device control & safety gating** | Opt-in `control-gateway` Capability Overlay enforcing allowlists, operating modes, guardrails, interlocks, watchdog freshness, and kill-switch semantics before OPC UA writes. |
| **Twin representation & synchronization** | `Eclipse Ditto` (latest attributes, features, `desiredProperties`, Policies) + `TimescaleDB` (`public.telemetry`, `public.telemetry_latest`) + opt-in `attributes.iso23247` Twin Profile schema in `Extended API`. |
| **Sync health monitoring** | `Extended API` Twin Sync Health endpoints (`GET /api/twins/health`, `GET /api/twins/:thingId/health`) computing `syncLagMs`, staleness status (`healthy` / `stale` / `unknown`), and actual-vs-predicted residuals on demand from Ditto state. |
| **Simulation, analytics & reporting overlays** | Opt-in containerized workers attached to the unified MQTT / Ditto / TimescaleDB bus (physics/FMU runners, model-predictive control, anomaly detection, remaining-useful-life estimators, reporting services). |
| **Access control & security** | Deployment Profile isolation ([ADR-0004](0004-two-profile-security-and-offline-independence.md)), TLS/MQTTS, and Per-User OIDC JWT verification with end-to-end Ditto Policy enforcement ([ADR-0010](0010-per-user-oidc-and-ditto-policy-enforcement.md)). |
| **Data assurance** | Opt-in ISO 23247 profile schema validation, numeric range and rate-of-change bounds, telemetry freshness watchdogs, and immutable command/thread audit logs. |
| **Digital thread traceability** | `Extended API` **Digital Thread Ledger** storing immutable directed lifecycle links and append-only audit events in dedicated MongoDB collections, with cycle-safe lineage traversal and non-mutating Ditto link validation. |

## Prototype twins (`DTP`) versus live instances (`DTI`)

OpenEgiz distinguishes unlinked design specifications from live operational twins using the opt-in `attributes.iso23247.lifecycleStage` field:

- **Digital Twin Prototype (`DTP`):** An unlinked twin representing a design flowsheet, equipment specification, or engineering baseline prior to binding to a live physical asset. `DTP` records carry no live telemetry obligation and serve as immutable design anchors.
- **Digital Twin Instance (`DTI`):** A live twin synchronized with a specific physical asset via telemetry and, optionally, closed-loop actuation.

A `DTI` links back to its originating `DTP` and forward to validation, calibration, and maintenance records via the **Digital Thread Ledger** across five lifecycle stages (`design`, `engineering`, `operations`, `validation`, `maintenance`), while preserving `attributes._parents` for compositional asset hierarchy.

## Bidirectional closed-loop control and Safety Gate

Closed-loop actuation is never enabled implicitly in OpenEgiz Core. Operators opt in by deploying the `control-gateway` Capability Overlay alongside a read-only Safety Gate policy file.

```mermaid
flowchart LR
    Caller[Controller or Operator UI] -->|Live command / message| Ditto[Eclipse Ditto]
    Ditto -->|openegiz/live/...| Mosquitto[MQTT Broker]
    Mosquitto --> CG[control-gateway Safety Gate]
    Mosquitto -->|openegiz/twin/events/#| CG
    CG -->|Allowlist, mode, watchdog, interlocks, clamp, max_step| OPCUA[OPC UA Server]
    CG -->|Outcome event| Mosquitto
    CG -->|Immutable audit row| Audit[(control_audit.command_log)]
```

Every inbound setpoint command passes through deterministic Safety Gate checks before any OPC UA write occurs:

1. **Allowlist & writability:** Reject any `(thing_id, field)` pair not explicitly declared writable in the mounted policy file (`rejected_allowlist`).
2. **Operating mode** (global default with per-twin override; fail-closed default `MONITOR`):
   - `MONITOR`: Never writes to OPC UA. Records the requested setpoint and emits `rejected_monitor` for shadow comparison.
   - `ADVISORY`: Queues an expiring proposal (`pending_approval`, bounded by `ttl_sec`). Actuation runs only after an explicit operator approval API call, which re-evaluates all guardrails at approval time.
   - `AUTO`: Evaluates all guardrails automatically and executes the OPC UA write when safe.
3. **Software kill-switch:** A global toggle that immediately blocks all writes in both `AUTO` mode and `ADVISORY` approvals (`rejected_kill_switch`) until explicitly released.
4. **Watchdog freshness & command TTL:** Rejects stale commands (`rejected_ttl`) and blocks writes when the target twin has not emitted fresh telemetry within `watchdog_sec` (`rejected_watchdog`).
5. **Interlocks:** Evaluates configured conditions against live feature state cached from `openegiz/twin/events/#` to either hard-block actuation (`rejected_interlock`) or tighten effective min/max ceilings (`cap_max` / `cap_min`).
6. **Range clamping & rate limiting:** Clamps requested values to `[effective_min, effective_max]` and bounds per-cycle deltas to `max_step`, recording `applied` or `clamped_and_applied` (or `failed_write` on transport error).
7. **Immutable audit storage:** Persists every control decision, mode transition, and kill-switch toggle to `control_audit.command_log` inside TimescaleDB without altering `public.telemetry` or `public.telemetry_latest` ([ADR-0009](0009-normalized-telemetry-on-timescaledb.md)).

## Capability Overlay contract

Every Capability Overlay—including `control-gateway`—must uphold the core invariants from [ADR-0004](0004-two-profile-security-and-offline-independence.md), [ADR-0009](0009-normalized-telemetry-on-timescaledb.md), and [ADR-0010](0010-per-user-oidc-and-ditto-policy-enforcement.md):

- **Opt-in Compose overlays:** Packaged as `deploy/compose/docker-compose.<overlay>.yml` (Dev Profile) and `deploy/compose/docker-compose.<overlay>.prod.yml` (Production Profile).
- **Pinned multi-arch reproducibility:** Upstream images use exact `x.y.z` tags; first-party services use multi-arch (`linux/amd64` + `linux/arm64`) Dockerfiles with pinned base images and `:dev` local-build fallbacks.
- **Network & port hygiene:** Dev Profile overlays bind strictly to loopback (`127.0.0.1`) on non-conflicting ports; Production Profile overlays publish zero host ports for internal services and stores.
- **Non-invasive storage & auth:** Overlays communicate over the unified MQTT 5 / Ditto / TimescaleDB / MongoDB bus, isolate auxiliary schemas/collections from core tables (`public.telemetry`, Ditto's `ditto` database), and never weaken Per-User OIDC token forwarding.

## Considered Options

- **Embed OPC UA actuation directly in Extended API:** Rejected. Mixing safety-critical field actuation with the HTTP aggregation API increases blast radius, couples Node.js request handling to stateful industrial sessions, and violates the opt-in overlay boundary.
- **Require `attributes.iso23247` on all Twins:** Rejected. Existing deployments, Reference Examples, and external clients must continue working unchanged; making profile validation opt-in preserves full backward compatibility.
- **Add a dedicated graph database for the Digital Thread Ledger:** Rejected. Adding another stateful container increases operational and memory overhead on edge hosts; dedicated collections in the existing MongoDB instance (`openegiz_ledger`) satisfy bounded lineage traversal and audit logging with zero new infrastructure.
- **Store command audit rows inside `public.telemetry`:** Rejected. Mixing control audit records into the normalized telemetry hypertable would break [ADR-0009](0009-normalized-telemetry-on-timescaledb.md) query assumptions and role boundaries; a separate `control_audit` schema keeps telemetry read/write paths isolated.

## Consequences

- OpenEgiz Core remains lightweight and backward-compatible while offering standards-aligned twin profiles, sync health visibility, digital-thread lineage, and opt-in safety-gated closed-loop actuation.
- Downstream domain overlays (optimization, simulation, diagnostics, custom portals) can build against a documented, vendor-agnostic control, lineage, and health contract without forking core services.
- Operators running `control-gateway` must supply an explicit allowlist policy and deliberately transition twins out of the default `MONITOR` mode before field writes can occur.
