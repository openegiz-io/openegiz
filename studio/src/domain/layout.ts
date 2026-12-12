import {
  Graph,
  layout as rankGraph,
  type Point,
  type EdgeLabel,
  type NodeLabel,
  type GraphLabel,
} from '@dagrejs/dagre';
import { edgeKey } from './log';
import type { Discovery } from './mining';

export const NODE_W = 160;
export const NODE_H = 166;
type Link = { key: string; path: string; label: Point };
export type Layout = { positions: Map<string, Point>; links: Link[]; width: number; height: number };
export const NARROW_W = 230;
export const NARROW_H = 90;
const dx = 242,
  dy = 212;
const xy = (p: Point) => p.x + ' ' + p.y;

// Keep the frequent route straight. A short inspection/rework detour fits
// beneath the adjacent stations. More complex graphs use the general ranker.
function compactLayout(log: Discovery, narrow: boolean): Layout | null {
  const main = log.variants[0].route;
  if (main.length > 8 || new Set(main).size !== main.length) return null;
  const extra = [...log.nodes.keys()].filter((name) => !main.includes(name));
  if (extra.length > 1) return null;
  let branch = -1;
  if (extra.length) {
    const neighbors = [...log.edges.values()].flatMap((e) =>
      e.to === extra[0] ? [main.indexOf(e.from)] : e.from === extra[0] ? [main.indexOf(e.to)] : [],
    );
    branch = Math.min(...neighbors);
    if (!neighbors.length || branch < 0 || Math.max(...neighbors) !== branch + 1) return null;
  }
  if (narrow) return narrowLayout(log, main, extra[0], branch);
  const positions = new Map(main.map((name, i) => [name, { x: 100 + i * dx, y: 103 }]));
  if (extra.length) positions.set(extra[0], { x: 100 + (branch + 0.5) * dx, y: 103 + dy });
  const links: Link[] = [];
  for (const [key, { from, to }] of log.edges) {
    const a = positions.get(from)!,
      b = positions.get(to)!;
    const midX = (a.x + b.x) / 2;
    if (a.y === b.y) {
      if (b.x - a.x !== dx) return null;
      const y = a.y - 12;
      links.push({
        key,
        path: `M${a.x + NODE_W / 2} ${y} H${b.x - NODE_W / 2 - 3}`,
        label: { x: midX, y: y - 18 },
      });
    } else {
      const forward = a.y < b.y;
      const top = forward ? a : b;
      const bottom = forward ? b : a;
      const sign = top.x < bottom.x ? 1 : -1;
      const reverse = log.edges.has(edgeKey(to, from)) && !forward;
      const x = top.x + (reverse ? -20 : 13) * sign;
      const y = bottom.y + (reverse ? 24 : -20);
      const finish = bottom.x - (sign * NODE_W) / 2;
      const path = forward
        ? `M${x} ${top.y + NODE_H / 2} V${y - 19} Q${x} ${y} ${x + 19 * sign} ${y} H${finish - sign * 3}`
        : `M${finish} ${y} H${x + 19 * sign} Q${x} ${y} ${x} ${y - 19} V${top.y + NODE_H / 2 + 3}`;
      const offset = reverse ? -30 : 28;
      links.push({ key, path, label: { x: x + sign * offset, y: top.y + 119 + (reverse ? 25 : 0) } });
    }
  }
  return { positions, links, width: 200 + (main.length - 1) * dx, height: 206 + (extra.length ? dy : 0) };
}
function narrowLayout(
  log: Discovery,
  main: string[],
  extra: string | undefined,
  branch: number,
): Layout | null {
  const step = 148;
  const positions = new Map(main.map((name, i) => [name, { x: 130, y: 60 + i * step }]));
  if (extra) positions.set(extra, { x: 480, y: 60 + (branch + 0.5) * step });
  const links: Link[] = [];
  for (const [key, { from, to }] of log.edges) {
    const a = positions.get(from)!,
      b = positions.get(to)!;
    if (a.x === b.x) {
      if (b.y - a.y !== step) return null;
      links.push({
        key,
        path: `M${a.x} ${a.y + NARROW_H / 2} V${b.y - NARROW_H / 2 - 3}`,
        label: { x: a.x - 40, y: (a.y + b.y) / 2 },
      });
    } else {
      const forward = a.x < b.x;
      const left = forward ? a : b,
        right = forward ? b : a;
      const reverse = log.edges.has(edgeKey(to, from)) && !forward;
      const y = left.y + (reverse ? -18 : 12);
      const targetY = right.y + (left.y < right.y ? (reverse ? -31 : -7) : 21);
      const x = reverse ? 336 : 302;
      const points = [
        { x: left.x + NARROW_W / 2, y },
        { x, y },
        { x, y: targetY },
        { x: right.x - NARROW_W / 2, y: targetY },
      ];
      links.push({
        key,
        path: rounded(forward ? points : points.reverse()),
        label: { x: reverse ? 302 : 274, y: y - 19 },
      });
    }
  }
  return { positions, links, width: extra ? 620 : 260, height: 120 + (main.length - 1) * step };
}

function rounded(points: Point[]) {
  let path = 'M' + xy(points[0]);
  const toward = (p: Point, q: Point) => {
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    const t = d ? Math.min(0.48, 14 / d) : 0;
    return xy({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  };
  for (let index = 1; index < points.length - 1; index++) {
    const p = points[index];
    path += ' L' + toward(p, points[index - 1]) + ' Q' + xy(p) + ' ' + toward(p, points[index + 1]);
  }
  return path + ' L' + xy(points.at(-1)!);
}

export function layoutGraph(log: Discovery, narrow = false): Layout {
  const compact = compactLayout(log, narrow);
  if (compact) return compact;
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>();
  graph.setGraph({
    rankdir: narrow ? 'TB' : 'LR',
    nodesep: 70,
    ranksep: 56,
    edgesep: 32,
    marginx: 24,
    marginy: 24,
    ranker: 'longest-path',
  });
  const ids = new Map<string, string>();
  for (const key of log.nodes.keys()) {
    // Never pass customer strings as internal identifiers to a graph library.
    const id = 'n' + ids.size;
    ids.set(key, id);
    graph.setNode(id, { width: narrow ? NARROW_W : NODE_W, height: narrow ? NARROW_H : NODE_H });
  }
  for (const edge of log.edges.values()) {
    graph.setEdge(ids.get(edge.from)!, ids.get(edge.to)!, {
      weight: Math.min(10, edge.count),
      width: 62,
      height: 24,
      labelpos: 'c',
    });
  }
  rankGraph(graph);
  const positions = new Map<string, Point>();
  for (const [key, id] of ids) {
    const { x, y } = graph.node(id)!;
    positions.set(key, { x: x!, y: y! });
  }
  const links = Array.from(log.edges, ([key, { from, to }]) => {
    const edge = graph.edge(ids.get(from)!, ids.get(to)!)!;
    return { key, path: rounded(edge.points!), label: { x: edge.x!, y: edge.y! } };
  });
  return { positions, links, width: graph.graph().width!, height: graph.graph().height! };
}
