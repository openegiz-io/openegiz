---
status: accepted
---

# Normalized Telemetry schema on TimescaleDB

OpenEgiz stores Telemetry history as **Telemetry Records** in one TimescaleDB hypertable, `telemetry`, and queries it with standard PostgreSQL SQL through Grafana's built-in PostgreSQL datasource (UID `openegiz-telemetry`). This replaces InfluxDB 2, the flattened `mqtt_consumer` measurement, and every Flux query. It supersedes the InfluxDB parts of [ADR-0003](0003-self-contained-helm-chart.md) and [ADR-0004](0004-two-profile-security-and-offline-independence.md); their topology, profile, and offline rules still apply to the new store.

## Schema

Telegraf reads every Twin Event from `openegiz/twin/events/#` as raw JSON. A Starlark processor ([`normalize-twin-events.star`](../../charts/openegiz/files/telemetry/normalize-twin-events.star)) turns each event into one Telemetry Record per measured feature property. [`init-telemetry.sh`](../../charts/openegiz/files/telemetry/init-telemetry.sh) creates the schema. Both files live in the Helm chart and are mounted by Compose, so the two deployment methods cannot drift.

| Column | Type | Meaning |
|---|---|---|
| `time` | `timestamptz` | The Twin Event's timestamp, or Telegraf's receive time if the event has none |
| `thing_id` | `text` | Twin ID, for example `org.openegiz:oven-01` |
| `feature` | `text` | Feature ID, for example `temperature` (see naming below) |
| `parent` | `text`, nullable | The Twin's `attributes._parents` (several parents are joined with `,`) |
| `unit` | `text`, nullable | The property's `unit`, such as `°C`, `kW`, or `bar` |
| `value_num` | `double precision`, nullable | Numeric value |
| `value_str` | `text`, nullable | String value. Arrays are stored as JSON text |
| `value_bool` | `boolean`, nullable | Boolean value |

Exactly one `value_*` column is set in each record, so numeric and string Telemetry for the same feature never collide on a type. The index `(thing_id, feature, time DESC)` serves the usual "one feature of one Twin over a time range" query. Chunks span 7 days.

Normalization rules:

- `properties.value` of feature `F` becomes feature `F`. Its sibling `unit` string becomes the record's `unit`. A sibling `timestamp` is source metadata and is not stored.
- Any other property `P` of `F` becomes feature `F/P`, and nested object keys append `/<key>`. An object-valued `value` is split the same way, so `{"value":{"x":1}}` gives `F/x`. Ditto forbids `/` in feature IDs, so these names never collide with a real feature.
- If the event does not carry a unit, as with a plain-JSON merge patch that only sets `value`, the unit comes from the Twin's current state. The `mosquitto-target` connection adds `features/*/properties/unit` to each event as `extraFields`, so units defined on the Twin or its Twin Type appear in every record.
- Events at any depth (`/`, `/features`, `/features/F`, `/features/F/properties`, and `/features/F/properties/...`) produce the same records. Created, modified, and merged events are stored. Deletions, attribute-only changes, `desiredProperties`, live messages, and `null` values produce nothing.

`telemetry_latest` holds the latest record for each `(thing_id, feature)`. An insert trigger on `telemetry` keeps it up to date. 3D Scenes, status tables, and sparklines read the current value from it without scanning history.

Two roles provide least privilege. `openegiz_writer` (Telegraf) can only insert into `telemetry`. `openegiz_reader` (Grafana) can only select from both tables, uses read-only transactions, and has a 60 s statement timeout. The `postgres` superuser is used only for initialization and administration.

## Query surface

These queries are written in PostgreSQL SQL with Grafana macros:

```sql
-- One feature of one Twin (time series panel)
SELECT time, value_num AS "temperature"
FROM telemetry
WHERE thing_id = 'org.openegiz:oven-01' AND feature = 'temperature' AND $__timeFilter(time)
ORDER BY time;

-- One feature across Twins, one series per Twin, downsampled to the panel interval
SELECT time_bucket('$__interval', time) AS time, thing_id AS metric, last(value_num, time) AS value
FROM telemetry
WHERE thing_id LIKE 'org.openegiz.mine:truck-%' AND feature = 'speed' AND $__timeFilter(time)
GROUP BY 1, 2 ORDER BY 1;

-- Current value and unit of every feature of a Twin (status, sparkline header, 3D Scene)
SELECT feature, coalesce(value_num::text, value_str, value_bool::text) AS value, unit, time
FROM telemetry_latest WHERE thing_id = 'org.openegiz:oven-01';
```

## Storage engine evaluation

We evaluated TimescaleDB 2.32.1 on PostgreSQL 17 (`timescale/timescaledb:2.32.1-pg17`) and InfluxDB 3 Core 3.12.3 (`influxdb:3.12.3-core`). Both ran on the same arm64 host with a 512 MiB container limit and loaded the same synthetic normalized data. The time-boxed benchmark is summarized in [Benchmark](#benchmark).

| Criterion | TimescaleDB | InfluxDB 3 Core |
|---|---|---|
| Official `linux/amd64` + `linux/arm64` images | Yes | Yes |
| Query language | PostgreSQL SQL, plus `time_bucket`, `first`, `last`, and other TimescaleDB functions | SQL (DataFusion) and InfluxQL |
| Grafana 12 datasource | Built-in PostgreSQL datasource with a TimescaleDB mode, SQL code editor, and visual query builder (GA) | Built-in InfluxDB datasource in SQL mode over Flight SQL (gRPC) |
| Telegraf output | `outputs.postgresql` with explicit columns | `outputs.influxdb_v2` (v2 write API compatibility) |
| Long time ranges on one node | No engine-imposed limit | Core does not compact, and a per-query Parquet file limit rejects or slows long-range history queries |
| Typed values | Fixed column types; numeric and string use separate columns | Fixed field types per table; separate fields needed as well |
| Latest-value table, roles, read-only Grafana user | Trigger-maintained table, standard PostgreSQL roles | Last-value cache. Core has a single admin token, without per-database read-only tokens |
| Backup and restore | `pg_dump` / `pg_restore`, or a volume snapshot | Copy the object-store directory |
| Offline Bundle | One pinned image, no runtime downloads | One pinned image, no runtime downloads |
| License | TimescaleDB Community image (Timescale License for its non-Apache features). Self-hosting is free; offering it as a hosted DBaaS is not | MIT / Apache-2.0 |

### Benchmark

<!-- BENCHMARK -->

## Decision

We adopt **TimescaleDB**. Both engines meet the image, memory, and offline requirements. The deciding factors are the Grafana integration (the most mature SQL datasource in Grafana, with a query builder for dashboard authors), unrestricted long-range history queries on a single node, standard PostgreSQL roles for a read-only Grafana user, and portable SQL and tooling (`psql`, `pg_dump`). The PostgreSQL datasource lets the Example Mine's status tables and 3D Scene queries pivot with ordinary `GROUP BY ... FILTER` instead of the Flux `pivot()` pattern.

## Considered Options

- **InfluxDB 3 Core**: Rejected. Core omits compaction, which is reserved for InfluxDB 3 Enterprise, and its query file limit makes multi-week dashboard ranges unreliable on a single node. It has no read-only tokens, so Grafana would hold an admin credential. It would still be the closest engine for existing InfluxDB operators.
- **Stay on InfluxDB 2 with InfluxQL instead of Flux**: Rejected. InfluxDB 2 is in maintenance, and InfluxQL over the v1 compatibility API would still need the flattened, regex-filtered field names.
- **TimescaleDB `-oss` (Apache-2.0-only) image**: Not chosen for now. It lacks columnstore compression and SkipScan, which long-lived edge deployments will want. The schema uses only Apache-2.0 features (hypertables, `time_bucket`, `first`/`last`), so operators can switch the image tag to `-oss` without migrating data.
- **One table per feature or a wide table per Twin**: Rejected. New features would require schema changes, and dashboards would depend on the column layout of each Twin Type.
- **A `property` column instead of `F/P` feature names**: Rejected. Every query would need an extra filter for the common `properties.value` convention.

## Consequences

- No Flux remains. Dashboards, smoke tests, Reference Examples, and 3D Scene documentation use SQL on `openegiz-telemetry`.
- Telemetry is stored with explicit `thing_id`, `feature`, `parent`, and `unit` dimensions. The fields `originator`, `correlationId`, and `idSimulationRun`, which the flattened layout stored as tags, are no longer recorded.
- Compose (Dev and Production Profiles) and Helm run the same pinned `timescale/timescaledb:2.32.1-pg17` image with a persistent volume. The Production Profile publishes no database port (Compose) and uses a `ClusterIP` Service only (Helm), as required by ADR-0004.
- Upgrading from v2.0.0 is a breaking storage change. History stays in the old InfluxDB volume, which can be exported (see [MIGRATION.md](../../MIGRATION.md)). There is no automatic backfill.
- The `openegiz-app` plugin and other consumers should read history from `telemetry` and current values from `telemetry_latest` through the `openegiz-telemetry` datasource. Neither the column names nor the feature naming rules may change without a new ADR.
