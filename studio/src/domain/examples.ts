import { z } from 'zod';
import { labelSchema, StudioError, type LogEvent } from './log';
import { dispatch, type Model } from './simulation';

export const MINUTE = 60_000;
export const assets = [
  'mixer',
  'former',
  'proofer',
  'oven',
  'packer',
  'scale',
  'loader',
  'truck',
  'crusher',
  'fuel',
  'machine',
] as const;
export type Asset = (typeof assets)[number];
export const lineSchema = z
  .object({
    count: z.number().int().min(1).max(500),
    cadence: z.number().min(0.1).max(1440),
    seed: z.number().int().min(0).max(2147483647),
    spread: z.number().int().min(0).max(75),
    stages: z
      .array(
        z.object({
          name: labelSchema,
          asset: z.enum(assets),
          minutes: z.number().min(0.1).max(1440),
          capacity: z.number().int().min(1).max(64),
        }),
      )
      .min(1)
      .max(20),
  })
  .refine((line) => new Set(line.stages.map((s) => s.name)).size === line.stages.length);
export type Line = z.infer<typeof lineSchema>;
export const bakery: Line = {
  count: 42,
  cadence: 10,
  seed: 158,
  spread: 12,
  stages: [
    { name: 'Mixing', asset: 'mixer', minutes: 8, capacity: 1 },
    { name: 'Shaping', asset: 'former', minutes: 4, capacity: 1 },
    { name: 'Weight check', asset: 'scale', minutes: 3, capacity: 1 },
    { name: 'Proofing', asset: 'proofer', minutes: 25, capacity: 3 },
    { name: 'Baking', asset: 'oven', minutes: 22, capacity: 2 },
    { name: 'Packing', asset: 'packer', minutes: 6, capacity: 1 },
  ],
};
export const mine: Line = {
  count: 60,
  cadence: 6,
  seed: 241,
  spread: 18,
  stages: [
    { name: 'Loading', asset: 'loader', minutes: 5, capacity: 1 },
    { name: 'Haul', asset: 'truck', minutes: 12, capacity: 3 },
    { name: 'Crushing', asset: 'crusher', minutes: 7, capacity: 1 },
    { name: 'Refuelling', asset: 'fuel', minutes: 10, capacity: 1 },
    { name: 'Return', asset: 'truck', minutes: 8, capacity: 2 },
  ],
};
export type Example = 'bakery' | 'mine';
export const exampleLines = { bakery, mine };

// Repeatable service samples. This is a synthetic workload, independent of
// measurements, clock time and the MQTT reference simulators.
export function generate(line: Line, example?: Example) {
  if (!lineSchema.safeParse(line).success) throw new StudioError('invalidModel');
  const origin = Date.UTC(2026, 4, 18, 6);
  const arrivals: LogEvent[] = [];
  let seed = line.seed;
  function sample() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (let n = 0; n < line.count; n++) {
    const caseId = (example === 'mine' ? 'HT-' : 'B-') + String(n + 1).padStart(3, '0');
    let at = origin + Math.round(n * line.cadence * MINUTE);
    let route = line.stages;
    if (example === 'bakery') {
      const [mix, shape, weigh, proof, bake, pack] = line.stages;
      const checks = n % 13 === 4 ? [weigh, shape] : n % 5 === 1 ? [weigh] : [];
      route = [mix, shape, ...checks, proof, bake, pack];
    }
    if (example === 'mine') route = route.filter((s) => s.asset !== 'fuel' || n % 7 === 0);
    for (const stage of route) {
      const duration = Math.round(stage.minutes * 60 * (1 + ((2 * sample() - 1) * line.spread) / 100)) * 1000;
      arrivals.push({ caseId, activity: stage.name, start: at, end: at + duration });
      at += duration;
    }
  }
  const model: Model = {
    arrivalPercent: 100,
    stations: line.stages.map((s) => ({ activity: s.name, capacity: s.capacity, servicePercent: 100 })),
  };
  return dispatch(arrivals, model, 0).log.events;
}

// A second synthetic shift is fixed independently of the user's experiment.
// It always has three oven slots, different service draws and the next date.
export function bakeryFollowUpLine(): Line {
  return {
    ...bakery,
    seed: 773,
    spread: 16,
    stages: bakery.stages.map((stage) => (stage.asset === 'oven' ? { ...stage, capacity: 3 } : stage)),
  };
}
export function bakeryFollowUp() {
  const line = bakeryFollowUpLine();
  const nextDay = 24 * 60 * MINUTE;
  const events = generate(line, 'bakery').map((e) => ({
    ...e,
    start: e.start + nextDay,
    end: e.end! + nextDay,
  }));
  return { name: 'bakery-03-synthetic.csv', example: 'bakery-03' as const, events };
}
