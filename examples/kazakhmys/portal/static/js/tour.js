/**
 * Seven-chapter executive tour (V2_EXPERIENCE_CONTRACT.md §10): Kazakhstan -> the Shatyrkul–
 * Zhaisan cluster -> the maquette assembling itself -> hard ore without the loop -> the closed
 * loop through the Safety Gate -> energy and pump health -> the ISO 23247 Digital Thread and
 * how to start.
 *
 * Strictly manual: Back / Next, chapter dots, Left / Right arrows and Esc. Nothing advances on
 * a timer. Scenes 1-6 live in one calm bottom plate (`#km-showcase-dock`); scene 7 is the
 * centred closing plate (`#km-closing`). The tour drives the shell (view, camera, spotlight,
 * pin focus, scenario, mode) and never opens a drawer. Live figures carry the СИМ badge.
 */

import { formatNumber, formatUnit, unitJoiner, getLang } from './i18n.js';
import { createHistoryBuffer, renderTrajectoryChart } from './charts.js';
import { DUR, wait, animateCounter, prefersReducedMotion } from './motion.js';

const DONE_KEY = 'openegiz_km_tour_done';
const NS = 'org.openegiz.shatyrkul';
const T = (id) => `${NS}:${id}`;
const CHART_KPI = 'recovery_pct';
const CHART_LEAD_S = 0; // both series start together at the switch to AUTO, then diverge
const CHART_WINDOW_S = 72;

/**
 * Scene table. `prep` names the simulator state a scene needs; prepared states are cached
 * per tour run so Back / Next never rewind the clock unless the scene asks for a clean reset.
 */
export const SCENES = [
  { id: 'sites', view: 'map', map: 'overview' },
  { id: 'cluster', view: 'map', map: 'cluster' },
  { id: 'assembly', view: 'plant', camera: 'overview', pins: ['mill', 'flotation'], spotlight: null, prep: 'normal' },
  {
    id: 'hard_ore', view: 'plant', camera: 'mill', pins: ['ore', 'mill'], prep: 'hard_ore',
    spotlight: ['Crusher_01', 'FeedConveyor_01', 'Mill_01', 'Mill_01_Drum', 'Mill_01_Drive', 'FlotationBank_01', 'FlotationFroth_01'],
  },
  {
    id: 'auto_gate', view: 'plant', camera: 'safetyGate', pins: ['gate', 'flotation'], prep: 'auto',
    spotlight: ['FeedbackConduit_01', 'FeedConveyor_01', 'WaterPipe_Makeup', 'SlurryPump_01', 'ReagentDoser_01', 'AirHeader_Flotation', 'FlotationBank_01'],
  },
  {
    id: 'energy', view: 'plant', camera: 'energy', pins: ['pump', 'power'], prep: 'pump',
    spotlight: ['SlurryPump_01', 'Sump_01', 'PowerBus_01', 'Mill_01_Drive'],
  },
  { id: 'closing', view: 'plant', camera: 'overview', pins: [], spotlight: null, sweep: true },
];

// Digital Thread chain on the closing plate (7 links, lineage order).
const CHAIN = ['dtp_flowsheet', 'ore_lot', 'disturbance', 'mpc_proposal', 'gate_decision', 'opcua_command', 'lab_assay'];

function storageGet(key) {
  try {
    return window.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // Storage can be blocked; the tour still works for this visit.
  }
}

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
};

const svgIcon = (id, cls = 'km-icon') => {
  const NSV = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NSV, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NSV, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * @param {{root: HTMLElement, closing: HTMLElement, shell: object, store: object, api: object, t: Function}} deps
 */
export function createTour({ root, closing, shell, store, api, t }) {
  const titleEl = root?.querySelector('#km-sd-title');
  const bodyEl = root?.querySelector('#km-sd-body');
  const sideEl = root?.querySelector('#km-sd-side');
  const dotsEl = root?.querySelector('#km-sd-dots');
  const countEl = root?.querySelector('#km-sd-count');
  const buttons = {
    prev: root?.querySelector('[data-tour-action="prev"]'),
    next: root?.querySelector('[data-tour-action="next"]'),
    skip: root?.querySelector('[data-tour-action="skip"]'),
  };

  let active = false;
  let step = 0;
  let token = 0;
  let prepared = null; // simulator state prepared in this run: null | 'normal' | 'hard_ore' | 'auto' | 'pump' | 'power'
  let autoAtS = null; // sim time of the switch to AUTO (scene 5 chart origin)
  let chart = null;
  let chartBuf = null;
  let chartLoading = false;
  let prepInFlight = 0;
  let prefetchedHist = null;
  let threadKinds = new Set();
  let hideTimer = 0;
  let closingTimer = 0;
  const offs = [];

  const tr = (key, fallback = '') => {
    const v = t(key);
    return v && v !== key ? v : fallback;
  };
  const stage = () => window.KM?.stage || null;
  const map = () => window.KM?.map || null;
  const snap = () => store.get()?.snapshot || null;
  const meta = () => store.get()?.meta || {};
  const standalone = () => (meta().backend || snap()?.backend) === 'standalone';

  // ---- formatting --------------------------------------------------------------------------

  const fmt = (v, digits = 0, signed = false) => formatNumber(v, { digits, signed });

  /** dd with a mono figure (counting) and a mono unit; words never go into mono. */
  function figure(key, label, { value = null, digits = 0, unit = '', signed = false, tone = null, sim = true, approx = false } = {}) {
    const dt = el('dt', {}, el('span', { class: 'km-sd-fig-label' }, label));
    if (sim) dt.append(el('abbr', { class: 'km-sd-badge', title: tr('core.badge.sim_hint') }, tr('core.badge.sim', 'СИМ')));
    const numEl = el('span', { class: 'km-num', 'data-counter': key });
    const dd = el('dd', { 'data-tone': tone });
    if (approx) dd.append(el('span', { class: 'km-sd-approx', 'aria-hidden': 'true' }, '~'));
    dd.append(numEl);
    if (unit) dd.append(document.createTextNode(unitJoiner(unit)), el('span', { class: 'km-unit' }, formatUnit(unit) || unit));
    setCounter(numEl, value, { digits, signed, animate: false });
    return el('div', { class: 'km-sd-figure', 'data-figure': key }, dt, dd);
  }

  function setCounter(numEl, value, { digits = 0, signed = false, animate = true } = {}) {
    if (!numEl) return;
    const v = num(value);
    if (v === null) {
      numEl.textContent = '—';
      delete numEl.dataset.countValue;
      return;
    }
    const format = (x) => fmt(x, digits, signed);
    void animateCounter(numEl, v, { format, duration: animate ? DUR.counter : 0 });
  }

  function updateFigure(key, value, { digits = 0, signed = false, tone } = {}) {
    const fig = sideEl?.querySelector(`[data-figure="${key}"]`);
    if (!fig) return;
    const numEl = fig.querySelector('[data-counter]');
    // Count only meaningful moves (a scene switch, a sim advance); a 1 Hz drift updates in place so
    // the figure always matches the pin and the drawer showing the same quantity.
    const prev = Number(numEl?.dataset.countValue);
    const v = num(value);
    const big = v !== null && Number.isFinite(prev) && Math.abs(v - prev) > Math.max(Math.abs(prev) * 0.02, 10 ** -digits * 3);
    setCounter(numEl, value, { digits, signed, animate: big });
    if (tone !== undefined) {
      const dd = fig.querySelector('dd');
      if (tone) dd.dataset.tone = tone;
      else delete dd.dataset.tone;
    }
  }

  const note = (text) => el('p', { class: 'km-sd-note' }, text);

  // ---- scene side slots --------------------------------------------------------------------

  function liveValues(id) {
    const s = snap() || {};
    const k = s.kpis || {};
    if (id === 'hard_ore') {
      const wi = num(s.twins?.[T('ore-blend-current')]?.bond_wi_kwh_t);
      return {
        bond_wi: { value: wi, digits: 1, tone: wi !== null && wi > 14 ? 'bad' : null },
        p80: { value: num(k.p80_um?.live), digits: 0 },
        recovery: { value: num(k.recovery_pct?.live), digits: 1 },
      };
    }
    if (id === 'auto_gate') {
      const d = num(k.recovery_pct?.delta);
      const dp = num(k.p80_um?.delta);
      return {
        recovery_delta: { value: d, digits: 1, signed: true, tone: d === null ? null : d >= 0.3 ? 'good' : d <= -0.3 ? 'bad' : null },
        p80_delta: { value: dp, digits: 0, signed: true, tone: dp === null ? null : dp <= -3 ? 'good' : dp >= 3 ? 'bad' : null },
      };
    }
    if (id === 'energy') {
      const pump = s.twins?.[T('pump-01')] || {};
      const vib = num(pump.pump_vib_mm_s ?? s.diagnostics?.pump_bearing?.vib_mm_s);
      const rul = num(s.diagnostics?.pump_bearing?.rul_h ?? pump.pump_rul_h);
      const sp = s.setpoints?.['pump-01.speed_sp_rpm'];
      const e = num(k.specific_energy_kwh_t?.live);
      return {
        vibration: { value: vib, digits: 1, tone: vib !== null && vib >= 4.5 ? 'bad' : null },
        rul: { value: rul, digits: 0, tone: rul !== null && rul < 2000 ? 'caution' : null },
        speed_cap: { value: num(sp?.effective_max), digits: 0, tone: sp?.derated ? 'caution' : null },
        energy: { value: e, digits: 1 },
      };
    }
    return {};
  }

  function toggle(kind, options, current) {
    const group = el('div', { class: 'km-sd-toggle', role: 'radiogroup', 'aria-label': tr(`tour.toggle.${kind}.aria`) });
    for (const o of options) {
      const on = o.value === current;
      const b = el('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': on ? 'true' : 'false',
        [kind === 'mode' ? 'data-tour-mode' : 'data-tour-scenario']: o.value,
      }, el('span', {}, o.label));
      b.addEventListener('click', () => onToggle(kind, o.value));
      group.append(b);
    }
    return group;
  }

  function syncToggles() {
    const s = snap();
    for (const b of sideEl?.querySelectorAll('[data-tour-mode]') || []) {
      b.setAttribute('aria-checked', b.dataset.tourMode === s?.mode ? 'true' : 'false');
    }
    for (const b of sideEl?.querySelectorAll('[data-tour-scenario]') || []) {
      b.setAttribute('aria-checked', b.dataset.tourScenario === s?.scenario?.id ? 'true' : 'false');
    }
  }

  function renderSide(id) {
    disposeChart();
    if (!sideEl) return;
    const parts = [];
    const m = meta();
    if (id === 'sites') {
      const n = (store.get()?.sites?.features || []).length || 5;
      parts.push(el('dl', { class: 'km-sd-figures' },
        figure('plants', tr('tour.sites.fig.plants'), { value: n, sim: false }),
        figure('pilot', tr('tour.sites.fig.pilot'), { value: 1, sim: false })));
    } else if (id === 'cluster') {
      const facts = m.facts || {};
      const plant = facts.plant || facts;
      const ore = num(plant.ore_mt_per_year) ?? 1.2;
      const conc = num(plant.concentrate_kt_per_year) ?? 98.6;
      const launch = typeof plant.technical_launch === 'string' ? plant.technical_launch : '2024-07';
      const [yy, mm] = launch.split('-');
      const fact = (label, value, unit, approx = false) => el('li', {},
        el('span', { class: 'km-sd-fact-label' }, label),
        el('span', { class: 'km-sd-fact-value' },
          approx ? el('span', { class: 'km-sd-approx', 'aria-hidden': 'true' }, '~') : null,
          el('span', { class: 'km-num' }, value),
          unit ? el('span', { class: 'km-unit' }, ` ${unit}`) : null));
      parts.push(el('ul', { class: 'km-sd-facts' },
        fact(tr('tour.fact.launch'), `${mm}.${yy}`, ''),
        fact(tr('tour.fact.ore'), fmt(ore, 1), tr('tour.unit.mt_year')),
        fact(tr('tour.fact.concentrate'), fmt(conc, 1), tr('tour.unit.kt_year'), true)));
      parts.push(note(tr('tour.cluster.note')));
    } else if (id === 'assembly') {
      const twins = (m.twins || []).length || 21;
      parts.push(el('dl', { class: 'km-sd-figures' },
        figure('twins', tr('tour.assembly.fig.twins'), { value: twins, sim: false })));
      parts.push(note(tr('tour.sim_note')));
    } else if (id === 'hard_ore') {
      const v = liveValues(id);
      parts.push(el('dl', { class: 'km-sd-figures' },
        figure('bond_wi', tr('tour.fig.bond_wi'), { ...v.bond_wi, unit: 'kWh/t' }),
        figure('p80', tr('tour.fig.p80'), { ...v.p80, unit: 'µm' }),
        figure('recovery', tr('tour.fig.recovery'), { ...v.recovery, unit: '%' })));
      parts.push(note(tr('tour.hard_ore.note')));
    } else if (id === 'auto_gate') {
      const v = liveValues(id);
      parts.push(chartBlock());
      parts.push(el('dl', { class: 'km-sd-figures' },
        figure('recovery_delta', tr('tour.fig.recovery_vs_monitor'), { ...v.recovery_delta, unit: '%' }),
        figure('p80_delta', tr('tour.fig.p80_vs_monitor'), { ...v.p80_delta, unit: 'µm' })));
      parts.push(toggle('mode', [
        { value: 'MONITOR', label: tr('tour.toggle.mode.MONITOR') },
        { value: 'ADVISORY', label: tr('tour.toggle.mode.ADVISORY') },
        { value: 'AUTO', label: tr('tour.toggle.mode.AUTO') },
      ], snap()?.mode));
    } else if (id === 'energy') {
      const v = liveValues(id);
      parts.push(el('dl', { class: 'km-sd-figures' },
        figure('vibration', tr('tour.fig.vibration'), { ...v.vibration, unit: 'mm/s' }),
        figure('rul', tr('tour.fig.rul'), { ...v.rul, unit: 'h' }),
        figure('speed_cap', tr('tour.fig.speed_cap'), { ...v.speed_cap, unit: 'rpm' })));
      parts.push(toggle('scenario', [
        { value: 'pump_bearing_wear', label: tr('tour.toggle.scenario.pump_bearing_wear') },
        { value: 'power_cap_12', label: tr('tour.toggle.scenario.power_cap_12') },
      ], snap()?.scenario?.id));
    }
    sideEl.replaceChildren(...parts);
    sideEl.hidden = parts.length === 0;
    if (id === 'auto_gate') requestAnimationFrame(() => mountChart());
  }

  function refreshFigures() {
    if (!active) return;
    const id = SCENES[step]?.id;
    const values = liveValues(id);
    for (const [key, v] of Object.entries(values)) updateFigure(key, v.value, v);
    syncToggles();
    appendChartSample();
  }

  // ---- scene 5 chart: contiguous sim history from the AUTO switch, no clock jumps ----------

  function disposeChart() {
    chart?.dispose?.();
    chart = null;
    chartBuf = null;
  }

  function chartKpi() {
    return (meta().kpis || []).find((k) => k.key === CHART_KPI) || { key: CHART_KPI, unit: '%', axis: [78, 94], higher_is_better: true };
  }

  function chartBlock() {
    const wrap = el('div', { class: 'km-sd-chart-wrap' });
    const title = el('p', { class: 'km-sd-chart-title' },
      el('span', {}, tr('tour.chart.title')),
      el('abbr', { class: 'km-sd-badge', title: tr('core.badge.sim_hint') }, tr('core.badge.sim', 'СИМ')));
    const host = el('div', { class: 'km-sd-chart', 'data-tour-chart': CHART_KPI, role: 'img', 'aria-label': tr('tour.chart.aria') });
    const item = (cls, label) => el('span', { class: 'km-legend-item' }, el('span', { class: `km-swatch ${cls}`, 'aria-hidden': 'true' }), label);
    const legend = el('p', { class: 'km-legend km-sd-legend' },
      item('km-swatch--live', tr('tour.chart.live')),
      item('km-swatch--ghost', tr('tour.chart.ghost')));
    wrap.append(title, host, legend);
    return wrap;
  }

  /** Crop a `km.history.v1` payload to [t0, end] (one KPI), dropping out-of-order samples. */
  function cropHistory(hist, t0) {
    const ts = hist?.t_s || [];
    const live = hist?.live?.[CHART_KPI] || [];
    const base = hist?.baseline_monitor?.[CHART_KPI] || [];
    const out = { schema: 'km.history.v1', t_s: [], live: { [CHART_KPI]: [] }, baseline_monitor: { [CHART_KPI]: [] }, marks: [] };
    let last = -Infinity;
    for (let i = 0; i < ts.length; i += 1) {
      const tt = ts[i];
      if (!(tt >= t0) || tt <= last) continue;
      last = tt;
      out.t_s.push(tt);
      out.live[CHART_KPI].push(live[i]);
      out.baseline_monitor[CHART_KPI].push(base[i]);
    }
    out.marks = (hist?.marks || []).filter((mk) => mk.t_s >= t0 && mk.kind === 'mode');
    return out;
  }

  async function mountChart(preloaded = null) {
    const host = sideEl?.querySelector('[data-tour-chart]');
    if (!host || !host.isConnected) return;
    if (!preloaded && (chartLoading || prepInFlight > 0)) return;
    const my = token;
    let hist = preloaded;
    if (!hist) {
      chartLoading = true;
      try {
        hist = await api.getHistory(240).catch(() => null);
      } finally {
        chartLoading = false;
      }
    }
    if (my !== token || !host.isConnected || !hist) return;
    const ts = hist?.t_s || [];
    const tEnd = ts.length ? ts[ts.length - 1] : 0;
    const origin = autoAtS !== null ? autoAtS - CHART_LEAD_S : tEnd - CHART_WINDOW_S;
    const t0 = Math.max(origin, tEnd - 180);
    const cropped = cropHistory(hist, t0);
    chartBuf = createHistoryBuffer({ windowS: 600, keys: [CHART_KPI] });
    chartBuf.seed?.(cropped);
    const kpi = chartKpi();
    const lang = getLang();
    chart = renderTrajectoryChart(host, {
      history: chartBuf.get?.() || cropped,
      kpi,
      windowS: Math.max(CHART_WINDOW_S, tEnd - t0),
      tStart: t0,
      height: window.matchMedia?.('(max-width: 600px)').matches ? 120 : 132,
      compact: true,
      reveal: !prefersReducedMotion(),
      kpiLabel: tr(`core.kpi.${CHART_KPI}.long`),
      labelMark: (mk) => (mk?.kind === 'mode' ? tr(`core.mode.${mk.value}.label`, mk.value) : null),
      lang,
    });
  }

  function appendChartSample() {
    if (!chart || !chartBuf) return;
    const s = snap();
    if (!s || typeof s.t_s !== 'number') return;
    const ts = chartBuf.get?.()?.t_s || [];
    const tail = ts.length ? ts[ts.length - 1] : null;
    if (tail !== null && (s.t_s <= tail || s.t_s > tail + 2.5)) {
      // A sim advance (or reset) moved the clock: reload contiguous history instead of drawing a jump.
      if (tail !== null && s.t_s > tail + 2.5) void mountChart();
      return;
    }
    chartBuf.push?.(s);
    chart.update?.(chartBuf.get());
  }

  // ---- simulator preparation -----------------------------------------------------------------

  async function simStep(seconds) {
    if (!standalone() || !seconds) return;
    await api.simAdvance(seconds).catch(() => null);
  }

  async function runStandalonePrepare(payload, stale) {
    prepInFlight += 1;
    try {
      const res = await api.simPrepare(payload).catch(() => null);
      if (stale() || !res) return null;
      if (res.state) shell.applySnapshot?.(res.state);
      return res;
    } finally {
      prepInFlight = Math.max(0, prepInFlight - 1);
    }
  }

  async function ensureState(target, stale) {
    if (prepared === target) return;
    prefetchedHist = null;
    const s = snap();
    if (standalone()) {
      if (target === 'normal') {
        if (s?.scenario?.id !== 'normal' || s?.mode !== 'MONITOR') {
          await runStandalonePrepare({ steps: [{ scenario: 'normal', mode: 'MONITOR' }] }, stale);
        }
      } else if (target === 'hard_ore') {
        await runStandalonePrepare({
          reset: true,
          steps: [{ scenario: 'hard_ore_25', mode: 'MONITOR', advance_s: 30 }],
        }, stale);
        if (!stale()) autoAtS = null;
      } else if (target === 'auto') {
        const steps = prepared === 'hard_ore'
          ? [{ mode: 'AUTO', advance_s: 45 }]
          : [{ scenario: 'hard_ore_25', mode: 'MONITOR', advance_s: 30 }, { mode: 'AUTO', advance_s: 45 }];
        const res = await runStandalonePrepare({
          reset: prepared !== 'hard_ore',
          steps,
          history_window_s: 240,
        }, stale);
        if (!stale() && res) {
          if (typeof res.mode_at_s === 'number') autoAtS = res.mode_at_s;
          prefetchedHist = res.history || null;
        }
      } else if (target === 'pump') {
        await runStandalonePrepare({
          reset: true,
          steps: [{ scenario: 'pump_bearing_wear', mode: 'AUTO', advance_s: 40 }],
        }, stale);
      }
      if (!stale()) prepared = target;
      return;
    }
    if (target === 'normal') {
      if (s?.scenario?.id !== 'normal') await shell.setScenario('normal').catch(() => null);
      if (stale()) return;
      if (s?.mode !== 'MONITOR') await shell.setMode('MONITOR').catch(() => null);
    } else if (target === 'hard_ore') {
      await shell.setScenario('hard_ore_25').catch(() => null);
      if (stale()) return;
      await shell.setMode('MONITOR').catch(() => null);
      autoAtS = null;
    } else if (target === 'auto') {
      if (prepared !== 'hard_ore') {
        await ensureState('hard_ore', stale);
        if (stale()) return;
      }
      autoAtS = num(snap()?.t_s);
      await shell.setMode('AUTO').catch(() => null);
    } else if (target === 'pump') {
      await shell.setScenario('pump_bearing_wear').catch(() => null);
      if (stale()) return;
      await shell.setMode('AUTO').catch(() => null);
    }
    if (!stale()) prepared = target;
  }

  async function onToggle(kind, value) {
    if (!active) return;
    const my = token;
    const stale = () => my !== token || !active;
    for (const b of sideEl?.querySelectorAll(kind === 'mode' ? '[data-tour-mode]' : '[data-tour-scenario]') || []) {
      b.setAttribute('aria-checked', (kind === 'mode' ? b.dataset.tourMode : b.dataset.tourScenario) === value ? 'true' : 'false');
    }
    if (kind === 'mode') {
      if (snap()?.mode === value) return;
      if (standalone()) {
        const res = await runStandalonePrepare({
          steps: [{ mode: value, advance_s: 25 }],
          history_window_s: 240,
        }, stale);
        if (stale()) return;
        void mountChart(res?.history || null);
      } else {
        await shell.setMode(value).catch(() => null);
        if (stale()) return;
        await simStep(25);
        if (stale()) return;
        void mountChart();
      }
    } else {
      if (snap()?.scenario?.id === value) return;
      stage()?.setSpotlight?.(value === 'power_cap_12' ? ['PowerBus_01', 'Mill_01_Drive', 'Mill_01'] : SCENES[5].spotlight);
      stage()?.setPinFocus?.(value === 'power_cap_12' ? ['power', 'mill'] : SCENES[5].pins);
      if (standalone()) {
        await runStandalonePrepare({
          reset: true,
          steps: [{ scenario: value, mode: 'AUTO', advance_s: value === 'pump_bearing_wear' ? 40 : 30 }],
        }, stale);
        if (stale()) return;
        prepared = value === 'pump_bearing_wear' ? 'pump' : 'power';
      } else {
        await shell.setScenario(value).catch(() => null);
        if (stale()) return;
        await shell.setMode('AUTO').catch(() => null);
        if (stale()) return;
        prepared = value === 'pump_bearing_wear' ? 'pump' : 'power';
      }
    }
    refreshFigures();
  }

  // ---- rendering -------------------------------------------------------------------------------

  function renderDots() {
    if (!dotsEl) return;
    const items = SCENES.map((sc, i) => {
      const b = el('button', {
        type: 'button',
        'data-step': i,
        'aria-label': `${tr('tour.step').replace('{n}', String(i + 1)).replace('{total}', String(SCENES.length))}: ${tr(`tour.${sc.id}.title`)}`,
        'aria-current': i === step ? 'step' : null,
      });
      b.addEventListener('click', () => go(i));
      return el('li', {}, b);
    });
    dotsEl.replaceChildren(...items);
  }

  function renderPlate() {
    const sc = SCENES[step];
    if (!sc) return;
    if (titleEl) titleEl.textContent = tr(`tour.${sc.id}.title`);
    if (bodyEl) bodyEl.textContent = tr(`tour.${sc.id}.body`);
    if (countEl) countEl.textContent = `${step + 1} / ${SCENES.length}`;
    root?.setAttribute('data-scene', sc.id);
    renderDots();
    renderSide(sc.id);
    if (buttons.prev) buttons.prev.disabled = step === 0;
    const nextLabel = buttons.next?.querySelector('.km-sd-next-label');
    if (nextLabel) nextLabel.textContent = step === SCENES.length - 2 ? tr('tour.next_final', tr('tour.next')) : tr('tour.next');
  }

  function renderClosing() {
    if (!closing) return;
    const lab = closing.querySelector('.km-closing-lab');
    for (const node of closing.querySelectorAll('[data-i18n]')) {
      const v = tr(node.getAttribute('data-i18n'));
      if (v) node.textContent = v;
    }
    const chain = closing.querySelector('.km-closing-chain');
    if (chain) {
      chain.setAttribute('aria-label', tr('tour.thread.aria'));
      chain.replaceChildren(...CHAIN.map((kind, i) => {
        const li = el('li', { 'data-kind': kind, 'data-present': threadKinds.has(kind) ? 'true' : 'false' },
          el('span', {}, tr(`tour.thread.kind.${kind}`, kind)));
        if (i < CHAIN.length - 1) li.append(svgIcon('km-i-arrow', 'km-closing-chain-arrow'));
        return li;
      }));
    }
    if (lab) {
      // Credential line: words in Plex Sans, figures in Plex Mono (`.km-num`).
      const text = tr('tour.closing.lab');
      lab.replaceChildren(...text.split(/(?<![\p{L}\d])(\d+(?:[.,]\d+)?\+?)(?![\p{L}])/u).filter(Boolean).map((part) => (/^\d/.test(part) ? el('span', { class: 'km-num' }, part) : document.createTextNode(part))));
    }
  }

  function showDock(show) {
    if (!root) return;
    clearTimeout(hideTimer);
    if (show) {
      root.hidden = false;
      requestAnimationFrame(() => {
        root.dataset.state = 'shown';
      });
    } else {
      root.dataset.state = 'hidden';
      hideTimer = setTimeout(() => {
        if (root.dataset.state === 'hidden') root.hidden = true;
      }, prefersReducedMotion() ? 0 : DUR.panel);
    }
  }

  function showClosing(show) {
    if (!closing) return;
    clearTimeout(closingTimer);
    if (show) {
      renderClosing();
      closing.hidden = false;
      requestAnimationFrame(() => {
        closing.dataset.state = 'shown';
      });
    } else {
      closing.dataset.state = 'hidden';
      closingTimer = setTimeout(() => {
        if (closing.dataset.state === 'hidden') closing.hidden = true;
      }, prefersReducedMotion() ? 0 : DUR.panel);
    }
  }

  // ---- scene application ---------------------------------------------------------------------

  async function applyScene(index, { from }) {
    const my = ++token;
    const sc = SCENES[index];
    const stale = () => my !== token || !active;
    shell.setTourScene?.(sc.id);
    const st = stage();
    st?.setIdleDrift?.(false);
    try {
      if (sc.view === 'map') {
        st?.setDigitalThreadSweep?.(false);
        if (document.body.dataset.view !== 'map') {
          await shell.setView('map', { animate: true, target: sc.map });
        } else if (sc.map === 'cluster') {
          await map()?.flyToCluster?.({ animate: true });
        } else {
          await map()?.flyToOverview?.({ animate: true });
        }
        if (stale()) return;
        refreshFigures();
        return;
      }
      // Plant scenes: start simulator preparation in parallel with map dive, spotlight, and camera.
      const prepTask = sc.prep
        ? ensureState(sc.prep, stale).then(() => {
            if (stale()) return;
            refreshFigures();
            if (sc.id === 'auto_gate') {
              const hist = prefetchedHist;
              prefetchedHist = null;
              void mountChart(hist);
            }
          })
        : null;
      const threadTask = sc.id === 'closing'
        ? api.getThread('current').catch(() => null).then((thread) => {
            if (stale()) return;
            threadKinds = new Set((thread?.nodes || []).map((n) => n.kind));
            renderClosing();
          })
        : null;
      const enteringPlant = document.body.dataset.view !== 'plant';
      if (enteringPlant) {
        st?.setPinFocus?.(sc.pins);
        await shell.setView('plant', { animate: true, dive: true });
        if (stale()) return;
      }
      st?.setPinFocus?.(sc.pins && sc.pins.length ? sc.pins : sc.pins ? [] : null);
      st?.setSpotlight?.(sc.spotlight || null);
      st?.setDigitalThreadSweep?.(Boolean(sc.sweep));
      refreshFigures();
      if (sc.id === 'auto_gate' && !prepTask) void mountChart();
      const camTask = sc.camera
        ? stage()?.setCameraPreset?.(sc.camera, { animate: from !== null })
        : null;
      await Promise.all([prepTask, threadTask, camTask]);
      if (stale()) return;
      if (!prefersReducedMotion()) stage()?.setIdleDrift?.(true);
    } catch {
      // Scene effects are best-effort: the plate still tells the story.
    }
  }

  function go(index) {
    if (!active) return;
    const next = Math.max(0, Math.min(SCENES.length - 1, index));
    const from = step;
    step = next;
    const closingScene = SCENES[next].id === 'closing';
    showDock(!closingScene);
    showClosing(closingScene);
    renderPlate();
    shell.relayoutPins?.();
    void applyScene(next, { from: from === next ? null : from });
  }

  function onKey(ev) {
    if (!active || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const tag = ev.target instanceof Element ? ev.target.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      if (step < SCENES.length - 1) go(step + 1);
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      if (step > 0) go(step - 1);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      stop('skip');
    }
  }

  async function stop(reason = 'skip') {
    if (!active) return;
    active = false;
    token += 1;
    const sceneId = SCENES[step]?.id;
    storageSet(DONE_KEY, '1');
    document.removeEventListener('keydown', onKey);
    disposeChart();
    showDock(false);
    showClosing(false);
    shell.setTourActive(false);
    const st = stage();
    st?.setSpotlight?.(null);
    st?.setPinFocus?.(null);
    st?.setDigitalThreadSweep?.(false);
    st?.setIdleDrift?.(false);
    if (reason === 'explore') {
      // Free exploration starts from a calm, comparable baseline: nominal ore, «Наблюдение».
      const resetTask = standalone()
        ? api.simPrepare({ reset: true, steps: [{ scenario: 'normal', mode: 'MONITOR' }] })
            .then((res) => { if (res?.state) shell.applySnapshot?.(res.state); })
            .catch(() => null)
        : shell.setScenario('normal').catch(() => null).then(() => shell.setMode('MONITOR').catch(() => null));
      if (document.body.dataset.view !== 'plant') await shell.setView('plant', { animate: true, dive: true });
      await Promise.all([resetTask, st?.setCameraPreset?.('overview', { animate: true })]);
      shell.startFreeExplore?.({ hint: true });
    } else if (document.body.dataset.view === 'map' || sceneId === 'sites' || sceneId === 'cluster') {
      map()?.setTourMode?.(false);
      await map()?.flyToOverview?.({ animate: true });
    } else {
      shell.startFreeExplore?.({ hint: true });
    }
    shell.relayoutPins?.();
  }

  // ---- wiring ------------------------------------------------------------------------------------

  const bind = (node, fn) => {
    if (!node) return;
    node.addEventListener('click', (e) => {
      e.preventDefault();
      fn();
    });
  };
  bind(buttons.prev, () => step > 0 && go(step - 1));
  bind(buttons.next, () => (step < SCENES.length - 1 ? go(step + 1) : stop('explore')));
  bind(buttons.skip, () => stop('skip'));
  closing?.querySelector('[data-closing-cta="explore"]')?.addEventListener('click', () => stop('explore'));
  closing?.querySelector('[data-closing-cta="replay"]')?.addEventListener('click', () => go(0));
  closing?.querySelector('[data-closing-cta="back"]')?.addEventListener('click', () => go(SCENES.length - 2));

  if (store?.on) {
    offs.push(store.on('snapshot', () => refreshFigures()));
    offs.push(store.on('lang', () => {
      if (!active) return;
      renderPlate();
      if (SCENES[step]?.id === 'closing') renderClosing();
    }));
  }

  const controller = {
    async start({ step: first = 0 } = {}) {
      if (active) {
        go(first);
        return;
      }
      active = true;
      prepared = null;
      autoAtS = null;
      step = Math.max(0, Math.min(SCENES.length - 1, first));
      shell.setTourActive(true);
      document.addEventListener('keydown', onKey);
      const closingScene = SCENES[step].id === 'closing';
      showDock(!closingScene);
      showClosing(closingScene);
      renderPlate();
      await wait(0);
      await applyScene(step, { from: null });
    },
    stop,
    go,
    next() {
      if (step < SCENES.length - 1) go(step + 1);
    },
    prev() {
      if (step > 0) go(step - 1);
    },
    isActive: () => active,
    getStep: () => step,
    getScene: () => (active ? SCENES[step]?.id : null),
    scenes: SCENES.map((s) => s.id),
    dispose() {
      void stop('dispose');
      for (const off of offs) off?.();
    },
  };
  return controller;
}

/** True when the tour should start on load (no `?notour=1`, not finished or skipped before). */
export function shouldAutostart() {
  try {
    if (new URLSearchParams(window.location.search).get('notour') === '1') return false;
  } catch {
    /* ignore */
  }
  return storageGet(DONE_KEY) !== '1';
}

export default createTour;
