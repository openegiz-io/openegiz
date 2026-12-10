/**
 * The single right-hand drawer of the Shatyrkul workbench (bottom sheet on narrow screens)
 * and its four mutually exclusive contents.
 *
 * Contract: STAGE2B_CONTRACT.md §5.1 (drawer host + drawer modules), §6 (DOM hooks), §3 (payloads);
 * V2_EXPERIENCE_CONTRACT.md §9.1 (mode labels) and §12 (KPI focus, motion).
 *
 *   createDrawerHost({root, store, api, shell, onChange}) -> DrawerHost
 *     open(kind, {thingId, kpi}), close(), toggle(kind, opts), isOpen(), getKind(), getThingId(),
 *     update(snapshot), relabel(), dispose()
 *   open('gate', {kpi}) selects that KPI chart tab and scrolls the chart into view.
 *   renderPassport / renderGate / renderThread / renderAbout (body, ctx) -> {update?, dispose}
 *     ctx = {store, api, shell, t, thingId?, kind, state, getMeta, getSnapshot, setTitle,
 *            openDrawer, closeDrawer, announce}
 *
 * DOM hooks owned here: button#km-kill-switch[aria-pressed], [data-proposal-id] with
 * button[data-proposal-action], [data-cycle-id] with button[data-cycle-action],
 * [data-command-id], #km-gate-chart, [data-thread-node="<key>"], button#km-thread-validate,
 * a#km-passport-grafana. The host never writes <body> state attributes (app.js does).
 */

import {
  t,
  tn,
  onLangChange,
  formatNumber,
  formatUnit,
  formatClock,
  formatDuration,
  localName,
  unitJoiner,
} from './i18n.js';
import { createHistoryBuffer, modeLabel, renderTrajectoryChart } from './charts.js';

export const DRAWER_KINDS = ['passport', 'gate', 'thread', 'about'];

const KPI_KEYS = ['recovery_pct', 'p80_um', 'specific_energy_kwh_t'];
const MODES = ['MONITOR', 'ADVISORY', 'AUTO'];
const GATE_CHECKS = ['allowlist', 'mode', 'kill_switch', 'watchdog', 'guardrails'];
const HISTORY_WINDOW_S = 600;
const LOG_LIMIT = 20;
const LOG_VISIBLE = 10;
const SVG_NS = 'http://www.w3.org/2000/svg';
// No concentrate-grade figure is shown (published values disagree); only the simulator floor, labelled СИМ.
const GRADE_FEATURES = new Set(['est_conc_cu_pct', 'lab_conc_cu_pct', 'conc_cu_pct', 'conc_cu']);

// Mirrors schema.STATUS_DECISION / schema.derive_gate_checks (presentation only).
const STATUS_DECISION = {
  applied: 'applied',
  clamped_and_applied: 'applied',
  pending_approval: 'pending',
  rejected_monitor: 'rejected',
  rejected_allowlist: 'rejected',
  rejected_validation: 'rejected',
  rejected_kill_switch: 'rejected',
  rejected_watchdog: 'rejected',
  rejected_ttl: 'rejected',
  rejected_interlock: 'rejected',
  rejected_operator: 'rejected',
  failed_write: 'failed',
  mode_changed: 'info',
  kill_switch_engaged: 'info',
  kill_switch_released: 'info',
  pull_ok: 'info',
  pull_failed: 'info',
};
const FAIL_AT = {
  rejected_allowlist: [0, 'fail'],
  rejected_validation: [0, 'fail'],
  rejected_ttl: [0, 'fail'],
  rejected_monitor: [1, 'fail'],
  pending_approval: [1, 'held'],
  rejected_operator: [1, 'fail'],
  rejected_kill_switch: [2, 'fail'],
  rejected_watchdog: [3, 'fail'],
  rejected_interlock: [4, 'fail'],
};

// Digital Thread rows (schema.THREAD_NODE_KINDS); maintenance branches beside the MPC row.
const THREAD_ROWS = [
  ['dtp_flowsheet'],
  ['ore_lot'],
  ['disturbance'],
  ['mpc_proposal', 'maintenance_order'],
  ['gate_decision'],
  ['opcua_command'],
  ['lab_assay'],
  ['concentrate_lot'],
];
const THREAD_META_KEYS = [
  't_s', 'scenario_id', 'mode', 'status', 'key', 'value', 'requested_value', 'applied_value', 'cycle_id',
  'sample_id', 'lot_id', 'wo_id', 'rul_h', 'vib_mm_s', 'node_id', 'd_recovery_pct', 'd_specific_energy_kwh_t', 'actor',
];

// ============================================================================ helpers

function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

/** Tiny DOM builder: h('p', {class, text, 'data-x': 1, onclick, vars: {'--a': '1'}}, ...children). */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'vars') for (const [name, val] of Object.entries(v)) el.style.setProperty(name, String(val));
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  return append(el, children);
}

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const ICONS = {
  close: 'M4 4l8 8M12 4l-8 8',
  external: 'M6.5 3.5H3.5v9h9v-3M9 3.5h3.5V7M12.5 3.5L7 9',
  pass: 'M3.5 8.5l3 3 6-7',
  adjusted: 'M3 10.5c1.6-3 3.4-3 5 0s3.4 3 5 0M3 5.5h10',
  held: 'M6 4v8M10 4v8',
  fail: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  skipped: 'M4 8h8',
  arrow: 'M3 8h9M8.5 4.5L12 8l-3.5 3.5',
  thread: 'M3 4h3v3H3zM10 9h3v3h-3zM6 5.5h2.5a1.5 1.5 0 011.5 1.5v2',
  shield: 'M8 2.5l4.5 1.8v3.4c0 2.8-1.9 4.9-4.5 5.8-2.6-.9-4.5-3-4.5-5.8V4.3z',
};

function icon(name, cls = 'km-icon') {
  return s('svg', { class: cls, viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true', focusable: 'false' },
    s('path', { d: ICONS[name] || '', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}

/** Decimal places for a measured value by unit and magnitude. */
function digitsFor(unit, value) {
  const v = Math.abs(Number(value));
  switch (unit) {
    case 'rpm': case 'kW': case 'ms': case 'h': case 'A': case 'kPa': case 'µm': case 'm³/h':
      return 0;
    case 't/h': return v >= 100 ? 0 : 1;
    case 'kWh/t': case 'g/t': case '°C': return 1;
    case 'mm/s': return v < 1 ? 2 : 1;
    case '%': return v < 0.1 ? 3 : v < 1 ? 2 : 1;
    default: return v >= 100 ? 0 : v >= 10 ? 1 : 2;
  }
}

/** Mono figure: number + unit, e.g. `740 об/мин`. */
function figure(value, unit, { digits, signed = false, cls = '' } = {}) {
  const d = digits ?? digitsFor(unit, value);
  const num = formatNumber(value, { digits: d, signed });
  const node = h('span', { class: `km-fig ${cls}`.trim() }, h('span', { class: 'km-fig-num', text: num }));
  if (unit && num !== '—') {
    node.append(document.createTextNode(unitJoiner(unit)));
    node.append(h('span', { class: 'km-fig-unit', text: formatUnit(unit) }));
  }
  return node;
}

function figureText(value, unit, opts = {}) {
  const d = opts.digits ?? digitsFor(unit, value);
  const num = formatNumber(value, { digits: d, signed: !!opts.signed });
  if (!unit || num === '—') return num;
  return `${num}${unitJoiner(unit)}${formatUnit(unit)}`;
}

function setFigure(node, value, unit, opts) {
  if (!node) return;
  const next = figure(value, unit, opts);
  next.className = node.className;
  node.replaceWith(next);
  return next;
}

function shortName(thingId) {
  const str = String(thingId || '');
  const i = str.indexOf(':');
  return i >= 0 ? str.slice(i + 1) : str;
}

function setpointKey(thingId, field) {
  return `${shortName(thingId)}.${field}`;
}

function twinOf(meta, thingId) {
  return (meta?.twins || []).find((tw) => tw.thing_id === thingId) || null;
}

function twinName(meta, thingId) {
  const tw = twinOf(meta, thingId);
  return tw ? localName(tw.names, shortName(thingId)) : shortName(thingId);
}

function setpointLabel(key) {
  const label = t(`core.setpoint.${key}`);
  return label === `core.setpoint.${key}` ? key : label;
}

function featureLabel(feature) {
  const label = t(`core.feature.${feature}`);
  return label === `core.feature.${feature}` ? feature : label;
}

// Canvas-backed text measurement for SVG layout (font-size in SVG user units == CSS px here).
let measureCtx = null;
const measureCache = new Map();
function measureText(text, size, weight, family) {
  const k = `${weight}|${size}|${family}|${text}`;
  if (measureCache.has(k)) return measureCache.get(k);
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  let w = String(text).length * size * 0.62;
  if (measureCtx) {
    measureCtx.font = `${weight} ${size}px ${family}`;
    w = measureCtx.measureText(String(text)).width;
  }
  if (measureCache.size > 2000) measureCache.clear();
  measureCache.set(k, w);
  return w;
}

/** Greedy word wrap; returns null when a single word is wider than `avail` (unless `hard`). */
function wrapText(text, avail, size, weight, family, hard = false) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (measureText(next, size, weight, family) <= avail) {
      cur = next;
      continue;
    }
    if (cur) lines.push(cur);
    cur = word;
    if (measureText(word, size, weight, family) > avail) {
      if (!hard) return null;
      let chunk = '';
      for (const ch of word) {
        if (chunk && measureText(chunk + ch, size, weight, family) > avail) {
          lines.push(chunk);
          chunk = '';
        }
        chunk += ch;
      }
      cur = chunk;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function statusLabel(status) {
  // Never surface a raw backend status string inside localized UI.
  const label = t(`core.status.${status}`);
  return label === `core.status.${status}` ? t('core.status.unknown') : label;
}

function scenarioLabel(meta, id) {
  const sc = (meta?.scenarios || []).find((x) => x.id === id);
  if (sc?.labels) return localName(sc.labels, id);
  const label = t(`core.scenario.${id}`);
  return label === `core.scenario.${id}` ? String(id || '') : label;
}

function errorText(err) {
  if (!err) return '';
  if (err.status === 0) return t('core.error.network');
  if (err.status === 409) return t('core.gate.proposal.conflict');
  if (err.status) return t('core.error.request', { status: err.status });
  return t('core.error.network');
}

/** Localized summary of Stage 2a clamp / interlock notes (never shows raw English notes). */
function describeNotes(notes) {
  if (!notes) return [];
  const out = [];
  for (const part of String(notes).split(';')) {
    const p = part.trim();
    let m = p.match(/^(cap_max|cap_min|block):([A-Za-z0-9_]+)/);
    if (m) {
      const name = t(`core.interlock.${m[2]}`);
      out.push(name.startsWith('core.') ? t('core.gate.interlocks') : name);
      continue;
    }
    m = p.match(/^(clamped_min|clamped_max|rate_limited):/);
    if (m) out.push(t(`core.gate.note.${m[1]}`));
  }
  return Array.from(new Set(out));
}

/** Port of schema.derive_gate_checks for audit rows that arrive without `checks`. */
export function deriveGateChecks(status, clampNotes = null, interlockNotes = null) {
  const decision = STATUS_DECISION[status];
  if (!decision || decision === 'info') return [];
  const results = GATE_CHECKS.map(() => 'pass');
  const notes = GATE_CHECKS.map(() => null);
  if (FAIL_AT[status]) {
    const [idx, res] = FAIL_AT[status];
    results[idx] = res;
    for (let j = idx + 1; j < GATE_CHECKS.length; j += 1) results[j] = 'skipped';
    if (idx === 4) notes[4] = interlockNotes;
  } else {
    notes[4] = [interlockNotes, clampNotes].filter(Boolean).join('; ') || null;
    if (status === 'clamped_and_applied' || clampNotes) results[4] = 'adjusted';
  }
  return GATE_CHECKS.map((id, i) => ({ id, result: results[i], notes: notes[i] }));
}

function loadingBlock() {
  return h('p', { class: 'km-drawer-state', role: 'status' }, h('span', { class: 'km-spinner', 'aria-hidden': 'true' }), t('core.drawer.loading'));
}

function errorBlock(err, retry) {
  return h('div', { class: 'km-drawer-state km-drawer-state--error', role: 'alert' },
    h('p', { text: t('core.drawer.error', { message: errorText(err) }) }),
    h('button', { type: 'button', class: 'km-btn km-btn--quiet', onclick: retry, text: t('core.drawer.retry') }));
}

function section(titleKey, { cls = '', badge = null, aside = null } = {}) {
  const head = h('div', { class: 'km-section-head' }, h('h3', { class: 'km-section-title', text: t(titleKey) }));
  if (badge) head.append(badge);
  if (aside) head.append(aside);
  return h('section', { class: `km-section ${cls}`.trim() }, head);
}

function simBadge() {
  return h('abbr', { class: 'km-badge km-badge--sim', title: t('core.badge.sim_hint'), text: t('core.badge.sim') });
}

function nowFrom(snapshot) {
  const ts = snapshot?.ts ? Date.parse(snapshot.ts) : NaN;
  return Number.isFinite(ts) ? ts : Date.now();
}

function sourceLabel(row) {
  const actor = String(row?.actor || '');
  if (row?.source === 'mpc' || actor.startsWith('mpc')) return t('core.gate.source.mpc');
  if (actor === 'portal-operator') return t('core.gate.source.operator');
  return t('core.gate.source.system');
}

/** Normalize a `km.decision.v1` or a Stage 2a CommandAuditRecord into one audit row. */
function toAuditRow(item) {
  if (!item) return null;
  if (item.schema === 'km.decision.v1') {
    const a = item.audit || {};
    return {
      ...a,
      id: a.id ?? item.correlation_id,
      correlation_id: item.correlation_id,
      thing_id: item.thing_id ?? a.thing_id,
      field: item.field ?? a.field,
      status: item.status ?? a.status,
      mode: item.mode ?? a.mode,
      requested_value: item.requested_value ?? a.requested_value,
      applied_value: item.applied_value ?? a.applied_value,
      proposal_id: item.proposal_id ?? a.proposal_id,
      checks: item.checks,
    };
  }
  return item;
}

// ============================================================================ host

/**
 * Mount exactly one drawer at a time into the contract DOM (`#km-drawer`).
 * UI actions inside the drawer route through `shell.openDrawer/closeDrawer` when provided,
 * so app.js stays the only writer of `body[data-drawer]`.
 */
export function createDrawerHost({ root = document.getElementById('km-drawer'), store = null, api = null, shell = null, onChange = null } = {}) {
  if (!root) throw new Error('km-drawer root missing');
  const titleEl = root.querySelector('#km-drawer-title');
  const bodyEl = root.querySelector('#km-drawer-body');
  const closeBtn = root.querySelector('#km-drawer-close');
  const header = root.querySelector('header');
  let kind = null;
  let thingId = null;
  let inst = null;
  let opener = null;
  let hideTimer = 0;
  let lastSeq = null;
  let cachedMeta = null;
  let cachedSnapshot = null;
  const stateByKind = Object.fromEntries(DRAWER_KINDS.map((k) => [k, {}]));
  const offs = [];
  const getApi = () => api || window.KM?.api || null;
  const getShell = () => shell || window.KM?.shell || null;
  const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (titleEl && !titleEl.hasAttribute('tabindex')) titleEl.setAttribute('tabindex', '-1');
  root.dataset.state = root.hidden ? 'closed' : 'open';

  const getMeta = () => store?.get?.()?.meta || cachedMeta;
  const getSnapshot = () => cachedSnapshot || store?.get?.()?.snapshot || null;

  if (!getMeta() && getApi()?.getMeta) {
    getApi().getMeta().then((m) => { cachedMeta = m; }).catch(() => {});
  }

  function requestClose() {
    const sh = getShell();
    if (sh?.closeDrawer && sh.closeDrawer !== hostApi.close) sh.closeDrawer();
    else close();
  }

  function requestOpen(nextKind, opts = {}) {
    const sh = getShell();
    if (sh?.openDrawer && sh.openDrawer !== hostApi.open) sh.openDrawer(nextKind, opts);
    else open(nextKind, opts);
  }

  function announce(text) {
    const sh = getShell();
    if (sh?.announce) sh.announce(text);
    else {
      const live = document.getElementById('km-live');
      if (live) live.textContent = text;
    }
  }

  function setTitle(text) {
    if (titleEl) titleEl.textContent = text;
  }

  function mount({ keepScroll = false } = {}) {
    const scroll = keepScroll ? bodyEl.scrollTop : 0;
    if (inst) {
      try { inst.dispose?.(); } catch { /* keep the host alive */ }
    }
    inst = null;
    bodyEl.replaceChildren();
    root.dataset.drawerKind = kind;
    setTitle(t(`core.${kind}.title`));
    const ctx = {
      kind,
      thingId,
      store,
      api: getApi(),
      shell: getShell(),
      t,
      state: stateByKind[kind],
      getMeta,
      getSnapshot,
      setTitle,
      announce,
      openDrawer: requestOpen,
      closeDrawer: requestClose,
    };
    try {
      inst = RENDERERS[kind](bodyEl, ctx) || {};
    } catch (err) {
      bodyEl.replaceChildren(errorBlock(err, () => mount()));
      inst = {};
    }
    bodyEl.scrollTop = scroll;
  }

  function emitChange() {
    const detail = { kind, thingId };
    try { onChange?.(detail); } catch { /* listener errors stay local */ }
    window.dispatchEvent(new CustomEvent('km:drawer', { detail }));
  }

  function open(nextKind, { thingId: nextThing = null, focus = true, kpi = null } = {}) {
    if (!DRAWER_KINDS.includes(nextKind)) return;
    if (nextKind === 'passport' && !nextThing) return;
    const focusKpi = nextKind === 'gate' && KPI_KEYS.includes(kpi) ? kpi : null;
    if (focusKpi) stateByKind.gate.kpi = focusKpi;
    const same = kind === nextKind && (nextKind !== 'passport' || thingId === nextThing) && !root.hidden && root.dataset.state !== 'closing';
    if (same) {
      if (focusKpi) inst?.focusKpi?.(focusKpi);
      return;
    }
    clearTimeout(hideTimer);
    if (root.hidden || root.dataset.state === 'closing') {
      const active = document.activeElement;
      if (active && !root.contains(active) && active !== document.body) opener = active;
    }
    kind = nextKind;
    thingId = nextKind === 'passport' ? nextThing : null;
    mount();
    const wasHidden = root.hidden;
    root.hidden = false;
    root.style.transform = '';
    if (wasHidden && !reducedMotion()) {
      root.dataset.state = 'opening';
      void root.offsetWidth;
      requestAnimationFrame(() => {
        if (root.dataset.state === 'opening') root.dataset.state = 'open';
      });
    } else {
      root.dataset.state = 'open';
    }
    if (focus) titleEl?.focus({ preventScroll: true });
    announce(t('core.live.drawer_open', { title: titleEl?.textContent || '' }));
    if (focusKpi) inst?.focusKpi?.(focusKpi, { delay: wasHidden && !reducedMotion() ? 140 : 0 });
    emitChange();
  }

  function close({ restoreFocus = true } = {}) {
    if (!kind && root.hidden) return;
    const had = kind;
    kind = null;
    thingId = null;
    root.style.transform = '';
    const finish = () => {
      root.hidden = true;
      root.dataset.state = 'closed';
      root.dataset.drawerKind = '';
      if (inst) {
        try { inst.dispose?.(); } catch { /* ignore */ }
      }
      inst = null;
      bodyEl.replaceChildren();
    };
    if (reducedMotion() || root.hidden) finish();
    else {
      root.dataset.state = 'closing';
      clearTimeout(hideTimer);
      hideTimer = setTimeout(finish, 340);
    }
    if (restoreFocus && opener && document.contains(opener) && root.contains(document.activeElement)) {
      opener.focus({ preventScroll: true });
    }
    opener = null;
    if (had) {
      announce(t('core.live.drawer_closed'));
      emitChange();
    }
  }

  function update(snapshot) {
    if (!snapshot) return;
    if (snapshot.seq != null && snapshot.seq === lastSeq) return;
    lastSeq = snapshot.seq ?? null;
    cachedSnapshot = snapshot;
    if (inst?.update && !root.hidden) {
      try { inst.update(snapshot); } catch { /* a render glitch must not stop the stream */ }
    }
  }

  function relabel() {
    if (kind && !root.hidden) mount({ keepScroll: true });
  }

  // ---- wiring
  closeBtn?.addEventListener('click', (ev) => {
    ev.preventDefault();
    requestClose();
  });

  const onKey = (ev) => {
    if (ev.key !== 'Escape' || root.hidden || !kind) return;
    ev.preventDefault();
    ev.stopPropagation();
    requestClose();
  };
  window.addEventListener('keydown', onKey, true);
  offs.push(() => window.removeEventListener('keydown', onKey, true));

  // Bottom-sheet swipe (narrow screens): drag the header down to dismiss.
  let drag = null;
  const sheetMode = () => window.matchMedia?.('(max-width: 600px)').matches;
  const onDown = (ev) => {
    if (!sheetMode() || ev.target.closest('button, a')) return;
    drag = { y0: ev.clientY, dy: 0, id: ev.pointerId };
    header.setPointerCapture?.(ev.pointerId);
    root.dataset.dragging = 'true';
  };
  const onMove = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    drag.dy = Math.max(0, ev.clientY - drag.y0);
    root.style.transform = `translateY(${drag.dy}px)`;
  };
  const onUp = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const { dy } = drag;
    drag = null;
    delete root.dataset.dragging;
    if (dy > 80) requestClose();
    else root.style.transform = '';
  };
  if (header) {
    header.addEventListener('pointerdown', onDown);
    header.addEventListener('pointermove', onMove);
    header.addEventListener('pointerup', onUp);
    header.addEventListener('pointercancel', onUp);
  }

  if (store?.on) {
    const sub = (name, fn) => {
      const off = store.on(name, fn);
      if (typeof off === 'function') offs.push(off);
    };
    sub('snapshot', (snap) => update(snap));
    sub('meta', (m) => { cachedMeta = m; });
    sub('command', (d) => inst?.onCommand?.(d));
    sub('proposal', (p) => inst?.onProposal?.(p));
    sub('thread', (e) => inst?.onThread?.(e));
    sub('assay', (a) => inst?.onAssay?.(a));
  }
  offs.push(onLangChange(() => relabel()));

  const hostApi = {
    element: root,
    open,
    close,
    toggle(nextKind, opts = {}) {
      if (kind === nextKind && !root.hidden && root.dataset.state !== 'closing') close();
      else open(nextKind, opts);
    },
    isOpen: () => !!kind && !root.hidden,
    getKind: () => kind,
    getThingId: () => thingId,
    update,
    relabel,
    /** Forward stream events when no store is wired. */
    notify(eventName, payload) {
      if (eventName === 'snapshot') update(payload);
      else if (eventName === 'meta') cachedMeta = payload;
      else inst?.[`on${eventName[0].toUpperCase()}${eventName.slice(1)}`]?.(payload);
    },
    dispose() {
      for (const off of offs.splice(0)) {
        try { off(); } catch { /* ignore */ }
      }
      close({ restoreFocus: false });
    },
  };
  return hostApi;
}

// ============================================================================ passport

export function renderPassport(body, ctx) {
  const { thingId } = ctx;
  const meta = ctx.getMeta();
  const twin = twinOf(meta, thingId);
  ctx.setTitle(twin ? localName(twin.names, shortName(thingId)) : shortName(thingId));
  const root = h('div', { class: 'km-passport', 'data-thing-id': thingId });
  body.append(root);
  let data = null;
  let disposed = false;
  const refs = { features: new Map(), setpoints: new Map(), state: null, syncLag: null, syncStatus: null, interlocks: null, residuals: null };

  async function load() {
    root.replaceChildren(loadingBlock());
    try {
      data = await ctx.api.getTwin(thingId);
    } catch (err) {
      if (!disposed) root.replaceChildren(errorBlock(err, load));
      return;
    }
    if (disposed) return;
    ctx.setTitle(localName(data.names, twin ? localName(twin.names) : shortName(thingId)));
    build();
    update(ctx.getSnapshot());
  }

  function metaLine() {
    const iso = data.iso23247 || {};
    const line = h('p', { class: 'km-meta', 'aria-label': t('core.iso.meta_aria') },
      h('span', { text: t(`core.ome.${iso.omeCategory}`) }),
      h('span', { class: 'km-meta-sep', 'aria-hidden': 'true', text: '·' }),
      h('span', { text: t(`core.lifecycle.${iso.lifecycleStage}`) }),
      h('span', { class: 'km-meta-sep', 'aria-hidden': 'true', text: '·' }),
      h('span', { class: 'km-meta-id', translate: 'no', text: iso.globalId || data.thing_id }));
    return line;
  }

  function relations() {
    const rels = data.iso23247?.relationships || [];
    if (!rels.length) return null;
    const dl = h('dl', { class: 'km-rel' });
    for (const rel of rels) {
      const key = rel.type === 'partOf' ? 'core.passport.part_of' : rel.type === 'instanceOf' ? 'core.passport.instance_of' : null;
      if (!key) continue;
      dl.append(h('div', { class: 'km-rel-row' },
        h('dt', { text: t(key) }),
        h('dd', {}, h('button', {
          type: 'button',
          class: 'km-linkbtn',
          onclick: () => ctx.openDrawer('passport', { thingId: rel.targetId }),
          text: twinName(meta, rel.targetId),
        }))));
    }
    return dl;
  }

  function setpointBlock(sp) {
    const key = sp.key;
    const name = setpointLabel(key);
    const valueFig = figure(sp.value, sp.unit, { cls: 'km-sp-value' });
    const track = h('div', { class: 'km-range-track' },
      h('span', { class: 'km-range-capped', hidden: true }),
      h('span', { class: 'km-range-nominal', title: t('core.passport.range.nominal') }),
      h('span', { class: 'km-range-pv', title: t('core.passport.range.pv') }),
      h('span', { class: 'km-range-sp', title: t('core.passport.range.setpoint') }));
    const range = h('div', { class: 'km-range', role: 'img' },
      track,
      h('div', { class: 'km-range-scale' }, figure(sp.min, sp.unit), figure(sp.max, sp.unit)));
    const pvFig = figure(sp.pv, sp.unit);
    const nomFig = figure(nominalOf(key), sp.unit);
    const notes = h('p', { class: 'km-sp-notes' },
      h('span', {}, `${t('core.passport.range.pv')} `, pvFig),
      h('span', {}, `${t('core.passport.range.nominal')} `, nomFig),
      h('span', {}, `${t('core.passport.range.step')} `, figure(sp.max_step, sp.unit)));
    const cap = h('p', { class: 'km-sp-cap', hidden: true });
    const result = h('p', { class: 'km-sp-result', role: 'status', 'aria-live': 'polite' });
    const step = sp.max_step;
    const send = async (dir, btn) => {
      const live = ctx.getSnapshot()?.setpoints?.[key];
      const current = Number(live?.value ?? sp.value);
      const target = Math.round((current + dir * step) * 100) / 100;
      for (const b of cmdButtons) b.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      result.dataset.decision = '';
      result.textContent = t('core.passport.command.sending');
      try {
        const res = await ctx.api.postSetpoint(key, target);
        if (disposed) return;
        if (res?.schema === 'km.decision.v1') {
          result.dataset.decision = res.decision || STATUS_DECISION[res.status] || '';
          result.replaceChildren(statusLabel(res.status));
          if (res.applied_value != null) result.append(': ', figure(res.applied_value, sp.unit));
          const extra = describeNotes([res.audit?.interlock_notes, res.audit?.clamp_notes].filter(Boolean).join('; '));
          if (extra.length) result.append(h('span', { class: 'km-sp-result-note', text: ` · ${extra.join(', ')}` }));
        } else {
          result.dataset.decision = 'pending';
          result.textContent = t('core.passport.command.submitted');
        }
      } catch (err) {
        if (disposed) return;
        result.dataset.decision = 'failed';
        result.textContent = errorText(err);
      } finally {
        btn.removeAttribute('aria-busy');
        for (const b of cmdButtons) b.disabled = false;
      }
    };
    const stepText = figureText(step, sp.unit);
    const down = h('button', { type: 'button', class: 'km-btn km-btn--step', 'aria-label': t('core.passport.command.down', { step: stepText }) },
      h('span', { 'aria-hidden': 'true', class: 'km-fig-num', text: `\u2212${formatNumber(step, { digits: digitsFor(sp.unit, step) })}` }));
    const up = h('button', { type: 'button', class: 'km-btn km-btn--step', 'aria-label': t('core.passport.command.up', { step: stepText }) },
      h('span', { 'aria-hidden': 'true', class: 'km-fig-num', text: `+${formatNumber(step, { digits: digitsFor(sp.unit, step) })}` }));
    down.addEventListener('click', () => send(-1, down));
    up.addEventListener('click', () => send(1, up));
    const cmdButtons = [down, up];
    const block = h('div', { class: 'km-sp', 'data-setpoint-key': key },
      h('div', { class: 'km-sp-head' }, h('span', { class: 'km-sp-name', text: name }), valueFig),
      range,
      notes,
      cap,
      h('div', { class: 'km-sp-cmd' },
        h('span', { class: 'km-sp-cmd-label', text: t('core.passport.command') }),
        h('span', { class: 'km-sp-cmd-buttons' }, down, up)),
      result);
    refs.setpoints.set(key, { block, range, track, valueFig, pvFig, cap, sp });
    return block;
  }

  function nominalOf(key) {
    const spMeta = (meta?.setpoints || []).find((x) => x.key === key);
    return spMeta?.nominal ?? null;
  }

  function build() {
    refs.features.clear();
    refs.setpoints.clear();
    const frag = document.createDocumentFragment();
    const head = h('div', { class: 'km-passport-head' }, metaLine());
    const stateVal = data.features?.state?.value;
    refs.state = h('span', { class: 'km-state', 'data-state': stateVal || '', hidden: !stateVal, text: stateVal ? t(`core.state.${stateVal}`) : '' });
    head.append(refs.state);
    frag.append(head);
    const rel = relations();
    if (rel) frag.append(rel);

    if (data.iso23247?.lifecycleStage === 'DTP') {
      frag.append(h('p', { class: 'km-prose', text: t('core.passport.dtp_note') }),
        h('p', {}, h('button', { type: 'button', class: 'km-btn km-btn--quiet', onclick: () => ctx.openDrawer('thread') },
          icon('thread'), h('span', { text: t('core.passport.open_thread') }))));
      root.replaceChildren(frag);
      return;
    }

    const spList = Array.isArray(data.setpoints) ? data.setpoints : [];
    if (spList.length) {
      const sec = section('core.passport.setpoints', { badge: simBadge() });
      for (const sp of spList) sec.append(setpointBlock(sp));
      frag.append(sec);
    }

    const spFields = new Set(spList.map((sp) => sp.key.split('.').slice(1).join('.')));
    const order = twin?.features || Object.keys(data.features || {});
    const sheet = h('dl', { class: 'km-sheet' });
    const channelRank = { sensor: 0, process: 1, measurement: 2 };
    const rows = order
      .filter((f) => f !== 'state' && !spFields.has(f) && !GRADE_FEATURES.has(f) && data.features?.[f])
      .sort((a, b) => (channelRank[data.features[a].channel] ?? 3) - (channelRank[data.features[b].channel] ?? 3));
    for (const f of rows) {
      const feat = data.features[f];
      const dd = h('dd', {}, featureValueNode(f, feat.value, feat.unit));
      refs.features.set(f, { dd, unit: feat.unit });
      sheet.append(h('div', { class: 'km-sheet-row', 'data-feature': f },
        h('dt', {}, h('span', { class: 'km-sheet-label', text: featureLabel(f) }),
          h('span', { class: 'km-sheet-tag', text: t(`core.channel.${feat.channel}`) })),
        dd));
    }
    const floor = ctx.getSnapshot()?.limits?.conc_grade_floor_pct_sim ?? meta?.limits?.conc_grade_floor_pct_sim;
    if (order.some((f) => GRADE_FEATURES.has(f)) && Number.isFinite(floor)) {
      sheet.append(h('div', { class: 'km-sheet-row', 'data-feature': 'conc_grade_floor_pct_sim' },
        h('dt', {}, h('span', { class: 'km-sheet-label', text: t('core.passport.grade_floor') }),
          h('span', { class: 'km-sheet-tag', text: t('core.badge.sim') })),
        h('dd', {}, figure(floor, '%', { digits: 1 }))));
    }
    if (rows.length || sheet.childElementCount) {
      const sec = section('core.passport.telemetry', { badge: simBadge() });
      sec.append(sheet);
      frag.append(sec);
    }

    const syncSec = section('core.passport.sync');
    refs.syncLag = figure(data.sync?.syncLagMs, 'ms');
    refs.syncStatus = h('span', { class: 'km-chip', 'data-tone': 'neutral' });
    syncSec.append(h('p', { class: 'km-sync-row' }, h('span', { class: 'km-sync-label', text: t('core.passport.sync_lag') }), refs.syncLag, refs.syncStatus));
    refs.residuals = h('div', { class: 'km-residuals' });
    syncSec.append(h('h4', { class: 'km-subtitle', text: t('core.passport.residuals') }), refs.residuals);
    frag.append(syncSec);

    refs.interlocks = section('core.passport.interlocks', { cls: 'km-section--interlocks' });
    refs.interlocks.hidden = true;
    refs.interlocks.append(h('ul', { class: 'km-interlocks' }));
    frag.append(refs.interlocks);

    const grafana = h('a', {
      id: 'km-passport-grafana',
      class: 'km-link-ext',
      href: data.grafana_url || '#',
      target: '_blank',
      rel: 'noopener noreferrer',
      hidden: !data.grafana_url,
    }, h('span', { text: t('core.passport.grafana') }), icon('external'));
    frag.append(h('p', { class: 'km-passport-foot' }, grafana));
    frag.append(h('p', { class: 'km-footnote', text: t('core.passport.sim_note') }));
    root.replaceChildren(frag);
    renderSync(data.sync);
    renderInterlocks(data.interlocks || []);
  }

  function featureValueNode(feature, value, unit) {
    if (typeof value === 'boolean') return h('span', { class: 'km-sheet-text', text: t(`core.bool.${value}`) });
    if (feature === 'kill_switch_engaged') return h('span', { class: 'km-sheet-text', text: t(`core.bool.${!!value}`) });
    if (feature === 'state') return h('span', { class: 'km-sheet-text', text: t(`core.state.${value}`) });
    if (typeof value === 'string') return h('span', { class: 'km-sheet-text', translate: 'no', text: value });
    if (feature === 'zhaisan_frac' && Number.isFinite(value)) return figure(value * 100, '%', { digits: 0 });
    return figure(value, unit);
  }

  function renderSync(sync) {
    if (!refs.syncLag) return;
    refs.syncLag = setFigure(refs.syncLag, sync?.syncLagMs, 'ms');
    const status = sync?.status || 'unknown';
    refs.syncStatus.dataset.tone = status === 'healthy' ? 'good' : status === 'stale' ? 'bad' : 'neutral';
    refs.syncStatus.textContent = t(`core.passport.sync.${status === 'healthy' || status === 'stale' ? status : 'unknown'}`);
    const res = (Array.isArray(sync?.residuals) ? sync.residuals : []).filter((r) => !GRADE_FEATURES.has(r.feature));
    const sig = JSON.stringify(res);
    if (refs.residuals.dataset.sig === sig) return;
    refs.residuals.dataset.sig = sig;
    if (!res.length) {
      refs.residuals.replaceChildren(h('p', { class: 'km-muted', text: t('core.passport.no_residuals') }));
      return;
    }
    const table = h('table', { class: 'km-table' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col', text: t('core.passport.residual.feature') }),
        h('th', { scope: 'col', class: 'km-num-col', text: t('core.passport.residual.actual') }),
        h('th', { scope: 'col', class: 'km-num-col', text: t('core.passport.residual.predicted') }),
        h('th', { scope: 'col', class: 'km-num-col', text: t('core.passport.residual.delta') }))));
    const tb = h('tbody');
    for (const r of res) {
      tb.append(h('tr', {},
        h('th', { scope: 'row', text: featureLabel(r.feature) }),
        h('td', { class: 'km-num-col' }, figure(r.actual, r.unit)),
        h('td', { class: 'km-num-col' }, figure(r.predicted, r.unit)),
        h('td', { class: 'km-num-col' }, figure(r.residual, r.unit, { signed: true }))));
    }
    table.append(tb);
    refs.residuals.replaceChildren(table);
  }

  function renderInterlocks(list) {
    if (!refs.interlocks) return;
    const mine = (list || []).filter((i) => i.thing_id === thingId || i.source_thing_id === thingId);
    refs.interlocks.hidden = mine.length === 0;
    const ul = refs.interlocks.querySelector('ul');
    const sig = JSON.stringify(mine.map((i) => [i.name, i.observed]));
    if (ul.dataset.sig === sig) return;
    ul.dataset.sig = sig;
    ul.replaceChildren(...mine.map((i) => interlockItem(i, meta)));
  }

  function update(snapshot) {
    if (!snapshot || !data || disposed) return;
    const tw = snapshot.twins?.[thingId];
    if (tw) {
      for (const [f, ref] of refs.features) {
        if (!(f in tw)) continue;
        const next = featureValueNode(f, tw[f], ref.unit);
        ref.dd.replaceChildren(next);
      }
      if (refs.state && tw.state) {
        refs.state.hidden = false;
        refs.state.dataset.state = tw.state;
        refs.state.textContent = t(`core.state.${tw.state}`);
      }
    }
    for (const [key, ref] of refs.setpoints) {
      const sp = snapshot.setpoints?.[key];
      if (!sp) continue;
      paintRange(ref, { ...ref.sp, ...sp }, nominalOf(key));
    }
    renderSync(snapshot.sync?.[thingId] || data.sync);
    renderInterlocks(snapshot.gate?.active_interlocks || []);
  }

  function paintRange(ref, sp, nominal) {
    const lo = Number(sp.min);
    const hi = Number(sp.max);
    const pct = (v) => (Number.isFinite(Number(v)) && hi > lo ? Math.min(100, Math.max(0, ((Number(v) - lo) / (hi - lo)) * 100)) : null);
    const [capped, nom, pv, spMark] = ref.track.children;
    const effMax = Number(sp.effective_max ?? hi);
    const effMin = Number(sp.effective_min ?? lo);
    const derated = !!sp.derated || effMax < hi;
    capped.hidden = !(derated || effMin > lo);
    if (!capped.hidden) {
      const left = effMax < hi ? pct(effMax) : 0;
      const right = effMax < hi ? 100 : pct(effMin);
      capped.style.left = `${left}%`;
      capped.style.width = `${Math.max(0, right - left)}%`;
    }
    const place = (node, v) => {
      const p = pct(v);
      node.hidden = p == null;
      if (p != null) node.style.left = `${p}%`;
    };
    place(nom, nominal);
    place(pv, sp.pv);
    place(spMark, sp.value);
    ref.range.dataset.derated = derated ? 'true' : 'false';
    ref.valueFig = setFigure(ref.valueFig, sp.value, sp.unit);
    ref.pvFig = setFigure(ref.pvFig, sp.pv, sp.unit);
    ref.cap.hidden = !derated;
    if (derated) ref.cap.textContent = t('core.passport.range.capped', { value: figureText(effMax, sp.unit) });
    ref.range.setAttribute('aria-label', t('core.passport.range.aria', {
      name: setpointLabel(sp.key),
      sp: figureText(sp.value, sp.unit),
      pv: figureText(sp.pv, sp.unit),
      min: formatNumber(effMin, { digits: digitsFor(sp.unit, effMin) }),
      max: figureText(effMax, sp.unit),
    }));
  }

  load();
  return {
    update,
    dispose() {
      disposed = true;
    },
  };
}

function interlockItem(i, meta) {
  const nameKey = `core.interlock.${i.name}`;
  const name = t(nameKey);
  const sourceUnit = meta?.feature_units?.[i.feature] || '';
  const fieldKey = setpointKey(i.thing_id, i.field);
  const fieldUnit = (meta?.setpoints || []).find((x) => x.key === fieldKey)?.unit || '';
  return h('li', { class: 'km-interlock', 'data-interlock': i.name },
    h('span', { class: 'km-interlock-name', text: name.startsWith('core.') ? i.name : name }),
    h('span', { class: 'km-interlock-detail' },
      `${featureLabel(i.feature)}: `, figure(i.observed, sourceUnit), ` · ${t('core.gate.interlock.threshold')} `,
      figure(i.threshold, sourceUnit)),
    i.cap_value != null
      ? h('span', { class: 'km-interlock-cap' }, `${setpointLabel(fieldKey)} ≤ `, figure(i.cap_value, fieldUnit))
      : null);
}

// ============================================================================ gate

export function renderGate(body, ctx) {
  const st = ctx.state;
  if (!st.kpi) st.kpi = null;
  const meta = ctx.getMeta();
  const root = h('div', { class: 'km-gate' });
  body.append(root);
  let disposed = false;
  let proposals = [];
  let log = [];
  let lastDecision = null;
  let proposalTimer = 0;
  let busyMode = null;
  const buffer = createHistoryBuffer({ windowS: HISTORY_WINDOW_S, keys: KPI_KEYS });
  let chart = null;

  // ---- mode
  // Localized label for people, the canonical code underneath as quiet engineering metadata.
  const modeButtons = MODES.map((m) => h('button', {
    type: 'button',
    class: 'km-seg-btn',
    'data-gate-mode': m,
    'aria-pressed': 'false',
    title: t(`core.mode.${m}.hint`),
    onclick: () => setMode(m),
  }, h('span', { class: 'km-mode-label', text: modeLabel(m) }), h('span', { class: 'km-mode-code', translate: 'no', 'aria-hidden': 'true', text: m })));
  const explain = h('p', { class: 'km-gate-explain', id: 'km-gate-explain' });
  const modeMsg = h('p', { class: 'km-inline-msg', role: 'status' });
  const modeSec = h('section', { class: 'km-section km-gate-mode' },
    h('div', { class: 'km-seg km-seg--wide', role: 'group', 'aria-label': t('core.mode.aria') }, modeButtons),
    explain,
    modeMsg);

  // ---- kill-switch
  const killLabel = h('span', { class: 'km-kill-label' });
  const killBtn = h('button', { type: 'button', id: 'km-kill-switch', class: 'km-kill-btn', 'aria-pressed': 'false' },
    h('span', { class: 'km-kill-guard', 'aria-hidden': 'true' }, icon('shield')), killLabel);
  const killState = h('p', { class: 'km-kill-state' });
  const killSec = h('section', { class: 'km-section km-kill', 'data-engaged': 'false' },
    h('div', { class: 'km-kill-text' },
      h('h3', { class: 'km-section-title', text: t('core.gate.kill.title') }),
      killState,
      h('p', { class: 'km-kill-hint', text: t('core.gate.kill.hint') })),
    killBtn);
  killBtn.addEventListener('click', async () => {
    const engaged = killBtn.getAttribute('aria-pressed') === 'true';
    const next = !engaged;
    paintKill(next);
    killBtn.setAttribute('aria-busy', 'true');
    try {
      if (ctx.shell?.setKillSwitch) await ctx.shell.setKillSwitch(next);
      else await ctx.api.postKillSwitch(next);
      ctx.announce(t(next ? 'core.live.kill_on' : 'core.live.kill_off'));
    } catch (err) {
      if (!disposed) {
        paintKill(engaged);
        modeMsg.textContent = errorText(err);
      }
    } finally {
      killBtn.removeAttribute('aria-busy');
    }
  });

  // ---- proposals
  let killEngaged = false;
  const propKillNotice = h('p', { class: 'km-proposals-kill-notice', role: 'status', hidden: true });
  const propStatus = h('p', { class: 'km-proposals-status', role: 'status', 'aria-live': 'polite', hidden: true });
  const propList = h('div', { class: 'km-proposals', id: 'km-gate-proposals' });
  const propCount = h('span', { class: 'km-count', hidden: true });
  const propSec = section('core.gate.proposals', { cls: 'km-section--proposals', aside: propCount });
  propSec.dataset.kill = 'false';
  propSec.append(propKillNotice, propStatus, propList);

  // ---- chart
  const kpis = (meta?.kpis || []).filter((k) => KPI_KEYS.includes(k.key));
  const scenarioId = ctx.getSnapshot()?.scenario?.id;
  if (!st.kpi) st.kpi = scenarioId === 'power_cap_12' ? 'specific_energy_kwh_t' : scenarioId === 'pump_bearing_wear' ? 'p80_um' : 'recovery_pct';
  const kpiButtons = KPI_KEYS.map((key) => h('button', {
    type: 'button',
    class: 'km-seg-btn',
    'data-chart-kpi': key,
    'aria-pressed': String(st.kpi === key),
    onclick: () => selectKpi(key),
    text: t(`core.kpi.${key}`),
  }));
  const chartHost = h('div', { id: 'km-gate-chart', class: 'km-chart-slot' });
  const axisNote = h('span', { class: 'km-legend-axis' });
  const legend = h('p', { class: 'km-legend' },
    h('span', { class: 'km-legend-item' }, h('span', { class: 'km-swatch km-swatch--live', 'aria-hidden': 'true' }), t('core.chart.live')),
    h('span', { class: 'km-legend-item' }, h('span', { class: 'km-swatch km-swatch--ghost', 'aria-hidden': 'true' }), t('core.chart.ghost')),
    axisNote);
  const chartSec = section('core.gate.chart', { cls: 'km-section--chart', badge: simBadge() });
  chartSec.append(h('div', { class: 'km-seg km-seg--wide km-seg--tabs', role: 'group', 'aria-label': t('core.chart.kpi_aria') }, kpiButtons), chartHost, legend);

  // ---- checks + interlocks
  const checksList = h('ol', { class: 'km-checks' });
  const checksCaption = h('p', { class: 'km-checks-caption' });
  const interlockList = h('ul', { class: 'km-interlocks' });
  const interlockEmpty = h('p', { class: 'km-muted', text: t('core.gate.interlocks.none') });
  const checksSec = section('core.gate.checks', { cls: 'km-section--checks' });
  checksSec.append(checksCaption, checksList,
    h('h4', { class: 'km-subtitle', text: t('core.gate.interlocks') }), interlockList, interlockEmpty);

  // ---- log
  const logList = h('ol', { class: 'km-log', id: 'km-gate-log' });
  const logSec = section('core.gate.log', { cls: 'km-section--log' });
  logSec.append(h('p', { class: 'km-section-note', text: `${t('core.gate.log.hint')} · ${t('core.gate.log.latest', { n: formatNumber(LOG_VISIBLE) })}` }), logList);

  root.append(modeSec, killSec, propSec, chartSec, checksSec, logSec);

  // ---------------------------------------------------------------- behaviour
  async function setMode(mode) {
    if (busyMode) return;
    busyMode = mode;
    paintMode(mode);
    modeMsg.textContent = '';
    try {
      if (ctx.shell?.setMode) await ctx.shell.setMode(mode);
      else await ctx.api.postMode(mode);
    } catch (err) {
      if (!disposed) {
        modeMsg.textContent = errorText(err);
        paintMode(ctx.getSnapshot()?.mode || 'MONITOR');
      }
    } finally {
      busyMode = null;
      scheduleProposals(150);
    }
  }

  function paintMode(mode) {
    for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.gateMode === mode));
    root.dataset.mode = mode;
    explain.textContent = t(`core.mode.${mode}.explain`);
  }

  function syncProposalsKill() {
    propSec.dataset.kill = String(killEngaged);
    const notice = t('core.gate.proposals.kill_notice');
    propKillNotice.textContent = notice;
    propKillNotice.hidden = !killEngaged;
    for (const b of propList.querySelectorAll('button[data-proposal-action="approve"], button[data-cycle-action="approve"]')) {
      const busy = Boolean(b.closest('[data-busy="true"], [data-cycle-busy="true"]'));
      b.disabled = killEngaged || busy;
      if (killEngaged) {
        b.setAttribute('aria-disabled', 'true');
        b.title = notice;
      } else {
        b.removeAttribute('aria-disabled');
        b.removeAttribute('title');
      }
    }
  }

  function paintKill(engaged) {
    killEngaged = Boolean(engaged);
    killBtn.setAttribute('aria-pressed', String(killEngaged));
    killSec.dataset.engaged = String(killEngaged);
    killLabel.textContent = t(killEngaged ? 'core.gate.kill.release' : 'core.gate.kill.engage');
    killState.textContent = t(killEngaged ? 'core.gate.kill.on' : 'core.gate.kill.off');
    syncProposalsKill();
  }

  function selectKpi(key) {
    const changed = st.kpi !== key;
    st.kpi = key;
    for (const b of kpiButtons) b.setAttribute('aria-pressed', String(b.dataset.chartKpi === key));
    const kpi = kpis.find((k) => k.key === key) || fallbackKpi(key);
    chart?.setKpi(kpi, t(`core.kpi.${key}.long`));
    paintAxisNote(kpi);
    if (changed && chart && !prefersReduced()) {
      chartHost.animate?.([{ opacity: 0.2 }, { opacity: 1 }], { duration: 320, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
  }

  // KPI button in the dock -> this chart: select the tab, glide the chart into view and keep it
  // anchored while the proposals above it finish loading (until the reader scrolls).
  let anchorOff = null;
  function focusKpi(key, { delay = 0 } = {}) {
    if (!KPI_KEYS.includes(key) || disposed) return;
    selectKpi(key);
    anchorOff?.();
    const scroller = body;
    const target = () => {
      const top = chartSec.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
      return Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
    };
    let userMoved = false;
    const stopOnUser = () => {
      userMoved = true;
    };
    const glide = (smooth) => {
      if (disposed || userMoved) return;
      scroller.scrollTo({ top: target(), behavior: smooth && !prefersReduced() ? 'smooth' : 'auto' });
    };
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => glide(false)) : null;
    const timers = [];
    const off = () => {
      ro?.disconnect();
      for (const id of timers) clearTimeout(id);
      for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) scroller.removeEventListener(ev, stopOnUser);
      if (anchorOff === off) anchorOff = null;
    };
    anchorOff = off;
    for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) scroller.addEventListener(ev, stopOnUser, { passive: true });
    timers.push(setTimeout(() => {
      glide(true);
      // Re-anchor (instantly) only after the smooth glide has had time to land.
      timers.push(setTimeout(() => {
        glide(false);
        ro?.observe(propSec);
        ro?.observe(modeSec);
      }, prefersReduced() ? 0 : 520));
    }, delay));
    timers.push(setTimeout(off, delay + 2600));
  }

  function paintAxisNote(kpi) {
    if (!kpi?.axis) {
      axisNote.textContent = '';
      return;
    }
    const d = kpi.axis.some((v) => !Number.isInteger(v)) ? 1 : 0;
    axisNote.textContent = `${t('core.chart.axis_fixed', {
      lo: formatNumber(kpi.axis[0], { digits: d }),
      hi: formatNumber(kpi.axis[1], { digits: d }),
      unit: formatUnit(kpi.unit),
    })} · ${t('core.chart.window', { minutes: formatNumber(HISTORY_WINDOW_S / 60) })}`;
  }

  function prefersReduced() {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  function fallbackKpi(key) {
    const axes = { recovery_pct: [78, 94, '%'], p80_um: [80, 200, 'µm'], specific_energy_kwh_t: [8, 24, 'kWh/t'] };
    const [lo, hi, unit] = axes[key];
    return { key, axis: [lo, hi], unit };
  }

  // proposals ---------------------------------------------------------
  function scheduleProposals(delay = 250) {
    clearTimeout(proposalTimer);
    proposalTimer = setTimeout(loadProposals, delay);
  }

  async function loadProposals() {
    try {
      const res = await ctx.api.getProposals({ status: 'pending' });
      if (disposed) return;
      proposals = Array.isArray(res?.items) ? res.items.filter((p) => p.status === 'pending' || !p.status) : [];
      renderProposals();
    } catch {
      /* keep the previous list; the next snapshot retries */
    }
  }

  function renderProposals() {
    const mode = ctx.getSnapshot()?.mode || root.dataset.mode;
    propCount.hidden = proposals.length === 0;
    propCount.textContent = formatNumber(proposals.length);
    propSec.dataset.empty = proposals.length ? 'false' : 'true';
    if (!proposals.length) {
      const children = [h('p', { class: 'km-muted', text: t(mode === 'ADVISORY' ? 'core.gate.proposals.empty_advisory' : 'core.gate.proposals.empty_other') })];
      if (mode !== 'ADVISORY') {
        children.push(h('button', { type: 'button', class: 'km-btn km-btn--quiet', onclick: () => setMode('ADVISORY'), text: t('core.gate.proposals.switch') }));
      }
      propList.replaceChildren(...children);
      return;
    }
    const groups = new Map();
    for (const p of proposals) {
      const cid = p.km?.cycle_id || String(p.correlation_id || '').split(':')[0] || p.id;
      if (!groups.has(cid)) groups.set(cid, []);
      groups.get(cid).push(p);
    }
    const nodes = [];
    for (const [cid, items] of groups) nodes.push(cycleNode(cid, items));
    propList.replaceChildren(...nodes);
    syncProposalsKill();
    paintExpiry();
  }

  function cycleNode(cycleId, items) {
    const pred = items.find((p) => p.km?.predicted)?.km?.predicted || null;
    const expiry = h('span', { class: 'km-cycle-expiry', 'data-expires': items.reduce((min, p) => (p.expires_at && (!min || p.expires_at < min) ? p.expires_at : min), '') });
    const head = h('div', { class: 'km-cycle-head' },
      h('h4', { class: 'km-cycle-title', text: t('core.gate.cycle', { id: cycleId.replace(/^mpc-/, '') }) }),
      expiry);
    const predicted = pred
      ? h('dl', { class: 'km-cycle-pred' },
        h('div', {}, h('dt', { text: t('core.gate.cycle.d_recovery') }),
          h('dd', { 'data-tone': tone(pred.d_recovery_pct, true) }, figure(pred.d_recovery_pct, '%', { digits: 1, signed: true }))),
        h('div', {}, h('dt', { text: t('core.gate.cycle.d_energy') }),
          h('dd', { 'data-tone': tone(pred.d_specific_energy_kwh_t, false) }, figure(pred.d_specific_energy_kwh_t, 'kWh/t', { digits: 1, signed: true }))),
        h('div', { class: 'km-cycle-horizon' }, h('dt', { text: t('core.gate.cycle.predicted', { horizon: formatDuration(pred.horizon_s) }) }), h('dd')))
      : null;
    const rows = items.map((p) => proposalRow(p));
    const result = h('p', { class: 'km-inline-msg', role: 'status', 'aria-live': 'polite' });
    const approveAll = h('button', { type: 'button', class: 'km-btn km-btn--primary', 'data-cycle-action': 'approve', text: t('core.gate.cycle.approve_all') });
    const rejectAll = h('button', { type: 'button', class: 'km-btn km-btn--quiet', 'data-cycle-action': 'reject', text: t('core.gate.cycle.reject_all') });
    const node = h('article', { class: 'km-cycle', 'data-cycle-id': cycleId }, head, predicted, h('div', { class: 'km-cycle-rows' }, rows),
      h('div', { class: 'km-cycle-actions' }, approveAll, rejectAll), result);
    const act = async (approve) => {
      node.dataset.cycleBusy = 'true';
      for (const b of node.querySelectorAll('button')) b.disabled = true;
      try {
        const res = approve ? await ctx.api.approveCycle(cycleId) : await ctx.api.rejectCycle(cycleId);
        if (disposed) return;
        const outs = Array.isArray(res?.items) ? res.items : [];
        const summary = outs.map((o) => decisionMessage(o)).filter(Boolean).join(' · ');
        result.textContent = summary;
        if (summary) {
          propStatus.textContent = summary;
          propStatus.hidden = false;
        }
      } catch (err) {
        if (!disposed) result.textContent = errorText(err);
      } finally {
        node.dataset.cycleBusy = 'false';
        scheduleProposals(120);
      }
    };
    approveAll.addEventListener('click', () => act(true));
    rejectAll.addEventListener('click', () => act(false));
    return node;
  }

  function proposalRow(p) {
    const key = p.key || setpointKey(p.thing_id, p.field);
    const spMeta = (meta?.setpoints || []).find((x) => x.key === key);
    const unit = spMeta?.unit || '';
    const current = p.km?.current_value;
    const target = setpointLabel(key);
    const valueText = figureText(p.requested_value, unit);
    const approve = h('button', { type: 'button', class: 'km-btn km-btn--primary km-btn--sm', 'data-proposal-action': 'approve', 'aria-label': t('core.gate.proposal.approve_aria', { target, value: valueText }), text: t('core.gate.proposal.approve') });
    const reject = h('button', { type: 'button', class: 'km-btn km-btn--quiet km-btn--sm', 'data-proposal-action': 'reject', 'aria-label': t('core.gate.proposal.reject_aria', { target, value: valueText }), text: t('core.gate.proposal.reject') });
    const row = h('div', { class: 'km-proposal', 'data-proposal-id': p.id, 'data-setpoint-key': key },
      h('div', { class: 'km-proposal-main' },
        h('span', { class: 'km-proposal-name', text: target }),
        h('span', { class: 'km-proposal-values' },
          current != null ? figure(current, unit, { cls: 'km-fig--from' }) : null,
          current != null ? h('span', { class: 'km-arrow', 'aria-hidden': 'true' }, icon('arrow')) : null,
          figure(p.requested_value, unit, { cls: 'km-fig--to' }))),
      h('div', { class: 'km-proposal-actions' }, approve, reject));
    const act = async (ok) => {
      approve.disabled = true;
      reject.disabled = true;
      row.dataset.busy = 'true';
      try {
        const res = ok ? await ctx.api.approveProposal(p.id) : await ctx.api.rejectProposal(p.id);
        if (disposed) return;
        const msg = decisionMessage(res);
        if (msg) {
          propStatus.textContent = msg;
          propStatus.hidden = false;
          ctx.announce(msg);
        }
        const dec = res?.decision;
        if (dec) onCommand(dec);
      } catch (err) {
        if (!disposed) {
          row.dataset.busy = 'false';
          row.append(h('p', { class: 'km-inline-msg', role: 'alert', text: errorText(err) }));
        }
      } finally {
        scheduleProposals(120);
      }
    };
    approve.addEventListener('click', () => act(true));
    reject.addEventListener('click', () => act(false));
    return row;
  }

  function decisionMessage(res) {
    const dec = res?.decision;
    const p = res?.proposal;
    if (!dec && !p) return '';
    const key = dec?.key || (p ? setpointKey(p.thing_id, p.field) : '');
    const unit = (meta?.setpoints || []).find((x) => x.key === key)?.unit || '';
    const target = setpointLabel(key);
    const status = dec?.status || res?.outcome?.status;
    if (status === 'rejected_operator') return t('core.gate.proposal.done_rejected', { target });
    if (STATUS_DECISION[status] === 'applied') return t('core.gate.proposal.done_applied', { target, value: figureText(dec?.applied_value, unit) });
    if (status) return t('core.gate.proposal.done_blocked', { status: statusLabel(status) });
    return '';
  }

  function paintExpiry() {
    const now = nowFrom(ctx.getSnapshot());
    for (const span of propList.querySelectorAll('.km-cycle-expiry')) {
      const exp = Date.parse(span.dataset.expires || '');
      if (!Number.isFinite(exp)) {
        span.textContent = '';
        continue;
      }
      const left = (exp - now) / 1000;
      span.textContent = left > 0 ? t('core.gate.cycle.expires', { time: formatDuration(left) }) : t('core.gate.cycle.expired');
    }
  }

  // checks ------------------------------------------------------------
  function renderChecks(row) {
    if (!row) {
      checksCaption.textContent = t('core.gate.checks_none');
      checksList.replaceChildren(...GATE_CHECKS.map((id) => checkCell({ id, result: 'skipped', notes: null }, true)));
      checksSec.dataset.decision = '';
      return;
    }
    const checks = Array.isArray(row.checks) && row.checks.length ? row.checks : deriveGateChecks(row.status, row.clamp_notes, row.interlock_notes);
    const key = setpointKey(row.thing_id, row.field);
    checksCaption.replaceChildren(
      t('core.gate.checks_last', { target: setpointLabel(key) }), ' · ',
      h('span', { class: 'km-status', 'data-decision': STATUS_DECISION[row.status] || 'info', text: statusLabel(row.status) }));
    checksList.replaceChildren(...checks.map((c) => checkCell(c, false)));
    checksSec.dataset.decision = STATUS_DECISION[row.status] || '';
  }

  function checkCell(c, idle) {
    const result = idle ? 'idle' : c.result;
    const iconName = idle ? 'skipped' : c.result;
    const notes = describeNotes(c.notes);
    const hint = t(`core.gate.check.${c.id}.hint`);
    return h('li', { class: 'km-check', 'data-check': c.id, 'data-result': result, title: [hint, ...notes].join(' · ') },
      h('span', { class: 'km-check-icon' }, icon(iconName)),
      h('span', { class: 'km-check-label', text: t(`core.gate.check.${c.id}`) }),
      h('span', { class: 'km-check-result', text: idle ? '—' : t(`core.gate.result.${c.result}`) }));
  }

  function renderInterlocks(list) {
    const items = Array.isArray(list) ? list : [];
    interlockEmpty.hidden = items.length > 0;
    interlockList.hidden = items.length === 0;
    const sig = JSON.stringify(items.map((i) => [i.name, i.thing_id, i.observed]));
    if (interlockList.dataset.sig === sig) return;
    interlockList.dataset.sig = sig;
    interlockList.replaceChildren(...items.map((i) => interlockItem(i, meta)));
  }

  // log ---------------------------------------------------------------
  function renderLog() {
    if (!log.length) {
      logList.replaceChildren(h('li', { class: 'km-log-empty km-muted', text: t('core.gate.log.empty') }));
      return;
    }
    logList.replaceChildren(...log.slice(0, LOG_VISIBLE).map(logRow));
  }

  function logRow(row) {
    const decision = STATUS_DECISION[row.status] || 'info';
    const key = setpointKey(row.thing_id, row.field);
    const spMeta = (meta?.setpoints || []).find((x) => x.key === key);
    const unit = spMeta?.unit || '';
    let target;
    let values = null;
    if (row.status === 'mode_changed') {
      target = h('span', {}, t('core.gate.log.mode_row', { mode: modeLabel(row.mode) }),
        row.mode ? h('span', { class: 'km-mode-code', translate: 'no', text: row.mode }) : null);
    }
    else if (row.status === 'kill_switch_engaged' || row.status === 'kill_switch_released') target = t('core.gate.log.all_twins');
    else {
      target = spMeta ? setpointLabel(key) : row.thing_id === '*' ? t('core.gate.log.all_twins') : key;
      const req = row.requested_value;
      const app = row.applied_value;
      if (req != null || app != null) {
        values = h('span', { class: 'km-log-values' },
          req != null ? figure(req, unit, { cls: app != null && Math.abs(app - req) > 1e-9 ? 'km-fig--struck' : '' }) : null,
          app != null && (req == null || Math.abs(app - req) > 1e-9) ? h('span', { class: 'km-arrow', 'aria-hidden': 'true' }, icon('arrow')) : null,
          app != null && (req == null || Math.abs(app - req) > 1e-9) ? figure(app, unit) : null);
      }
    }
    const notes = describeNotes([row.interlock_notes, row.clamp_notes].filter(Boolean).join('; '));
    return h('li', { class: 'km-log-row', 'data-command-id': row.id ?? row.correlation_id, 'data-decision': decision, 'data-status': row.status },
      h('span', { class: 'km-log-time km-fig' }, h('span', { class: 'km-fig-num', text: formatClock(row.created_at) })),
      h('span', { class: 'km-log-main' },
        typeof target === 'string' ? h('span', { class: 'km-log-target', text: target }) : h('span', { class: 'km-log-target' }, target),
        values,
        h('span', { class: 'km-log-meta' },
          sourceLabel(row),
          row.status === 'mode_changed' || !row.mode ? null : ` · ${modeLabel(row.mode)}`,
          row.status === 'mode_changed' || !row.mode ? null : h('span', { class: 'km-mode-code', translate: 'no', text: row.mode }),
          notes.length ? ` · ${notes[0]}` : null)),
      h('span', { class: 'km-status', 'data-decision': decision, text: statusLabel(row.status) }));
  }

  async function loadLog() {
    try {
      const res = await ctx.api.getCommands({ limit: LOG_LIMIT });
      if (disposed) return;
      const items = Array.isArray(res?.items) ? res.items : [];
      const known = new Set(log.map((r) => r.id));
      log = [...log, ...items.filter((r) => !known.has(r.id))]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || (Number(b.id) || 0) - (Number(a.id) || 0))
        .slice(0, LOG_LIMIT * 2);
      renderLog();
      if (!lastDecision) {
        lastDecision = log.find((r) => STATUS_DECISION[r.status] && STATUS_DECISION[r.status] !== 'info') || null;
        renderChecks(lastDecision);
      }
    } catch {
      renderLog();
    }
  }

  // The chart is always drawn from server history (live + MONITOR ghost); SSE snapshots only
  // extend it. Any discontinuity (reset, scenario switch, sim advance faster than the stream
  // batches) re-seeds from /api/history so the trajectories never collapse to one sample.
  let historyLoading = false;
  let historyAgain = false;
  let lastScenario = ctx.getSnapshot()?.scenario?.id ?? null;
  async function loadHistory() {
    if (historyLoading) {
      historyAgain = true;
      return;
    }
    historyLoading = true;
    try {
      const hist = await ctx.api.getHistory(HISTORY_WINDOW_S);
      if (disposed) return;
      buffer.seed(hist);
      const snap = ctx.getSnapshot();
      if (snap) buffer.push(snap);
      chart?.update(buffer.get());
    } catch {
      /* the chart fills from the live stream */
    } finally {
      historyLoading = false;
      if (historyAgain && !disposed) {
        historyAgain = false;
        loadHistory();
      }
    }
  }

  function needsReseed(snapshot) {
    const tS = Number(snapshot.t_s);
    const scen = snapshot.scenario?.id ?? null;
    const scenChanged = scen !== lastScenario;
    lastScenario = scen;
    if (scenChanged) return true;
    const ts = buffer.get().t_s;
    if (!Number.isFinite(tS) || !ts.length) return !ts.length;
    const tail = ts[ts.length - 1];
    return tS < tail - 0.5 || tS > tail + 2;
  }

  function onCommand(decision) {
    if (disposed) return;
    const row = toAuditRow(decision);
    if (!row) return;
    const id = row.id ?? row.correlation_id;
    if (!log.some((r) => (r.id ?? r.correlation_id) === id)) {
      log.unshift(row);
      log = log.slice(0, LOG_LIMIT * 2);
      renderLog();
    }
    if (STATUS_DECISION[row.status] && STATUS_DECISION[row.status] !== 'info') {
      lastDecision = row;
      renderChecks(row);
    }
    if (row.proposal_id || row.status === 'pending_approval') scheduleProposals(200);
  }

  function update(snapshot) {
    if (!snapshot || disposed) return;
    if (!busyMode && snapshot.mode && snapshot.mode !== root.dataset.mode) {
      paintMode(snapshot.mode);
      renderProposals();
    }
    if (!killBtn.hasAttribute('aria-busy')) paintKill(!!snapshot.kill_switch?.engaged);
    renderInterlocks(snapshot.gate?.active_interlocks);
    const pending = Number(snapshot.gate?.pending_proposals ?? 0);
    if (pending !== proposals.length) scheduleProposals(300);
    paintExpiry();
    const reseed = needsReseed(snapshot);
    buffer.push(snapshot);
    chart?.update(buffer.get());
    if (reseed) loadHistory();
  }

  // ---------------------------------------------------------------- initial paint
  const snap = ctx.getSnapshot();
  paintMode(snap?.mode || 'MONITOR');
  paintKill(!!snap?.kill_switch?.engaged);
  renderInterlocks(snap?.gate?.active_interlocks || []);
  renderChecks(null);
  renderProposals();
  renderLog();
  if (snap) buffer.push(snap);
  const kpi0 = kpis.find((k) => k.key === st.kpi) || fallbackKpi(st.kpi);
  chart = renderTrajectoryChart(chartHost, { history: buffer.get(), kpi: kpi0, windowS: HISTORY_WINDOW_S, kpiLabel: t(`core.kpi.${st.kpi}.long`), labelMark: (m) => markLabel(meta, m) });
  paintAxisNote(kpi0);
  loadProposals();
  loadLog();
  loadHistory();

  return {
    update,
    onCommand,
    focusKpi,
    onProposal() {
      scheduleProposals(150);
    },
    dispose() {
      disposed = true;
      anchorOff?.();
      clearTimeout(proposalTimer);
      chart?.dispose();
    },
  };
}

function tone(delta, higherIsBetter) {
  if (!Number.isFinite(delta) || Math.abs(delta) < 1e-9) return 'neutral';
  return (delta > 0) === higherIsBetter ? 'good' : 'bad';
}

function markLabel(meta, mark) {
  if (mark.kind === 'mode') return modeLabel(mark.value);
  if (mark.kind === 'kill_switch') return mark.value ? t('core.chart.mark.kill_on') : t('core.chart.mark.kill_off');
  if (mark.kind === 'scenario') return scenarioLabel(meta, mark.value);
  return null;
}

// ============================================================================ thread

export function renderThread(body, ctx) {
  const st = ctx.state;
  if (!st.expanded) st.expanded = [];
  const meta = ctx.getMeta();
  const root = h('div', { class: 'km-thread' });
  body.append(root);
  let disposed = false;
  let thread = null;
  let refetchTimer = 0;
  const expanded = new Set(st.expanded);

  const metaLine = h('p', { class: 'km-meta' });
  const graphHost = h('div', { class: 'km-thread-graph' });
  const empty = h('p', { class: 'km-prose km-thread-empty', hidden: true, text: t('core.thread.empty') });
  const details = h('div', { class: 'km-thread-details', 'aria-live': 'polite' });
  const validateBtn = h('button', { type: 'button', id: 'km-thread-validate', class: 'km-btn km-btn--primary' }, icon('shield'), h('span', { text: t('core.thread.validate') }));
  const validateOut = h('div', { class: 'km-validate', role: 'status', 'aria-live': 'polite' });
  const legend = h('p', { class: 'km-thread-legend' },
    h('span', { class: 'km-legend-title', text: t('core.thread.legend') }),
    ...['design', 'operations', 'validation', 'maintenance'].map((stage) => h('span', { class: 'km-legend-item' },
      h('span', { class: 'km-stage-swatch', 'data-stage': stage, 'aria-hidden': 'true' }), t(`core.thread.stage.${stage}`))));
  root.append(metaLine, graphHost, legend, empty, details,
    h('div', { class: 'km-thread-validate' }, validateBtn, validateOut));

  validateBtn.addEventListener('click', async () => {
    if (!thread?.thread_id) return;
    validateBtn.disabled = true;
    validateOut.dataset.state = 'busy';
    validateOut.textContent = t('core.thread.validating');
    try {
      const res = await ctx.api.validateThread(thread.thread_id);
      if (disposed) return;
      const broken = Number(res?.brokenLinks ?? 0);
      validateOut.dataset.state = broken > 0 ? 'broken' : 'ok';
      validateOut.replaceChildren(
        h('strong', { class: 'km-validate-title' }, icon(broken > 0 ? 'fail' : 'pass'), t(broken > 0 ? 'core.thread.valid_broken' : 'core.thread.valid_ok')),
        h('span', { class: 'km-validate-counts', text: t('core.thread.valid_counts', {
          checked: formatNumber(res?.checkedLinks ?? 0),
          valid: formatNumber(res?.validLinks ?? 0),
          broken: formatNumber(broken),
        }) }),
        h('span', { class: 'km-validate-time', text: t('core.thread.validated_at', { time: formatClock(res?.validatedAt || new Date()) }) }));
    } catch (err) {
      if (disposed) return;
      validateOut.dataset.state = 'error';
      validateOut.textContent = errorText(err);
    } finally {
      validateBtn.disabled = false;
    }
  });

  async function load() {
    if (!thread) graphHost.replaceChildren(loadingBlock());
    try {
      const next = await ctx.api.getThread('current');
      if (disposed) return;
      thread = next;
      draw();
    } catch (err) {
      if (!disposed && !thread) graphHost.replaceChildren(errorBlock(err, load));
    }
  }

  function scheduleRefetch(delay = 600) {
    clearTimeout(refetchTimer);
    refetchTimer = setTimeout(load, delay);
  }

  function nodeSub(node) {
    const m = node.meta || {};
    const ref = String(node.store_ref || '');
    const tail = ref.includes(':') ? ref.slice(ref.indexOf(':') + 1) : ref;
    switch (node.kind) {
      case 'dtp_flowsheet': return 'v1';
      case 'disturbance': return scenarioLabel(meta, m.scenario_id || thread?.scenario_id);
      case 'mpc_proposal': return `#${tail.replace(/^mpc-0*/, '')}`;
      case 'gate_decision': {
        const status = m.status || m.gate_status;
        return status ? t(`core.decision.${STATUS_DECISION[status] || 'info'}`) : tail;
      }
      case 'opcua_command': {
        const key = m.key || (m.node_id ? String(m.node_id).replace(/^ns=\d+;s=shatyrkul\./, '') : '');
        const label = key ? setpointLabel(key) : '';
        return label && !label.includes('.') ? label : tail.split('@')[0].replace(/^ns=\d+;s=shatyrkul\./, '');
      }
      default: return tail;
    }
  }

  function draw() {
    if (!thread) return;
    const nodes = Array.isArray(thread.nodes) ? thread.nodes : [];
    const edges = Array.isArray(thread.edges) ? thread.edges : [];
    const linkCount = Array.isArray(thread.links) ? thread.links.length : edges.length;
    const started = thread.nodes?.find((n) => n.kind === 'disturbance')?.created_at || nodes[0]?.created_at;
    metaLine.replaceChildren(...[
      h('span', { text: scenarioLabel(meta, thread.scenario_id) }),
      h('span', { class: 'km-meta-sep', 'aria-hidden': 'true', text: '·' }),
      h('span', { text: tn('core.thread.links', linkCount) }),
      started ? h('span', { class: 'km-meta-sep', 'aria-hidden': 'true', text: '·' }) : null,
      started ? h('span', {}, `${t('core.thread.node.time')} `, h('span', { class: 'km-fig-num', text: formatClock(started) })) : null,
    ].filter(Boolean));
    empty.hidden = edges.length > 1;

    const width = Math.max(300, Math.round(graphHost.clientWidth || body.clientWidth - 32 || 352));
    const pad = 4;
    const gap = 8;
    const rowGap = 24;
    const byKind = new Map();
    for (const n of nodes) {
      if (!byKind.has(n.kind)) byKind.set(n.kind, []);
      byKind.get(n.kind).push(n);
    }
    for (const list of byKind.values()) list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

    // Lay the graph out at the widest node size whose labels fit (measured, never ellipsized):
    // 4 columns first, then 3 / 2; subtitles wrap to at most 2 lines and rows grow to fit.
    const fontFamily = getComputedStyle(graphHost).fontFamily || 'sans-serif';
    const place = (cols, hardWrap) => {
      const nodeW = Math.floor((width - pad * 2 - gap * (cols - 1)) / cols);
      const avail = nodeW - 16;
      let fits = true;
      const fit = (text, size, weight) => {
        if (measureText(text, size, weight, fontFamily) > avail) fits = false;
      };
      const items = [];
      const itemOfKey = new Map();
      let y = pad + 2;
      for (const row of THREAD_ROWS) {
        const rowItems = [];
        const maint = byKind.get('maintenance_order') || [];
        for (const kind of row) {
          const list = byKind.get(kind) || [];
          if (!list.length) {
            if (kind !== 'maintenance_order') rowItems.push({ type: 'ghost', kind });
            continue;
          }
          const slots = kind === 'mpc_proposal' && maint.length ? cols - 1 : cols;
          const isOpen = expanded.has(kind);
          if (isOpen || list.length <= slots) {
            for (const n of list) rowItems.push({ type: 'node', kind, node: n });
            if (isOpen && list.length > slots) rowItems.push({ type: 'collapse', kind });
          } else {
            const shown = list.slice(0, slots - 1);
            for (const n of shown) rowItems.push({ type: 'node', kind, node: n });
            const rest = list.slice(slots - 1);
            rowItems.push({ type: 'chip', kind, count: rest.length, keys: rest.map((n) => n.key) });
          }
        }
        for (const it of rowItems) {
          if (it.type === 'ghost') fit(t(`core.thread.kind_short.${it.kind}`), 11, 400);
          else if (it.type === 'chip') fit(t('core.thread.more', { n: formatNumber(it.count) }), 11, 500);
          else if (it.type === 'collapse') fit(t('core.thread.collapse'), 11, 500);
          else {
            fit(t(`core.thread.kind_short.${it.kind}`), 11, 600);
            const lines = wrapText(nodeSub(it.node), avail, 10.5, 400, fontFamily, hardWrap);
            if (!lines || lines.length > 2) fits = false;
            it.lines = lines || [nodeSub(it.node)];
          }
        }
        for (let i = 0; i < rowItems.length; i += cols) {
          const line = rowItems.slice(i, i + cols);
          const lineW = line.length * nodeW + (line.length - 1) * gap;
          const maxLines = Math.max(1, ...line.map((it) => (it.lines ? it.lines.length : 1)));
          const nodeH = 38 + (maxLines - 1) * 13;
          let x = Math.round((width - lineW) / 2);
          for (const it of line) {
            Object.assign(it, { x, y, w: nodeW, h: nodeH });
            if (it.type === 'node') itemOfKey.set(it.node.key, it);
            if (it.type === 'chip') for (const k of it.keys) itemOfKey.set(k, it);
            items.push(it);
            x += nodeW + gap;
          }
          y += nodeH + rowGap;
        }
      }
      return { fits, items, itemOfKey, nodeW, height: y - rowGap + pad + 2 };
    };
    let layout = null;
    for (const cols of [4, 3, 2]) {
      layout = place(cols, false);
      if (layout.fits) break;
    }
    if (!layout.fits) layout = place(2, true);
    const { items, itemOfKey, height } = layout;

    const svg = s('svg', { class: 'km-thread-svg', viewBox: `0 0 ${width} ${height}`, width, height, role: 'group', 'aria-label': t('core.thread.aria') });
    const defs = s('defs', {}, s('marker', { id: 'km-thread-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
      s('path', { d: 'M0 0L8 4L0 8z', class: 'km-thread-arrowhead' })));
    svg.append(defs);

    // Ghost spine: dashed connector between consecutive rows so the chain reads even when empty.
    const spine = s('g', { class: 'km-thread-spine' });
    const rowAnchors = [];
    for (const row of THREAD_ROWS) {
      const it = items.find((x) => x.kind === row[0]);
      if (it) rowAnchors.push(it);
    }
    for (let i = 1; i < rowAnchors.length; i += 1) {
      const a = rowAnchors[i - 1];
      const b = rowAnchors[i];
      if (a.type === 'node' && b.type === 'node') continue;
      spine.append(s('line', { x1: width / 2, x2: width / 2, y1: a.y + a.h, y2: b.y, class: 'km-thread-spine-line' }));
    }
    svg.append(spine);

    const edgeG = s('g', { class: 'km-thread-edges' });
    const seen = new Set();
    const selected = st.selected;
    for (const e of edges) {
      const a = itemOfKey.get(e.source);
      const b = itemOfKey.get(e.target);
      if (!a || !b || a === b) continue;
      const sig = `${items.indexOf(a)}>${items.indexOf(b)}`;
      const active = selected && (e.source === selected || e.target === selected);
      if (seen.has(sig) && !active) continue;
      seen.add(sig);
      const sx = a.x + a.w / 2;
      const sy = a.y + a.h;
      const tx = b.x + b.w / 2;
      const ty = b.y;
      const dy = Math.max(10, (ty - sy) / 2);
      edgeG.append(s('path', {
        d: `M${sx} ${sy}C${sx} ${sy + dy} ${tx} ${ty - dy} ${tx} ${ty - 1}`,
        class: `km-thread-edge${active ? ' is-active' : ''}`,
        'data-relation': e.relation_type,
        'marker-end': 'url(#km-thread-arrow)',
      }));
    }
    svg.append(edgeG);

    const nodeG = s('g', { class: 'km-thread-nodes' });
    for (const it of items) {
      if (it.type === 'ghost') {
        nodeG.append(s('g', { class: 'km-thread-ghost', 'aria-hidden': 'true' },
          s('rect', { x: it.x + 0.5, y: it.y + 0.5, width: it.w - 1, height: it.h - 1, rx: 3 }),
          s('text', { x: it.x + it.w / 2, y: it.y + it.h / 2 + 4, 'text-anchor': 'middle', 'font-size': 11 }, t(`core.thread.kind_short.${it.kind}`))));
        continue;
      }
      if (it.type === 'chip' || it.type === 'collapse') {
        const label = it.type === 'chip' ? t('core.thread.more', { n: formatNumber(it.count) }) : t('core.thread.collapse');
        const g = s('g', {
          class: 'km-thread-chip',
          tabindex: 0,
          role: 'button',
          'aria-expanded': String(it.type === 'collapse'),
          'aria-label': `${t(`core.thread.kind.${it.kind}`)}: ${label}`,
        },
        s('rect', { x: it.x + 0.5, y: it.y + 0.5, width: it.w - 1, height: it.h - 1, rx: 3 }),
        s('text', { x: it.x + it.w / 2, y: it.y + it.h / 2 + 4, 'text-anchor': 'middle', 'font-size': 11 }, label));
        const toggle = () => {
          if (expanded.has(it.kind)) expanded.delete(it.kind);
          else expanded.add(it.kind);
          st.expanded = Array.from(expanded);
          draw();
        };
        g.addEventListener('click', toggle);
        g.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            toggle();
          }
        });
        nodeG.append(g);
        continue;
      }
      const n = it.node;
      const isSel = selected === n.key;
      const fullSub = nodeSub(n);
      const g = s('g', {
        class: `km-thread-node${isSel ? ' is-selected' : ''}`,
        'data-thread-node': n.key,
        'data-kind': n.kind,
        'data-stage': n.stage,
        tabindex: 0,
        role: 'button',
        'aria-pressed': String(isSel),
        'aria-label': t('core.thread.node.aria', { kind: t(`core.thread.kind.${n.kind}`), ref: fullSub }),
      },
      s('rect', { x: it.x + 0.5, y: it.y + 0.5, width: it.w - 1, height: it.h - 1, rx: 3 }),
      s('text', { x: it.x + 8, y: it.y + 15, class: 'km-thread-node-kind', 'font-size': 11 }, t(`core.thread.kind_short.${n.kind}`)),
      s('text', { x: it.x + 8, y: it.y + 29, class: 'km-thread-node-sub', 'font-size': 10.5 },
        ...(it.lines || [fullSub]).map((line, i) => s('tspan', { x: it.x + 8, dy: i ? 13 : null }, line))),
      s('title', {}, `${t(`core.thread.kind.${n.kind}`)}: ${fullSub}`));
      const select = () => {
        st.selected = st.selected === n.key ? null : n.key;
        draw();
        const again = graphHost.querySelector(`[data-thread-node="${cssEscape(n.key)}"]`);
        again?.focus({ preventScroll: true });
      };
      g.addEventListener('click', select);
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          select();
        }
      });
      nodeG.append(g);
    }
    svg.append(nodeG);
    graphHost.replaceChildren(svg);
    renderDetails(nodes, edges);
  }

  function renderDetails(nodes, edges) {
    const key = st.selected;
    const node = key ? nodes.find((n) => n.key === key) : null;
    if (!node) {
      st.selected = null;
      details.replaceChildren(h('p', { class: 'km-muted', text: t('core.thread.select_hint') }));
      return;
    }
    const rows = [
      [t('core.thread.node.stage'), h('span', { text: t(`core.thread.stage.${node.stage}`) })],
      [t('core.thread.node.twin'), h('button', { type: 'button', class: 'km-linkbtn', onclick: () => ctx.openDrawer('passport', { thingId: node.twin_id }), text: twinName(meta, node.twin_id) })],
      [t('core.thread.node.ref'), h('span', { class: 'km-ref', translate: 'no', text: node.store_ref || '—' })],
      [t('core.thread.node.time'), h('span', { class: 'km-fig-num', text: formatClock(node.created_at) })],
    ];
    const m = node.meta || {};
    for (const k of THREAD_META_KEYS) {
      if (m[k] == null || m[k] === '' || typeof m[k] === 'object') continue;
      // An MPC proposal carries the solver status, not a gate decision.
      const labelKey = k === 'status' && node.kind === 'mpc_proposal' ? 'solver_status' : k;
      rows.push([t(`core.thread.metakey.${labelKey}`), metaValueNode(k, m[k], m.key)]);
    }
    const relList = (dir) => edges
      .filter((e) => (dir === 'in' ? e.target === key : e.source === key))
      .map((e) => {
        const other = nodes.find((n) => n.key === (dir === 'in' ? e.source : e.target));
        if (!other) return null;
        return h('li', {}, h('button', {
          type: 'button',
          class: 'km-linkbtn',
          onclick: () => {
            st.selected = other.key;
            draw();
          },
          text: t(`core.thread.kind.${other.kind}`),
        }), h('span', { class: 'km-rel-type', text: ` · ${t(`core.thread.rel.${e.relation_type}`)}` }));
      })
      .filter(Boolean);
    const ins = relList('in');
    const outs = relList('out');
    details.replaceChildren(...[
      h('h4', { class: 'km-subtitle', text: t(`core.thread.kind.${node.kind}`) }),
      h('dl', { class: 'km-sheet km-sheet--compact' }, ...rows.map(([label, value]) => h('div', { class: 'km-sheet-row' }, h('dt', { text: label }), h('dd', {}, value)))),
      ins.length ? h('div', { class: 'km-thread-rel' }, h('h5', { text: t('core.thread.node.in') }), h('ul', {}, ins)) : null,
      outs.length ? h('div', { class: 'km-thread-rel' }, h('h5', { text: t('core.thread.node.out') }), h('ul', {}, outs)) : null,
    ].filter(Boolean));
  }

  function metaValueNode(k, v, unitKey) {
    if (k === 'scenario_id') return h('span', { text: scenarioLabel(meta, v) });
    if (k === 'status') return h('span', { class: 'km-status', 'data-decision': STATUS_DECISION[v] || 'info', text: statusLabel(v) });
    if (k === 'key') return h('span', { text: setpointLabel(v) });
    if (k === 'mode') return h('span', { text: String(v) });
    if (k === 'actor') return h('span', { translate: 'no', text: String(v) });
    if (k === 't_s') return h('span', { class: 'km-fig-num', text: formatDuration(v) });
    if (k === 'rul_h') return figure(v, 'h');
    if (k === 'vib_mm_s') return figure(v, 'mm/s');
    if (k === 'd_recovery_pct') return figure(v, '%', { digits: 1, signed: true });
    if (k === 'd_specific_energy_kwh_t') return figure(v, 'kWh/t', { digits: 1, signed: true });
    if (typeof v === 'number') {
      const unit = (meta?.setpoints || []).find((x) => x.key === unitKey)?.unit || '';
      return figure(v, unit);
    }
    return h('span', { class: 'km-ref', translate: 'no', text: String(v) });
  }

  load();
  // Re-measure once webfonts are in: node widths are laid out from real glyph metrics.
  document.fonts?.ready?.then(() => {
    measureCache.clear();
    if (!disposed) draw();
  });
  return {
    update(snapshot) {
      if (!snapshot || !thread) return;
      const tid = snapshot.scenario?.thread_id;
      if (tid && tid !== thread.thread_id) scheduleRefetch(200);
    },
    onThread(evt) {
      scheduleRefetch(evt?.thread_id && thread && evt.thread_id !== thread.thread_id ? 150 : 500);
    },
    dispose() {
      disposed = true;
      clearTimeout(refetchTimer);
    },
  };
}

function cssEscape(value) {
  return window.CSS?.escape ? window.CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&');
}

// ============================================================================ about

export function renderAbout(body) {
  const sheet = (rows) => h('dl', { class: 'km-sheet' }, ...rows.map(([label, value, mono]) =>
    h('div', { class: 'km-sheet-row' }, h('dt', {}, h('span', { class: 'km-sheet-label', text: label })), h('dd', { class: mono ? 'km-dd-mono' : '' }, value))));
  const countValue = (key, n) => {
    const tpl = t(key);
    const [before, after = ''] = tpl.split('{n}');
    return h('span', {}, before, h('span', { class: 'km-fig-num', text: n }), after);
  };
  const link = (href, labelKey) => h('li', {},
    h('a', { href: `https://${href}`, target: '_blank', rel: 'noopener noreferrer', class: 'km-link-ext', translate: 'no' }, h('span', { text: href }), icon('external')),
    h('span', { class: 'km-link-note', text: t(labelKey) }));

  const lab = h('section', { class: 'km-section' },
    h('div', { class: 'km-section-head' }, h('h3', { class: 'km-section-title', translate: 'no', text: t('core.about.lab.title') })),
    h('p', { class: 'km-meta', text: t('core.about.lab.org') }),
    h('p', { class: 'km-prose', text: t('core.about.lab.team') }),
    sheet([
      [t('core.about.fact.compute'), countValue('core.about.fact.compute.value', '18')],
      [t('core.about.fact.patents'), h('span', { class: 'km-fig-num', text: '10+' }), true],
      [t('core.about.fact.certificates'), h('span', { class: 'km-fig-num', text: '12' }), true],
      [t('core.about.fact.pilot'), countValue('core.about.fact.pilot.value', '19')],
      [t('core.about.fact.live'), h('span', {}, h('a', { href: 'https://hydro.egiz.net', target: '_blank', rel: 'noopener noreferrer', translate: 'no', text: 'hydro.egiz.net' }), h('span', { class: 'km-link-note', text: ` · ${t('core.about.fact.live.value')}` }))],
      [t('core.about.fact.license'), h('span', { translate: 'no', text: 'MIT / Apache 2.0' })],
    ]));

  const plant = h('section', { class: 'km-section' },
    h('div', { class: 'km-section-head' },
      h('h3', { class: 'km-section-title', text: t('core.about.plant.title') }),
      h('span', { class: 'km-badge km-badge--published', text: t('core.badge.published') })),
    h('p', { class: 'km-meta', text: t('core.about.plant.place') }),
    sheet([
      [t('core.about.plant.deposits'), h('span', { text: t('core.about.plant.deposits.value') })],
      [t('core.about.plant.launch'), h('span', { text: t('core.about.plant.launch.value') })],
      [t('core.about.plant.ore'), h('span', { class: 'km-fig-num', text: t('core.about.plant.ore.value') }), true],
      [t('core.about.plant.conc'), h('span', { class: 'km-fig-num', text: t('core.about.plant.conc.value') }), true],
    ]),
    h('p', { class: 'km-footnote', text: t('core.about.plant.source') }));

  const honesty = h('section', { class: 'km-section' },
    h('div', { class: 'km-section-head' }, h('h3', { class: 'km-section-title', text: t('core.about.honesty.title') }), simBadge()),
    h('p', { class: 'km-prose', text: t('core.about.honesty.body') }));

  const offer = (id, titleKey, bodyKey, points) => h('article', { class: 'km-offer', 'data-offer': id },
    h('h4', { class: 'km-offer-title', text: t(titleKey) }),
    h('p', { class: 'km-prose', text: t(bodyKey) }),
    h('ul', { class: 'km-offer-points' }, ...points.map((k) => h('li', {}, icon('pass'), h('span', { text: t(k) })))));
  const start = h('section', { class: 'km-section km-section--start', id: 'km-about-start' },
    h('div', { class: 'km-section-head' }, h('h3', { class: 'km-section-title', text: t('core.about.start.title') })),
    h('div', { class: 'km-offers' },
      offer('pilot', 'core.about.pilot.title', 'core.about.pilot.body', ['core.about.pilot.point1', 'core.about.pilot.point2']),
      offer('training', 'core.about.training.title', 'core.about.training.body', ['core.about.training.point1', 'core.about.training.point2'])));

  const open = h('section', { class: 'km-section' },
    h('div', { class: 'km-section-head' }, h('h3', { class: 'km-section-title', text: t('core.about.open.title') })),
    h('p', { class: 'km-prose', text: t('core.about.open.body') }),
    h('ul', { class: 'km-links' },
      link('openegiz.kz', 'core.about.link.openegiz'),
      link('digitalegiz.kz', 'core.about.link.digitalegiz'),
      link('hydro.egiz.net', 'core.about.link.hydro'),
      link('kazakhmys.egiz.net', 'core.about.link.kazakhmys')));

  body.append(h('div', { class: 'km-about' }, start, honesty, lab, plant, open));
  return { dispose() {} };
}

/** Entry point app.js resolves on the contract module `/js/drawer.js` (import-map alias). */
export const createDrawer = createDrawerHost;

export const RENDERERS = {
  passport: renderPassport,
  gate: renderGate,
  thread: renderThread,
  about: renderAbout,
};
