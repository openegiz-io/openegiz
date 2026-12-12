import { z } from 'zod';
import {
  checkSize,
  labelSchema,
  MAX_ACTIVITIES,
  percentile,
  StudioError,
  timestamp,
  type LogEvent,
} from './log';
import { time, type Table } from './csv';

export const derivationSchema = z.object({
  startState: labelSchema,
  ignored: z.array(labelSchema).max(MAX_ACTIVITIES),
  maxGapSeconds: z.number().int().nonnegative().max(31_536_000),
  rows: z.number().int().positive(),
  samples: z.number().int().positive(),
  twins: z.number().int().positive(),
  breaks: z.number().int().nonnegative(),
});
export type Derivation = z.infer<typeof derivationSchema>;
type Reading = { at: number; state: string; row: number };
type History = Map<string, Reading[]>;
export type StateHistory = {
  readings: History;
  states: string[];
  suggestedStart: string;
  suggestedGap: number;
  rows: number;
  samples: number;
};

// Recognise the OpenEgiz normalized TimescaleDB Telemetry columns (ADR-0009).
// A generic CSV remains available via manual mapping.
export function stateHistory(table: Table): StateHistory | null {
  const columns = table.headers.map((text) => text.trim().toLowerCase());
  const [when, who, feature, value] = ['time', 'thing_id', 'feature', 'value_str'].map((k) =>
    columns.indexOf(k),
  );
  if ([when, who, feature, value].some((n) => n < 0)) return null;
  const readings: History = new Map();
  const states = new Set<string>();
  let samples = 0;
  for (const [i, row] of table.rows.entries()) {
    if (row.length !== columns.length) throw new StudioError('invalidRow', i + 2);
    if (row[feature].trim() !== 'state') continue;
    const at = time(row[when]),
      twin = row[who].trim(),
      state = row[value].trim();
    if (
      !timestamp.safeParse(at).success ||
      !labelSchema.safeParse(state).success ||
      !labelSchema.safeParse(twin).success
    )
      throw new StudioError('invalidRow', i + 2);
    if (!readings.has(twin)) readings.set(twin, []);
    readings.get(twin)!.push({ at, state, row: i + 2 });
    states.add(state);
    samples++;
  }
  if (!samples) throw new StudioError('noStates');
  if (states.size > MAX_ACTIVITIES) throw new StudioError('tooManyActivities');
  const intervals: number[] = [];
  const transitions = new Map<string, number>();
  for (const seq of readings.values()) {
    seq.sort((a, b) => a.at - b.at);
    for (let i = 1; i < seq.length; i++) {
      const gap = seq[i].at - seq[i - 1].at;
      if (gap) intervals.push(gap);
      if (seq[i].state !== seq[i - 1].state) {
        if (!gap) throw new StudioError('ambiguousState', seq[i].row);
        transitions.set(seq[i].state, (transitions.get(seq[i].state) ?? 0) + 1);
      }
    }
  }
  const suggestedStart = states.has('loading')
    ? 'loading'
    : ([...transitions].sort((a, b) => b[1] - a[1])[0]?.[0] ?? [...states][0]);
  return {
    readings,
    states: [...states].sort(),
    rows: table.rows.length,
    samples,
    suggestedStart,
    suggestedGap: Math.min(
      31_536_000,
      Math.max(1, Math.ceil(((percentile(intervals, 0.5) ?? 1000) * 10) / 1000)),
    ),
  };
}

export function deriveCycles(
  history: StateHistory,
  startState: string,
  ignored: string[],
  maxGapSeconds: number,
) {
  const { readings, rows, samples } = history;
  const skip = new Set(ignored);
  if (
    !history.states.includes(startState) ||
    skip.has(startState) ||
    !Number.isInteger(maxGapSeconds) ||
    maxGapSeconds < 0 ||
    maxGapSeconds > 31_536_000
  )
    throw new StudioError('invalidModel');
  const events: LogEvent[] = [];
  let breaks = 0,
    cycles = 0,
    twins = 0;
  for (const [twin, seq] of [...readings].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    let cycle: Reading[] = [];
    let included = false;
    // See both entries into the anchor state. The first observed state might
    // already be underway, and a final open interval has no known duration.
    for (let i = 1; i < seq.length; i++) {
      const current = seq[i],
        previous = seq[i - 1];
      if (maxGapSeconds > 0 && current.at - previous.at > maxGapSeconds * 1000) {
        cycle = [];
        breaks++;
        continue;
      }
      if (current.state === previous.state) continue;
      if (current.state === startState) {
        if (cycle.length) {
          const caseId = 'C-' + String(++cycles).padStart(5, '0');
          included = true;
          for (let j = 0; j < cycle.length; j++) {
            const reading = cycle[j];
            if (!skip.has(reading.state))
              events.push({
                caseId,
                activity: reading.state,
                resource: twin,
                start: reading.at,
                end: cycle[j + 1]?.at ?? current.at,
              });
          }
        }
        cycle = [current];
      } else if (cycle.length) cycle.push(current);
    }
    if (included) twins++;
  }
  if (!events.length) throw new StudioError('noCycles');
  events.sort((a, b) => a.start - b.start);
  checkSize(events);
  const derivation: Derivation = { startState, ignored, maxGapSeconds, rows, samples, twins, breaks };
  return { events, derivation, cycles };
}
