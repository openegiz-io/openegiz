# OpenEgiz Studio

Studio is a local engineering workspace for [visual Twin modelling](TWIN_BUILDER.md), process mining and simulation. Start with a recorded event log, derive cycles from OpenEgiz Telemetry, or build a line from scratch. Test a proposed change, record the decision and check a second observation period. All examples in Studio are synthetic.

![The bakery log with a rework branch, the Baking inspector and the shift timeline](../docs/img/studio-process.png)

## Run from this checkout

Use Node.js 22.12 or later and npm. From the repository root run `make studio`. Open [Studio on loopback](http://127.0.0.1:5173/). Use the language selector or open the [Russian](http://127.0.0.1:5173/?lang=ru) or [Kazakh](http://127.0.0.1:5173/?lang=kk) view. Stop the server with Ctrl+C.

The first build installs locked dependencies. It produces a static site in `studio/dist/` and three portable entry points. `OpenEgiz-Studio.html` starts in process analysis, `OpenEgiz-Twin-Builder.html` opens the drawing editor and `OpenEgiz-Physics.html` starts with a continuous model. Each HTML file includes the full application, fonts, illustrations and license notices. Copy any one to another computer and open it in a modern browser. Use `make test-studio` to build without starting a server.

Studio runs independently of Grafana, Docker and the Extended API. Projects stay in the browser. [Optional Ditto synchronization](TWIN_BUILDER.md#exchange-with-eclipse-ditto) can read numeric features and exchange a drawing in a dedicated model Twin. Credentials are entered in the dialog for that session. Studio has no equipment control. The web build and portable file can have different browser storage. Use **Export → Project · JSON** to move a project between them.

## Choose a modelling workflow

- **Twin** opens the [visual Twin Builder](TWIN_BUILDER.md). Connect blocks, define branching rules, advance numerical equations and create new synthetic cases.
- **[Continuous simulation](PHYSICS.md)** uses the same editor for differential equations, timed inputs and feedback. Open [the physics workspace](http://127.0.0.1:5173/?view=physics) to start with an oven, compare a measurement file or generate state intervals for Process Mining.
- **Line** generates a sequential synthetic workload from a short table of stages.
- **What if** replays the full current event log with fixed routes and service samples. It can also replay a log created by Twin Builder.

## First experiment

1. Open **Projects → Bakery · Line 01** or use the sample already open on first launch. The log contains 42 batches and 225 events.
2. In **Variants**, inspect the three routes. Thirty batches follow the reference route. Nine add a weight check and three return to shaping after that check. Select a different reference or use **Edit reference** to enter one required activity per line. A prescribed route can have zero matches.
3. In **Map**, select **Baking**. Inspect the hand-off gap, select a resource to see complete cases visiting it, or open the underlying events. Scrub the timeline to see concurrent operations. Clear any filter to return to the full log.
4. From **Baking**, choose **What if…**. Check the unmodified replay against the log. Increase parallel slots from two to three. **Compare capacities** explores nearby slot counts. Choose **Run simulation** to evaluate a particular setting.
5. The mean case time changes from about 92 to 67 minutes in this model. Name and save the scenario. **Replay** opens its simulated events. **Back to source log** restores the original display. A new run can also use another saved scenario as its comparison.
6. Select **Validate**, save a decision and choose **Use sample shift**. This second synthetic shift always has three ovens and a different random seed, regardless of the scenario selected. Compare the predicted 66.6-minute cycle with 68.1 minutes in the sample shift. Review gaps and service times separately. For real work, import a separately collected period instead.
7. Select **Open as new project** to start the next analysis from the follow-up events. The new project inherits the reference route and records the predecessor IDs. The earlier project retains its log and decision.

A saved experiment records its model settings and engine version against the project's input. Editing a saved experiment creates a new draft. Saving the draft adds a scenario and preserves the original. If another tab changes the same project, Studio rejects the stale write. Keep a copy of any unsaved edits and reload the current revision. Export the project before clearing site data or changing device.

## Prepare an event log

Use UTF-8 CSV or TSV. Studio also recognizes semicolon and pipe separators. Map the columns in **Import**. The first row must contain distinct headers. The following sample includes an idle period between mixing and packing.

```csv
case_id,activity,start,end,resource
B-001,Mixing,2026-05-18T06:00:00+05:00,2026-05-18T06:08:00+05:00,M-1
B-001,Packing,2026-05-18T06:12:00+05:00,2026-05-18T06:18:00+05:00,P-1
B-002,Mixing,2026-05-18T06:10:00+05:00,2026-05-18T06:18:00+05:00,M-1
B-002,Packing,2026-05-18T06:19:00+05:00,2026-05-18T06:25:00+05:00,P-1
```

| Column | Meaning |
| --- | --- |
| `case_id` | Stable identifier for a batch, trip or order. Include the site or shift when identifiers repeat. |
| `activity` | Operation name. Use the same names in subsequent periods. |
| `start` | ISO date and time with a space or T separator. UTC is assumed if the offset is missing. |
| `end` | Optional completion timestamp. Required for simulation. |
| `resource` | Optional machine, team or Twin ID. |

Timestamps are stored as UTC milliseconds. Extra fractional digits are truncated. Studio groups events by case and sorts them by start time, breaking ties by file order. Every row counts. Remove unintended duplicates before import. Missing ends remain unknown. A point log supports discovery and start-to-start intervals. The FIFO simulator requires sequential traces with known ends. Overlapping cases are normal. Overlapping activities **inside one case** need a richer model.

File limits are 24 MiB, 25,000 records per log, 100 CSV columns, 60 distinct activities, 240 distinct directed edges and 120 characters per label. A project may contain up to 50 saved scenarios within the file limit. The event table exports its current selection. Header **Export** writes all rows in the current log. CSV export escapes formula-like values for spreadsheets. Use JSON to preserve identifiers exactly.

## Turn OpenEgiz Telemetry into cases

Use an authorized export of the normalized [Telemetry table](../docs/twins-and-telemetry.md#read-current-state-and-history). Export only the assets and time range needed. For the [Example Mine](../examples/mine/), the following read-only PostgreSQL query selects the truck state histories.

```sql
SELECT time, thing_id, feature, value_str
FROM telemetry
WHERE thing_id LIKE 'org.openegiz.mine:truck-%'
  AND feature = 'state' AND value_str IS NOT NULL
  AND time >= now() - interval '2 hours'
ORDER BY time, thing_id
LIMIT 25000;
```

Save the result as CSV with the four column names. A period that reaches the limit may be truncated. Narrow the time range if needed. The database records ingestion time for accelerated simulators. Compare runs using the same clock and acquisition settings.

To exercise the import without a database, run the following command from the repository root with Python 3.10+.

```bash
python3 -B studio/scripts/example-mine-log.py > /tmp/example-mine.csv
```

The script uses the repository's Python `Mine` class at a fixed one-second integration step. It emits every state change and a five-second heartbeat over eight simulated hours. This example uses model time. It runs independently of the separate illustrative open-pit line in **Projects**.

1. Import the CSV. Studio recognizes the columns and reads rows whose `feature` equals `state`.
2. Choose the repeated entry state, such as `loading`. A cycle begins when a Twin changes into this state and ends at the next such transition. Consecutive identical readings collapse into one interval. Each Twin is processed separately. Incomplete boundary cycles are discarded. Conflicting states for a Twin in the same millisecond are rejected.
3. Review the gap threshold. The default is ten times the median positive sampling interval rounded up to whole seconds, with a minimum of one second. A longer gap interrupts a trace. Zero disables this protection.
4. Choose which states represent idle gaps. Names starting with `queued_at_` are initially checked unless used as the entry state. Only gaps between retained operations in the same case enter the gap metrics. An excluded trailing interval is outside the measured case span.
5. With default settings the script produces 11,764 readings, 50 complete cycles and 202 retained events. Two cycles include refuelling. Review the derived events before making decisions. Sampling can miss short transitions. The project stores derived events, the selected settings and summary counts. Keep the raw export separately.

## Interpret the model

- **Map** uses a directly-follows graph. An arrow counts adjacent events in the same case. A solid line means at least half the frequency of the busiest edge. The share metric counts distinct cases visiting an edge. Repeated visits appear in the same trace. Cases match a reference only if the entire sequence matches.
- **Cycle** on the map runs from the first start to the last observed end or point. **P90** uses linear interpolation between sorted values. A gap is the time from completion to the next start. Overlaps and unknown completions are omitted from gap means. The marker highlights the largest sum of gaps. Concurrent cases can accumulate more gap time than the length of a shift. The cause may involve transport, scheduling, recording delays or a capacity constraint.
- **Playback** displays the full logged time range in 45 seconds at 1×. Playback speed has no effect on the simulated results. The timeline draws up to four lanes per activity. Use the inspector for exact concurrency.
- **Line** creates a separate synthetic project. Start with three editable stations or copy the reference route. Imported logs supply mean service times, peak concurrency and the median gap between case starts. Review missing durations, limits and independent copies of repeated steps. The builder supports up to 20 sequential stages, 64 slots per stage and 500 cases. Nominal load divides service time by the product of slots and arrival interval. Values above 100% indicate demand beyond nominal capacity. A seed controls the uniform variation of generated service samples.
- **Simulation** uses the full project log, independent of display filters. Each operation has a dedicated pool of identical slots. Initial capacity equals its observed peak concurrency, with at least one slot. The first start of a case sets its release. The arrival control scales the offsets from the first release. Each subsequent operation is ready at the previous completion. A chronological calendar schedules first-come, first-served arrivals, breaking ties by case order. Service times reuse individual recorded samples scaled by the configured percentage. Repeated visits to the same activity share the pool. There are no transport delays, outages or shared staff unless they are explicitly represented in the log.
- **Results** include waiting at entry. The completion count uses the original log span as the horizon. The simulation continues until all cases finish. Logged and simulated queues may differ even for unchanged parameters. Inspect the baseline before interpreting any change.
- **Validation** compares first-start to final-completion spans on both sides, excluding any unobserved entry queue. Absolute cycle error is the difference in mean cycle times in magnitude. Relative error uses the follow-up mean as denominator. Exact copies of the input or prediction are rejected. Check independence, workload, acquisition times and operating conditions yourself. Agreement of aggregate metrics alone cannot establish causation.

## Development

`make studio-dev` runs the Vite dev server. `make test-studio` runs formatting checks, domain tests, TypeScript and both production builds. Use `cd studio && npm run format` to apply formatting. See [ADR-0011](../docs/adr/0011-studio-workspace.md) and [ADR-0012](../docs/adr/0012-visual-twin-builder.md) for local storage and the boundary with the live stack.

For the browser test, use Python 3.10+ and a Chromium installation supported by the repository's [browser helper](../tests/e2e/browser.mjs).

```bash
(cd tests/e2e && npm ci && npx playwright-core install chromium)
make e2e-studio
```

The browser test serves the production site on an ephemeral loopback port. It checks import, route selection, playback, modelling, persistence, validation, locales and multiple viewport sizes. The tests also disable network access and open the portable files. Run `make e2e-studio-ditto` with Docker Compose for the optional integration test on an isolated cluster. Dependencies and licenses for distribution are included in `dist/LICENSES.txt` and embedded in the portable file.
