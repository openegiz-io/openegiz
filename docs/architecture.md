# Architecture

OpenEgiz keeps the latest state of a Twin separate from the history of its Telemetry. [Studio](../studio/README.md) can reconstruct process cases from an exported history or import a separate event log. Its runs and decision notes live in local projects. [Twin Builder](../studio/TWIN_BUILDER.md) can also read numeric features and exchange a model with Ditto on explicit user action. That optional path uses the HTTP API with the current dialog credentials. Simulation itself makes no network requests.

[Continuous simulation](../studio/PHYSICS.md) runs inside Twin Builder. Physical equations share one simulation clock. The solver can provide signal values to the process generator when a case is released. The case then follows the same queue calendar as other Studio workloads. An alternative route to Process Mining creates one trace from threshold intervals. [ADR-0013](adr/0013-continuous-simulation.md) defines this boundary and the replay contract.

```mermaid
flowchart LR
    Producer[Asset or simulator] -->|Telemetry commands| Mosquitto[MQTT broker]
    Mosquitto -->|telemetry/#| Ditto[Eclipse Ditto]
    Ditto -->|Twin state and Policies| MongoDB[(MongoDB)]
    Ditto -->|Twin Events| Mosquitto
    Mosquitto -->|openegiz/#| Telegraf
    Telegraf -->|Telemetry records| TimescaleDB[(TimescaleDB)]
    Grafana -->|History queries| TimescaleDB
    Grafana -->|Plugin proxy| API[Extended API]
    Grafana -->|Plugin proxy| Gateway[Ditto HTTP gateway]
    API --> Gateway
    API -->|Policy reads| MongoDB
    Gateway --> Ditto
    Browser --> Grafana
    Browser -->|3D Scene files| Scene[3D Scene server]
```

- Ditto stores the current attributes and features of each Twin and evaluates its Policy. The initialization job creates the baseline Policy and the MQTT source and target connections on installation.
- Mosquitto receives Telemetry commands and delivers Twin Events to Telegraf or external subscribers. Telegraf normalizes each event into Telemetry records and writes history to TimescaleDB, database `openegiz`, table `telemetry`.
- The Extended API aggregates Twin, Twin Type, and Policy operations for the OpenEgiz app in Grafana. The Plugin Bundle installs that app and the Unity panel before Grafana starts. The browser reaches Ditto and the Extended API through Grafana's server-side plugin proxy.
- The browser fetches 3D Scene files separately, from a host directory in Compose or a PVC-backed server in Helm. A dashboard can pass Twin data to the panel and receive selections from the scene.

[Docker Compose](docker-compose.md) adds host networking for local work or Caddy for HTTPS. [Kubernetes](kubernetes.md) uses ClusterIP Services and optional TLS Ingress. Both retain Twin state, Telemetry history, and Grafana state in persistent storage across routine restarts.

See the [glossary](../GLOSSARY.md) for domain terms and the [decision records](adr/) for rationale.
