import type { Clock, Profile } from './model';

type Vector = number[];
type Rate = (time: number, state: Vector, left: boolean) => Vector;
export type Statistics = {
  accepted: number;
  rejected: number;
  evaluations: number;
  smallest: number;
  largest: number;
};
export class SolverError extends Error {
  constructor(
    readonly code: 'solverLimit' | 'solverStep' | 'nonFinite',
    readonly time: number,
    readonly index?: number,
  ) {
    super(code);
  }
}

// The value at zero comes from the input itself. Interpolate to the next
// knot, or take the most recent setting. At a switch the incoming RK stage
// sees the left limit and the next interval starts with the new setting.
export function inputAt(initial: number, profile: Profile | undefined, time: number, left = false) {
  if (!profile) return initial;
  const { points, mode } = profile;
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].time < time || (!left && points[mid].time === time)) lo = mid + 1;
    else hi = mid;
  }
  const before = points[lo - 1],
    after = points[lo];
  const v = before?.value ?? initial;
  if (mode === 'hold' || !after) return v;
  if (time === after.time) return after.value;
  const start = before?.time ?? 0;
  return v + (after.value - v) * ((time - start) / (after.time - start));
}

// Stages of an accepted RK4 step. The interval endpoints and end stages
// define a cubic interpolant for locating changes between solver times.
export type Segment = { a: number; b: number; start: Vector; end: Vector; k1: Vector; k4: Vector };
type Problem = {
  clock: Clock;
  initial: Vector;
  rate: Rate;
  // Ordered, unique times including the two ends of the interval.
  samples: number[];
  breaks: number[];
  observe: (time: number, state: Vector) => void;
  accepted?: (step: Segment) => void;
  cost?: number;
};

// Classical fourth-order Runge-Kutta. Adaptive runs compare a full step with
// two half steps. Their leading local errors scale as h^5 and h^5/16, so
// their difference divided by 15 estimates the error of the finer result.
export function integrate({
  clock,
  initial,
  rate,
  samples,
  breaks,
  observe,
  accepted,
  cost = 1,
}: Problem): Statistics {
  const stats: Statistics = { accepted: 0, rejected: 0, evaluations: 0, smallest: Infinity, largest: 0 };
  const adaptive = clock.method === 'adaptive';
  const limit = Math.min(400_000, Math.floor(3_000_000 / Math.max(1, cost)));
  function evaluate(time: number, state: Vector, left = false) {
    if (++stats.evaluations > limit) throw new SolverError('solverLimit', time);
    return rate(time, state, left);
  }
  function rk(a: number, b: number, state: Vector, left: boolean) {
    const h = b - a,
      half = h / 2,
      mid = a + half;
    function offset(k: Vector, factor: number) {
      return state.map((v, i) => {
        const trial = v + factor * k[i];
        if (!Number.isFinite(trial)) throw new SolverError('nonFinite', a + factor, i);
        return trial;
      });
    }
    const k1 = evaluate(a, state);
    const k2 = evaluate(mid, offset(k1, half));
    const k3 = evaluate(mid, offset(k2, half));
    const k4 = evaluate(b, offset(k3, h), left);
    const end = state.map((value, i) => {
      const next = value + h * (k1[i] / 6 + k4[i] / 6 + k2[i] / 3 + k3[i] / 3);
      if (![next, h * k1[i], h * k4[i]].every(Number.isFinite)) throw new SolverError('nonFinite', b, i);
      return next;
    });
    return { a, b, start: state, end, k1, k4 };
  }
  function refined(a: number, b: number, state: Vector, left: boolean) {
    const mid = a + (b - a) / 2;
    const first = rk(a, mid, state, false);
    return { first, last: rk(mid, b, first.end, left) };
  }

  if (!initial.length) {
    for (const t of samples) observe(t, []);
    return { ...stats, smallest: 0 };
  }
  let time = 0,
    step = clock.maxStep,
    state = initial,
    next = 1;
  observe(time, state);
  const stops = [...breaks.filter((t) => t > 0 && t < clock.duration), clock.duration];
  for (const stop of stops) {
    while (time < stop) {
      if (stats.accepted + stats.rejected >= 25_000) throw new SolverError('solverLimit', time);
      // Snap a roundoff-sized tail to the exact knot, even for e.g. 10 × 0.1.
      const end = stop - (time + step) <= 8 * Number.EPSILON * stop ? stop : time + step;
      const h = end - time;
      if (!(h > 0) || time + h / 2 === time || time + h / 2 === end)
        throw new SolverError('solverStep', time);
      const whole = rk(time, end, state, end === stop);
      const fine = adaptive ? refined(time, end, state, end === stop) : null;
      const candidate = fine?.last.end ?? whole.end;
      if (fine) {
        let error = 0;
        for (let i = 0; i < candidate.length; i++) {
          const scale =
            clock.absolute + clock.relative * Math.max(Math.abs(state[i]), Math.abs(candidate[i]));
          error = Math.max(error, Math.abs(candidate[i] - whole.end[i]) / (15 * scale));
        }
        const growth = error === 0 ? 4 : Math.max(0.1, Math.min(4, 0.9 * error ** -0.2));
        step = Math.min(clock.maxStep, h * growth);
        if (error > 1) {
          stats.rejected++;
          continue;
        }
      }
      stats.accepted++;
      stats.smallest = Math.min(stats.smallest, h);
      stats.largest = Math.max(stats.largest, h);
      if (fine) {
        accepted?.(fine.first);
        accepted?.(fine.last);
      } else accepted?.(whole);
      // Output and case releases probe an accepted interval from its left
      // endpoint. They never become solver steps or feed back into the state.
      while (next < samples.length && samples[next] <= end) {
        const t = samples[next++];
        observe(
          t,
          t === end
            ? candidate
            : adaptive
              ? refined(time, t, state, false).last.end
              : rk(time, t, state, false).end,
        );
      }
      state = candidate;
      time = end;
    }
  }
  return stats;
}
