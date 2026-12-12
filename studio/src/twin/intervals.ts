import { z } from 'zod';
import { labelSchema, MAX_EVENTS, StudioError, type LogEvent } from '../domain/log';
import { timeScale, type Blueprint } from './model';
import type { Evaluation } from './engine';
import type { Segment } from './ode';

export const thresholdSchema = z
  .object({
    state: z.string().min(1).max(64),
    limit: z.number(),
    below: labelSchema,
    above: labelSchema,
  })
  .strict()
  .refine((rule) => rule.above !== rule.below);
export type Threshold = z.infer<typeof thresholdSchema>;

// Split the cubic RK interpolant at stationary points. A single solver
// step can contain both an upward and a downward crossing of the same limit.
function boundaries(step: Segment, index: number) {
  const h = step.b - step.a;
  const dy = step.end[index] - step.start[index];
  const d0 = step.k1[index] * h,
    d1 = step.k4[index] * h;
  const scale = Math.max(Math.abs(dy), Math.abs(d0), Math.abs(d1));
  if (!scale || !Number.isFinite(scale)) return [1];
  const a = 3 * (d0 / scale + d1 / scale - 2 * (dy / scale));
  const b = 2 * (3 * (dy / scale) - 2 * (d0 / scale) - d1 / scale);
  const c = d0 / scale;
  const discriminant = b * b - 4 * a * c;
  if (discriminant <= 0 && a !== 0) return [1];
  const q = -(b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant)) / 2;
  const roots = a === 0 ? [-c / b] : [q / a, c / q];
  return [...roots.filter((t) => t > 0 && t < 1).sort((x, y) => x - y), 1];
}
function value({ a, b, start, end, k1, k4 }: Segment, index: number, t: number) {
  if (t === 0) return start[index];
  if (t === 1) return end[index];
  const blend = t * t * (3 - 2 * t);
  const v =
    start[index] * (1 - blend) +
    end[index] * blend +
    (b - a) * t * (1 - t) * ((1 - t) * k1[index] - t * k4[index]);
  if (!Number.isFinite(v)) throw new StudioError('invalidModel');
  return v;
}
function crossing(step: Segment, index: number, limit: number, scale: number, left: number, right: number) {
  const first = value(step, index, left);
  const startsAbove = first >= limit;
  const h = step.b - step.a;
  if (first === limit) return step.a + h * left;
  if (value(step, index, right) === limit) return step.a + h * right;
  for (let iter = 0; iter < 52 && (right - left) * h * scale > 0.01; iter++) {
    const t = (left + right) / 2;
    const above = value(step, index, t) >= limit;
    if (above === startsAbove) left = t;
    else right = t;
  }
  return step.a + (h * (left + right)) / 2;
}

export function extrema(result: Evaluation, id: string) {
  const series = result.series.get(id)!;
  const index = result.trajectory?.stateIds.indexOf(id) ?? -1;
  let min = series[0],
    max = series[0],
    minTime = 0,
    maxTime = 0;
  function include(time: number, v: number) {
    if (v < min) {
      min = v;
      minTime = time;
    }
    if (v > max) {
      max = v;
      maxTime = time;
    }
  }
  if (index >= 0) {
    for (const step of result.trajectory!.segments)
      for (const t of boundaries(step, index))
        include(t === 1 ? step.b : step.a + (step.b - step.a) * t, value(step, index, t));
  } else series.forEach((v, i) => include(result.trajectory?.times[i] ?? i, v));
  return { min, max, minTime, maxTime };
}
// State values remain continuous across input switches. The solver mesh
// is independent of chart resolution, playback and case arrivals.
export function intervals(doc: Blueprint, result: Evaluation, rule: Threshold): LogEvent[] {
  const segments = result.trajectory?.segments;
  const index = result.trajectory?.stateIds.indexOf(rule.state) ?? -1;
  if (
    !doc.clock ||
    !segments?.length ||
    index < 0 ||
    !doc.blocks.some((b) => b.id === rule.state && b.kind === 'state') ||
    !thresholdSchema.safeParse(rule).success
  )
    throw new StudioError('invalidModel');
  const scale = timeScale[doc.clock.unit];
  const events: LogEvent[] = [];
  let start = doc.start;
  let high = segments[0].start[index] >= rule.limit;
  function finish(time: number) {
    const end = doc.start + Math.round(time * scale);
    if (end <= start) return;
    const activity = high ? rule.above : rule.below;
    const last = events.at(-1);
    if (last?.activity === activity) last.end = end;
    else events.push({ caseId: 'T-001', activity, start, end });
    if (events.length > MAX_EVENTS) throw new StudioError('size');
    start = end;
  }
  for (const segment of segments) {
    let from = 0;
    for (const to of boundaries(segment, index)) {
      const next = value(segment, index, to) >= rule.limit;
      if (next !== high) finish(crossing(segment, index, rule.limit, scale, from, to));
      high = next;
      from = to;
    }
  }
  finish(doc.clock.duration);
  if (!events.length) throw new StudioError('invalidModel');
  return events;
}
