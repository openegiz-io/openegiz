import { caseTraces, checkSize, edgeKey, mean, percentile, type LogEvent, type Trace } from './log';

type Visit = { event: LogEvent; gap: number | null };
export interface Activity {
  name: string;
  visits: Visit[];
  cases: Set<string>;
  resources: Set<string>;
  durations: number[];
  gaps: number[];
  wait: number | null;
  service: number | null;
  totalWait: number;
  peak: number;
}
export interface Transition {
  from: string;
  to: string;
  count: number;
  delays: number[];
  gaps: number[];
  caseIds: Set<string>;
}
export interface Variant {
  id: string;
  route: string[];
  cases: Trace[];
  cycle: number;
}

// Finishing one operation and starting the next at the same time needs only one slot.
function concurrency(visits: Visit[]) {
  const changes = visits.flatMap(({ event: e }) =>
    e.end !== null && e.end > e.start
      ? [
          { at: e.start, by: 1 },
          { at: e.end, by: -1 },
        ]
      : [],
  );
  changes.sort((a, b) => a.at - b.at || a.by - b.by);
  let current = 0,
    max = 0;
  for (const change of changes) {
    current += change.by;
    max = Math.max(max, current);
  }
  return max;
}

export function discover(events: LogEvent[]) {
  checkSize(events);
  const cases = caseTraces(events);
  const nodes = new Map<string, Activity>();
  const edges = new Map<string, Transition>();
  const groups = new Map<string, Variant>();
  const gapByEvent = new Map<LogEvent, number>();
  let overlaps = 0,
    points = 0;
  const start = cases[0].start;
  let end = start;
  for (const trace of cases) {
    const { variant, route } = trace;
    end = Math.max(end, trace.end);
    const group = groups.get(variant) ?? { id: variant, route, cases: [] as Trace[], cycle: 0 };
    group.cases.push(trace);
    groups.set(variant, group);
    let latestEnd = trace.start;
    for (let i = 0; i < trace.events.length; i++) {
      const item = trace.events[i];
      const { activity: name, resource } = item;
      const node: Activity = nodes.get(name) ?? {
        name,
        visits: [],
        cases: new Set(),
        resources: new Set(),
        durations: [],
        gaps: [],
        wait: null,
        service: null,
        totalWait: 0,
        peak: 0,
      };
      node.cases.add(trace.id);
      if (resource) node.resources.add(resource);
      if (item.end !== null) node.durations.push(item.end - item.start);
      else points++;
      if (item.start < latestEnd) overlaps++;
      latestEnd = Math.max(latestEnd, item.end ?? item.start);
      let gap: number | null = null;
      if (i > 0) {
        const prev = trace.events[i - 1];
        const key = edgeKey(prev.activity, name);
        const edge: Transition = edges.get(key) ?? {
          from: prev.activity,
          to: name,
          count: 0,
          gaps: [],
          delays: [],
          caseIds: new Set(),
        };
        edge.count++;
        edge.caseIds.add(trace.id);
        edge.delays.push(item.start - prev.start);
        // A direct hand-off gap is observable. Its cause is unknown in an imported log.
        if (prev.end !== null && item.start >= prev.end) {
          gap = item.start - prev.end;
          gapByEvent.set(item, gap);
          edge.gaps.push(gap);
          node.gaps.push(gap);
          node.totalWait += gap;
        }
        edges.set(key, edge);
      }
      node.visits.push({ event: item, gap });
      nodes.set(name, node);
    }
  }
  for (const node of nodes.values()) {
    node.wait = mean(node.gaps);
    node.service = mean(node.durations);
    node.peak = concurrency(node.visits);
  }
  const variants = [...groups.values()];
  for (const v of variants) v.cycle = mean(v.cases.map((c) => c.duration))!;
  variants.sort((a, b) => b.cases.length - a.cases.length);
  const cycles = cases.map((t) => t.duration);
  const ranked = [...nodes.values()].sort((a, b) => b.totalWait - a.totalWait);
  const mostWait = ranked[0].totalWait > 0 ? ranked[0] : null;
  return {
    events,
    cases,
    nodes,
    edges,
    variants,
    start,
    end,
    mostWait,
    gapByEvent,
    overlaps,
    points,
    cycle: mean(cycles)!,
    p90: percentile(cycles, 0.9)!,
    span: end - start,
    totalWait: ranked.reduce((s, n) => s + n.totalWait, 0),
  };
}
export type Discovery = ReturnType<typeof discover>;

export function firstDifference(route: string[], reference: string[]) {
  const length = Math.max(route.length, reference.length);
  for (let i = 0; i < length; i++) if (route[i] !== reference[i]) return i;
  return -1;
}

export function selectCases(
  log: Discovery,
  variant: string | null,
  resource: string | null,
  deviatingFrom: string | null,
) {
  if (!variant && !resource && !deviatingFrom) return log;
  const included = log.cases.filter(
    (trace) =>
      (!variant || trace.variant === variant) &&
      (!resource || trace.events.some((e) => e.resource === resource)) &&
      (!deviatingFrom || trace.variant !== deviatingFrom),
  );
  if (!included.length) return null;
  return discover(included.flatMap((t) => t.events));
}
