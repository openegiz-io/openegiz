import { z } from 'zod';
import { labelSchema, StudioError, type LogEvent } from '../domain/log';
import { timeScale, type Blueprint } from './model';
import type { Evaluation } from './engine';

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

// Estimate crossings between reported state samples. State values are
// continuous across input switches. Algebraic signals can jump, so they
// cannot be used to infer crossing times here.
export function intervals(doc: Blueprint, result: Evaluation, rule: Threshold): LogEvent[] {
  const times = result.trajectory?.times;
  const values = result.series.get(rule.state);
  if (
    !doc.clock ||
    !times ||
    !values ||
    values.length !== times.length ||
    !doc.blocks.some((b) => b.id === rule.state && b.kind === 'state') ||
    !thresholdSchema.safeParse(rule).success
  )
    throw new StudioError('invalidModel');
  const scale = timeScale[doc.clock.unit];
  const events: LogEvent[] = [];
  let start = doc.start;
  let high = values[0] >= rule.limit;
  function finish(time: number) {
    const end = doc.start + Math.round(time * scale);
    if (end <= start) return;
    const activity = high ? rule.above : rule.below;
    const last = events.at(-1);
    if (last?.activity === activity) last.end = end;
    else events.push({ caseId: 'T-001', activity, start, end });
    start = end;
  }
  for (let i = 1; i < times.length; i++) {
    const next = values[i] >= rule.limit;
    if (high === next) continue;
    const portion = (rule.limit - values[i - 1]) / (values[i] - values[i - 1]);
    finish(times[i - 1] + portion * (times[i] - times[i - 1]));
    high = next;
  }
  finish(times.at(-1)!);
  if (!events.length) throw new StudioError('invalidModel');
  return events;
}
