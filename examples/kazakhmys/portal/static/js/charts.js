/**
 * Fixed-axis SVG trajectory chart: live KPI trajectory beside the dashed ghost baseline of
 * the same plant without the loop (`baseline_monitor`, computed by the simulator from the
 * same disturbance), plus the dock KPI readouts.
 *
 * Contract: V2_EXPERIENCE_CONTRACT.md §11 (`renderTrajectoryChart`, `createHistoryBuffer`)
 * and §9.2 (`createDock`).
 * - The y axis is always `kpi.axis` (never rescaled to the data, so deltas stay honest).
 * - The x window is fixed: `windowS` seconds ending at the newest sample, or, with `tStart`,
 *   [tStart, max(tLast, tStart + windowS)] so the curve grows left to right from tStart.
 * - The drawn path is monotone in time: a clock that runs backwards or jumps by more than
 *   5x the median step starts a new segment and only the latest segment is drawn.
 * - `reveal` draws both series in with a stroke-dashoffset wipe (DUR.chartReveal).
 * - Out-of-axis values clip to the plot edge and get a caret marker.
 * - SVG text is drawn 1:1 in CSS pixels (viewBox = measured size), never below 10 px.
 */

import { formatNumber, formatUnit, getLang, onLangChange, t, unitJoiner } from './i18n.js';
import { DUR, EASE, animateCounter, prefersReducedMotion } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MARGIN = { top: 18, right: 46, bottom: 22, left: 36 };
const MARGIN_COMPACT = { top: 16, right: 42, bottom: 8, left: 32 };
const JUMP_FACTOR = 5;
let chartSeq = 0;
const TICK_FONT = 11;
const MARK_LABEL_MIN_GAP = 46;
const END_LABEL_MIN_GAP = 13;
const MARK_RANK = { mode: 0, scenario: 1, kill_switch: 2 };

function el(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    node.setAttribute(k, String(v));
  }
  if (text != null) node.textContent = text;
  return node;
}

/** "Nice" tick values covering [lo, hi] with about `target` intervals. */
export function niceTicks(lo, hi, target = 4) {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const steps = [1, 2, 2.5, 4, 5, 10].map((s) => s * mag);
  let step = steps[steps.length - 1];
  for (const s of steps) {
    if (span / s <= target + 0.5) {
      step = s;
      break;
    }
  }
  const ticks = [];
  const first = Math.ceil(lo / step - 1e-9) * step;
  for (let v = first; v <= hi + 1e-9; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

/** Ticks for a fixed axis: anchored on both bounds when an even step exists, else nice ticks. */
export function axisTicks(lo, hi) {
  const span = hi - lo;
  for (const step of [1, 2, 2.5, 4, 5, 10, 20, 25, 30, 40, 50, 100, 200, 250, 500]) {
    const n = span / step;
    if (Math.abs(n - Math.round(n)) < 1e-9 && n >= 3 && n <= 6) {
      return Array.from({ length: Math.round(n) + 1 }, (_, k) => Number((lo + k * step).toFixed(6)));
    }
  }
  return niceTicks(lo, hi, 4);
}

function tickDigits(ticks) {
  return ticks.some((v) => Math.abs(v - Math.round(v)) > 1e-6) ? 1 : 0;
}

function valueDigits(kpi) {
  if (!kpi) return 1;
  if (kpi.unit === 'µm') return 0;
  return 1;
}

/**
 * Rolling history fed by `km.state.v1` snapshots, seeded from `GET /api/history`.
 * Keeps `windowS` (+ margin) of samples and derives mode / scenario / kill-switch marks.
 */
const RESTART_BACK_S = 5;

export function createHistoryBuffer({ windowS = 600, keys = ['recovery_pct', 'p80_um', 'specific_energy_kwh_t'] } = {}) {
  let ts = [];
  let live = {};
  let ghost = {};
  let marks = [];
  let prev = null;

  const reset = () => {
    ts = [];
    live = Object.fromEntries(keys.map((k) => [k, []]));
    ghost = Object.fromEntries(keys.map((k) => [k, []]));
    marks = [];
  };
  reset();

  const trim = () => {
    if (!ts.length) return;
    const cutoff = ts[ts.length - 1] - windowS - 5;
    let drop = 0;
    while (drop < ts.length && ts[drop] < cutoff) drop += 1;
    if (drop > 0) {
      ts = ts.slice(drop);
      for (const k of keys) {
        live[k] = live[k].slice(drop);
        ghost[k] = ghost[k].slice(drop);
      }
    }
    marks = marks.filter((m) => m.t_s >= cutoff);
  };

  return {
    /** Replace the buffer with a `km.history.v1` payload. */
    seed(history) {
      reset();
      prev = null;
      if (!history || !Array.isArray(history.t_s)) return;
      // Keep strictly increasing samples only (out-of-order rows are dropped, never drawn).
      let lastT = -Infinity;
      history.t_s.forEach((tS, i) => {
        if (!Number.isFinite(tS) || tS <= lastT) return;
        lastT = tS;
        ts.push(tS);
        for (const k of keys) {
          live[k].push(history.live?.[k]?.[i] ?? null);
          ghost[k].push(history.baseline_monitor?.[k]?.[i] ?? null);
        }
      });
      marks = Array.isArray(history.marks) ? history.marks.filter((m) => Number.isFinite(m?.t_s)) : [];
      trim();
    },
    /**
     * Append one `km.state.v1` snapshot. A sample a little older than the newest one arrived
     * out of order and is dropped; a clock that restarts far behind (sim reset) clears the buffer.
     */
    push(snapshot) {
      if (!snapshot || !Number.isFinite(snapshot.t_s)) return;
      const tS = snapshot.t_s;
      const last = ts.length ? ts[ts.length - 1] : null;
      if (last != null && tS < last - RESTART_BACK_S) {
        reset();
        prev = null;
      } else if (last != null && tS < last - 0.5) {
        return;
      }
      if (prev) {
        if (snapshot.mode && snapshot.mode !== prev.mode) marks.push({ t_s: tS, kind: 'mode', value: snapshot.mode });
        const scen = snapshot.scenario?.id;
        if (scen && scen !== prev.scenario) marks.push({ t_s: tS, kind: 'scenario', value: scen });
        const kill = !!snapshot.kill_switch?.engaged;
        if (kill !== prev.kill) marks.push({ t_s: tS, kind: 'kill_switch', value: kill });
      }
      prev = { mode: snapshot.mode, scenario: snapshot.scenario?.id, kill: !!snapshot.kill_switch?.engaged };
      if (last != null && Math.abs(tS - last) < 0.5) {
        const i = ts.length - 1;
        for (const k of keys) {
          live[k][i] = snapshot.kpis?.[k]?.live ?? live[k][i];
          ghost[k][i] = snapshot.kpis?.[k]?.baseline ?? snapshot.baseline_monitor?.[k] ?? ghost[k][i];
        }
        return;
      }
      ts.push(tS);
      for (const k of keys) {
        live[k].push(snapshot.kpis?.[k]?.live ?? null);
        ghost[k].push(snapshot.kpis?.[k]?.baseline ?? snapshot.baseline_monitor?.[k] ?? null);
      }
      trim();
    },
    /** Current contents as a `km.history.v1`-shaped object. */
    get() {
      return { schema: 'km.history.v1', window_s: windowS, t_s: ts, live, baseline_monitor: ghost, marks };
    },
    reset,
  };
}

/**
 * Index where the latest contiguous run of samples starts: the clock must move forward and
 * no step may exceed JUMP_FACTOR x the median step (a sim fast-forward or a reset would
 * otherwise draw a vertical drop across the plot).
 */
export function contiguousStart(ts) {
  const n = ts?.length || 0;
  if (n < 2) return 0;
  const steps = [];
  for (let i = 1; i < n; i += 1) {
    const d = ts[i] - ts[i - 1];
    if (d > 0) steps.push(d);
  }
  steps.sort((a, b) => a - b);
  const median = steps.length ? steps[Math.floor(steps.length / 2)] : 0;
  const maxStep = steps.length >= 3 && median > 0 ? median * JUMP_FACTOR : Infinity;
  for (let i = n - 1; i >= 1; i -= 1) {
    const d = ts[i] - ts[i - 1];
    if (!(d > 0) || d > maxStep) return i;
  }
  return 0;
}

/**
 * Render a fixed-axis trajectory chart into `host`.
 *
 * @param {HTMLElement} host            e.g. `#km-gate-chart`, `.km-sd-chart`
 * @param {object} opts
 * @param {object} opts.history         `km.history.v1`
 * @param {object} opts.kpi             `meta.kpis[i]` ({key, unit, axis, higher_is_better})
 * @param {number} [opts.windowS=600]   x window in seconds
 * @param {number} [opts.tStart]        sim time where the x domain and both series start
 * @param {number} [opts.height=196]
 * @param {boolean} [opts.reveal=false] stroke-dashoffset entrance on first draw and replay()
 * @param {boolean} [opts.compact=false] tour styling: tighter margins, no minute ticks
 * @param {(mark: object) => string|null} [opts.labelMark]  label for a history mark (null = line only)
 * @param {string} [opts.kpiLabel]      localized KPI name for the accessible summary
 * @returns {{update(history?: object): void, setKpi(kpi: object, label?: string): void, replay(): void, resize(): void, dispose(): void}}
 */
export function renderTrajectoryChart(host, opts = {}) {
  let history = opts.history || null;
  let kpi = opts.kpi || null;
  let kpiLabel = opts.kpiLabel || '';
  const compact = Boolean(opts.compact);
  const windowS = Math.max(compact ? 20 : 60, Number(opts.windowS) || 600);
  const tStartOpt = Number.isFinite(Number(opts.tStart)) && opts.tStart !== null ? Number(opts.tStart) : null;
  const height = Math.max(compact ? 96 : 140, Number(opts.height) || 196);
  const margin = compact ? MARGIN_COMPACT : MARGIN;
  const labelMark = typeof opts.labelMark === 'function' ? opts.labelMark : defaultMarkLabel;
  const uid = `km-chart-${(chartSeq += 1)}`;

  host.classList.add('km-chart-host');
  const svg = el('svg', { class: `km-chart${compact ? ' km-chart--compact' : ''}`, role: 'img', focusable: 'false' });
  host.replaceChildren(svg);

  let width = 0;
  let raf = 0;
  let disposed = false;

  // Reveal state: the wipe runs on its own rAF clock, so redraws mid-reveal stay in step.
  const revealOn = Boolean(opts.reveal) && !prefersReducedMotion();
  let revealPending = revealOn; // waiting for the first draw with data
  let revealT0 = null;
  let revealRaf = 0;
  let revealTargets = [];
  let revealFade = null;

  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => schedule())
    : null;
  ro?.observe(host);

  function schedule() {
    if (disposed || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      draw();
    });
  }

  function revealProgress() {
    if (revealT0 == null) return revealPending ? 0 : 1;
    const p = (performance.now() - revealT0) / DUR.chartReveal;
    return p >= 1 ? 1 : EASE.soft(Math.max(0, p));
  }

  function applyReveal() {
    const p = revealProgress();
    for (const { path, len } of revealTargets) path.style.strokeDashoffset = String(len * (1 - p));
    if (revealFade) revealFade.style.opacity = String(p < 0.7 ? 0 : Math.min(1, (p - 0.7) / 0.3));
    return p;
  }

  function tick() {
    revealRaf = 0;
    if (disposed) return;
    const p = applyReveal();
    if (p >= 1) {
      revealT0 = null;
      schedule(); // one plain redraw drops the masks
      return;
    }
    revealRaf = requestAnimationFrame(tick);
  }

  function startReveal() {
    if (!revealOn) return;
    revealPending = false;
    revealT0 = performance.now();
    if (!revealRaf) revealRaf = requestAnimationFrame(tick);
  }

  function draw() {
    if (disposed) return;
    width = Math.max(220, Math.round(host.clientWidth || 352));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.replaceChildren();
    revealTargets = [];
    revealFade = null;
    if (!kpi || !Array.isArray(kpi.axis)) return;

    const [lo, hi] = kpi.axis;
    const pw = width - margin.left - margin.right;
    const ph = height - margin.top - margin.bottom;
    const x0 = margin.left;
    const y0 = margin.top;
    const yOf = (v) => y0 + ph - ((v - lo) / (hi - lo)) * ph;

    const allTs = history?.t_s || [];
    const seg = contiguousStart(allTs);
    const ts = seg > 0 ? allTs.slice(seg) : allTs;
    const tLast = ts.length ? ts[ts.length - 1] : null;
    let dStart;
    let dEnd;
    if (tStartOpt !== null) {
      dStart = tStartOpt;
      dEnd = Math.max(tLast ?? tStartOpt, tStartOpt + windowS);
    } else {
      dEnd = tLast ?? 0;
      dStart = dEnd - windowS;
    }
    const span = Math.max(1e-6, dEnd - dStart);
    const xOf = (tS) => x0 + ((tS - dStart) / span) * pw;

    // Plot frame + y grid (fixed axis)
    const grid = el('g', { class: 'km-chart-grid' });
    const yTicks = axisTicks(lo, hi);
    const yDigits = tickDigits(yTicks);
    for (const v of yTicks) {
      const y = Math.round(yOf(v)) + 0.5;
      grid.append(el('line', { x1: x0, x2: x0 + pw, y1: y, y2: y, class: 'km-chart-gridline' }));
      grid.append(
        el('text', { x: x0 - 6, y, 'text-anchor': 'end', 'dominant-baseline': 'middle', class: 'km-chart-tick', 'font-size': TICK_FONT },
          formatNumber(v, { digits: yDigits })),
      );
    }
    grid.append(el('rect', { x: x0 + 0.5, y: y0 + 0.5, width: pw - 1, height: ph - 1, class: 'km-chart-frame' }));

    // x ticks: relative minutes before the right edge (the full chart only)
    if (!compact) {
      const stepS = span >= 600 ? 120 : span >= 180 ? 60 : 30;
      const yLabel = y0 + ph + 15;
      for (let rel = -Math.floor(span / stepS) * stepS; rel <= 0; rel += stepS) {
        const x = Math.round(xOf(dEnd + rel)) + 0.5;
        grid.append(el('line', { x1: x, x2: x, y1: y0 + ph, y2: y0 + ph + 4, class: 'km-chart-xtick' }));
        // Minutes before now; the window length is stated in the legend, so no unit here.
        const relMin = rel / 60;
        let label = formatNumber(relMin, { digits: Number.isInteger(relMin) ? 0 : 1 });
        let anchor = x - x0 < 12 ? 'start' : 'middle';
        let cls = 'km-chart-tick';
        if (rel === 0) {
          label = t('core.chart.now');
          anchor = 'end';
          cls = 'km-chart-tick km-chart-tick--word';
        } else if (x0 + pw - x < 52) {
          continue; // keep clear of the "now" label
        }
        grid.append(el('text', { x: rel === 0 ? x0 + pw : x, y: yLabel, 'text-anchor': anchor, class: cls, 'font-size': TICK_FONT }, label));
      }
    }
    svg.append(grid);

    // Marks (scenario / mode / kill-switch): hairline + sparse labels
    // Label collisions: a kill-switch mark always outranks scenario / mode marks; among equals
    // the newest mark wins (e.g. a reset "normal" mark coinciding with the scenario onset).
    const tFirst = ts.length ? ts[0] : dStart;
    const marksG = el('g', { class: 'km-chart-marks' });
    const kept = [];
    for (const mark of history?.marks || []) {
      if (!Number.isFinite(mark.t_s) || mark.t_s < Math.max(dStart, tFirst) || mark.t_s > dEnd) continue;
      const x = Math.round(xOf(mark.t_s)) + 0.5;
      marksG.append(el('line', { x1: x, x2: x, y1: y0, y2: y0 + ph, class: `km-chart-mark km-chart-mark--${mark.kind}` }));
      const label = labelMark(mark);
      if (!label) continue;
      const cand = { x, label, rank: MARK_RANK[mark.kind] ?? 0 };
      const prev = kept[kept.length - 1];
      if (prev && x - prev.x < MARK_LABEL_MIN_GAP) {
        if (cand.rank >= prev.rank) kept[kept.length - 1] = cand;
        continue;
      }
      kept.push(cand);
    }
    for (const { x, label } of kept) {
      const anchor = x < x0 + 30 ? 'start' : x > x0 + pw - 30 ? 'end' : 'middle';
      marksG.append(el('text', { x, y: y0 - 6, 'text-anchor': anchor, class: 'km-chart-mark-label', 'font-size': 10.5 }, label));
    }
    svg.append(marksG);

    // Series: only the latest contiguous run, from the domain start onwards
    const key = kpi.key;
    const liveVals = (history?.live?.[key] || []).slice(seg);
    const ghostVals = (history?.baseline_monitor?.[key] || []).slice(seg);
    const clipG = el('g', { class: 'km-chart-clips' });
    const ghostPath = buildPath(ts, ghostVals, xOf, yOf, lo, hi, dStart, clipG, 'ghost');
    const livePath = buildPath(ts, liveVals, xOf, yOf, lo, hi, dStart, clipG, 'live');
    const hasData = Boolean(ghostPath || livePath);
    if (revealPending && hasData) startReveal();
    const revealing = revealOn && revealT0 != null;
    const defs = revealing ? el('defs') : null;
    if (defs) svg.append(defs);
    const addSeries = (d, cls, kind) => {
      if (!d) return;
      const path = el('path', { d, class: cls });
      if (defs) {
        const id = `${uid}-${kind}`;
        const mask = el('mask', { id, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width, height });
        const wipe = el('path', { d, fill: 'none', stroke: '#fff', 'stroke-width': 10, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        mask.append(wipe);
        defs.append(mask);
        path.setAttribute('mask', `url(#${id})`);
        let len = 0;
        try {
          len = wipe.getTotalLength();
        } catch {
          len = pw * 2;
        }
        len = Math.max(1, Math.ceil(len) + 2);
        wipe.style.strokeDasharray = `${len} ${len}`;
        revealTargets.push({ path: wipe, len });
      }
      svg.append(path);
    };
    addSeries(ghostPath, 'km-chart-ghost', 'ghost');
    addSeries(livePath, 'km-chart-live', 'live');

    // End labels (newest values), pushed apart so they never overlap
    const endG = el('g', { class: 'km-chart-ends' });
    endG.append(clipG);
    const lastLive = lastFinite(liveVals);
    const lastGhost = lastFinite(ghostVals);
    const digits = valueDigits(kpi);
    const labels = [];
    if (lastGhost != null) labels.push({ cls: 'km-chart-end km-chart-end--ghost', v: lastGhost, y: yOf(clamp(lastGhost, lo, hi)) });
    if (lastLive != null) labels.push({ cls: 'km-chart-end km-chart-end--live', v: lastLive, y: yOf(clamp(lastLive, lo, hi)) });
    if (labels.length === 2 && Math.abs(labels[0].y - labels[1].y) < END_LABEL_MIN_GAP) {
      const mid = (labels[0].y + labels[1].y) / 2;
      const upper = labels[0].y <= labels[1].y ? labels[0] : labels[1];
      const lower = upper === labels[0] ? labels[1] : labels[0];
      upper.y = mid - END_LABEL_MIN_GAP / 2;
      lower.y = mid + END_LABEL_MIN_GAP / 2;
    }
    for (const lab of labels) {
      const y = Math.min(Math.max(lab.y, y0 + 5), y0 + ph - 5);
      endG.append(el('text', { x: x0 + pw + 6, y, 'dominant-baseline': 'middle', class: lab.cls, 'font-size': TICK_FONT }, formatNumber(lab.v, { digits })));
    }
    svg.append(endG);
    if (revealing) {
      revealFade = endG;
      applyReveal();
    }

    if (!ts.length) {
      svg.append(el('text', { x: x0 + pw / 2, y: y0 + ph / 2, 'text-anchor': 'middle', 'dominant-baseline': 'middle', class: 'km-chart-empty', 'font-size': 12 }, t('core.chart.empty')));
    }

    const unit = formatUnit(kpi.unit);
    const summary = t('core.chart.aria', {
      kpi: kpiLabel || kpi.key,
      live: lastLive == null ? '—' : `${formatNumber(lastLive, { digits })} ${unit}`,
      ghost: lastGhost == null ? '—' : `${formatNumber(lastGhost, { digits })} ${unit}`,
    });
    svg.setAttribute('aria-label', summary);
    svg.dataset.lang = getLang();
  }

  draw();

  return {
    update(next) {
      if (next) history = next;
      schedule();
    },
    setKpi(nextKpi, label) {
      kpi = nextKpi || kpi;
      if (label != null) kpiLabel = label;
      schedule();
    },
    /** Play the entrance again (stroke wipe from the domain start). */
    replay() {
      if (!revealOn || disposed) return;
      revealPending = true;
      revealT0 = null;
      schedule();
    },
    resize() {
      schedule();
    },
    dispose() {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      if (revealRaf) cancelAnimationFrame(revealRaf);
      ro?.disconnect();
      svg.remove();
      host.classList.remove('km-chart-host');
    },
  };
}

// ============================================================================ dock KPIs

const DOCK_DIGITS = { '%': 1, 'µm': 0, 'kWh/t': 1 };

/**
 * Dock KPI readouts (`#km-kpis button.km-kpi[data-kpi]`): the live value counts to each new
 * reading in a fixed-width mono column (`[data-kpi-value]` > `.km-fig-num` + `.km-fig-unit`),
 * plus a delta pill against the same plant without the loop once `|delta| >= delta_eps`
 * (`[data-kpi-delta][data-tone="good|bad"]` from `higher_is_better`). Also mirrors
 * `aria-pressed` to `aria-checked` on the `role="radio"` mode buttons. app.js resolves this
 * through the contract module name `/js/dock.js` and calls it with `{root, store}`; body
 * state attributes stay app.js-owned. KPI clicks are wired by app.js (`[data-kpi-jump]`).
 * @returns {{update(snapshot): void, dispose(): void}}
 */
export function createDock({ root = document.getElementById('km-dock'), store = null } = {}) {
  if (!root) return { update() {}, dispose() {} };
  const offs = [];
  let last = null;

  const kpiMeta = (key) => (store?.get?.()?.meta?.kpis || []).find((k) => k.key === key) || null;

  function figureNodes(valueEl) {
    let numEl = valueEl.querySelector(':scope > .km-fig-num');
    let joinEl = valueEl.querySelector(':scope > .km-fig-join');
    let unitEl = valueEl.querySelector(':scope > .km-fig-unit');
    if (!numEl || !unitEl || !joinEl) {
      numEl = document.createElement('span');
      numEl.className = 'km-fig-num';
      joinEl = document.createElement('span');
      joinEl.className = 'km-fig-join';
      unitEl = document.createElement('span');
      unitEl.className = 'km-fig-unit';
      valueEl.replaceChildren(numEl, joinEl, unitEl);
    }
    return { numEl, joinEl, unitEl };
  }

  function paint(snapshot) {
    if (!snapshot) return;
    last = snapshot;
    for (const cell of root.querySelectorAll('[data-kpi]')) {
      const key = cell.getAttribute('data-kpi');
      const k = snapshot.kpis?.[key];
      const valueEl = cell.querySelector('[data-kpi-value]');
      const deltaEl = cell.querySelector('[data-kpi-delta]');
      if (!valueEl) continue;
      const meta = kpiMeta(key);
      const unit = k?.unit || meta?.unit || '';
      const digits = DOCK_DIGITS[unit] ?? 1;
      const format = (v) => formatNumber(v, { digits });
      const { numEl, joinEl, unitEl } = figureNodes(valueEl);
      const live = Number(k?.live);
      if (Number.isFinite(live)) {
        joinEl.textContent = unit ? unitJoiner(unit) : '';
        unitEl.textContent = unit ? formatUnit(unit) : '';
        unitEl.hidden = !unit;
        void animateCounter(numEl, live, { format, duration: DUR.counter });
        // Reserve the widest figure the fixed axis can show, so the column never jumps.
        const axis = Array.isArray(meta?.axis) ? meta.axis : [];
        const widest = Math.max(format(live).length, ...axis.map((v) => format(v).length));
        numEl.style.minWidth = `${widest}ch`;
      } else {
        numEl.textContent = '—';
        delete numEl.dataset.countValue;
        joinEl.textContent = '';
        unitEl.textContent = '';
        unitEl.hidden = true;
      }
      cell.dataset.value = Number.isFinite(live) ? String(live) : '';
      const longLabel = t(`core.kpi.${key}.long`);
      const valueText = Number.isFinite(live) ? `${format(live)}${unit ? `${unitJoiner(unit)}${formatUnit(unit)}` : ''}` : '—';
      let deltaText = '';
      if (deltaEl) {
        const delta = Number(k?.delta);
        const eps = Number(meta?.delta_eps ?? 0);
        const show = Number.isFinite(delta) && Math.abs(delta) >= eps && Math.abs(delta) > 0;
        deltaEl.hidden = !show;
        if (show) {
          const better = (delta > 0) === (meta?.higher_is_better !== false);
          deltaEl.dataset.tone = better ? 'good' : 'bad';
          deltaEl.textContent = formatNumber(delta, { digits, signed: true });
          deltaEl.title = t('core.kpi.delta_hint');
          deltaText = `, ${deltaEl.textContent} ${t('core.kpi.delta_short')}`;
        } else {
          deltaEl.textContent = '';
          delete deltaEl.dataset.tone;
          deltaEl.removeAttribute('title');
        }
      }
      const openChart = t('core.kpi.open_chart', { kpi: longLabel });
      cell.setAttribute('aria-label', `${longLabel}: ${valueText}${deltaText}. ${openChart}`);
      cell.title = openChart;
    }
    for (const btn of root.querySelectorAll('[role="radio"][aria-pressed]')) {
      btn.setAttribute('aria-checked', btn.getAttribute('aria-pressed') === 'true' ? 'true' : 'false');
    }
  }

  const repaint = () => paint(last || store?.get?.()?.snapshot);
  if (store?.on) {
    const sub = (name, fn) => {
      const off = store.on(name, fn);
      if (typeof off === 'function') offs.push(off);
    };
    sub('snapshot', paint);
    sub('meta', repaint);
  }
  // Re-label after data-i18n has re-translated the static title attributes.
  offs.push(onLangChange(() => requestAnimationFrame(repaint)));
  paint(store?.get?.()?.snapshot);

  return {
    update: paint,
    dispose() {
      for (const off of offs.splice(0)) off();
    },
  };
}

function defaultMarkLabel(mark) {
  if (mark.kind === 'mode') return modeLabel(mark.value);
  if (mark.kind === 'kill_switch') return mark.value ? t('core.chart.mark.kill_on') : t('core.chart.mark.kill_off');
  if (mark.kind === 'scenario') return t(`core.scenario.${mark.value}`);
  return null;
}

/** Localized mode label (`core.mode.<MODE>.label`); the canonical code if no label exists. */
export function modeLabel(mode) {
  const code = String(mode || '');
  const key = `core.mode.${code}.label`;
  const label = code ? t(key) : '';
  return label && label !== key ? label : code;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function lastFinite(arr) {
  for (let i = arr.length - 1; i >= 0; i -= 1) {
    if (Number.isFinite(arr[i])) return arr[i];
  }
  return null;
}

/**
 * Monotone cubic (Fritsch–Carlson) path through points with strictly increasing x: smooth,
 * never overshoots between samples, flat at local extrema. One run per pen-down stretch.
 */
export function monotonePath(pts) {
  const p = [];
  for (const pt of pts) {
    if (p.length && pt.x - p[p.length - 1].x < 0.01) p[p.length - 1] = pt; // x must strictly increase
    else p.push(pt);
  }
  const n = p.length;
  const f = (v) => (Math.round(v * 10) / 10).toString();
  if (!n) return '';
  if (n === 1) return `M${f(p[0].x)} ${f(p[0].y)}`;
  if (n === 2) return `M${f(p[0].x)} ${f(p[0].y)}L${f(p[1].x)} ${f(p[1].y)}`;
  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i += 1) {
    dx.push(p[i + 1].x - p[i].x);
    m.push((p[i + 1].y - p[i].y) / dx[i]);
  }
  const tg = new Array(n);
  tg[0] = m[0];
  tg[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i += 1) tg[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i += 1) {
    if (m[i] === 0) {
      tg[i] = 0;
      tg[i + 1] = 0;
      continue;
    }
    const a = tg[i] / m[i];
    const b = tg[i + 1] / m[i];
    const h = a * a + b * b;
    if (h > 9) {
      const tau = 3 / Math.sqrt(h);
      tg[i] = tau * a * m[i];
      tg[i + 1] = tau * b * m[i];
    }
  }
  let d = `M${f(p[0].x)} ${f(p[0].y)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i] / 3;
    d += `C${f(p[i].x + h)} ${f(p[i].y + tg[i] * h)} ${f(p[i + 1].x - h)} ${f(p[i + 1].y - tg[i + 1] * h)} ${f(p[i + 1].x)} ${f(p[i + 1].y)}`;
  }
  return d;
}

/**
 * Smoothed path with gaps at nulls; values outside [lo, hi] are clamped to the edge and the
 * first point of every clipped run gets a caret marker appended to `clipG`.
 */
function buildPath(ts, vals, xOf, yOf, lo, hi, tStart, clipG, kind) {
  const runs = [];
  let run = null;
  let clipped = false;
  let before = null; // last finite sample left of the domain start
  for (let i = 0; i < ts.length; i += 1) {
    const tS = ts[i];
    const v = vals[i];
    if (!Number.isFinite(v)) {
      run = null;
      clipped = false;
      before = null;
      continue;
    }
    if (tS < tStart) {
      run = null;
      clipped = false;
      before = { tS, v };
      continue;
    }
    if (!run) {
      run = [];
      runs.push(run);
      if (before && tS > before.tS && tS > tStart) {
        // Start the line exactly on the domain edge instead of one sample in.
        const iv = before.v + ((v - before.v) * (tStart - before.tS)) / (tS - before.tS);
        run.push({ x: xOf(tStart), y: yOf(clamp(iv, lo, hi)) });
      }
    }
    before = null;
    const x = xOf(tS);
    const y = yOf(clamp(v, lo, hi));
    run.push({ x, y });
    const out = v > hi || v < lo;
    if (out && !clipped) {
      const up = v > hi;
      const xx = Math.round(x * 10) / 10;
      const yy = Math.round(y * 10) / 10;
      const tri = up
        ? `M${xx - 4} ${yy + 6}L${xx} ${yy + 1}L${xx + 4} ${yy + 6}Z`
        : `M${xx - 4} ${yy - 6}L${xx} ${yy - 1}L${xx + 4} ${yy - 6}Z`;
      const caret = el('path', { d: tri, class: `km-chart-clip km-chart-clip--${kind}` });
      caret.append(el('title', {}, t('core.chart.clipped')));
      clipG.append(caret);
    }
    clipped = out;
  }
  return runs.map(monotonePath).join('');
}
