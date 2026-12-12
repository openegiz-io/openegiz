# Visual Twin Builder

Build an equipment assembly, a numerical model or a process with branching and rework. The canvas is part of [OpenEgiz Studio](README.md). Drawings work offline. [Ditto exchange](#exchange-with-eclipse-ditto) is optional.

![Twin Builder showing the bakery drawing, a connected parameter, a rework loop and the simulation clock](../docs/img/studio-twin-builder.png)

## Launch

From the repository root, run `make studio` with Node.js 22.12+ and npm. Open [Twin Builder](http://127.0.0.1:5173/?view=twin), [Русский](http://127.0.0.1:5173/?view=twin&lang=ru) or [Қазақша](http://127.0.0.1:5173/?view=twin&lang=kk). To build without a server, run `make test-studio` and open `studio/dist/OpenEgiz-Twin-Builder.html` in a browser. This single file includes the whole application.

Select **Twin** in any Studio project. The first visit starts with an existing drawing, the original model of a simulation or a drawing inferred from the current event log. **Projects → New Twin project** starts with an empty canvas and no event data.

## Try a production line

1. Open **Projects → Bakery · Line 01**, then **Twin**. Two parallel oven slots process the baking stage. The purple input supplies the variable `rate` to the expression `base / rate`. The initial value is 1.
2. Choose **Versions → Save version** to keep this setup. Select **Run**. The badges on flow links now count actual traversals in this run. Drag the time slider to inspect occupied slots. Playback has no effect on the calculation.
3. Select **Baking**, then the **Parameter study** button in the toolbar. Compare one to five slots against mean cycle time. Each trial changes one factor with the same seed. The unmodified value is included for reference. Select a row and choose **Use value** to update the local drawing. CSV export includes the factor, setting, measure, units, seed and case count.
4. Choose **Run** again, then **Process Mining** in the result panel. Studio creates a separate project from the generated log. Explore variants and gaps, compare scenarios and validate with a separately collected period. The project behind the original drawing stays available in **Projects**.

The two simulations answer different questions. **Twin** generates a new workload from the drawing. **What if** replays the routes and individual service samples in the current log. The generator can produce a different proportion of rework visits on each seed. Changing the number of slots alone keeps routing and service samples fixed.

### Draw a process from scratch

1. Open **Projects → New Twin project**. Give it a name.
2. Click **Mixer** and **Oven** in the library, or drag each onto the canvas. Select either block to edit its name, parallel slots, nominal minutes and duration expression. Press Enter or leave the field to commit an edit.
3. Drag the mixer's filled green output to the oven's hollow green input. Alternatively, select **Connect components**, choose **Flow**, and select the two blocks. **Auto layout** arranges the drawing. Use **Fit drawing** to return to the full view.
4. Add a **Parameter**. Set its variable to `speed` and value to `1.2`. Connect its filled purple square to the oven's purple input. Enter `base / speed` in the oven's duration formula. The first-case preview shows the effective service time before any variation.
5. Open **Run settings**. Choose the release count, spacing, variation, seed and UTC start. Run the model. Each case starts at the first station, queues for a free slot and moves to the oven after mixing.

### Connections

| Type | Endpoints | Meaning |
| --- | --- | --- |
| Flow | Inlet or operation → operation or outlet | A case follows one outgoing route per visit. Multiple incoming routes share the destination pool. |
| Signal | Parameter, formula or state → formula, state, operation or inlet | The source variable becomes available to the destination expression. Insert its name into a derivative, formula or routing weight to use it. |
| Composition | Assembly → component | Groups physical parts in the object tree. A component can have one parent. No process case travels on this link. |

Use an explicit **Inlet** to enter a loop or choose among several first operations. Without an inlet, there must be exactly one operation with no incoming flow. A terminal operation ends the case. Add an **Outlet** for an explicit exit such as a decision to finish or return. Every flow component must be reachable, with a path to a terminal. Signal feedback must pass through a **State**. Composition cycles are rejected.

Select an edge to reconnect it or edit its routing weight. Two weights of 3 and 1 give probabilities of 75% and 25%. A zero weight disables only that branch. For a deterministic single return, set the return edge to `visit == 1` and the exit edge to `visit > 1`. The engine stops with a diagnostic when a visited decision has no positive weight. A case can take at most 256 steps. Concurrent cases and shared slots are supported. Parallel splits of an individual case and synchronized joins are outside this scheduling model.

## Continuous models

Add a **State** to give a quantity an initial value and a derivative. **Run settings** controls time units, solver steps and output points. Try **Projects → Tank · Level control** for feedback or **Oven · Quality checks** to route batches based on temperature. See [continuous simulation](PHYSICS.md) for equations, input profiles, measurements, parameter fitting and the Process Mining handoff.

## Sampled numerical models

Open **Projects → Oven · Energy** and choose **Run**. The example has two inputs and three equations. The chart follows the selected signal. Move across it to inspect a sample. Use **Download signal CSV** for the complete series.

![Numerical Twin with energy, tariff and accumulated cost](../docs/img/studio-energy.png)

| Block | Expression or value | Units |
| --- | --- | --- |
| Nominal power | `12` | kW |
| Load | `if(t < 120, power * 0.4, power)` | kW |
| Energy | `prev + load * step / 60`, starting at 0 | kWh |
| Tariff | `25` | ₸/kWh |
| Cost | `energy * tariff` | ₸ |

With sixteen half-hour intervals the first two hours use 40% of nominal power. The next six use full power. This gives 81.6 kWh and 2,040 ₸. These are synthetic inputs for testing. **Parameter study** can compare a formula's final sample at several input values. Unusable settings such as division by zero are reported independently.

### Expression rules

| Variable | Scope |
| --- | --- |
| `n` | One-based sample or case number |
| `base` | Nominal duration in minutes for an operation and its outgoing flows |
| `visit` | One-based visit to this operation or inlet by this case |
| `t` | Start of the current numerical interval, in minutes from the first release |
| `step` | Length of the interval, in minutes |
| `prev` | Previous sample of the same formula. Set the initial value in the inspector when using this variable. |

The last three variables are for formula blocks. The interpreter supports decimal numbers with a dot, parentheses, arithmetic `+ - * / % ^`, numeric comparisons `< <= > >= == !=`, and `min`, `max`, `abs`, `round`, `floor`, `ceil`, `sqrt`, `clamp(value, low, high)` and lazy `if(test, yes, no)`. Comparisons produce 1 or 0. Variables are case-sensitive, start with a Latin letter and may include digits and underscores. Variable names have a 32-character limit. Each expression allows 256 characters and 128 tokens. The interpreter has no script, property-access or network operations. Unit labels document inputs. Include any conversions in your equations.

Signals are evaluated in dependency order once per sample. In a process, a case retains the values from its release, including on return visits. The operation expression is evaluated per visit. Routing expressions can refer to the same connected inputs. Numerical feedback through `prev` advances by sample index and starts from the configured initial value on each run.

## Editing, reuse and storage

- Pan the background, zoom with the wheel or pinch, and use the minimap or object tree for navigation. Switch to box selection for a group. Use **F** to fit, **Delete** to remove, **Ctrl/⌘ D** to duplicate, **Ctrl/⌘ Z** to undo and **Ctrl/⌘ Shift Z** to redo. Use the toolbar on touchscreens.
- **My components** saves selected blocks, assembly descendants, upstream signal sources and internal connections. Inserting creates an independent copy and rebinds formulas when variable names collide. Export a reusable component to import it in another project's library. Check any external Twin references after copying. Two copies can still refer to the same physical Twin.
- Draft edits are saved in the current browser. The editor keeps up to 50 undo steps in memory. **Versions** saves named drawings in the project. Restoring is an undoable edit. A project holds up to 20 versions and 20 reusable components.
- **Download drawing** exports an `openegiz.twin/1` sampled drawing or an `openegiz.twin/2` continuous drawing. **Open drawing** replaces the draft with that drawing or appends the components from a Ditto Twin file. Header **Import** opens either kind of file as a new project.
- Header **Export → Project · JSON** includes the saved draft, versions, library, logs and project experiments. Sampled drawings use `openegiz.studio/2`. Continuous models, pinned baselines and measurement sets use `openegiz.studio/3`. Existing `openegiz.studio/1` files open without conversion until you store a drawing. Keep independent backups before clearing site data or changing browser, origin or machine.
- A generated project retains a snapshot of the executed drawing. Opening its file reproduces the event log against that snapshot, including order, time, identities and resource slots. You can edit the next draft without changing the run.

### What a discovered model assumes

The starting drawing uses adjacent-event counts for branch weights. Known line parameters take precedence for built-in examples. Otherwise Studio uses average service times, peak concurrency and median spacing between starts. Repeated visits to a named activity share a pool. A missing duration needs an explicit positive service expression before simulation. Real gaps can have causes outside the model. Review inferred capacities, route independence, data coverage and the clock before interpreting a run.

The generator accepts 1–500 cases or time steps, spacing from 0.001 to 1,440 minutes, and uniform service variation up to ±75%. Service expressions must return between 1 millisecond and 1,440 minutes before variation. A drawing holds up to 100 blocks and 300 links. Process limits are 60 operations, 240 flow links and 25,000 generated events. Parameter studies use up to 11 requested points plus the reference. Repeated integer settings are merged.

## Exchange with Eclipse Ditto

The canvas and simulator run without network access. The **Ditto** dialog makes requests only after a user action. Use a trusted HTTPS endpoint or local HTTP on loopback, with a Basic login or Bearer token. The endpoint must allow the Studio browser origin, relevant methods and headers and expose the attribute ETag. Prefer the loopback site over a portable file for online exchange. Credentials stay in dialog state and are excluded from drawings and project exports.

1. **Import Twin** reads a Thing by ID and previews the count of numeric signals. **Add to drawing** adds an assembly and numeric parameters. You can also open the repository's [Example Oven](../examples/oven/twins.json) or [Example Mine](../examples/mine/twins.json) offline. Studio reads scalar `features.<id>.properties.value`, its unit and single-parent `attributes._parents` links between imported Twins. Non-numeric features are skipped.
2. **Read signals** samples each bound Twin once. Set the Twin ID and feature ID on a parameter. Review values before applying them to the local drawing. An expected unit must match. The operation is a snapshot. There is no polling or command channel to equipment.
3. **Model** stores the drawing in a separate model Twin. Enter the intended model ID and choose **Read**. For creation, supply an existing Policy ID that grants appropriate access. For an existing model, choose **Use remote** to replace the local draft or **Update model** to write the current draft. An unrelated Twin is rejected. If another editor changes the remote attribute, read it again and reconcile the two drawings. The client uses [conditional requests](https://eclipse.dev/ditto/basic-conditional-requests.html) and verifies each completed write by reading the model back.

A model contains its parameters, descriptions, equations and Twin bindings. Inspect them before sharing. The Ditto exchange payload limit is 512 KiB. See [ADR-0012](../docs/adr/0012-visual-twin-builder.md) for the storage boundary. Run `make e2e-studio` for offline and browser coverage, and `make e2e-studio-ditto` for a disposable Compose integration test.
