import { execute, type Finding } from './engine';
import { editBlock, type Blueprint } from './model';
import { StudioError } from '../domain/log';

export type Factor = {
  key: 'capacity' | 'minutes' | 'value' | 'cadence';
  block: string;
  nominal: number;
  min: number;
  max: number;
};
export type Measure = 'cycle' | 'wait' | 'span' | `${'formula' | 'min' | 'max'}:${string}`;
export type Sample = { input: number; result: number | null; issue?: Finding };
export function factors(doc: Blueprint): Factor[] {
  const result: Factor[] = [];
  for (const b of doc.blocks) {
    if (b.kind === 'station')
      result.push(
        { block: b.id, key: 'capacity', nominal: b.capacity, min: 1, max: 256 },
        { block: b.id, key: 'minutes', nominal: b.minutes, min: 0, max: 1440 },
      );
    if (b.kind === 'input' || b.kind === 'state')
      result.push({ block: b.id, key: 'value', nominal: b.value, min: -1e12, max: 1e12 });
  }
  if (doc.blocks.some((b) => b.kind === 'station'))
    result.push({ block: '', key: 'cadence', nominal: doc.cadence, min: 0.001, max: 1440 });
  return result;
}
export function limits(f: Factor) {
  const n = f.nominal;
  if (f.key === 'capacity') {
    const a = Math.max(1, Math.min(n - 2, 252));
    return { low: a, high: a + 4, steps: 5 };
  }
  const delta = Math.abs(n) * 0.2 || 1;
  return {
    low: Math.max(f.min, Number((n - delta).toPrecision(10))),
    high: Math.min(f.max, Number((n + delta).toPrecision(10))),
    steps: 5,
  };
}
export function vary(doc: Blueprint, f: Factor, input: number) {
  if (
    !Number.isFinite(input) ||
    input < f.min ||
    input > f.max ||
    (f.key === 'capacity' && !Number.isInteger(input))
  )
    throw new StudioError('invalidModel');
  return f.key === 'cadence' ? { ...doc, cadence: input } : editBlock(doc, f.block, { [f.key]: input });
}
export function inputs(f: Factor, low: number, high: number, steps: number) {
  if (!Number.isInteger(steps) || steps < 2 || steps > 11 || !(high > low) || low < f.min || high > f.max)
    throw new StudioError('invalidModel');
  if (f.key === 'capacity' && (!Number.isInteger(low) || !Number.isInteger(high)))
    throw new StudioError('invalidModel');
  const values = Array.from({ length: steps }, (_, i) => {
    const v = i === steps - 1 ? high : i === 0 ? low : low + ((high - low) * i) / (steps - 1);
    return f.key === 'capacity' ? Math.round(v) : Number(v.toPrecision(12));
  });
  // Always evaluate the actual starting point, even if outside the requested interval.
  return [...new Set([...values, f.nominal])].sort((a, b) => a - b);
}
export function sample(doc: Blueprint, f: Factor, input: number, measure: Measure): Sample {
  const trial = execute(vary(doc, f, input));
  if (trial.issues.length) return { input, result: null, issue: trial.issues[0] };
  if (measure === 'cycle' || measure === 'wait' || measure === 'span')
    return { input, result: trial.run?.[measure] ?? null };
  const [mode, id] = measure.split(':');
  const series = trial.series.get(id);
  const result = !series
    ? null
    : mode === 'max'
      ? Math.max(...series)
      : mode === 'min'
        ? Math.min(...series)
        : series.at(-1);
  return { input, result: result ?? null };
}
