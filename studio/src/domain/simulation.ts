import { z } from 'zod';
import { caseTraces, labelSchema, StudioError, type LogEvent } from './log';
import { discover, type Discovery } from './mining';

export const ENGINE = 'fifo-1';
export const stationSchema = z.object({
  activity: labelSchema,
  capacity: z.number().int().min(1).max(256),
  servicePercent: z.number().int().min(10).max(400),
});
export type Station = z.infer<typeof stationSchema>;
export const modelSchema = z.object({
  stations: z.array(stationSchema).min(1).max(60),
  arrivalPercent: z.number().int().min(20).max(400),
});
export type Model = z.infer<typeof modelSchema>;

export function inferModel(log: Discovery): Model {
  return {
    stations: [...log.nodes.values()].map((n) => ({
      activity: n.name,
      capacity: Math.max(1, n.peak),
      servicePercent: 100,
    })),
    arrivalPercent: 100,
  };
}

export function canSimulate(log: Discovery) {
  if (log.overlaps) return 'overlap';
  if (log.points) return 'missingDuration';
  if ([...log.nodes.values()].some((n) => n.peak > 256)) return 'limit';
  return null;
}

interface Arrival {
  at: number;
  order: number;
  step: number;
  route: LogEvent[];
}

// Only a case's next arrival is pending. A binary heap keeps FIFO ordering
// independent of input size, wall time, browser rendering and replay speed.
function earlier(a: Arrival, b: Arrival) {
  return a.at < b.at || (a.at === b.at && a.order < b.order);
}
class Calendar {
  private pending: Arrival[] = [];
  add(item: Arrival) {
    let i = this.pending.length;
    this.pending.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!earlier(item, this.pending[parent])) break;
      this.pending[i] = this.pending[parent];
      i = parent;
    }
    this.pending[i] = item;
  }
  pop(): Arrival | undefined {
    const first = this.pending[0];
    const tail = this.pending.pop();
    if (this.pending.length && tail) {
      let i = 0;
      while (i * 2 + 1 < this.pending.length) {
        let child = i * 2 + 1;
        if (child + 1 < this.pending.length && earlier(this.pending[child + 1], this.pending[child])) child++;
        if (!earlier(this.pending[child], tail)) break;
        this.pending[i] = this.pending[child];
        i = child;
      }
      this.pending[i] = tail;
    }
    return first;
  }
}

export function matchesModel(log: Discovery, model: Model) {
  const keys = new Set(model.stations.map((s) => s.activity));
  return (
    keys.size === model.stations.length &&
    keys.size === log.nodes.size &&
    [...keys].every((name) => log.nodes.has(name))
  );
}

export interface Run {
  log: Discovery;
  // From the first release until the last completion, including the entry queue.
  span: number;
  cycle: number;
  wait: number;
  waits: Map<string, number[]>;
  completedWithin: number;
  horizon: number;
  releases: Map<string, number>;
}

// A trace replay holds routes and service samples fixed. Queues are recomputed,
// not copied from the observed inter-operation gaps.
export function simulate(source: Discovery, model: Model, horizon = source.span): Run {
  const issue = canSimulate(source);
  if (issue) throw new StudioError(issue);
  if (!modelSchema.safeParse(model).success || !matchesModel(source, model))
    throw new StudioError('invalidModel');
  return dispatch(source.events, model, horizon);
}

export function dispatch(events: LogEvent[], model: Model, horizon: number): Run {
  const cases = caseTraces(events);
  const origin = cases[0].start;
  const calendar = new Calendar();
  const releases = new Map<string, number>();
  const waits = new Map<string, number[]>();
  const pools = new Map(
    model.stations.map((station) => [
      station.activity,
      { ...station, available: Array<number>(station.capacity).fill(origin) },
    ]),
  );
  cases.forEach((trace, order) => {
    const at = origin + Math.round(((trace.start - origin) * model.arrivalPercent) / 100);
    releases.set(trace.id, at);
    calendar.add({ at, order, step: 0, route: trace.events });
  });
  let totalWait = 0,
    totalCycle = 0,
    completedWithin = 0;
  const output: LogEvent[] = [];
  for (let job = calendar.pop(); job; job = calendar.pop()) {
    const { at, order, step, route } = job;
    const { activity, caseId, end, start } = route[step];
    const pool = pools.get(activity);
    if (!pool || end === null) throw new StudioError('invalidModel');
    let index = 0;
    for (let i = 1; i < pool.available.length; i++) if (pool.available[i] < pool.available[index]) index = i;
    const begin = Math.max(pool.available[index], at);
    const finish = begin + Math.round(((end - start) * pool.servicePercent) / 100);
    if (finish > 7258118400000) throw new StudioError('limit');
    pool.available[index] = finish;
    const wait = begin - at;
    totalWait += wait;
    if (!waits.has(activity)) waits.set(activity, []);
    waits.get(activity)!.push(wait);
    output.push({
      caseId,
      activity,
      start: begin,
      end: finish,
      resource: activity.slice(0, 110) + ' · ' + (index + 1),
    });
    if (step + 1 < route.length) calendar.add({ at: finish, order, step: step + 1, route });
    else {
      totalCycle += finish - releases.get(caseId)!;
      if (finish <= origin + horizon) completedWithin++;
    }
  }
  output.sort((a, b) => a.start - b.start);
  const log = discover(output);
  return {
    log,
    span: log.end - origin,
    cycle: totalCycle / cases.length,
    wait: totalWait / cases.length,
    waits,
    completedWithin,
    horizon,
    releases,
  };
}

// The observed log has no pre-arrival queue. Use first start to last completion
// for both datasets when validating a prediction against another log.
export function observedMetrics(log: Discovery) {
  return {
    cycle: log.cycle,
    p90: log.p90,
    span: log.span,
    cases: log.cases.length,
    wait: log.totalWait / log.cases.length,
  };
}

export function validateAgainst(
  prediction: Discovery,
  actual: Discovery,
  measure: 'service' | 'wait' = 'service',
) {
  const predicted = observedMetrics(prediction),
    observed = observedMetrics(actual);
  const allNames = new Set([...prediction.nodes.keys(), ...actual.nodes.keys()]);
  const differences = [...allNames].map((activity) => ({
    activity,
    predicted: prediction.nodes.get(activity)?.[measure] ?? null,
    observed: actual.nodes.get(activity)?.[measure] ?? null,
  }));
  const known = new Set(prediction.variants.map((v) => v.id));
  const matched = actual.cases.filter((t) => known.has(t.variant)).length;
  return { predicted, observed, differences, matched };
}
