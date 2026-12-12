import { MINUTE, type Line } from './examples';
import { percentile } from './log';
import type { Discovery } from './mining';

const toMinutes = (ms: number | null) => (ms === null ? 0 : Math.round((ms * 10) / MINUTE) / 10);

// A sequential line is a starting hypothesis. For a repeated activity each
// visit becomes an independent stage. Full trace replay retains shared pools.
export function draftLine(log: Discovery, route: string[], known?: Line): Line {
  const byName = new Map(known?.stages.map((s) => [s.name, s]));
  const arrivals = log.cases.slice(1).map((t, i) => t.start - log.cases[i].start);
  const names = new Set<string>();
  const stages = route.map((activity) => {
    const node = log.nodes.get(activity);
    const template = byName.get(activity);
    let name = activity;
    let n = 1;
    while (names.has(name)) name = activity.slice(0, 110) + ' (' + ++n + ')';
    names.add(name);
    return {
      name,
      minutes: template?.minutes ?? toMinutes(node?.service ?? null),
      capacity: template?.capacity ?? Math.max(1, node?.peak ?? 0),
      asset: template?.asset ?? ('machine' as const),
    };
  });
  return {
    stages,
    count: known?.count ?? Math.min(log.cases.length, 500),
    cadence: known?.cadence ?? (arrivals.length ? toMinutes(percentile(arrivals, 0.5)) : 1),
    seed: known?.seed ?? 1,
    spread: known?.spread ?? 0,
  };
}

export function lineLoad(line: Line) {
  if (!line.stages.length || !(line.cadence > 0) || line.stages.some((s) => s.capacity < 1 || s.minutes <= 0))
    return null;
  // At steady nominal arrivals, one visit to each independent stage per case.
  const loads = line.stages.map((s) => s.minutes / (s.capacity * line.cadence));
  const limit = Math.max(...loads);
  const service = line.stages.reduce((sum, s) => sum + s.minutes, 0);
  return { loads, limit, service, stage: line.stages[loads.indexOf(limit)] };
}
