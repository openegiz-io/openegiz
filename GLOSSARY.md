# OpenEgiz

An open-source industrial digital twin platform for modeling physical assets, ingesting live telemetry, storing time-series history, and visualizing operational state in 2D and 3D.

## Language

### Core Domain

**Twin**:
The live digital representation of a single physical asset, holding its current attributes, features, and access policy.
_Avoid_: Device, thing (outside wire-protocol payloads), entity, node

**Twin Type**:
A reusable template defining the shared structure, default features, and hierarchy metadata for Twins of the same kind.
_Avoid_: Blueprint, model, class, schema

**Telemetry**:
Time-stamped measurements emitted by a physical asset or simulator to update a Twin's state and populate historical series.
_Avoid_: Sensor data, metrics, payload

**Telemetry Record**:
One time-stamped value of one Twin feature in time-series history, keyed by Twin ID (`thing_id`), `feature`, optional `parent`, and optional `unit`, with the value in exactly one typed column (`value_num`, `value_str`, or `value_bool`). Telemetry Records live in the `telemetry` table, the latest per feature in `telemetry_latest`, and are queried with SQL through the `openegiz-telemetry` datasource (ADR-0009).
_Avoid_: Point, metric, sample, field

**Twin Event**:
A state-change notification emitted by the platform whenever a Twin is modified, consumed by time-series storage and external subscribers.
_Avoid_: Webhook, alert, log

**Policy**:
An access-control document governing which subjects may read or write a Twin's attributes and features.
_Avoid_: ACL, role, permission set

**3D Scene**:
A 3D visualization of one or more Twins rendered inside a dashboard panel: a standard glTF scene file (`.glb`/`.gltf`) whose named nodes are bound to Twin data, or, in the legacy Unity panel, a compiled WebGL build.
_Avoid_: Unity build, 3D model, asset pack

**Reference Example**:
A self-contained, runnable industrial scenario (Twin definitions, simulator, and dashboard) shipped with the platform to demonstrate and verify end-to-end behavior.
_Avoid_: Demo, lab, course scenario, contest scenario

**Digital Twin Prototype (DTP)**:
An unlinked Twin (`attributes.iso23247.lifecycleStage: "DTP"`) representing a design specification, engineering baseline, or flowsheet prior to binding to a live physical asset (ADR-0012).
_Avoid_: Draft twin, template instance, offline blueprint

**Digital Twin Instance (DTI)**:
A live Twin (`attributes.iso23247.lifecycleStage: "DTI"`) bound to and synchronized with a specific physical asset through live Telemetry and optional closed-loop control (ADR-0012).
_Avoid_: Live device copy, runtime twin

**Digital Thread Ledger**:
The append-only store of immutable directed lifecycle links and audit events connecting Twins across design, engineering, operations, validation, and maintenance stages (ADR-0012).
_Avoid_: Audit trail, lineage graph DB, link table

### Platform Operations

**Deployment Profile**:
A named runtime configuration balancing onboarding speed against security hardening—specifically the **Dev Profile** (single-command localhost quickstart) and the **Production Profile** (TLS reverse proxy, authenticated messaging, and internal-only storage and APIs).
_Avoid_: Mode, environment, flavor

**Capability Overlay**:
An opt-in, pinned multi-arch service layer attached to OpenEgiz Core via Compose or Helm overlays over the unified MQTT, Ditto, and TimescaleDB bus without mutating core schemas or breaking Deployment Profile isolation (ADR-0004, ADR-0012).
_Avoid_: Sidecar hack, fork, plugin service

**Control Gateway**:
The opt-in bidirectional Capability Overlay (`control-gateway`) translating Ditto live commands and on-demand `PULL` reads over MQTT 5 into Safety-Gate-checked OPC UA operations and immutable command audit records (ADR-0012).
_Avoid_: Actuator proxy, write bridge, PLC driver

**Safety Gate**:
The deterministic policy engine inside the Control Gateway enforcing allowlists, operating modes (`MONITOR`, `ADVISORY`, `AUTO`), kill-switch state, telemetry freshness watchdogs, interlocks, min/max clamping, and rate-of-change limits before any field write (ADR-0012).
_Avoid_: Guardrail middleware, command filter, firewall

**Extended API**:
The platform-owned HTTP service providing aggregated Twin, Twin Type, and Policy operations on top of the core digital twin engine for the Grafana interface.
_Avoid_: Middleware, wrapper, helper API

**Plugin Bundle**:
The versioned, rebranded set of Grafana UI extensions packaged as an immutable container artifact for both Docker Compose and Kubernetes deployments.
_Avoid_: Vendor zips, Grafana plugins folder

**Offline Bundle**:
A self-contained, checksum-verified archive containing the repository mirror, pinned container images, and OCI Helm chart required to deploy and run the platform with no internet or external registry access.
_Avoid_: Air-gap dump, tarball backup, NAS dump

**Auth Mode**:
How Grafana users reach Eclipse Ditto and the Extended API: **Shared-Credential Auth Mode** (default; every user acts through one service credential) or **Per-User OIDC Auth Mode** (Production Profile only; each user's own OIDC token reaches Ditto, so Policies apply per user and per group).
_Avoid_: SSO mode, auth profile, security mode

**Identity Proxy**:
The Go backend datasource shipped inside the OpenEgiz app plugin package that forwards the signed-in user's OIDC token to Ditto and the Extended API in Per-User OIDC Auth Mode, and limits Ditto Connections to Grafana Admins.
_Avoid_: Auth proxy, token relay, gateway

**Reference IdP**:
The optional bundled Keycloak OIDC provider with demo users and groups, for local Production Profile testing and CI; shared deployments use their own OIDC issuer.
_Avoid_: Demo Keycloak, test IdP, built-in SSO
