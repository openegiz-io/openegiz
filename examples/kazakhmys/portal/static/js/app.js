/**
 * Shatyrkul portal v2 boot and shell wiring (V2_EXPERIENCE_CONTRACT.md §3–§5, §9, §14).
 *
 * Boot is a real four-stage ready-gate behind the survey-sheet curtain:
 *   atlas  - the Kazakhstan map is mounted and its first viewport is drawn (or the offline sheet);
 *   sites  - the five plant markers are on the map;
 *   scene  - the 3D maquette is built and its shaders are compiled off-screen;
 *   stream - the live SSE stream delivered its first hello / snapshot.
 * The curtain lifts only when all four are done (min 1.5 s, hard timeout 8.5 s), onto the map:
 * the plant is never flashed first unless `?view=plant`.
 *
 * `app.js` is the only writer of `<body>` state attributes. It owns the shell API (`KM.shell`):
 * layers and the map <-> maquette choreography (dive, warm-paper veil, assembly reveal), drawers,
 * mode / scenario / kill-switch actions, the tour state, the bi-directional hover link with the
 * cursor tooltip, the camera preset strip, KPI -> Gate chart jumps and the occluder rects that
 * the projected pins avoid.
 */

import { initI18n, t, getLang, setLang, onLangChange, applyTranslations, formatValue, formatNumber, formatUnit, unitJoiner } from './i18n.js';
import * as api from './api.js';
import * as motion from './motion.js';
import { DUR, wait, nextFrame, animateCounter, prefersReducedMotion } from './motion.js';
import { createTour, shouldAutostart } from './tour.js';

const VERSION = document.querySelector('meta[name="km-build"]')?.getAttribute('content') || 'dev';
const PARAMS = new URLSearchParams(window.location.search);
const DEBUG = PARAMS.get('debug') === '1';
const VIEWS = ['plant', 'map'];
const DRAWERS = ['passport', 'gate', 'thread', 'about'];
const MODES = ['MONITOR', 'ADVISORY', 'AUTO'];
const CAM_PRESETS = ['overview', 'mill', 'safetyGate', 'flotation', 'pump'];
const COMMANDS_KEEP = 50;
const HERO_ID = 'shatyrkul-of';
const EXPLORE_HINT_KEY = 'openegiz_km_explore_hint';
const EXPLORE_HINT_MS = 9000;

const PRELOADER_STAGES = ['atlas', 'sites', 'scene', 'stream'];
const PRELOADER_MIN_MS = 1500;
const PRELOADER_HARD_MS = 8500;
const STREAM_GRACE_MS = 4000;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const debug = (...args) => {
  // eslint-disable-next-line no-console
  if (DEBUG) console.debug('[km:app]', ...args);
};

/** Make sure the i18n loader merges the map / tour overlays this module family ships. */
function ensureOverlayMeta() {
  const needed = ['map', 'tour'];
  let meta = document.querySelector('meta[name="km-i18n-overlays"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'km-i18n-overlays');
    meta.setAttribute('content', '');
    document.head.appendChild(meta);
  }
  const have = (meta.getAttribute('content') || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const ns of needed) if (!have.includes(ns)) have.push(ns);
  meta.setAttribute('content', have.join(','));
}

async function importOptional(path) {
  try {
    return await import(path);
  } catch (err) {
    debug('optional module failed', path, err);
    return null;
  }
}

function pickFn(mod, names) {
  if (!mod) return null;
  for (const n of names) if (typeof mod[n] === 'function') return mod[n];
  if (mod.default && typeof mod.default === 'object') {
    for (const n of names) if (typeof mod.default[n] === 'function') return mod.default[n].bind(mod.default);
  }
  if (typeof mod.default === 'function' && names.includes('default')) return mod.default;
  return null;
}

/** Minimal contract-shaped store, used only if the shell's store.js is unavailable. */
function createLocalStore() {
  let state = {};
  const listeners = new Map();
  const emit = (event, payload) => {
    for (const fn of Array.from(listeners.get(event) || [])) {
      try {
        fn(payload);
      } catch (err) {
        debug('listener failed', event, err);
      }
    }
  };
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      emit('change', patch);
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    emit,
  };
}

const storeMod = await importOptional('./store.js');
const store = storeMod?.store || storeMod?.default || createLocalStore();

// ---- preloader (contract §3) -----------------------------------------------------------

function createPreloader() {
  const el = document.getElementById('cinema-preloader');
  const fillEl = document.getElementById('preloader-bar-fill');
  const stageEls = new Map();
  el?.querySelectorAll('.preloader-stage[data-stage]').forEach((li) => stageEls.set(li.dataset.stage, li));
  const done = new Set();
  const startedAt = performance.now();
  const held = PARAMS.get('holdcurtain') === '1';
  let release = null;
  const holdGate = held ? new Promise((r) => {
    release = r;
  }) : Promise.resolve();
  let lifted = false;
  let liftPromise = null;

  const render = () => {
    if (!el) return;
    // The ruler fills left to right: only the unbroken run of finished stages from the first one
    // counts, so the bar never sweeps past a stage label that is still pending.
    let passed = 0;
    let contiguous = true;
    let activeMarked = false;
    for (const key of PRELOADER_STAGES) {
      const li = stageEls.get(key);
      // A stage reads as done only once every stage before it is done, so labels light strictly in order.
      const isDone = done.has(key) && contiguous;
      if (isDone) passed += 1;
      else contiguous = false;
      if (!li) continue;
      li.classList.toggle('is-done', isDone);
      if (!isDone && !activeMarked) {
        li.classList.add('is-active');
        activeMarked = true;
      } else {
        li.classList.remove('is-active');
      }
    }
    if (fillEl) {
      fillEl.style.transform = `scaleX(${Math.max(0.1, passed / PRELOADER_STAGES.length)})`;
    }
    el.dataset.progress = String(passed);
  };

  const markDone = (stage) => {
    if (!PRELOADER_STAGES.includes(stage) || done.has(stage)) return;
    done.add(stage);
    debug('preloader stage', stage, Math.round(performance.now() - startedAt), 'ms');
    render();
  };

  const lift = ({ onLift } = {}) => {
    if (liftPromise) return liftPromise;
    liftPromise = (async () => {
      for (const key of PRELOADER_STAGES) done.add(key);
      render();
      const reduced = prefersReducedMotion();
      const noTour = PARAMS.get('notour') === '1';
      const minWait = reduced || noTour ? 120 : PRELOADER_MIN_MS;
      const remain = Math.max(0, minWait - (performance.now() - startedAt));
      if (remain > 0) await wait(remain);
      await holdGate;
      lifted = true;
      if (el) {
        el.classList.add('is-lifting');
        el.setAttribute('aria-hidden', 'true');
      }
      document.body.dataset.curtainLifted = 'true';
      onLift?.();
      window.setTimeout(() => el?.classList.add('is-gone'), reduced ? 160 : 680);
    })();
    return liftPromise;
  };

  // The tagline stays hidden until its translation is applied and Plex Sans is ready, so neither
  // the i18n swap nor the font swap moves text on the curtain (CLS 0).
  const revealTagline = () => {
    const tag = document.getElementById('preloader-tagline');
    if (!tag || tag.classList.contains('is-set')) return;
    const show = () => tag.classList.add('is-set');
    const fontReady = document.fonts?.load?.('500 16px "IBM Plex Sans"', tag.textContent || 'OpenEgiz');
    if (!fontReady) {
      show();
      return;
    }
    Promise.race([fontReady, wait(700)]).then(show, show);
  };

  render();
  return {
    markDone,
    lift,
    revealTagline,
    isLifted: () => lifted,
    isDone: (stage) => done.has(stage),
    stages: () => PRELOADER_STAGES.filter((s) => done.has(s)),
    hold: () => held,
    release: () => release?.(),
  };
}

const preloader = createPreloader();

// ---- body state ------------------------------------------------------------------------

const body = document.body;

function setBodyAttr(name, value) {
  if (value === null || value === undefined) {
    if (name in body.dataset) delete body.dataset[name];
    return;
  }
  const v = String(value);
  if (body.dataset[name] !== v) body.dataset[name] = v;
}

function syncPressed(selector, attr, value) {
  for (const btn of $$(selector)) {
    btn.setAttribute('aria-pressed', btn.getAttribute(attr) === value ? 'true' : 'false');
  }
}

const KPI_DIGITS = { recovery_pct: 1, p80_um: 0, specific_energy_kwh_t: 1 };

// Set once the shell dock module (`/js/dock.js` -> charts.js createDock) is mounted; it then
// owns the KPI readouts and this fallback renderer stays out of the way (one writer).
let dockMounted = false;

/** Fallback dock KPIs (only if charts.js createDock is unavailable). */
function renderKpis(s) {
  if (dockMounted) return;
  const metaKpis = store.get()?.meta?.kpis || [];
  for (const kpi of metaKpis) {
    const host = document.querySelector(`#km-kpis [data-kpi="${kpi.key}"]`);
    const v = s?.kpis?.[kpi.key];
    if (!host || !v) continue;
    const digits = KPI_DIGITS[kpi.key] ?? 1;
    const valueEl = host.querySelector('[data-kpi-value]');
    if (valueEl) {
      void animateCounter(valueEl, v.live, { format: (x) => formatValue(x, kpi.unit, { digits }), duration: DUR.counter });
    }
    const deltaEl = host.querySelector('[data-kpi-delta]');
    if (!deltaEl) continue;
    const d = typeof v.delta === 'number' && Number.isFinite(v.delta) ? v.delta : null;
    const show = d !== null && Math.abs(d) >= (kpi.delta_eps || 0) && Math.abs(d) > 0;
    deltaEl.hidden = !show;
    if (show) {
      const better = kpi.higher_is_better ? d > 0 : d < 0;
      const n = formatNumber(d, { digits, signed: true });
      deltaEl.textContent = `${n}${unitJoiner(kpi.unit)}${formatUnit(kpi.unit)}`;
      deltaEl.dataset.tone = better ? 'good' : 'bad';
    } else {
      deltaEl.textContent = '';
      delete deltaEl.dataset.tone;
    }
  }
}

function reflectSnapshot(s) {
  if (!s) return;
  if (s.mode) {
    setBodyAttr('mode', s.mode);
    syncPressed('[data-mode-set]', 'data-mode-set', s.mode);
    for (const btn of $$('[data-mode-set][role="radio"]')) {
      btn.setAttribute('aria-checked', btn.getAttribute('data-mode-set') === s.mode ? 'true' : 'false');
    }
  }
  renderKpis(s);
  if (s.scenario?.id) {
    setBodyAttr('scenario', s.scenario.id);
    syncPressed('[data-scenario-set]', 'data-scenario-set', s.scenario.id);
  }
  setBodyAttr('killSwitch', s.kill_switch?.engaged ? 'engaged' : 'released');
  const pending = s.gate?.pending_proposals || 0;
  const pill = $('#km-pending-count');
  if (pill) {
    pill.hidden = !(pending > 0);
    pill.textContent = pending > 0 ? String(pending) : '';
  }
  const ks = $('#km-kill-switch');
  if (ks) ks.setAttribute('aria-pressed', s.kill_switch?.engaged ? 'true' : 'false');
}

// ---- occluders -------------------------------------------------------------------------

function getOccluderRects() {
  const rects = [];
  for (const el of $$('[data-occluder]')) {
    if (el.hidden || el.closest('[hidden]')) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const r = restingRect(el, style);
    if (r && r.width > 0 && r.height > 0) rects.push(r);
  }
  return rects;
}

/**
 * Where a sliding panel will come to rest. While the drawer / bottom sheet / showcase dock
 * animates in, its transform is mid-flight; pins are laid out against the final rect so they
 * hide before the panel covers them. A closing panel no longer occludes.
 */
function restingRect(el, style) {
  const r = el.getBoundingClientRect();
  if (!['km-drawer', 'km-showcase-dock'].includes(el.id)) return r;
  const state = el.dataset.state;
  if (state === 'closing' || state === 'closed' || state === 'hidden') return null;
  if (el.dataset.dragging === 'true') return r;
  const tf = style.transform;
  if (!tf || tf === 'none' || typeof DOMMatrixReadOnly !== 'function') return r;
  try {
    const m = new DOMMatrixReadOnly(tf);
    return new DOMRect(r.left - m.m41, r.top - m.m42, r.width, r.height);
  } catch {
    return r;
  }
}

/** Re-run pin layout whenever an occluding panel opens, closes, snaps, resizes or finishes moving. */
function watchOccluders() {
  const targets = ['#km-drawer', '#km-showcase-dock', '#km-closing', '#km-dock', '#km-cam-bar'].map((sel) => $(sel)).filter(Boolean);
  if (!targets.length) return;
  const mo = new MutationObserver(() => relayoutPins());
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => relayoutPins()) : null;
  for (const el of targets) {
    mo.observe(el, { attributes: true, attributeFilter: ['hidden', 'data-state', 'data-dragging', 'data-scene', 'style', 'class'] });
    ro?.observe(el);
    el.addEventListener('transitionend', (ev) => {
      if (ev.target === el) relayoutPins();
    });
  }
  mo.observe(body, { attributes: true, attributeFilter: ['data-tour', 'data-view'] });
}

// ---- KM global -------------------------------------------------------------------------

let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});

const KM = {
  version: VERSION,
  ready,
  store,
  api,
  motion,
  preloader,
  shell: null,
  stage: null,
  map: null,
  tour: null,
};
window.KM = KM;

let drawerApi = null; // {open(kind, opts), close(), update?(snapshot)} adapter over drawers.js
let mapPromise = null;
let relayoutQueued = false;

function relayoutPins() {
  if (relayoutQueued) return;
  relayoutQueued = true;
  requestAnimationFrame(() => {
    relayoutQueued = false;
    try {
      KM.stage?.relayoutPins?.();
    } catch (err) {
      debug('relayout failed', err);
    }
  });
}

/** On narrow screens the drawer is a bottom sheet; re-frame the camera into the strip above it. */
function reframeForSheet() {
  if (!window.matchMedia?.('(max-width: 600px)').matches) return;
  requestAnimationFrame(() => {
    try {
      KM.stage?.reframe?.({ animate: true });
    } catch (err) {
      debug('reframe failed', err);
    }
  });
}

function announce(text) {
  const live = $('#km-live');
  if (!live || !text) return;
  live.textContent = '';
  requestAnimationFrame(() => {
    live.textContent = text;
  });
}

const tr = (key, fallback = '') => {
  const v = t(key);
  return v && v !== key ? v : fallback;
};

// ---- layers and the warm-paper veil (contract §5) ---------------------------------------

function setLayer(view) {
  const layers = [['#km-map', 'map'], ['#km-stage', 'plant']];
  for (const [sel, v] of layers) {
    const el = $(sel);
    if (!el) continue;
    const on = v === view;
    el.dataset.active = on ? 'true' : 'false';
    el.hidden = false;
    el.toggleAttribute('inert', !on);
    if (on) el.removeAttribute('aria-hidden');
    else el.setAttribute('aria-hidden', 'true');
  }
  setBodyAttr('view', view);
  for (const btn of $$('[data-view-target]')) {
    if (btn.getAttribute('data-view-target') === view) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  }
  store.set({ view });
  store.emit('view', view);
}

const veil = {
  get el() {
    return $('#km-transition-veil');
  },
  ms() {
    return prefersReducedMotion() ? 80 : DUR.veil;
  },
  async bloom(point = null) {
    const el = this.el;
    if (!el) return;
    const x = point && Number.isFinite(point.x) ? point.x : window.innerWidth / 2;
    const y = point && Number.isFinite(point.y) ? point.y : window.innerHeight / 2;
    el.style.setProperty('--veil-x', `${Math.round(x)}px`);
    el.style.setProperty('--veil-y', `${Math.round(y)}px`);
    el.dataset.state = 'in';
    await wait(this.ms());
    el.dataset.state = 'hold';
  },
  async release() {
    const el = this.el;
    if (!el) return;
    el.dataset.state = 'out';
    await wait(this.ms());
    if (el.dataset.state === 'out') el.dataset.state = 'idle';
  },
};

let transition = null;

/**
 * Map -> maquette: dive into the Shatyrkul pin, bloom the warm-paper veil from the pin, swap
 * layers behind it, release the veil while the plant assembles itself -X -> +X, then the pins
 * stagger in (cutaway3d.js, on reveal-complete).
 */
async function enterPlantFromMap({ dive = true, fast = false } = {}) {
  if (transition) await transition.catch(() => null);
  if (body.dataset.view === 'plant') return;
  const run = (async () => {
    setBodyAttr('transition', 'diving');
    hideHoverTip();
    const stage = KM.stage;
    const map = KM.map;
    const reduced = prefersReducedMotion();
    try {
      stage?.prepareAssembly?.();
    } catch (err) {
      debug('prepareAssembly failed', err);
    }
    map?.setTourMode?.(Boolean(KM.tour?.isActive?.()));
    let bloom = null;
    const startBloom = () => {
      if (!bloom) bloom = veil.bloom(map?.getHeroScreenPoint?.() || null);
      return bloom;
    };
    if (dive && !reduced && map?.flyDiveIntoPlant) {
      try {
        await map.flyDiveIntoPlant({
          durationMs: DUR.dive,
          onProgress: (p) => {
            if (p >= 0.6) startBloom();
          },
        });
      } catch (err) {
        debug('dive failed', err);
      }
    }
    await startBloom();
    stage?.setPaused?.(false);
    setLayer('plant');
    stage?.resize?.();
    try {
      await stage?.setCameraPreset?.('overview', { animate: false });
    } catch (err) {
      debug('preset failed', err);
    }
    stage?.renderFrame?.();
    await nextFrame();
    const reveal = stage?.playAssemblyReveal
      ? Promise.resolve(stage.playAssemblyReveal({ fast: fast || reduced })).catch(() => null)
      : Promise.resolve();
    await veil.release();
    await reveal;
    stage?.setPinsVisible?.(true);
    setBodyAttr('transition', 'idle');
    syncCamBar();
    relayoutPins();
    announce(tr('core.transition.entering', tr('map.hero.enter')));
  })();
  transition = run;
  try {
    await run;
  } finally {
    if (transition === run) transition = null;
  }
}

/** Maquette -> map: veil from the centre, jump to the cluster, release and soar out to Kazakhstan. */
async function returnToMap({ target = 'overview' } = {}) {
  if (transition) await transition.catch(() => null);
  if (body.dataset.view === 'map') {
    if (target === 'cluster') await KM.map?.flyToCluster?.({ animate: true });
    return;
  }
  const run = (async () => {
    setBodyAttr('transition', 'surfacing');
    hideHoverTip();
    hideExploreHint();
    if (store.get()?.drawer?.kind === 'passport') shell.closeDrawer();
    await veil.bloom(null);
    setLayer('map');
    KM.stage?.setIdleDrift?.(false);
    KM.stage?.setPaused?.(true);
    const map = await ensureMap();
    map?.resize?.();
    map?.setTourMode?.(Boolean(KM.tour?.isActive?.()));
    try {
      await map?.flyToCluster?.({ animate: false });
    } catch (err) {
      debug('cluster jump failed', err);
    }
    await nextFrame();
    const out = veil.release();
    if (target === 'overview') {
      await wait(prefersReducedMotion() ? 0 : 120);
      await map?.flyToOverview?.({ animate: true, durationMs: DUR.overview });
    }
    await out;
    setBodyAttr('transition', 'idle');
    relayoutPins();
  })();
  transition = run;
  try {
    await run;
  } finally {
    if (transition === run) transition = null;
  }
}

async function ensureMap() {
  if (KM.map) return KM.map;
  if (!mapPromise) {
    mapPromise = (async () => {
      const mod = await importOptional('./map.js');
      if (!mod?.createMap) return null;
      let sites = store.get()?.sites;
      if (!sites) {
        sites = await api.getSites().catch(() => null);
        store.set({ sites });
      }
      const ctrl = await mod.createMap({
        container: $('#km-map-canvas'),
        sites,
        t,
        lang: getLang(),
        offline: PARAMS.get('offline') === '1',
        onEnterPlant: async (siteId) => {
          debug('enter plant', siteId);
          if (KM.tour?.isActive?.()) {
            KM.tour.go?.(2);
            return;
          }
          await shell.setView('plant', { animate: true, dive: true });
          shell.startFreeExplore({ hint: true });
        },
      });
      KM.map = ctrl;
      // The tour may already be running (hard-timeout lift): hand the map its current mode.
      ctrl?.setTourMode?.(Boolean(KM.tour?.isActive?.()));
      if (ctrl) syncPressed('[data-basemap-set]', 'data-basemap-set', ctrl.getBasemap?.() || 'relief');
      return ctrl;
    })();
  }
  return mapPromise;
}

// ---- hover tooltip (contract §9.3) ------------------------------------------------------

let tipHideTimer = 0;

function hideHoverTip() {
  const tip = $('#km-hover-tip');
  if (!tip) return;
  clearTimeout(tipHideTimer);
  tip.dataset.visible = 'false';
}

function showHoverTip({ label, value, clientX, clientY }) {
  const tip = $('#km-hover-tip');
  if (!tip || !label) return hideHoverTip();
  clearTimeout(tipHideTimer);
  const titleEl = tip.querySelector('.km-hover-tip-title');
  const valueEl = tip.querySelector('.km-hover-tip-value');
  if (titleEl && titleEl.textContent !== label) titleEl.textContent = label;
  if (valueEl) {
    const v = value || '';
    if (valueEl.textContent !== v) valueEl.textContent = v;
    valueEl.hidden = !v;
  }
  tip.dataset.visible = 'true';
  const pad = 12;
  const w = tip.offsetWidth || 220;
  const h = tip.offsetHeight || 64;
  let x = clientX + 18;
  let y = clientY + 20;
  if (x + w > window.innerWidth - pad) x = clientX - w - 14;
  if (y + h > window.innerHeight - pad) y = clientY - h - 14;
  x = Math.max(pad, Math.min(window.innerWidth - w - pad, x));
  y = Math.max(pad, Math.min(window.innerHeight - h - pad, y));
  tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}

let tipPinId = null;

/** Keep the tooltip reading in step with its pin while the cursor rests on a machine. */
function refreshHoverTip() {
  const tip = $('#km-hover-tip');
  if (!tip || tip.dataset.visible !== 'true' || !tipPinId) return;
  const pinValue = $(`#km-pins .km-pin[data-pin="${tipPinId}"] .km-pin-value`)?.textContent?.replace(/\s+/g, ' ').trim();
  const valueEl = tip.querySelector('.km-hover-tip-value');
  if (valueEl && pinValue && valueEl.textContent !== pinValue) valueEl.textContent = pinValue;
}

function bindStageHover(stage) {
  if (!stage?.onHover) return;
  stage.onHover((h) => {
    tipPinId = h?.thingId ? h.pinId || null : null;
    if (!h || !h.thingId || h.source !== 'mesh' || body.dataset.view !== 'plant' || body.dataset.transition !== 'idle') {
      clearTimeout(tipHideTimer);
      tipHideTimer = setTimeout(hideHoverTip, 60);
      return;
    }
    showHoverTip(h);
  });
}

// ---- free exploration hint and camera bar -------------------------------------------------

let exploreTimer = 0;
let exploreOff = null;

function hideExploreHint() {
  const hint = $('#km-explore-hint');
  if (hint) hint.dataset.visible = 'false';
  clearTimeout(exploreTimer);
  exploreOff?.();
  exploreOff = null;
}

function showExploreHintOnce() {
  const hint = $('#km-explore-hint');
  if (!hint) return;
  try {
    if (window.localStorage?.getItem(EXPLORE_HINT_KEY) === '1') return;
    window.localStorage?.setItem(EXPLORE_HINT_KEY, '1');
  } catch {
    /* storage blocked: show it this once */
  }
  hint.dataset.visible = 'true';
  const dismiss = () => hideExploreHint();
  const stageEl = $('#km-stage');
  stageEl?.addEventListener('pointerdown', dismiss, { once: true });
  stageEl?.addEventListener('wheel', dismiss, { once: true, passive: true });
  exploreOff = () => {
    stageEl?.removeEventListener('pointerdown', dismiss);
    stageEl?.removeEventListener('wheel', dismiss);
  };
  exploreTimer = setTimeout(dismiss, EXPLORE_HINT_MS);
}

function syncCamBar() {
  const current = $('#km-stage')?.dataset.camera || KM.stage?.getCameraPreset?.() || '';
  for (const btn of $$('[data-cam-preset]')) {
    btn.setAttribute('aria-pressed', btn.getAttribute('data-cam-preset') === current ? 'true' : 'false');
  }
}

function watchCamera() {
  const stageEl = $('#km-stage');
  if (!stageEl) return;
  new MutationObserver(() => syncCamBar()).observe(stageEl, { attributes: true, attributeFilter: ['data-camera'] });
}

// ---- shell API -------------------------------------------------------------------------

const TOUR_HIDDEN = ['#km-dock', '#km-cam-bar', '#km-drawer-buttons', '#km-view-switch', '#km-tour-replay'];

const shell = {
  async setView(view, { animate = true, dive = true, fast = false, target = 'overview' } = {}) {
    if (!VIEWS.includes(view)) return;
    const current = body.dataset.view;
    if (view === current && !transition) {
      if (view === 'map' && !KM.tour?.isActive?.() && animate) await KM.map?.flyToOverview?.({ animate: true });
      return;
    }
    if (view === 'plant') {
      if (animate) {
        await enterPlantFromMap({ dive, fast });
      } else {
        KM.stage?.prepareAssembly?.();
        KM.stage?.setPaused?.(false);
        setLayer('plant');
        KM.stage?.resize?.();
        await Promise.resolve(KM.stage?.playAssemblyReveal?.({ fast: true })).catch(() => null);
        KM.stage?.setPinsVisible?.(true);
      }
    } else if (animate) {
      await returnToMap({ target });
    } else {
      setLayer('map');
      KM.stage?.setPaused?.(true);
      const map = await ensureMap();
      map?.resize?.();
      if (target === 'cluster') await map?.flyToCluster?.({ animate: false });
      else await map?.flyToOverview?.({ animate: false });
    }
    relayoutPins();
  },
  enterPlant: (opts) => enterPlantFromMap(opts),
  returnToMap: (opts) => returnToMap(opts),
  openDrawer(kind, { thingId, kpi } = {}) {
    if (!DRAWERS.includes(kind)) return;
    const prev = store.get()?.drawer || {};
    store.set({ drawer: { kind, thingId: thingId || null } });
    setBodyAttr('drawer', kind);
    hideHoverTip();
    for (const btn of $$('[data-drawer-open]')) {
      btn.setAttribute('aria-expanded', btn.getAttribute('data-drawer-open') === kind ? 'true' : 'false');
    }
    if (kind === 'passport' && thingId) {
      store.set({ selected: thingId });
      KM.stage?.select?.(thingId);
      store.emit('select', thingId);
    }
    drawerApi?.open(kind, { thingId, kpi });
    if (prev.kind !== kind || prev.thingId !== thingId) store.emit('drawer', { kind, thingId: thingId || null, kpi: kpi || null });
    relayoutPins();
    reframeForSheet();
  },
  closeDrawer() {
    const prev = store.get()?.drawer || {};
    if (!prev.kind) return;
    drawerApi?.close();
    store.set({ drawer: { kind: null, thingId: null }, selected: null });
    setBodyAttr('drawer', 'none');
    for (const btn of $$('[data-drawer-open]')) btn.setAttribute('aria-expanded', 'false');
    KM.stage?.select?.(null);
    store.emit('drawer', { kind: null, thingId: null });
    relayoutPins();
    reframeForSheet();
  },
  applySnapshot,
  async setMode(mode) {
    if (!MODES.includes(mode)) return null;
    const res = await api.postMode(mode);
    const s = store.get()?.snapshot;
    if (s) applySnapshot({ ...s, mode: res?.default_mode || mode });
    announce(`${tr('core.mode.aria')}: ${tr(`core.mode.${mode}.label`, mode)}`);
    if (mode !== 'ADVISORY') void refreshProposals();
    return res;
  },
  async setScenario(id) {
    const res = await api.postScenario(id);
    const s = store.get()?.snapshot;
    if (s && res?.scenario) applySnapshot({ ...s, scenario: res.scenario });
    void refreshThread();
    void refreshHistory();
    return res;
  },
  async setKillSwitch(engaged) {
    const res = await api.postKillSwitch(engaged);
    const s = store.get()?.snapshot;
    if (s && res?.kill_switch) applySnapshot({ ...s, kill_switch: res.kill_switch });
  },
  setTourActive(active) {
    setBodyAttr('tour', active ? 'on' : 'off');
    if (!active) setBodyAttr('tourScene', null);
    for (const sel of TOUR_HIDDEN) $(sel)?.toggleAttribute('inert', Boolean(active));
    const dock = $('#km-dock');
    if (dock) {
      if (active) dock.setAttribute('data-muted', 'true');
      else dock.removeAttribute('data-muted');
    }
    if (active) {
      hideExploreHint();
      if (store.get()?.drawer?.kind) shell.closeDrawer();
    } else {
      KM.stage?.setSpotlight?.(null);
      KM.stage?.setPinFocus?.(null);
      KM.stage?.setDigitalThreadSweep?.(false);
      KM.stage?.setIdleDrift?.(false);
    }
    KM.map?.setTourMode?.(Boolean(active));
    store.set({ tourActive: !!active });
    store.emit('tour', { active: !!active });
    relayoutPins();
  },
  setTourScene(id) {
    setBodyAttr('tourScene', id || null);
  },
  /** Free exploration inside the maquette (after the tour or a map dive). */
  startFreeExplore({ hint = true } = {}) {
    setBodyAttr('explore', 'true');
    syncCamBar();
    if (hint && body.dataset.view === 'plant') showExploreHintOnce();
  },
  getOccluderRects,
  announce,
  relayoutPins,
};
KM.shell = shell;

// ---- store updates -----------------------------------------------------------------------

function applySnapshot(s) {
  if (!s || s.schema !== 'km.state.v1') return;
  const prev = store.get()?.snapshot;
  if (prev && typeof prev.seq === 'number' && typeof s.seq === 'number' && s.seq < prev.seq && s.mode === prev.mode) return;
  store.set({ snapshot: s });
  reflectSnapshot(s);
  try {
    KM.stage?.update?.(s);
  } catch (err) {
    debug('stage update failed', err);
  }
  refreshHoverTip();
  drawerApi?.update?.(s);
  store.emit('snapshot', s);
}

function upsertProposal(p) {
  const list = (store.get()?.proposals || []).filter((x) => x.id !== p.id);
  const next = p.status === 'pending' ? [p, ...list] : list;
  store.set({ proposals: next });
  store.emit('proposal', p);
}

function pushCommand(decision) {
  const list = store.get()?.commands || [];
  const next = [decision, ...list.filter((c) => c?.audit?.id !== decision?.audit?.id)].slice(0, COMMANDS_KEEP);
  store.set({ commands: next });
  store.emit('command', decision);
  try {
    KM.stage?.pulseCommand?.(decision);
  } catch (err) {
    debug('pulse failed', err);
  }
}

async function refreshProposals() {
  const res = await api.getProposals({ status: 'pending' }).catch(() => null);
  if (res) {
    store.set({ proposals: res.items || [] });
    store.emit('proposal', null);
  }
}

async function refreshCommands() {
  const res = await api.getCommands({ limit: 20 }).catch(() => null);
  if (!res) return;
  const items = (res.items || []).map((rec) => ({
    schema: 'km.decision.v1', correlation_id: rec.correlation_id, thing_id: rec.thing_id, field: rec.field,
    status: rec.status, mode: rec.mode, requested_value: rec.requested_value, applied_value: rec.applied_value,
    proposal_id: rec.proposal_id, audit: rec,
  }));
  store.set({ commands: items });
  store.emit('command', null);
}

async function refreshThread() {
  const th = await api.getThread('current').catch(() => null);
  if (th) {
    store.set({ thread: th });
    store.emit('thread', null);
  }
}

let threadTimer = null;
function scheduleThreadRefresh() {
  if (threadTimer) return;
  threadTimer = setTimeout(() => {
    threadTimer = null;
    void refreshThread();
  }, 400);
}

async function refreshHistory() {
  const h = await api.getHistory(600).catch(() => null);
  if (h) {
    store.set({ history: h });
    store.emit('history', h);
  }
}

async function refreshAll() {
  const s = await api.getState().catch(() => null);
  if (s) applySnapshot(s);
  await Promise.all([refreshProposals(), refreshCommands(), refreshThread(), refreshHistory()]);
}

// ---- DOM wiring ----------------------------------------------------------------------------

function bindShellControls() {
  document.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    const viewBtn = target.closest('[data-view-target]');
    if (viewBtn) {
      ev.preventDefault();
      const view = viewBtn.getAttribute('data-view-target');
      void shell.setView(view, { animate: true }).then(() => {
        if (view === 'plant') shell.startFreeExplore({ hint: true });
      });
      return;
    }
    const langBtn = target.closest('[data-lang-set]');
    if (langBtn) {
      ev.preventDefault();
      void setLang(langBtn.getAttribute('data-lang-set'));
      return;
    }
    const drawerBtn = target.closest('[data-drawer-open]');
    if (drawerBtn) {
      ev.preventDefault();
      const kind = drawerBtn.getAttribute('data-drawer-open');
      if (store.get()?.drawer?.kind === kind) shell.closeDrawer();
      else shell.openDrawer(kind);
      return;
    }
    if (target.closest('#km-drawer-close')) {
      ev.preventDefault();
      shell.closeDrawer();
      return;
    }
    const kpiBtn = target.closest('[data-kpi-jump]');
    if (kpiBtn) {
      ev.preventDefault();
      shell.openDrawer('gate', { kpi: kpiBtn.getAttribute('data-kpi') });
      return;
    }
    const camBtn = target.closest('[data-cam-preset]');
    if (camBtn) {
      ev.preventDefault();
      const name = camBtn.getAttribute('data-cam-preset');
      if (!CAM_PRESETS.includes(name)) return;
      hideExploreHint();
      for (const b of $$('[data-cam-preset]')) b.setAttribute('aria-pressed', b === camBtn ? 'true' : 'false');
      void Promise.resolve(KM.stage?.setCameraPreset?.(name, { animate: true })).then(syncCamBar, () => null);
      return;
    }
    const modeBtn = target.closest('[data-mode-set]');
    if (modeBtn && !modeBtn.disabled && !modeBtn.closest('#km-showcase-dock')) {
      ev.preventDefault();
      shell.setMode(modeBtn.getAttribute('data-mode-set')).catch((err) => announce(err.message));
      return;
    }
    const scenBtn = target.closest('[data-scenario-set]');
    if (scenBtn && !scenBtn.disabled && !scenBtn.closest('#km-showcase-dock')) {
      ev.preventDefault();
      shell.setScenario(scenBtn.getAttribute('data-scenario-set')).catch((err) => announce(err.message));
      return;
    }
    const baseBtn = target.closest('[data-basemap-set]');
    if (baseBtn) {
      ev.preventDefault();
      const name = baseBtn.getAttribute('data-basemap-set');
      KM.map?.setBasemap?.(name);
      syncPressed('[data-basemap-set]', 'data-basemap-set', KM.map?.getBasemap?.() || name);
      return;
    }
    if (target.closest('#km-tour-replay')) {
      ev.preventDefault();
      shell.closeDrawer();
      void KM.tour?.start({ step: 0 });
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || ev.defaultPrevented) return;
    if (KM.tour?.isActive?.()) return; // the tour handles its own Esc
    if (store.get()?.drawer?.kind) {
      ev.preventDefault();
      shell.closeDrawer();
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    hideHoverTip();
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      KM.stage?.resize?.();
      KM.map?.resize?.();
      relayoutPins();
    }, 80);
  });
  window.addEventListener('blur', hideHoverTip);
}

async function mountShellModules() {
  const dockMod = await importOptional('./dock.js');
  const dockInit = pickFn(dockMod, ['createDock', 'initDock', 'mountDock']);
  if (dockInit) {
    try {
      const dock = await dockInit({ root: $('#km-dock'), store, api, shell, t });
      dockMounted = !!dock;
    } catch (err) {
      debug('dock init failed', err);
    }
  }
  const drawerMod = await importOptional('./drawer.js');
  const drawerInit = pickFn(drawerMod, ['createDrawer', 'initDrawer', 'mountDrawer']);
  if (drawerInit) {
    try {
      const ctrl = await drawerInit({ root: $('#km-drawer'), store, api, shell, t });
      if (ctrl) {
        drawerApi = {
          open: (kind, opts) => (ctrl.open || ctrl.openDrawer)?.call(ctrl, kind, opts),
          close: () => (ctrl.close || ctrl.closeDrawer)?.call(ctrl),
          update: (s) => ctrl.update?.(s),
        };
      }
    } catch (err) {
      debug('drawer init failed', err);
    }
  }
}

async function mountStage(meta, snapshot) {
  const stageEl = $('#km-stage');
  const mod = await importOptional('./cutaway3d.js');
  if (!mod?.createStage) {
    stageEl?.setAttribute('data-ready', 'false');
    return null;
  }
  const model = PARAMS.get('model') === 'glb' ? 'glb' : 'procedural';
  const renderer = PARAMS.get('renderer') === 'canvas2d' ? 'canvas2d' : 'auto';
  try {
    const stage = await mod.createStage({
      host: $('#km-stage-canvas'),
      pinLayer: $('#km-pins'),
      meta,
      snapshot,
      model,
      renderer,
      t,
      reducedMotion: prefersReducedMotion(),
      onSelect: (thingId) => {
        hideHoverTip();
        hideExploreHint();
        if (thingId) shell.openDrawer('passport', { thingId });
      },
      onHover: (thingId) => store.emit('hover', thingId),
      getOccluderRects,
    });
    bindStageHover(stage);
    const preset = PARAMS.get('preset');
    if (preset) await stage.setCameraPreset?.(preset, { animate: false });
    return stage;
  } catch (err) {
    debug('stage failed', err);
    return null;
  }
}

/** Resolves on the first SSE hello / snapshot, or after a grace period without SSE. */
function openLiveStream() {
  let resolveFirst;
  const first = new Promise((r) => {
    resolveFirst = r;
  });
  const grace = setTimeout(() => resolveFirst('grace'), STREAM_GRACE_MS);
  const settle = (why) => {
    clearTimeout(grace);
    resolveFirst(why);
  };
  api.openStream({
    onHello: (h) => {
      debug('hello', h);
      settle('hello');
    },
    onSnapshot: (s) => {
      applySnapshot(s);
      settle('snapshot');
    },
    onCommand: pushCommand,
    onProposal: upsertProposal,
    onAssay: (a) => store.emit('assay', a),
    onThread: (payload) => {
      store.emit('thread', payload);
      scheduleThreadRefresh();
    },
    onStatus: (status, info) => {
      store.set({ stream: status });
      store.emit('stream', status);
      setBodyAttr('stream', status);
      if (status === 'open' && info?.reconnected) void refreshAll();
    },
  });
  return first;
}

async function boot() {
  ensureOverlayMeta();
  const initialView = PARAMS.get('view') === 'plant' ? 'plant' : 'map';
  setLayer(initialView);
  setBodyAttr('drawer', 'none');
  setBodyAttr('tour', 'off');
  setBodyAttr('transition', 'idle');

  const lang = await initI18n({ namespaces: ['core', 'stage', 'map', 'tour'] });
  setBodyAttr('lang', lang);
  applyTranslations(document);
  preloader.revealTagline();
  store.set({ lang, view: initialView, drawer: { kind: null, thingId: null }, selected: null, tourActive: false,
    proposals: [], commands: [], stream: 'connecting' });
  bindShellControls();

  const [meta, snapshot, sites] = await Promise.all([api.getMeta(), api.getState(), api.getSites().catch(() => null)]);
  store.set({ meta, sites });
  store.emit('meta', meta);
  applySnapshot(snapshot);

  onLangChange((next) => {
    setBodyAttr('lang', next);
    store.set({ lang: next });
    applyTranslations(document);
    KM.map?.setLang?.(next);
    renderKpis(store.get()?.snapshot);
    store.emit('lang', next);
    hideHoverTip();
    relayoutPins();
  });

  await mountShellModules();

  const streamGate = openLiveStream().then(() => preloader.markDone('stream'));

  const atlasGate = (async () => {
    const map = await ensureMap();
    try {
      if (map?.waitUntilReady) {
        const r = await map.waitUntilReady();
        preloader.markDone('atlas');
        if (r?.sitesMounted !== false) preloader.markDone('sites');
      } else {
        await map?.whenIdle?.({ timeout: 6000 });
        preloader.markDone('atlas');
      }
    } catch (err) {
      debug('map ready failed', err);
      preloader.markDone('atlas');
    }
    if ($$('#km-map [data-site-id]').length || !map) preloader.markDone('sites');
    // Frame Kazakhstan behind the curtain only; once it has lifted, the tour or the visitor owns the camera.
    if (initialView === 'map' && !preloader.isLifted()) await map?.flyToOverview?.({ animate: false });
  })();

  const sceneGate = (async () => {
    KM.stage = await mountStage(meta, store.get()?.snapshot || snapshot);
    const stage = KM.stage;
    if (stage) {
      stage.prepareAssembly?.();
      try {
        if (stage.precompile) await stage.precompile();
        else stage.renderFrame?.();
      } catch (err) {
        debug('precompile failed', err);
      }
      if (initialView === 'map') stage.setPaused?.(true);
    }
    preloader.markDone('scene');
  })();

  void Promise.all([refreshProposals(), refreshCommands(), refreshThread(), refreshHistory()]);

  await Promise.race([Promise.all([atlasGate, sceneGate, streamGate]), wait(PRELOADER_HARD_MS)]);

  KM.tour = createTour({ root: $('#km-showcase-dock'), closing: $('#km-closing'), shell, store, api, t });
  watchOccluders();
  watchCamera();

  // A `?view=plant` deep link is an explicit "take me to the maquette": no autostarted tour.
  const autostart = shouldAutostart() && initialView === 'map';
  const lift = preloader.lift();
  if (!preloader.hold()) await lift;

  if (initialView === 'plant') {
    await Promise.resolve(KM.stage?.playAssemblyReveal?.({ fast: true })).catch(() => null);
    KM.stage?.setPinsVisible?.(true);
    if (!autostart) shell.startFreeExplore({ hint: false });
  }
  if (autostart) void KM.tour.start({ step: 0 });
  else KM.map?.setTourMode?.(false);

  relayoutPins();
  syncCamBar();
  resolveReady();
  window.dispatchEvent(new CustomEvent('km:ready', { detail: { version: VERSION } }));
}

boot().catch((err) => {
  debug('boot failed', err);
  const status = $('#km-stage-status');
  if (status) status.textContent = t('core.error.boot');
  void preloader.lift();
  resolveReady();
  window.dispatchEvent(new CustomEvent('km:ready', { detail: { version: VERSION, error: String(err?.message || err) } }));
});
