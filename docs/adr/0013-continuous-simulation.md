---
status: accepted
---

# Continuous state integration in Twin Builder

## Context

[ADR-0012](0012-visual-twin-builder.md) supports scalar equations sampled at a case release. The sample interval has a specific meaning for the variables `prev` and `step`. Physical states can evolve between releases and can feed each other's rates. The numerical solution needs a clock independent of output spacing, case count and screen refresh.

## Decision

Extend the existing drawing with a State block, a continuous clock and optional input profiles. A continuous drawing is `openegiz.twin/2`. Its equations use a bounded scalar interpreter. Only connected variables, time and a state's own symbol are available to the derivative. Every signal cycle must include a state. All derivatives are evaluated against a common vector. The remaining algebraic equations form an acyclic dependency graph.

The `continuous-1` engine advances explicit ordinary differential equations using fixed-step RK4 or adaptive RK4 with step doubling. It splits steps at scheduled input changes. The integration ending at a switch sees the incoming value. Outputs and the next step see the new one. Solver work is bounded independently of the editor. The [numerical contract](../../studio/PHYSICS.md#numerical-method-and-limits) lists limits and assumptions.

The same trajectory supports several local operations.

- Reporting, measurements and case releases can request values within an accepted step. Their sampling grids do not change the next solver state.
- State extrema and threshold crossings use the endpoints and stage slopes of the accepted steps. Split the cubic interpolant at stationary points and bisect each bracketed crossing. The resulting event log has one synthetic case. The threshold and labels travel with the executed drawing.
- Hybrid drawings evaluate the physical signals at each case release on the millisecond calendar. The case retains those values for service and routing. The existing `fifo-1` dispatcher still manages resource contention. This coupling runs from signals to the process.
- A parameter study repeats runs with one change. A calibration uses the early measurement interval to select a single constant input and checks the result on later observations. Applying the proposed value is an explicit, undoable draft edit.

Projects using any continuous drawing, pinned reference or measurement series use `openegiz.studio/3`. Generated projects retain their executed engine and drawing. Reimport recomputes the log and checks every event and resource slot. Sampled drawings continue using `graph-1`. An incompatible change to numerical or event semantics requires versioned replay or explicit rejection.

## Consequences

An operator can compare recorded measurements, alternatives and the effect on routing without a deployed stack. A drawing sent to a dedicated Ditto model Twin carries the input profile and coefficients, including any fitted value. The measurement series, baseline drawing and generated logs stay within the local project.

Unit consistency and model adequacy remain engineering responsibilities. The integration is suitable for bounded, non-stiff initial-value problems. Discontinuities inside arbitrary expressions, unresolved oscillations and strong stiffness can invalidate an apparent result. The examples test numerical behavior under stated assumptions. No real-time feedback path to equipment is introduced.
