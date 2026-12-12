import { type Thing, numericFeatures } from './ditto';
import { identifier, reserved, continuousReserved } from './expression';
import { MAX_BLOCKS, MAX_LINKS, isScalar } from './model';
import { Graph, layout, type GraphLabel, type NodeLabel, type EdgeLabel } from '@dagrejs/dagre';
import type { Discovery } from '../domain/mining';
import { MINUTE, type Asset } from '../domain/examples';
import { percentile, StudioError } from '../domain/log';
import type { Project } from '../domain/project';
import {
  blank,
  continuous,
  addLink,
  editBlock,
  newBlock,
  parseBlueprint,
  nextId,
  type Blueprint,
  type Block,
  NODE_W,
  NODE_H,
} from './model';

export function arrange(doc: Blueprint): Blueprint {
  if (!doc.blocks.length) return doc;
  const g = new Graph<GraphLabel, NodeLabel, EdgeLabel>();
  g.setGraph({ rankdir: 'LR', nodesep: 78, ranksep: 84, marginx: 28, marginy: 28, ranker: 'longest-path' });
  const ids = new Map(doc.blocks.map((b, i) => [b.id, 'b' + i]));
  for (const id of ids.values()) g.setNode(id, { width: NODE_W, height: NODE_H });
  for (const l of doc.links)
    if (l.from !== l.to) g.setEdge(ids.get(l.from)!, ids.get(l.to)!, { weight: l.kind === 'flow' ? 5 : 1 });
  layout(g);
  return {
    ...doc,
    blocks: doc.blocks.map((b) => {
      const n = g.node(ids.get(b.id)!)!;
      return { ...b, x: Math.round(n.x! - NODE_W / 2), y: Math.round(n.y! - NODE_H / 2) };
    }),
  };
}

type Names = { entry: string; exit: string; rate: string };
export function fromLog(
  log: Discovery,
  project: Project,
  names: Names,
  activityName: (name: string) => string,
  assetFor: (name: string) => Asset,
): Blueprint {
  const arrivals = log.cases.slice(1).map((c, i) => c.start - log.cases[i].start);
  const spacing = (percentile(arrivals, 0.5) ?? MINUTE) / MINUTE;
  let doc: Blueprint = {
    ...blank(project.name),
    count: Math.min(log.cases.length, 500),
    start: log.start,
    cadence: Math.max(0.001, Math.min(1440, Math.round(spacing * 1000) / 1000)),
    seed: project.line?.seed ?? 42,
    spread: project.line?.spread ?? 0,
  };
  const ids = new Map<string, string>();
  for (const node of log.nodes.values()) {
    const b = newBlock(doc, 'station', activityName(node.name), 0, 0, assetFor(node.name));
    const template = project.line?.stages.find((s) => s.name === node.name);
    b.minutes = template?.minutes ?? Math.min(1440, Math.round(((node.service ?? 0) / MINUTE) * 1000) / 1000);
    b.capacity = template?.capacity ?? Math.max(1, Math.min(256, node.peak));
    ids.set(node.name, b.id);
    doc.blocks.push(b);
  }
  for (const edge of log.edges.values())
    doc = addLink(doc, ids.get(edge.from)!, ids.get(edge.to)!, 'flow', String(edge.count));
  const starts = new Map<string, number>(),
    ends = new Map<string, number>();
  for (const trace of log.cases) {
    const first = ids.get(trace.route[0])!,
      last = ids.get(trace.route.at(-1)!)!;
    starts.set(first, (starts.get(first) ?? 0) + 1);
    ends.set(last, (ends.get(last) ?? 0) + 1);
  }
  if (starts.size > 1 || doc.links.some((e) => starts.has(e.to))) {
    const s = newBlock(doc, 'source', names.entry, 0, 0);
    doc.blocks.push(s);
    for (const [key, size] of starts) doc = addLink(doc, s.id, key, 'flow', String(size));
  }
  const exits = [...ends].filter(([key]) => doc.links.some((l) => l.from === key));
  if (exits.length) {
    const sink = newBlock(doc, 'sink', names.exit, 0, 0);
    doc.blocks.push(sink);
    for (const [key, size] of exits) doc = addLink(doc, key, sink.id, 'flow', String(size));
  }
  if (project.origin === 'bakery' && ids.has('Baking')) {
    const oven = ids.get('Baking')!;
    const setting = newBlock(doc, 'input', names.rate, 0, 0);
    setting.symbol = 'rate';
    setting.unit = '×';
    setting.value = 1;
    doc.blocks.push(setting);
    doc = addLink(doc, setting.id, oven, 'signal');
    doc = editBlock(doc, oven, { expr: 'base / rate' });
  }
  if (doc.links.filter((l) => l.kind === 'flow').length > 240) throw new StudioError('tooManyEdges');
  const main = log.variants[0].route.map((name) => ids.get(name)!);
  const others = doc.blocks.filter((b) => b.kind === 'station' && !main.includes(b.id));
  if (
    main.length === 5 &&
    new Set(main).size === 5 &&
    others.length === 1 &&
    doc.blocks.every((b) => b.kind === 'station' || b.kind === 'input')
  ) {
    // Fold five stations over two rows, leaving the middle free for checks and signals.
    const grid = [
      [0, 0],
      [1, 0],
      [2, 0],
      [1, 2],
      [0, 2],
    ];
    doc.blocks = doc.blocks.map((b) => {
      const [x, y] = grid[main.indexOf(b.id)] ?? (b.kind === 'input' ? [0, 1] : [1, 1]);
      return { ...b, x: x * 294, y: y * 206 };
    });
  } else if (
    doc.blocks.every((b) => b.kind === 'station' || b.kind === 'input') &&
    new Set(main).size === main.length &&
    main.length <= 6 &&
    others.length <= 1
  ) {
    doc.blocks = doc.blocks.map((b) => {
      const index = main.indexOf(b.id);
      if (index >= 0) return { ...b, x: index * 258, y: 0 };
      if (b.kind === 'input')
        return { ...b, x: Math.max(0, main.indexOf(ids.get('Baking')!) - 0.5) * 258, y: -210 };
      const before = doc.links.find((l) => l.to === b.id);
      const slot = before ? main.indexOf(before.from) : 0;
      return { ...b, x: Math.max(0, slot + 0.5) * 258, y: 220 };
    });
  } else doc = arrange(doc);
  return parseBlueprint(doc);
}

// A copied subgraph carries only its internal wires. Give scalar inputs new
// symbols and rebind their consumers in a single pass, without touching originals.
export function duplicate(doc: Blueprint, ids: Set<string>, offset = { x: 40, y: 152 }) {
  const blocks = doc.blocks.filter((b) => ids.has(b.id));
  const links = doc.links.filter((e) => ids.has(e.from) && ids.has(e.to));
  return append(doc, { ...doc, blocks, links }, offset);
}

// Preserve the inputs needed by a selected calculation, plus descendants
// of any selected assembly. No wire can point outside the exported part.
export function capture(doc: Blueprint, ids: string[], name: string): Blueprint {
  const chosen = new Set(ids);
  for (const id of chosen) {
    for (const e of doc.links) {
      if (e.kind === 'part' && e.from === id) chosen.add(e.to);
      if (e.kind === 'signal' && e.to === id) chosen.add(e.from);
    }
  }
  const blocks = doc.blocks.filter((b) => chosen.has(b.id));
  if (!blocks.length) throw new StudioError('invalidModel');
  const links = doc.links.filter((e) => chosen.has(e.from) && chosen.has(e.to));
  return parseBlueprint({ ...doc, name, blocks, links });
}

export function insert(doc: Blueprint, part: Blueprint) {
  const top = doc.blocks.length ? Math.max(...doc.blocks.map((b) => b.y)) + NODE_H + 94 : 0;
  const left = doc.blocks.length ? Math.min(...doc.blocks.map((b) => b.x)) : 0;
  return append(doc, part, {
    x: left - Math.min(...part.blocks.map((b) => b.x)),
    y: top - Math.min(...part.blocks.map((b) => b.y)),
  });
}
function append(doc: Blueprint, part: Blueprint, offset: { x: number; y: number }) {
  const { blocks, links } = part;
  if (!blocks.length) return { doc, selected: [] as string[] };
  if (doc.blocks.length + blocks.length > MAX_BLOCKS || doc.links.length + links.length > MAX_LINKS)
    throw new StudioError('limit');
  if (part.clock && doc.clock && part.clock.unit !== doc.clock.unit) throw new StudioError('differentClock');
  const target = part.clock && !doc.clock ? continuous(doc, part.clock) : doc;
  let next = { ...target, blocks: [...doc.blocks], links: [...doc.links] };
  const copies = new Map<string, string>();
  const aliases = new Map<string, string>();
  const cloned: Block[] = [];
  for (const b of blocks) {
    const init = newBlock(next, b.kind, b.name, b.x + offset.x, b.y + offset.y, b.asset);
    const copy = { ...b, id: init.id, name: init.name, x: init.x, y: init.y };
    if (isScalar(b)) {
      if (next.blocks.some((other) => isScalar(other) && other.symbol === b.symbol))
        copy.symbol = init.symbol;
      aliases.set(b.id, copy.symbol);
    }
    copies.set(b.id, copy.id);
    cloned.push(copy);
    next.blocks.push(copy);
  }
  function renamed(expr: string, owner: string) {
    const changes = new Map<string, string>();
    const state = blocks.find((b) => b.id === owner && b.kind === 'state');
    if (state) changes.set(state.symbol, aliases.get(state.id)!);
    for (const e of links.filter((e) => e.to === owner && e.kind === 'signal')) {
      changes.set(blocks.find((b) => b.id === e.from)!.symbol, aliases.get(e.from)!);
    }
    return expr.replace(/\b[A-Za-z][A-Za-z0-9_]*\b/g, (k) => changes.get(k) ?? k);
  }
  cloned.forEach((c, i) => (c.expr = renamed(c.expr, blocks[i].id)));
  for (const l of links)
    next.links.push({
      ...l,
      id: nextId(next, 'e'),
      from: copies.get(l.from)!,
      to: copies.get(l.to)!,
      weight: renamed(l.weight, l.from),
    });
  next = parseBlueprint(next);
  return { doc: next, selected: [...copies.values()] };
}

// Expand each imported Thing into a physical assembly and its numeric signals.
// No live state is modified, and non-numeric features remain in Ditto.
export function attachThings(doc: Blueprint, things: Thing[]) {
  let next = { ...doc, blocks: [...doc.blocks], links: [...doc.links] };
  const groups = new Map<string, string>();
  const offset = doc.blocks.length ? Math.max(...doc.blocks.map((b) => b.x)) + NODE_W + 128 : 0;
  let row = 0;
  for (const thing of things) {
    const title = thing.attributes?.name?.trim() || thing.thingId;
    const group = newBlock(next, 'group', title, offset, row * 182);
    group.thingId = thing.thingId;
    next.blocks.push(group);
    groups.set(thing.thingId, group.id);
    const features = numericFeatures(thing);
    if (next.blocks.length + features.length > MAX_BLOCKS) throw new StudioError('limit');
    for (const feature of features) {
      const { feature: key, value, unit } = feature;
      const block = newBlock(next, 'input', key, offset + 310, row * 182);
      block.thingId = thing.thingId;
      block.feature = key;
      block.value = value;
      block.unit = unit;
      if (
        identifier.test(key) &&
        !(doc.clock ? continuousReserved : reserved).has(key) &&
        !next.blocks.some((b) => b.symbol === key)
      )
        block.symbol = key;
      next.blocks.push(block);
      next = addLink(next, group.id, block.id, 'part');
      row++;
    }
    if (!features.length) row++;
    if (next.blocks.length > MAX_BLOCKS) throw new StudioError('limit');
  }
  for (const thing of things) {
    const parent = thing.attributes?._parents;
    if (typeof parent === 'string' && groups.has(parent))
      next = addLink(next, groups.get(parent)!, groups.get(thing.thingId)!, 'part');
  }
  return parseBlueprint(next);
}
