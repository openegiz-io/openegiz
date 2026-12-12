import { z } from 'zod';
import { assets, type Asset } from '../domain/examples';
import { labelSchema, StudioError } from '../domain/log';
import { identifier, reserved, continuousReserved, renameVariable } from './expression';

export const MAX_BLOCKS = 100,
  MAX_LINKS = 300;
export const blockKinds = ['source', 'station', 'sink', 'input', 'formula', 'group', 'state'] as const;
export const linkKinds = ['flow', 'signal', 'part'] as const;
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const scalar = z.number().min(-1e12).max(1e12);
export const timeScale = { s: 1_000, min: 60_000, h: 3_600_000 };
export const clockSchema = z
  .object({
    unit: z.enum(['s', 'min', 'h']),
    duration: z.number().min(1e-6).max(1e7),
    samples: z.number().int().min(2).max(4001),
    method: z.enum(['adaptive', 'rk4']),
    maxStep: z.number().min(1e-9).max(1e7),
    relative: z.number().min(1e-11).max(0.01),
    absolute: z.number().min(1e-13).max(1),
  })
  .strict();
export type Clock = z.infer<typeof clockSchema>;
export const profileSchema = z
  .object({
    mode: z.enum(['hold', 'linear']),
    points: z
      .array(z.object({ time: z.number().positive().max(1e7), value: scalar }).strict())
      .min(1)
      .max(2000)
      .refine((points) => points.every((p, i) => !i || p.time > points[i - 1].time)),
  })
  .strict();
export type Profile = z.infer<typeof profileSchema>;
export const blockSchema = z
  .object({
    id,
    name: z.string().max(120),
    kind: z.enum(blockKinds),
    asset: z.enum(assets),
    x: z.number().min(-100000).max(100000),
    y: z.number().min(-100000).max(100000),
    capacity: z.number().int().min(1).max(256),
    minutes: z.number().min(0).max(1440),
    expr: z.string().max(256),
    symbol: z.string().max(32),
    value: scalar,
    profile: profileSchema.optional(),
    unit: z.string().max(24),
    description: z.string().max(500),
    thingId: z.string().max(180),
    feature: z.string().max(100),
  })
  .strict();
export const linkSchema = z
  .object({
    id,
    from: id,
    to: id,
    kind: z.enum(linkKinds),
    weight: z.string().max(256),
  })
  .strict();
export const blueprintSchema = z
  .object({
    format: z.enum(['openegiz.twin/1', 'openegiz.twin/2']),
    clock: clockSchema.optional(),
    name: labelSchema,
    count: z.number().int().min(1).max(500),
    cadence: z.number().min(0.001).max(1440),
    seed: z.number().int().min(0).max(2147483647),
    spread: z.number().int().min(0).max(75),
    start: z.number().int().min(-2208988800000).max(7258118400000),
    blocks: z.array(blockSchema).max(MAX_BLOCKS),
    links: z.array(linkSchema).max(MAX_LINKS),
  })
  .strict()
  .refine((doc) => {
    const ids = new Set(doc.blocks.map((b) => b.id));
    return (
      (doc.format === 'openegiz.twin/2') === !!doc.clock &&
      doc.blocks.every(
        (b) => (!b.profile || (b.kind === 'input' && doc.clock)) && (b.kind !== 'state' || doc.clock),
      ) &&
      doc.blocks.reduce((n, b) => n + (b.profile?.points.length ?? 0), 0) <= 4000 &&
      ids.size === doc.blocks.length &&
      new Set(doc.links.map((e) => e.id)).size === doc.links.length &&
      doc.links.every((e) => ids.has(e.from) && ids.has(e.to) && !ids.has(e.id))
    );
  });
export type Blueprint = z.infer<typeof blueprintSchema>;
export type Block = z.infer<typeof blockSchema>;
export type Link = z.infer<typeof linkSchema>;
export type Kind = Block['kind'];
export type Relation = Link['kind'];
export type Selection = { type: 'block' | 'link'; id: string };
export const NODE_W = 188,
  NODE_H = 116;
export function blank(name: string): Blueprint {
  return {
    format: 'openegiz.twin/1',
    name,
    count: 24,
    cadence: 8,
    seed: 42,
    spread: 0,
    start: Date.UTC(2026, 4, 18, 6),
    blocks: [],
    links: [],
  };
}
export function parseBlueprint(data: unknown): Blueprint {
  const parsed = blueprintSchema.safeParse(data);
  if (!parsed.success) throw new StudioError('invalidModel');
  return parsed.data;
}
export function nextId(doc: Blueprint, prefix = 'n') {
  const used = new Set([...doc.blocks, ...doc.links].map((b) => b.id));
  let n = 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
}
export function nextName(doc: Blueprint, name: string) {
  const used = new Set(doc.blocks.map((b) => b.name));
  let candidate = name.slice(0, 120),
    n = 2;
  while (used.has(candidate)) candidate = name.slice(0, 110) + ' ' + n++;
  return candidate;
}
export function isScalar(b: Block) {
  return b.kind === 'input' || b.kind === 'formula' || b.kind === 'state';
}
export function continuous(doc: Blueprint, options: Partial<Clock> = {}): Blueprint {
  const duration = Math.max(1, doc.count * doc.cadence);
  return {
    ...doc,
    format: 'openegiz.twin/2',
    clock: {
      unit: 'min',
      duration,
      samples: 241,
      method: 'adaptive',
      maxStep: duration / 100,
      relative: 1e-7,
      absolute: 1e-9,
      ...doc.clock,
      ...options,
    },
  };
}
export function newBlock(
  doc: Blueprint,
  kind: Kind,
  title: string,
  x: number,
  y: number,
  asset: Asset = 'machine',
): Block {
  const id = nextId(doc);
  const used = new Set(doc.blocks.filter(isScalar).map((b) => b.symbol));
  const prefix = kind === 'input' ? 'x' : kind === 'state' ? 'y' : 'f';
  let n = 1;
  while (used.has(prefix + n)) n++;
  return {
    id,
    kind,
    name: nextName(doc, title),
    x,
    y,
    asset,
    capacity: 1,
    minutes: 5,
    value: kind === 'state' ? 0 : 1,
    symbol: prefix + n,
    expr: kind === 'formula' || kind === 'state' ? '1' : 'base',
    unit: '',
    thingId: '',
    feature: '',
    description: '',
  };
}
export function connectable(from: Block, to: Block, kind: Relation) {
  if (kind === 'flow')
    return (
      (from.kind === 'source' || from.kind === 'station') && (to.kind === 'station' || to.kind === 'sink')
    );
  if (kind === 'signal')
    return (
      isScalar(from) &&
      (to.kind === 'formula' || to.kind === 'state' || to.kind === 'station' || to.kind === 'source') &&
      from.id !== to.id
    );
  return from.kind === 'group' && to.id !== from.id;
}
export function linkIssue(doc: Blueprint, from: string, to: string, kind: Relation, except?: string) {
  const a = doc.blocks.find((b) => b.id === from),
    b = doc.blocks.find((b) => b.id === to);
  if (!a || !b || !connectable(a, b, kind)) return 'ports' as const;
  const others = doc.links.filter((l) => l.kind === kind && l.id !== except);
  if (others.some((l) => l.from === from && l.to === to)) return 'duplicateLink' as const;
  if (kind === 'part' && others.some((l) => l.to === to)) return 'parent' as const;
  // A state supplies an instantaneous value. Its derivative affects a future
  // value, so a loop through it is not an algebraic dependency.
  if (kind === 'part' && reachable([to], others).has(from)) return 'cycle' as const;
  if (kind === 'signal' && a.kind !== 'state' && b.kind !== 'state') {
    const states = new Set(doc.blocks.filter((v) => v.kind === 'state').map((v) => v.id));
    if (
      reachable(
        [to],
        others.filter((edge) => !states.has(edge.to)),
      ).has(from)
    )
      return 'cycle' as const;
  }
  return null;
}
export function reachable(start: string[], links: Link[]) {
  const reached = new Set(start);
  for (const id of reached) for (const e of links) if (e.from === id) reached.add(e.to);
  return reached;
}
export function addLink(doc: Blueprint, from: string, to: string, kind: Relation, weight = '1'): Blueprint {
  if (linkIssue(doc, from, to, kind) || doc.links.length >= MAX_LINKS) throw new StudioError('invalidModel');
  return { ...doc, links: [...doc.links, { id: nextId(doc, 'e'), from, to, kind, weight }] };
}
export function editBlock(doc: Blueprint, id: string, patch: Partial<Omit<Block, 'id' | 'kind'>>): Blueprint {
  const prev = doc.blocks.find((b) => b.id === id);
  if (!prev) return doc;
  const symbol = patch.symbol;
  const rename =
    !!symbol &&
    symbol !== prev.symbol &&
    isScalar(prev) &&
    identifier.test(symbol) &&
    !(doc.clock ? continuousReserved : reserved).has(symbol) &&
    !doc.blocks.some((b) => b.id !== id && isScalar(b) && b.symbol === symbol);
  const targets = new Set(doc.links.filter((e) => e.kind === 'signal' && e.from === id).map((e) => e.to));
  return {
    ...doc,
    blocks: doc.blocks.map((b) =>
      b.id === id
        ? {
            ...b,
            ...patch,
            ...(rename && b.kind === 'state'
              ? { expr: renameVariable(patch.expr ?? b.expr, prev.symbol, symbol) }
              : {}),
          }
        : rename && targets.has(b.id)
          ? { ...b, expr: renameVariable(b.expr, prev.symbol, symbol) }
          : b,
    ),
    links: rename
      ? doc.links.map((l) =>
          l.kind === 'flow' && targets.has(l.from)
            ? { ...l, weight: renameVariable(l.weight, prev.symbol, symbol) }
            : l,
        )
      : doc.links,
  };
}
export function remove(doc: Blueprint, ids: Set<string>): Blueprint {
  return {
    ...doc,
    blocks: doc.blocks.filter((b) => !ids.has(b.id)),
    links: doc.links.filter((l) => !ids.has(l.from) && !ids.has(l.to) && !ids.has(l.id)),
  };
}
