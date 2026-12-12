---
status: accepted
---

# Local process analysis and simulation in OpenEgiz Studio

## Context

The operator interface in Grafana uses live Twin state and recorded Telemetry as described in [ADR-0005](0005-first-party-grafana-app-plugin.md) and [ADR-0009](0009-normalized-telemetry-on-timescaledb.md). An experiment needs a stable input, an isolated clock and a way to compare a later observation period with its prediction. Engineers also need to explore logs before they have a deployed platform.

## Decision

Ship a separate browser workspace under `studio/` in the same repository. Its first input boundary is a file. Opening, replaying and simulating a project requires no connection to Grafana, MQTT, Ditto, TimescaleDB or the Extended API. The Grafana app retains its operator responsibilities and deployment configuration.

1. A project holds an event log, an optional line definition, a reference route and scenarios. An event has a case ID, activity, start, optional end and optional resource. A Twin can participate in many cases. A single Telemetry Record does not establish an entire activity.
2. Recognize exported string-valued state histories. Group by Twin ID, collapse repeated readings and use consecutive observed entries into a chosen state to bound a cycle. Discard cases that cross defined breaks in observation. Retain derivation settings with the event log.
3. Build a directly-follows graph and group identical ordered traces. Treat a reference route as an exact sequence for comparison. A deviation is a difference to investigate. A recorded interval between adjacent operations alone does not explain its cause.
4. Replay complete sequential traces using a deterministic first-in, first-out event calendar. The log fixes the arrivals, route variants and individual service samples. A scenario changes model parameters and leaves source events intact. The display clock only reads a finished result.
5. Record a human decision and compare the prediction with a separately supplied log. Use equivalent timestamp boundaries on both sides. There is no automatic write to physical equipment.

Browser IndexedDB holds projects and a small catalog. A write checks the previous revision in the same transaction to prevent silent replacement from another tab. Export carries the inputs and parameters in `openegiz.studio/1` with engine identifier `fifo-1`. Results are recalculated. Incompatible changes to the project format or scheduling semantics require a new identifier and an explicit migration or rejection. A single-file build includes the application and license notices. It contains no user project data.

## Consequences

- A local file can be reviewed, exported and replayed offline. An operator must retain independent copies of input data and exported project files. Browser storage can be cleared. Exported files may contain sensitive production data and operator notes.
- The project format and engine bounds are documented in the [Studio guide](../../studio/README.md). The portable build and normal web origin can have separate storage. This workspace provides no multi-user access control.
- A future shared service must authorize the source history and every derived result. [ADR-0010](0010-per-user-oidc-and-ditto-policy-enforcement.md) governs the deployed identity path. Its Twin Policies alone do not scope historical data for Studio.
- Conformance tests cover timestamp ordering, repeated visits and multiple resources. Browser tests check the workflow from import to verification, including a disconnected file launch. Deployment verification of the Grafana stack remains independent.
