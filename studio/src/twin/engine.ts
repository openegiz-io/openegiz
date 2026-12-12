import {
  compile,
  EquationError,
  identifier,
  reserved,
  continuousReserved,
  type Equation,
  type Problem,
} from './expression';
import { integrate, inputAt, SolverError, type Statistics, type Segment } from './ode';
import {
  blueprintSchema,
  isScalar,
  linkIssue,
  reachable,
  timeScale,
  type Block,
  type Blueprint,
  type Link,
} from './model';
import { dispatch, type Run } from '../domain/simulation';
import { MAX_ACTIVITIES, MAX_EVENTS, MAX_EDGES, labelSchema, type LogEvent } from '../domain/log';
import { MINUTE } from '../domain/examples';

export type IssueCode =
  | Problem
  | 'structure'
  | 'ports'
  | 'duplicateLink'
  | 'parent'
  | 'cycle'
  | 'symbol'
  | 'name'
  | 'duplicateName'
  | 'entry'
  | 'orphan'
  | 'noExit'
  | 'source'
  | 'duration'
  | 'weight'
  | 'blocked'
  | 'emptyPath'
  | 'loop'
  | 'solverLimit'
  | 'solverStep'
  | 'horizon'
  | 'timeRange'
  | 'size';
export type Finding = { code: IssueCode; id?: string; detail?: string; caseNumber?: number; time?: number };
type Env = Map<string, number>;
type Compiled = {
  continuous: boolean;
  step: number;
  calc: Map<string, Equation>;
  inputs: Map<string, Block[]>;
  order: Block[];
  out: Map<string, Link[]>;
  entry?: Block;
  byId: Map<string, Block>;
};
export type Review = {
  issues: Finding[];
  values: Map<string, number>;
  rates: Map<string, number>;
  plan: Compiled | null;
};

function formulaError(error: unknown, id: string): Finding {
  if (error instanceof EquationError) return { code: error.problem, id, detail: error.token };
  throw error;
}
function context(plan: Compiled, b: Block, values: Map<string, number>, n: number, visit: number) {
  const env: Env = new Map();
  if (plan.continuous && isScalar(b)) {
    env.set('t', 0);
    if (b.kind === 'state') env.set(b.symbol, b.value);
  } else env.set('n', n);
  if (b.kind === 'formula' && !plan.continuous) {
    env.set('step', plan.step);
    env.set('t', (n - 1) * plan.step);
    env.set('prev', b.value);
  }
  if (b.kind === 'station' || b.kind === 'source') env.set('visit', visit);
  if (b.kind === 'station') env.set('base', b.minutes);
  for (const input of plan.inputs.get(b.id) ?? []) {
    const value = values.get(input.id);
    if (value !== undefined) env.set(input.symbol, value);
  }
  return env;
}
class Invalid extends Error {
  constructor(readonly finding: Finding) {
    super(finding.code);
  }
}
function read(plan: Compiled, id: string, env: Env) {
  try {
    return plan.calc.get(id)!.read(env);
  } catch (e) {
    throw new Invalid(formulaError(e, id));
  }
}
function signals(plan: Compiled, n: number, series: Map<string, number[]>) {
  const values = new Map<string, number>();
  for (const b of plan.order) {
    // prev always refers to this formula's previous sample. Signal edges
    // within the same sample are evaluated in topological order.
    const row = series.get(b.id)!;
    const env = context(plan, b, values, n, 1);
    if (b.kind === 'formula') env.set('prev', row.at(-1) ?? b.value);
    const value = b.kind === 'input' ? b.value : read(plan, b.id, env);
    row.push(value);
    values.set(b.id, value);
  }
  return values;
}
function service(plan: Compiled, b: Block, env: Env) {
  const value = read(plan, b.id, env);
  if (value < 1 / MINUTE || value > 1440) throw new Invalid({ code: 'duration', id: b.id });
  return value;
}
function weights(plan: Compiled, b: Block, env: Env) {
  const links = plan.out.get(b.id) ?? [];
  const values = links.map((edge) => {
    const w = read(plan, edge.id, env);
    if (w < 0 || w > 1e12) throw new Invalid({ code: 'weight', id: edge.id });
    return w;
  });
  const total = values.reduce((sum, w) => sum + w, 0);
  if (links.length && !total) throw new Invalid({ code: 'blocked', id: b.id });
  return { links, values, total };
}

export function checkBlueprint(doc: Blueprint): Review {
  const issues: Finding[] = [],
    rates = new Map<string, number>(),
    values = new Map<string, number>();
  if (!blueprintSchema.safeParse(doc).success)
    return { issues: [{ code: 'structure' }], values, rates, plan: null };
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  const calc = new Map<string, Equation>(),
    inputs = new Map<string, Block[]>(),
    out = new Map<string, Link[]>();
  const stations = doc.blocks.filter((b) => b.kind === 'station');
  const sources = doc.blocks.filter((b) => b.kind === 'source');
  const flow = doc.links.filter((e) => e.kind === 'flow');
  const activities = new Set<string>();
  const symbols = new Set<string>();
  if (doc.clock) {
    const end = doc.clock.duration * timeScale[doc.clock.unit];
    if (
      stations.length &&
      Math.round((doc.count - 1) * doc.cadence * MINUTE) > end * (1 + 8 * Number.EPSILON)
    )
      issues.push({ code: 'horizon' });
    if (doc.start + Math.round(end) > 7258118400000) issues.push({ code: 'timeRange' });
  }
  if (stations.length > MAX_ACTIVITIES || flow.length > MAX_EDGES) issues.push({ code: 'size' });
  for (const b of doc.blocks) {
    if (!labelSchema.safeParse(b.name).success || b.name.trim() !== b.name)
      issues.push({ code: 'name', id: b.id });
    if (b.kind === 'station') {
      if (activities.has(b.name)) issues.push({ code: 'duplicateName', id: b.id });
      activities.add(b.name);
    }
    if (isScalar(b)) {
      if (
        !identifier.test(b.symbol) ||
        (doc.clock ? continuousReserved : reserved).has(b.symbol) ||
        symbols.has(b.symbol)
      )
        issues.push({ code: 'symbol', id: b.id, detail: b.symbol });
      symbols.add(b.symbol);
    }
  }
  for (const edge of doc.links) {
    const code = linkIssue(doc, edge.from, edge.to, edge.kind, edge.id);
    if (code) {
      issues.push({ code, id: edge.id });
      continue;
    }
    if (edge.kind === 'signal') {
      const list = inputs.get(edge.to) ?? [];
      list.push(byId.get(edge.from)!);
      inputs.set(edge.to, list);
    } else if (edge.kind === 'flow') {
      const list = out.get(edge.from) ?? [];
      list.push(edge);
      out.set(edge.from, list);
    }
  }
  const order: Block[] = [],
    seen = new Set<string>();
  function schedule(b: Block) {
    if (seen.has(b.id)) return;
    seen.add(b.id);
    if (b.kind !== 'state') for (const before of inputs.get(b.id) ?? []) schedule(before);
    order.push(b);
  }
  doc.blocks.filter(isScalar).forEach(schedule);
  const incoming = new Set(flow.map((e) => e.to));
  const entries = sources.length ? sources : stations.filter((b) => !incoming.has(b.id));
  const entry = entries[0];
  if (stations.length || sources.length || doc.blocks.some((b) => b.kind === 'sink')) {
    if (entries.length !== 1) issues.push({ code: 'entry', id: entries[1]?.id });
    if (entry) {
      const covered = reachable([entry.id], flow);
      const reverse = flow.map((e) => ({ ...e, from: e.to, to: e.from }));
      const ends = doc.blocks.filter((b) => b.kind === 'sink' || (b.kind === 'station' && !out.has(b.id)));
      const terminating = reachable(
        ends.map((b) => b.id),
        reverse,
      );
      for (const b of doc.blocks.filter((b) => ['source', 'station', 'sink'].includes(b.kind))) {
        if (!covered.has(b.id)) issues.push({ code: 'orphan', id: b.id });
        else if (!terminating.has(b.id)) issues.push({ code: 'noExit', id: b.id });
        if (b.kind === 'source' && !out.has(b.id)) issues.push({ code: 'source', id: b.id });
      }
      for (const e of out.get(entry.id) ?? [])
        if (entry.kind === 'source' && byId.get(e.to)?.kind === 'sink')
          issues.push({ code: 'emptyPath', id: e.id });
    }
  }
  const plan: Compiled = {
    continuous: !!doc.clock,
    step: doc.cadence,
    calc,
    inputs,
    order,
    out,
    entry,
    byId,
  };
  function equation(id: string, source: string, owner: Block) {
    try {
      const fn = compile(source, plan.continuous);
      const available = context(plan, owner, new Map(order.map((b) => [b.id, 0])), 1, 1);
      for (const key of fn.variables)
        if (!available.has(key)) issues.push({ code: 'undefined', detail: key, id });
      calc.set(id, fn);
    } catch (err) {
      issues.push(formulaError(err, id));
    }
  }
  for (const b of [...order, ...stations, ...sources]) {
    if (b.kind === 'formula' || b.kind === 'state' || b.kind === 'station') equation(b.id, b.expr, b);
    for (const edge of out.get(b.id) ?? []) equation(edge.id, edge.weight, b);
  }
  // Local previews remain available while a different part of the canvas is incomplete.
  for (const b of [...order, ...stations, ...sources]) {
    try {
      const env = context(plan, b, values, 1, 1);
      if (b.kind === 'input' || b.kind === 'state') values.set(b.id, b.value);
      if (calc.has(b.id) && b.kind !== 'state')
        values.set(b.id, b.kind === 'station' ? service(plan, b, env) : read(plan, b.id, env));
      const links = out.get(b.id) ?? [];
      if (links.length && links.every((e) => calc.has(e.id))) {
        const sample = weights(plan, b, env);
        links.forEach((e, i) => values.set(e.id, sample.values[i] / sample.total));
      }
    } catch (err) {
      if (!(err instanceof Invalid)) throw err;
      if (!issues.some((x) => x.id === err.finding.id)) issues.push(err.finding);
    }
  }
  // All values at t=0 are available before evaluating any derivative.
  for (const b of order)
    if (b.kind === 'state' && calc.has(b.id)) {
      try {
        rates.set(b.id, read(plan, b.id, context(plan, b, values, 1, 1)));
      } catch (err) {
        if (!(err instanceof Invalid)) throw err;
        if (!issues.some((x) => x.id === b.id)) issues.push(err.finding);
      }
    }
  return { issues, values, rates, plan: issues.length ? null : plan };
}

export type Trajectory = {
  times: number[];
  knots: number[];
  stats: Statistics;
  segments: Segment[];
  stateIds: string[];
};
function solve(doc: Blueprint, plan: Compiled, series: Map<string, number[]>, probes?: number[]) {
  const clock = doc.clock!;
  const inputs = plan.order.filter((b) => b.kind === 'input');
  const states = plan.order.filter((b) => b.kind === 'state');
  const formulas = plan.order.filter((b) => b.kind === 'formula');
  const env: Env = new Map();
  // The compiler already verified the connected inputs of every equation.
  // A shared frame avoids allocating a scope per scalar at every RK stage.
  function frame(t: number, state: number[], left = false) {
    env.set('t', t);
    for (const b of inputs) env.set(b.symbol, inputAt(b.value, b.profile, t, left));
    states.forEach((b, i) => env.set(b.symbol, state[i]));
    for (const b of formulas) env.set(b.symbol, read(plan, b.id, env));
  }
  const sorted = (values: number[]) => Array.from(new Set(values)).sort((a, b) => a - b);
  const knots = sorted(
    inputs.flatMap((b) => b.profile?.points.map((p) => p.time) ?? []).filter((t) => t <= clock.duration),
  );
  const grid = Array.from({ length: clock.samples }, (_, i) =>
    i === clock.samples - 1 ? clock.duration : (clock.duration * i) / (clock.samples - 1),
  );
  const times = probes ? sorted([0, ...probes, clock.duration]) : sorted([...grid, ...knots]);
  const releases = new Map<number, Env>();
  const releaseTimes =
    plan.entry && !probes
      ? Array.from({ length: doc.count }, (_, i) =>
          Math.min(clock.duration, Math.round(i * doc.cadence * MINUTE) / timeScale[clock.unit]),
        )
      : [];
  const requested = new Set(releaseTimes);
  const output = new Set(times);
  const segments: Segment[] = [];
  let at = 0;
  try {
    const stats = integrate({
      clock,
      initial: states.map((b) => b.value),
      samples: sorted([...times, ...releaseTimes]),
      breaks: knots,
      cost: plan.order.length,
      accepted: probes
        ? undefined
        : (segment) => {
            segments.push(segment);
          },
      rate(t, state, left) {
        at = t;
        frame(t, state, left);
        return states.map((b) => read(plan, b.id, env));
      },
      observe(t, state) {
        at = t;
        frame(t, state);
        if (output.has(t)) for (const b of plan.order) series.get(b.id)?.push(env.get(b.symbol)!);
        if (requested.has(t)) releases.set(t, new Map(plan.order.map((b) => [b.id, env.get(b.symbol)!])));
      },
    });
    return {
      trajectory: { times, knots, stats, segments, stateIds: states.map((b) => b.id) },
      cases: releaseTimes.map((t) => releases.get(t)!),
    };
  } catch (e) {
    if (e instanceof Invalid) throw new Invalid({ ...e.finding, time: at });
    if (e instanceof SolverError)
      throw new Invalid({
        code: e.code,
        time: e.time,
        id: e.index === undefined ? undefined : states[e.index]?.id,
      });
    throw e;
  }
}

// Request state estimates at instrument timestamps without changing chart
// points, solver steps, the FIFO calendar or the recorded event stream.
export function predictState(doc: Blueprint, id: string, times: number[]): number[] | null {
  if (
    !doc.clock ||
    !times.length ||
    times.length > 2000 ||
    !doc.blocks.some((b) => b.kind === 'state' && b.id === id) ||
    times.some((t) => !(t >= 0 && t <= doc.clock!.duration))
  )
    return null;
  const { plan } = checkBlueprint(doc);
  if (!plan) return null;
  const values: number[] = [];
  try {
    const { trajectory } = solve(doc, plan, new Map([[id, values]]), times);
    const estimates = new Map(trajectory.times.map((t, i) => [t, values[i]]));
    return times.map((t) => estimates.get(t)!);
  } catch (e) {
    if (e instanceof Invalid) return null;
    throw e;
  }
}

export type Evaluation = {
  trajectory?: Trajectory;
  series: Map<string, number[]>;
  run: Run | null;
  counts: Map<string, number>;
  issues: Finding[];
  values: Map<string, number>;
};
export function execute(doc: Blueprint): Evaluation {
  const { plan, values, issues } = checkBlueprint(doc);
  const counts = new Map<string, number>();
  const series = new Map<string, number[]>();
  if (!plan) return { run: null, counts, issues, values, series };
  for (const b of plan.order) series.set(b.id, []);
  const events: LogEvent[] = [];
  let current = 1;
  // Independent streams keep service variation from shifting route choices.
  const random = (initial: number) => {
    let state = initial;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  };
  const routing = random(doc.seed ^ 0x8f51a2d3),
    variation = random(doc.seed);
  function count(id: string) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  try {
    const physical = doc.clock ? solve(doc, plan, series) : undefined;
    const trajectory = physical?.trajectory;
    for (current = 1; current <= (physical && !plan.entry ? 0 : doc.count); current++) {
      const vars = physical ? physical.cases[current - 1] : signals(plan, current, series);
      if (!plan.entry) continue;
      const visits = new Map<string, number>();
      const caseId = 'T-' + String(current).padStart(3, '0');
      let at = doc.start + Math.round((current - 1) * doc.cadence * MINUTE);
      let node: Block = plan.entry;
      for (let hop = 0; ; hop++) {
        if (hop >= 256) throw new Invalid({ code: 'loop', id: node.id });
        count(node.id);
        const visit = (visits.get(node.id) ?? 0) + 1;
        visits.set(node.id, visit);
        const env = context(plan, node, vars, current, visit);
        if (node.kind === 'station') {
          const duration =
            service(plan, node, env) * MINUTE * (1 + ((variation() * 2 - 1) * doc.spread) / 100);
          const end = at + Math.max(1, Math.round(duration));
          events.push({ caseId, activity: node.name, start: at, end });
          if (events.length > MAX_EVENTS) throw new Invalid({ code: 'size', id: node.id });
          at = end;
        }
        const choice = weights(plan, node, env);
        if (!choice.links.length) break;
        let pick = routing() * choice.total;
        const index = choice.values.findIndex((w) => (pick -= w) < 0);
        const next = choice.links[index < 0 ? choice.values.findLastIndex((w) => w > 0) : index];
        count(next.id);
        node = plan.byId.get(next.to)!;
      }
    }
    if (!events.length) return { run: null, values, counts, issues: [], series, trajectory };
    const stations = doc.blocks
      .filter((b) => b.kind === 'station')
      .map((b) => ({ activity: b.name, capacity: b.capacity, servicePercent: 100 }));
    const run = dispatch(events, { stations, arrivalPercent: 100 }, 0);
    run.horizon = run.span;
    run.completedWithin = doc.count;
    return { run, counts, issues: [], values, series, trajectory };
  } catch (e) {
    if (e instanceof Invalid)
      return {
        run: null,
        series: new Map(),
        counts: new Map(),
        issues: [{ ...e.finding, caseNumber: e.finding.time === undefined ? current : undefined }],
        values,
      };
    throw e;
  }
}
