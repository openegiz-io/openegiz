import type { Blueprint } from './model';

export type EditHistory = { past: Blueprint[]; now: Blueprint; future: Blueprint[] };
export const initialHistory = (now: Blueprint): EditHistory => ({ past: [], now, future: [] });

export function revise(h: EditHistory, model: Blueprint): EditHistory {
  if (model === h.now || JSON.stringify(model) === JSON.stringify(h.now)) return h;
  return { past: [...h.past.slice(-49), h.now], now: model, future: [] };
}
export function travel(h: EditHistory, direction: 'undo' | 'redo'): EditHistory {
  if (direction === 'undo') {
    if (!h.past.length) return h;
    return { past: h.past.slice(0, -1), now: h.past.at(-1)!, future: [h.now, ...h.future] };
  }
  if (!h.future.length) return h;
  return { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) };
}
