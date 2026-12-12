import Papa from 'papaparse';
import { z } from 'zod';
import { readTable, time as utc } from '../domain/csv';
import { StudioError } from '../domain/log';
import { timeScale, type Blueprint, type Clock } from './model';
import { predictState, type Evaluation } from './engine';

export const observationsSchema = z
  .object({
    symbol: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),
    unit: z.string().max(24),
    clock: z.enum(['s', 'min', 'h']),
    origin: z.number().int().optional(),
    points: z
      .array(z.object({ time: z.number().min(0).max(1e7), value: z.number().min(-1e12).max(1e12) }).strict())
      .min(1)
      .max(2000)
      .refine((points) => points.every((p, i) => !i || p.time > points[i - 1].time)),
  })
  .strict();
export type Observations = z.infer<typeof observationsSchema>;
export type Point = Observations['points'][number];

function numeric(cell: string) {
  const value = cell.trim().replace(',', '.');
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ? Number(value) : NaN;
}

// One point per row. The time column may contain elapsed time or ISO dates,
// never a mix. Unit-bearing headers must match the model clock.
export function readTrace(text: string, clock: Clock, start: number) {
  if (text.length > 1024 * 1024) throw new StudioError('traceFormat');
  let table;
  try {
    table = readTable(text);
  } catch {
    throw new StudioError('traceFormat');
  }
  const { headers, rows } = table;
  const name = headers[0].trim().toLowerCase();
  if (
    headers.length !== 2 ||
    !['time', 't', 'timestamp', 'time_utc', 't_' + clock.unit, 'время', 'уақыт'].includes(name) ||
    rows.length > 2000
  )
    throw new StudioError('traceFormat');
  const utcTimes = !Number.isFinite(numeric(rows[0][0]));
  if ((name === 'time_utc' && !utcTimes) || (name.startsWith('t_') && utcTimes))
    throw new StudioError('traceFormat');
  let previous = -1;
  const points = rows.map((row, i) => {
    if (row.length !== 2) throw new StudioError('traceFormat', i + 2);
    const time = utcTimes ? (utc(row[0]) - start) / timeScale[clock.unit] : numeric(row[0]);
    const value = numeric(row[1]);
    if (!Number.isFinite(time) || time < 0 || time > 1e7 || time <= previous || !(Math.abs(value) <= 1e12))
      throw new StudioError('traceFormat', i + 2);
    previous = time;
    return { time, value };
  });
  return { points, origin: utcTimes ? start : undefined };
}

export function nearestIndex(times: number[], time: number) {
  let lo = 0,
    hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo && time - times[lo - 1] < times[lo] - time ? lo - 1 : lo;
}

export function interpolate(times: number[], values: number[], time: number, hold = false) {
  if (!times.length || time < times[0] || time > times.at(-1)!) return null;
  let i = nearestIndex(times, time);
  if (times[i] === time) return values[i];
  if (times[i] > time) i--;
  if (hold) return values[i];
  const f = (time - times[i]) / (times[i + 1] - times[i]);
  return values[i] * (1 - f) + values[i + 1] * f;
}

export function residuals(doc: Blueprint, id: string, observed: Point[]) {
  if (!doc.clock) return null;
  const used = observed.filter((p) => p.time >= 0 && p.time <= doc.clock!.duration);
  const values = predictState(
    doc,
    id,
    used.map((p) => p.time),
  );
  if (!values) return null;
  const rows = used.map(({ time, value }, i) => {
    const predicted = values[i];
    return { time, observed: value, predicted, error: predicted - value };
  });
  if (!rows.length) return null;
  const errors = rows.map((r) => r.error);
  return {
    rows,
    rmse: Math.hypot(...errors) / Math.sqrt(rows.length),
    mae: errors.reduce((s, d) => s + Math.abs(d) / rows.length, 0),
    bias: errors.reduce((s, d) => s + d / rows.length, 0),
  };
}

export function trajectoryCsv(doc: Blueprint, result: Evaluation) {
  const clock = doc.clock,
    trajectory = result.trajectory;
  if (!clock || !trajectory) throw new StudioError('invalidModel');
  const blocks = doc.blocks.filter((b) => result.series.has(b.id));
  return Papa.unparse(
    {
      fields: [
        'time_utc',
        't_' + clock.unit,
        ...blocks.map((b) => b.symbol + (b.unit ? ' [' + b.unit + ']' : '')),
      ],
      data: trajectory.times.map((t, i) => [
        new Date(doc.start + Math.round(t * timeScale[clock.unit])).toISOString(),
        t,
        ...blocks.map((b) => result.series.get(b.id)![i]),
      ]),
    },
    { escapeFormulae: true },
  );
}

export function errorsCsv(data: NonNullable<ReturnType<typeof residuals>>, clock: Clock) {
  return Papa.unparse(
    {
      fields: ['t_' + clock.unit, 'observed', 'predicted', 'predicted_minus_observed'],
      data: data.rows.map((r) => [r.time, r.observed, r.predicted, r.error]),
    },
    { escapeFormulae: true },
  );
}
