# Continuous simulation in OpenEgiz Studio

Use the [Twin Builder](TWIN_BUILDER.md) canvas to combine parameters, input profiles, algebraic formulas and differential equations. The included models are synthetic. A simulated feedback loop only changes values in the calculation. Studio sends no actuator commands.

![Temperature and energy on one time axis, with the heater switching off after 45 minutes](../docs/img/studio-physics.png)

## Start here

From the repository root run `make studio` with Node.js 22.12+ and npm. Open the [physics workspace](http://127.0.0.1:5173/?view=physics), [Русский](http://127.0.0.1:5173/?view=physics&lang=ru) or [Қазақша](http://127.0.0.1:5173/?view=physics&lang=kk). For a portable build run `make test-studio` and open `studio/dist/OpenEgiz-Physics.html` directly. The file works offline. The physics entry opens a recent continuous project when available and creates the oven example on first use.

1. Choose **Projects → Oven · Heating and cooling** for a fresh project. Press **Run**. The first chart shows temperature and energy. Their scales are on opposite sides. The cursor updates all signal values on the canvas.
2. Click the plot or use the time slider. Arrow keys move by one output point. At minute 45 the heater turns off. The temperature is about 177.23 °C and energy use is 13.5 kWh. At minute 120 the temperature is about 41.28 °C.
3. Choose **Pin baseline**, select **Heater**, change **Initial value** from 18 to 15 kW and press **Run**. The dashed trace is the pinned result. The displayed delta is the new value minus the reference at the cursor. Use **Run details** to inspect extrema, step sizes and rejected steps.
4. Select **Heater → Input profile** to move the switch or add more settings. Select **Parameter study** for a sweep of one input or initial condition. Inspect a final value, minimum or maximum. A study leaves the drawing unchanged until you apply a row.
5. Choose **Download signal CSV** to export the complete table with UTC timestamps, elapsed model time and units. Choose **Export → Project · JSON** to keep a portable project. The editor retains one baseline and one measurement set per project. Use **Versions** for additional named drawings.

Pinning stores a copy of the drawing. The comparison matches signal kind, symbol, unit and time unit. It uses elapsed time from each start and interpolates the reference between reported values. Held inputs retain their last setting. An unmatched signal or time outside the reference range has no delta.

## Build a model

Start a blank Twin project. Add a **State**, name it Temperature, set its variable to `T`, unit to `°C`, initial value to `100` and derivative to `-(T - 20) / 30`. In **Run settings** choose minutes, a duration of 90, a maximum step of 1 and 181 output points. The temperature starts at 100 °C and approaches 20 °C. At minute 30 it should be close to 49.43 °C.

Replace the two constants with connected **Parameter** blocks to study them. Give the parameters unique symbols, for example `room` and `tau`. Draw a signal from each to the state, then enter `-(T - room) / tau`. Set `tau` to 30 minutes and `room` to 20 °C.

| Block | Meaning in a continuous drawing |
| --- | --- |
| Parameter | A constant or a time profile. The block value defines the setting at time zero. |
| Formula | An instantaneous value from time and connected symbols. Formulas are evaluated in dependency order at every solver stage. |
| State | The initial value and the right-hand side of an ordinary differential equation. Enter the derivative only. The state's own symbol is always available. |
| Operation or inlet | Access connected physical signals at case release. Durations remain in minutes. |

Every signal cycle must contain a state. For two coupled states `x` and `v`, connect both directions and use `v` and `-omega^2 * x - 2 * zeta * omega * v` as their derivatives. Connect the `omega` and `zeta` inputs to the velocity state. **Damped oscillator** supplies an editable example in seconds.

The expression interpreter accepts the [sampled model operators](TWIN_BUILDER.md#expression-rules) and adds `sin`, `cos`, `tan`, `exp` and natural `log`. Angles use radians. In continuous formulas and derivatives `t` is elapsed time in the selected unit. Case and sample variables `n`, `visit`, `base`, `prev` and `step` are unavailable there. Cases still have their normal operation and routing variables.

Adding a state switches the drawing to continuous time. A drawing without states or profiles can change signal mode in **Run settings**. Convert any expressions that depended on sampled history first. Changing time units keeps the numbers as written. Recheck derivatives, profiles, duration and step sizes. Unit labels do not perform conversions. Inserting a continuous reusable component into another continuous drawing requires matching time units.

## Physical assumptions

### Oven

The oven has one uniform temperature `T` and an energy counter `E`. The initial values are 20 °C and zero kWh. The heater supplies 18 kW for 45 minutes then zero. The room stays at 20 °C. Heat loss is proportional to the temperature difference, with a coefficient of 0.08 kW/K and heat capacity of 180 kJ/K. The model omits gradients, load changes and phase transitions.

```text
dT/dt = 60 * (power - loss * (T - room)) / C
dE/dt = power / 60
```

Time is in minutes. The factor 60 converts kJ per second to kJ per minute. Dividing kW by 60 gives kWh per minute. With these constants the analytic temperature at time `t` is

```text
20 + 225 * (1 - exp(-min(t, 45) / 37.5)) * exp(-max(0, t - 45) / 37.5)
```

### Tank

![Level controller responding to setpoint changes and a withdrawal disturbance](../docs/img/studio-level-control.png)

In **Tank · Level control**, the cross-section is 2 m². Level changes with net volumetric flow divided by area. The proportional-integral controller computes pump flow from the current error and its integral. Flow is clipped to the interval 0 to 0.5 m³/min. The integral continues accumulating during saturation. The example has no overflow, empty tank constraint, transport delay or sensor noise.

Compare Level and Setpoint on the same scale. At minute 38 withdrawal increases from 0.09 to 0.14 m³/min. The controller reacts to the falling level. Try a different integral gain and inspect the response after the second change in setpoint at minute 65.

## Use a time series

**Input profile** drives a parameter. **Compare measurements** checks a predicted state. Use UTF-8 CSV or TSV with two columns, one time and one value. Keep times strictly increasing. A decimal point works with any delimiter.

```csv
time,value
0,18
45,0
```

Times can be elapsed numbers in the model's time unit or ISO timestamps relative to the drawing's UTC start. Use one convention per file. A missing time zone is interpreted as UTC. The first header may also be `t_s`, `t_min` or `t_h` matching the clock, or `time_utc` for timestamps. Use up to 2,000 data rows and 1 MiB per import.

- A profile row at zero sets the initial value. With **Hold the last value**, the new setting starts exactly at its timestamp. **Linear interpolation** connects successive settings. The final value persists. A future point beyond the end can still define the slope of a ramp. Every profile knot inside a run is a solver boundary.
- Measurements must use the selected state's unit. Only observations in the run interval contribute to the metrics. Studio calculates the predicted state at those times independently of plot density. The plot shows the measured points as circles. Select the error summary to download predictions and residuals. Residuals are predicted minus observed. RMSE is the root mean square error, MAE is the mean absolute error, and the mean signed error is available on the expanded plot.
- A baseline and measurements stay in the project. The drawing includes its input profiles and parameter values. Check these before exporting a drawing or sending it to a [dedicated Ditto model Twin](TWIN_BUILDER.md#exchange-with-eclipse-ditto).

### Fit one parameter and check the result

1. Start a fresh oven example at 18 kW. Run it and select Temperature as the first signal.
2. Choose **Compare measurements → Load CSV** and use [oven-synthetic.csv](examples/oven-synthetic.csv). The 25 readings were generated from the analytic oven equation with a heat loss coefficient of 0.10 kW/K, rounded to 0.001 °C. They exercise the workflow without claiming agreement with a real oven.
3. Choose **Apply**, then **Fit a parameter**. Pick Heat loss, search from 0.04 to 0.12 and reserve the last six points. Press **Fit**. The proposed coefficient should be close to 0.10. Compare both errors before and after fitting. Use **CSV** to save each subset's predictions.
4. **Apply to draft** changes one parameter and runs the drawing. Undo restores the previous value. The measured series is unchanged.

The fit needs at least four in-range observations and one connected constant. It performs six rounds of grid refinement around the best training RMSE, skipping failed trials. The last points are excluded from parameter selection. A warning identifies a boundary solution or increased error on the reserved points. A good fit can also result from compensating errors in other assumptions. Check another operating period before making decisions.

## Connect to Process Mining

- **State intervals** takes the selected state, a threshold and two activity names. The upper interval includes equality. Studio estimates crossing times from the accepted solver steps and creates one synthetic case with consecutive activities. Millisecond rounding merges adjacent identical activities and removes zero-duration intervals. Short excursions can still be missed. Reduce the maximum step and compare results.
- **Oven · Quality checks** releases one case every five minutes. Each case reads temperature when it arrives and follows a route according to a 140 °C threshold. The default drawing generates 24 cases and 48 events. Six checks meet the threshold. Choose **Cases** for queue playback or **Process Mining** for the log. Each case retains its release values during waits and subsequent visits. Queue changes do not feed back into the physical equations.

A simulated log opens as a separate project with an executed drawing and, where applicable, the threshold rule. Studio verifies the stored events by rerunning that drawing on import. Changing the next draft leaves the earlier log intact. Process **What if** replays recorded routes. Use the drawing to change a physical parameter and generate new routes.

## Numerical method and limits

Studio uses explicit fourth-order Runge–Kutta (RK4) for ordinary differential equations with initial values. All derivatives at a stage use the same state vector. The fixed step shortens at an input change or the end. In adaptive mode, a proposed step is compared with two half steps. For each state the estimated local error is the absolute difference divided by 15. Acceptance requires the estimate to fit within `absolute + relative * max(abs(start), abs(end))` for every state. The accepted value comes from the two half steps. Tolerances control a local estimate. Check convergence by reducing the step or tightening tolerances.

The output grid includes zero, the exact end and all input changes. Output values and case releases query accepted steps without advancing the solver clock. The plot connects reported points. State extrema and threshold intervals use a cubic interpolation of accepted steps. Formula extrema use output points. Use profiles for known discontinuities. A time condition inside a formula does not create a solver boundary.

| Setting | Range or limit |
| --- | --- |
| Time unit | Second, minute or hour |
| Duration | 0.000001 to 10,000,000 time units, subject to the UTC timestamp range |
| Maximum step | 0.000000001 to 10,000,000 time units |
| Output points | 2 to 4,001 plus distinct input changes |
| Profile knots | 2,000 per input and 4,000 per drawing after time zero |
| Tolerances | Relative 1e−11 to 0.01, absolute 1e−13 to 1 |
| Work budget | 25,000 attempted steps and up to 400,000 derivative evaluations, further bounded by 3,000,000 divided by signal count |

The solver stops on an invalid expression, a non-finite value, loss of time resolution or exhausted budget. Try a shorter horizon, simpler equations or better scaling. Stiff systems, spatial fields, algebraic loops, state resets and real-time equipment control are outside this implementation.

Continuous drawings use `openegiz.twin/2`, projects with continuous data use `openegiz.studio/3`, and executed continuous models use `continuous-1`. Older sampled models keep their original semantics. See [ADR-0013](../docs/adr/0013-continuous-simulation.md) for the replay boundary. Run `make e2e-studio` for numerical and offline browser checks. The isolated Ditto test is `make e2e-studio-ditto`.
