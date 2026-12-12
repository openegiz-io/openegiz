import Papa from 'papaparse';
import { StudioError } from '../domain/log';
import { execute } from './engine';
import { editBlock, reachable, type Blueprint } from './model';
import { residuals, type Observations } from './traces';

export function candidates(doc: Blueprint, state: string) {
  const reverse = doc.links.filter((l) => l.kind === 'signal').map((l) => ({ ...l, from: l.to, to: l.from }));
  const upstream = reachable([state], reverse);
  return doc.blocks.filter((b) => b.kind === 'input' && !b.profile && upstream.has(b.id));
}

export type FitRequest = {
  doc: Blueprint;
  state: string;
  observations: Observations;
  parameter: string;
  low: number;
  high: number;
  reserve: number;
};
type Progress = (round: number) => Promise<boolean>;
export const ROUNDS = 6;

// Deterministic local refinement after a coarse grid search. Only the early
// measurements select a parameter. The final segment is scored afterwards.
export async function calibrate(request: FitRequest, progress?: Progress) {
  const { doc, state, observations, parameter, low, high, reserve } = request;
  const input = candidates(doc, state).find((b) => b.id === parameter);
  const target = doc.blocks.find((b) => b.id === state && b.kind === 'state');
  if (
    !input ||
    !target ||
    !doc.clock ||
    observations.symbol !== target.symbol ||
    observations.unit !== target.unit ||
    observations.clock !== doc.clock.unit ||
    (observations.origin !== undefined && observations.origin !== doc.start) ||
    !(low < high && low >= -1e12 && high <= 1e12)
  )
    throw new StudioError('invalidModel');
  const points = observations.points.filter((p) => p.time <= doc.clock!.duration);
  if (!Number.isInteger(reserve) || reserve < 1 || points.length - reserve < 3)
    throw new StudioError('invalidModel');
  const training = points.slice(0, -reserve),
    held = points.slice(-reserve);
  const current = residuals(doc, state, training);
  if (!current) throw new StudioError('invalidModel');

  let best = NaN,
    score = Infinity,
    from = low,
    to = high,
    failed = 0;
  const tried = new Set<number>();
  for (let round = 0; round < ROUNDS; round++) {
    if (progress && !(await progress(round))) return null;
    const width = (to - from) / 8;
    const values = Array.from({ length: 9 }, (_, i) => (i === 8 ? to : from + width * i));
    if (!round && input.value >= low && input.value <= high) values.unshift(input.value);
    for (const value of values) {
      if (tried.has(value)) continue;
      tried.add(value);
      const trial = editBlock(doc, input.id, { value });
      const stat = residuals(trial, state, training);
      if (!stat || !Number.isFinite(stat.rmse)) {
        failed++;
        continue;
      }
      if (stat.rmse < score) {
        best = value;
        score = stat.rmse;
      }
    }
    if (!Number.isFinite(best)) throw new StudioError('invalidModel');
    from = Math.max(low, best - width);
    to = Math.min(high, best + width);
    if (!(from < to)) break;
  }
  const proposed = editBlock(doc, input.id, { value: best });
  if (execute(proposed).issues.length) throw new StudioError('invalidModel');
  function scoreModel(model: Blueprint) {
    const fit = residuals(model, state, training);
    const check = residuals(model, state, held);
    if (!fit || !check) throw new StudioError('invalidModel');
    return { fit, check };
  }
  return {
    parameter: input.symbol,
    unit: input.unit,
    initial: input.value,
    best,
    low,
    high,
    count: tried.size,
    failed,
    atBoundary: best === low || best === high,
    before: scoreModel(doc),
    after: scoreModel(proposed),
    proposed,
  };
}
export type Calibration = NonNullable<Awaited<ReturnType<typeof calibrate>>>;

export function calibrationCsv(out: Calibration, observations: Observations) {
  const sets = ['fit', 'check'] as const;
  return Papa.unparse(
    {
      fields: [
        'subset',
        't_' + observations.clock,
        'state',
        'unit',
        'observed',
        'before',
        'after',
        'parameter',
        'parameter_unit',
        'initial',
        'fitted',
        'min',
        'max',
      ],
      data: sets.flatMap((set) =>
        out.before[set].rows.map((r, i) => [
          set,
          r.time,
          observations.symbol,
          observations.unit,
          r.observed,
          r.predicted,
          out.after[set].rows[i].predicted,
          out.parameter,
          out.unit,
          out.initial,
          out.best,
          out.low,
          out.high,
        ]),
      ),
    },
    { escapeFormulae: true },
  );
}
