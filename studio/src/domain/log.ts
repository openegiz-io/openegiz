import { z } from 'zod';

// UTC epoch milliseconds. An absent end is an observation at a point in time.
// The processing duration of such an observation is unknown, including in reports.
export const MAX_EVENTS = 25_000;
export const MAX_ACTIVITIES = 60;
export const MAX_EDGES = 240;
export const MAX_FILE = 24 * 1024 * 1024;
export const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}]+$/u);
export const timestamp = z.number().int().min(-2208988800000).max(7258118400000);
export const eventSchema = z
  .object({
    caseId: labelSchema,
    activity: labelSchema,
    start: timestamp,
    end: timestamp.nullable(),
    resource: labelSchema.optional(),
  })
  .refine((e) => e.end === null || e.end >= e.start);
export type LogEvent = z.infer<typeof eventSchema>;
export const logSchema = z.array(eventSchema).min(1).max(MAX_EVENTS);
export type Issue =
  | 'size'
  | 'empty'
  | 'tooManyActivities'
  | 'tooManyEdges'
  | 'invalidRow'
  | 'format'
  | 'headers'
  | 'invalidProject'
  | 'invalidModel'
  | 'differentClock'
  | 'traceFormat'
  | 'overlap'
  | 'missingDuration'
  | 'limit'
  | 'noStates'
  | 'noCycles'
  | 'ambiguousState'
  | 'differentRun'
  | 'conflict'
  | 'sameLog';
export class StudioError extends Error {
  constructor(
    readonly code: Issue,
    readonly line?: number,
  ) {
    super(code);
  }
}

export function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const i = Math.floor(index);
  return sorted[i] + (sorted[Math.ceil(index)] - sorted[i]) * (index - i);
}

export function caseTraces(events: LogEvent[]) {
  const groups = new Map<string, LogEvent[]>();
  for (const event of events) {
    const group = groups.get(event.caseId);
    if (group) group.push(event);
    else groups.set(event.caseId, [event]);
  }
  // Stable tie breaking uses original file order inside a trace.
  return Array.from(groups, ([id, list]) => {
    list.sort((a, b) => a.start - b.start);
    const start = list[0].start;
    const end = list.reduce((max, e) => Math.max(max, e.end ?? e.start), start);
    const route = list.map((e) => e.activity);
    return { id, events: list, start, end, route, variant: JSON.stringify(route), duration: end - start };
  }).sort((a, b) => a.start - b.start);
}
export type Trace = ReturnType<typeof caseTraces>[number];
export const edgeKey = (from: string, to: string) => JSON.stringify([from, to]);

export function checkSize(events: LogEvent[]) {
  if (!events.length) throw new StudioError('empty');
  if (events.length > MAX_EVENTS) throw new StudioError('size');
  const activities = new Set(events.map((e) => e.activity));
  if (activities.size > MAX_ACTIVITIES) throw new StudioError('tooManyActivities');
  const edges = new Set<string>();
  for (const { route } of caseTraces(events)) {
    for (let i = 1; i < route.length; i++) {
      edges.add(edgeKey(route[i - 1], route[i]));
      if (edges.size > MAX_EDGES) throw new StudioError('tooManyEdges');
    }
  }
}
