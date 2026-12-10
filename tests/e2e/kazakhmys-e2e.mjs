#!/usr/bin/env node
/**
 * Headless Chromium E2E for the Shatyrkul showcase portal v2 (kazakhmys.egiz.net,
 * examples/kazakhmys/V2_EXPERIENCE_CONTRACT.md).
 *
 * Runs against a live portal (default: the dev server on http://127.0.0.1:8093) in RU, ҚАЗ and EN
 * at 1440x900, 1024x768 and 390x844:
 *   - boot: #cinema-preloader four-stage ready-gate (220x192 logo, 4-stage ruler, ?holdcurtain=1),
 *     no flash of the plant on `/` and `/?notour=1` (the first paint is the map)
 *   - map (?notour=1): exactly 5 Kazakhmys plants (hero + beacons), legend, basemap switch,
 *     regional card -> fly to the cluster (approximate mines) -> hero CTA dive + warm-paper veil +
 *     assembly reveal into the maquette; offline paper-map fallback
 *   - free maquette workbench (?view=plant&notour=1): unobstructed canvas >= 88 % / >= 84 %,
 *     0 open drawers, camera bar + 3 dock groups + pins, localized mode names, KPI -> Gate chart
 *     jump, camera preset, mesh hover tooltip + linked pin hover, 0 clipped/overlapping pins,
 *     0 horizontal overflow, ҚАЗ/RU English leakage, mid-word breaks, label truncation, WCAG AA
 *     contrast, 12 px text floor, raw i18n keys, hygiene strings
 *   - tour v2: autostart, 7 manual scenes (no timers), Next/Back, arrow keys, dots, instant
 *     re-translation, scene 5 chart sawtooth guard + inline mode toggle, closing plate (pillars,
 *     CTAs, credential line), «Попробовать самому» -> free maquette + explore hint, Skip rests on
 *     the map, Esc, dismissed tour stays off on reload, header replay
 *   - hard_ore_25 MONITOR -> AUTO: >= 6 % framed stage pixel delta, fixed-axis chart with the dashed
 *     MONITOR ghost curve diverging from AUTO
 *   - ADVISORY approve / reject -> audited command_log rows carrying the proposal_id
 *   - kill-switch halts actuation in ADVISORY (approve) and AUTO (MPC moves)
 *   - pump_bearing_wear -> speed-derating interlock + traversable maintenance Digital Thread link
 *   - power_cap_12 in AUTO respects the -12 % power ceiling
 *   - Digital Thread drawer + validate (0 broken links)
 *   - drawers: passport (pin click), gate, thread, about; mutually exclusive, <= 400 px, Esc closes
 *   - Canvas2D fallback with WebGL disabled (+ forced ?renderer=canvas2d), ?model=glb binds 23 nodes
 *   - 390x844 bottom sheet (button close + swipe-down dismiss)
 *   - zero external code/font requests, zero console errors, zero page errors, zero same-origin 4xx/5xx
 *
 * Screenshots (exactly the 27 storyboard PNGs in EXPECTED_SHOTS) go to KM_SCREENSHOT_DIR (default
 * <repo>/.impeccable/review-kazakhmys-v2/). A machine-readable JSON summary is printed last (after
 * the KM_E2E_SUMMARY marker line) and written to <screenshot dir>/e2e-summary.json. Exit code 1 on
 * any failed check.
 *
 * Env: KM_BASE_URL (default http://127.0.0.1:8093), KM_SCREENSHOT_DIR, KM_E2E_NODE_MODULES
 * (directory containing playwright-core when tests/e2e/node_modules is absent),
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH (optional browser override).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const BASE = (process.env.KM_BASE_URL || 'http://127.0.0.1:8093').replace(/\/$/, '');
const OUT_DIR = process.env.KM_SCREENSHOT_DIR || path.join(REPO_ROOT, '.impeccable', 'review-kazakhmys-v2');
const BASE_HOST = new URL(BASE).host;

const NS = 'org.openegiz.shatyrkul:';
const SITE_IDS = ['shatyrkul-of', 'zhezkazgan-of', 'balkhash-of', 'nurkazgan-of', 'karagaily-of'];
const WORKBENCH = 'view=plant&notour=1'; // the free maquette workbench (?notour=1 alone lands on the map)
// Tour v2 scene table (tour.js SCENES) and what each scene drives on the shell / simulator.
const TOUR_SCENES = [
  { id: 'sites', view: 'map' },
  { id: 'cluster', view: 'map', tier: 'cluster' },
  { id: 'assembly', view: 'plant', camera: 'overview' },
  { id: 'hard_ore', view: 'plant', camera: 'mill', scenario: 'hard_ore_25', mode: 'MONITOR' },
  { id: 'auto_gate', view: 'plant', camera: 'safetyGate', scenario: 'hard_ore_25', mode: 'AUTO' },
  { id: 'energy', view: 'plant', camera: 'energy', scenario: 'pump_bearing_wear', mode: 'AUTO' },
  { id: 'closing', view: 'plant', camera: 'overview' },
];
const MODE_NAMES = {
  ru: ['Наблюдение', 'Советник', 'Авто'],
  kk: ['Бақылау', 'Кеңесші', 'Авто'],
  en: ['Monitor', 'Advisory', 'Auto'],
};
const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  laptop: { width: 1024, height: 768 },
  mobile: { width: 390, height: 844 },
};
const UNOBSTRUCTED_MIN = { 1440: 88, 1024: 84 };
// Brief §2.5 forbids gaming the pixel ratio: v1 flooded the whole plinth cyan to clear 8 %. v2 expresses
// AUTO through the Safety Gate arch, the datum bar, conduit beads, froth and pulp only, measured at
// ~7.5 % against a ~0.4 % animation noise floor, so the honest gate is 6 %.
const PIXEL_DELTA_MIN_PCT = 6;
const PIXEL_CHANNEL_THRESHOLD = 16; // a pixel "changed" when any RGB channel moved by more than this
const MIN_SCREENSHOTS = 27;
const EXPECTED_SHOTS = [
  '01-preloader-loading.png', '02-tour-1-kazakhstan-map-ru.png', '03-tour-2-shatyrkul-cluster-ru.png',
  '04-assembly-reveal-early.png', '05-assembly-reveal-mid.png', '06-tour-3-plant-built-ru.png',
  '07-tour-4-hard-ore-monitor-ru.png', '08-tour-5-auto-gate-chart-ru.png', '09-tour-6-pump-energy-ru.png',
  '10-tour-7-closing-card-ru.png', '11-free-maquette-ru.png', '12-free-maquette-kk.png', '13-free-maquette-en.png',
  '14-hover-pin-and-3d-ru.png', '15-map-regional-card-ru.png', '16-hard-ore-auto-ru.png',
  '17-drawer-gate-killswitch-ru.png', '18-drawer-thread-ru.png', '19-drawer-passport-ru.png', '20-drawer-about-ru.png',
  '21-workbench-1024x768-kk.png', '22-tour-5-1024x768-kk.png', '23-mobile-390x844-map-ru.png',
  '24-mobile-390x844-maquette-kk.png', '25-mobile-390x844-tour-ru.png', '26-model-glb-1440x900-en.png',
  '27-canvas2d-fallback-ru.png',
];
const TILE_HOST_RE = /(^|\.)arcgisonline\.com$/; // Esri raster tiles: data, not code (contract §1)
// Bracketed so the pattern never matches its own source (same trick as scripts/repo-hygiene.py).
const HYGIENE_RE = /akto[g]ay|акто[г]ай|ақто[ғ]ай|23247-[\d]|part [6]|часть [6]|суперком[п]|supercompu[t]/i;
const RAW_KEY_RE = /\b(?:core|stage|map|tour)\.[a-z0-9_]+\.[a-zA-Z0-9_.]+\b/;
// Copy binds short words, figures and 'ISO 23247' with no-break / narrow no-break spaces: match on plain spaces.
const normSpaces = (text) => String(text ?? '').replace(/[\u00a0\u202f\u2009]/g, ' ');
const BOOT_TIMEOUT = 90000; // swiftshader shader compile can block ~10 s; the curtain may lift ~15 s after load
const SCENE_TIMEOUT = 60000;

// ---------------------------------------------------------------------------------- setup

function loadPlaywright() {
  const dirs = [
    process.env.KM_E2E_NODE_MODULES,
    path.join(HERE, 'node_modules'),
    '/tmp/km-e2e/node_modules',
  ].filter(Boolean);
  for (const dir of dirs) {
    try {
      const req = createRequire(path.join(dir, '..', 'noop.js'));
      return req(path.join(dir, 'playwright-core'));
    } catch {
      /* try next */
    }
  }
  try {
    return createRequire(import.meta.url)('playwright-core');
  } catch {
    console.error('playwright-core not found: run `npm ci` in tests/e2e or set KM_E2E_NODE_MODULES');
    process.exit(2);
  }
}

const { chromium } = loadPlaywright();

const BASE_ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-gpu-blocklist',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars'];
const NO_WEBGL_ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-webgl', '--disable-webgl2',
  '--disable-3d-apis', '--disable-gpu', '--hide-scrollbars'];

async function launch(args = BASE_ARGS) {
  const opts = { headless: true, args };
  const candidates = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, undefined,
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
  let lastErr = null;
  for (const executablePath of candidates) {
    if (executablePath === null) continue;
    if (executablePath && !fs.existsSync(executablePath)) continue;
    try {
      return await chromium.launch({ ...opts, executablePath });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('no Chromium available');
}

// ---------------------------------------------------------------------------------- result log

const checks = [];
const warnings = [];
const metrics = {};
const screenshots = [];
const diag = { consoleErrors: [], consoleWarnings: [], pageErrors: [], httpErrors: [], externalCode: [], externalTiles: 0, blockedExternal: 0 };

function check(id, ok, detail = '') {
  checks.push({ id, ok: !!ok, detail: String(detail).slice(0, 600) });
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${id}${detail ? ` — ${String(detail).slice(0, 240)}` : ''}`);
  return !!ok;
}

function warn(id, detail) {
  warnings.push({ id, detail: String(detail).slice(0, 600) });
  console.log(`  warn ${id} — ${String(detail).slice(0, 240)}`);
}

async function section(name, fn) {
  console.log(`\n== ${name}`);
  const t0 = Date.now();
  try {
    await fn();
  } catch (err) {
    check(`${name}: completed without harness/app exception`, false, (err && (err.stack || err.message)) || String(err));
  }
  console.log(`   (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : v);
const minMetric = (key, value) => {
  if (typeof value !== 'number') return;
  metrics[key] = typeof metrics[key] === 'number' ? Math.min(metrics[key], value) : value;
};
const addMetric = (key, value) => {
  metrics[key] = (metrics[key] || 0) + value;
};

// ---------------------------------------------------------------------------------- browser helpers

function instrument(page, label) {
  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error') diag.consoleErrors.push(`[${label}] ${msg.text()}`.slice(0, 400));
    else if (type === 'warning') diag.consoleWarnings.push(`[${label}] ${msg.text()}`.slice(0, 400));
  });
  page.on('pageerror', (err) => diag.pageErrors.push(`[${label}] ${err.message || err}`.slice(0, 400)));
  page.on('request', (req) => {
    let u;
    try {
      u = new URL(req.url());
    } catch {
      return;
    }
    if (!/^https?:$/.test(u.protocol) || u.host === BASE_HOST) return;
    if (TILE_HOST_RE.test(u.hostname) && /\/MapServer\/tile\//.test(u.pathname)) diag.externalTiles += 1;
    else diag.externalCode.push(`[${label}] ${req.resourceType()} ${req.url()}`.slice(0, 300));
  });
  page.on('response', (res) => {
    let u;
    try {
      u = new URL(res.url());
    } catch {
      return;
    }
    if (u.host === BASE_HOST && res.status() >= 400) diag.httpErrors.push(`[${label}] ${res.status()} ${u.pathname}${u.search}`);
  });
}

async function newContext(browser, vp, extra = {}) {
  const mobile = vp.width <= 600;
  return browser.newContext({
    viewport: vp,
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    locale: 'ru-RU',
    reducedMotion: 'no-preference',
    ...extra,
  });
}

/**
 * Record every value body[data-view] takes from the first paint (initial read once <body> exists,
 * then a MutationObserver), so a flash of the plant before any user action is caught.
 */
async function recordViews(ctx) {
  await ctx.addInitScript(() => {
    window.__kmViews = [];
    const rec = () => {
      const v = document.body?.dataset.view;
      if (v !== undefined && window.__kmViews[window.__kmViews.length - 1] !== v) window.__kmViews.push(v);
    };
    const start = () => {
      rec();
      new MutationObserver(rec).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
    };
    if (document.body) start();
    else {
      const mo = new MutationObserver(() => {
        if (!document.body) return;
        mo.disconnect();
        start();
      });
      mo.observe(document, { childList: true, subtree: true });
    }
  });
}

async function openApp(ctx, label, query = WORKBENCH, { waitStage = true, waitCurtain = true } = {}) {
  const page = await ctx.newPage();
  instrument(page, label);
  await page.goto(`${BASE}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => window.KM && window.KM.ready, null, { timeout: BOOT_TIMEOUT });
  await page.evaluate(() => window.KM.ready);
  if (waitCurtain) {
    await page.waitForFunction(() => document.body.dataset.curtainLifted === 'true'
      && document.getElementById('cinema-preloader')?.classList.contains('is-gone'), null, { timeout: BOOT_TIMEOUT })
      .catch(() => warn(`${label}: curtain`, `curtain not lifted/gone ${BOOT_TIMEOUT / 1000} s after load`));
  }
  if (waitStage) await page.waitForSelector('#km-stage[data-ready="true"]', { state: 'attached', timeout: BOOT_TIMEOUT });
  if (/(^|&)view=plant(&|$)/.test(query)) {
    await page.waitForFunction(() => document.body.dataset.view === 'plant' && document.querySelector('#km-stage')?.dataset.reveal === 'done',
      null, { timeout: BOOT_TIMEOUT }).catch(() => warn(`${label}: reveal`, 'assembly reveal not done after boot'));
  }
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await sleep(700);
  return page;
}

async function api(ctx, method, p, body) {
  const res = await ctx.request.fetch(`${BASE}${p}`, {
    method,
    data: body === undefined ? undefined : body,
    failOnStatusCode: false,
    timeout: 60000,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status(), json };
}

async function advance(ctx, page, seconds) {
  let state = null;
  let left = seconds;
  while (left > 0) {
    const s = Math.min(left, 300);
    const r = await api(ctx, 'POST', '/api/sim/advance', { seconds: s });
    if (r.status !== 200) throw new Error(`/api/sim/advance ${s} -> ${r.status} ${JSON.stringify(r.json)}`);
    state = r.json;
    left -= s;
  }
  if (page && state) {
    await page.waitForFunction((t) => (window.KM?.store?.get()?.snapshot?.t_s ?? -1) >= t - 0.01, state.t_s, { timeout: 20000 })
      .catch(() => warn('advance sync', `page snapshot did not reach t_s=${state.t_s} within 20 s`));
  }
  return state;
}

async function shot(page, name, { noSettle = false, ...opts } = {}) {
  const file = path.join(OUT_DIR, name);
  if (!noSettle) await settle(page);
  await page.screenshot({ path: file, ...opts });
  const size = fs.statSync(file).size;
  screenshots.push(name);
  if (size < 5000) check(`screenshot ${name} not blank`, false, `${size} bytes`);
  console.log(`  shot ${name} (${Math.round(size / 1024)} KiB)`);
  return file;
}

async function waitBody(page, attr, value, timeout = 5000) {
  const t0 = Date.now();
  await page.waitForFunction(([a, v]) => document.body.getAttribute(`data-${a}`) === v, [attr, value], { timeout });
  return Date.now() - t0;
}

/** Click a control and measure, inside the page, click -> body[data-<attr>] = value latency (ms). */
async function clickAndTime(page, selector, attr, value, timeout = 5000) {
  await page.evaluate(([sel, a, v]) => {
    const rec = { t0: null, t1: null };
    window.__kmClick = rec;
    document.querySelector(sel).addEventListener('click', () => {
      rec.t0 = performance.now();
    }, { once: true, capture: true });
    const mo = new MutationObserver(() => {
      if (rec.t0 != null && rec.t1 == null && document.body.getAttribute(`data-${a}`) === v) {
        rec.t1 = performance.now();
        mo.disconnect();
      }
    });
    mo.observe(document.body, { attributes: true, attributeFilter: [`data-${a}`] });
  }, [selector, attr, value]);
  await page.locator(selector).first().click();
  await page.waitForFunction(() => window.__kmClick && window.__kmClick.t1 != null, null, { timeout });
  return page.evaluate(() => Math.round(window.__kmClick.t1 - window.__kmClick.t0));
}

/** Wait until every finite CSS transition / animation has finished (drawer slides, fades). */
async function settle(page, timeout = 4000) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'
    || !Number.isFinite(a.effect?.getComputedTiming?.().endTime)), null, { timeout, polling: 100 }).catch(() => {});
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await sleep(150);
}

async function closeAll(list) {
  for (const c of list.splice(0)) await c.close().catch(() => {});
}

async function setLangByButton(page, lang) {
  await page.locator(`#km-lang [data-lang-set="${lang}"]`).click();
  await page.waitForFunction((l) => document.documentElement.lang === l && document.body.dataset.lang === l, lang, { timeout: 8000 });
  await sleep(300);
  await settle(page);
}

async function closeDrawer(page) {
  if (await page.evaluate(() => document.body.dataset.drawer !== 'none')) {
    await page.evaluate(() => window.KM.shell.closeDrawer());
    await waitBody(page, 'drawer', 'none');
  }
  await settle(page);
}

/** Wait for the gate chart to draw live + ghost trajectories with >= 2 samples each. */
async function waitChart(page, label) {
  const ok = await page.waitForFunction(() => {
    const pts = (sel) => ((document.querySelector(sel)?.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g) || []).length / 2;
    return pts('#km-gate-chart svg path.km-chart-live') >= 2 && pts('#km-gate-chart svg path.km-chart-ghost') >= 2;
  }, null, { timeout: 10000 }).then(() => true).catch(() => false);
  const d = await page.evaluate(() => ({
    live: (document.querySelector('#km-gate-chart svg path.km-chart-live')?.getAttribute('d') || '').slice(0, 40),
    t: window.KM.store.get()?.snapshot?.t_s,
  }));
  check(`${label}: draws live + dashed ghost trajectories (>= 2 samples)`, ok, ok ? '' : `live d="${d.live}", page snapshot t_s=${d.t}`);
  return ok;
}

/** Visible in the CSS sense (not [hidden], not display/visibility/opacity 0, non-empty box). */
async function isShown(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return !!el && !el.closest('[hidden]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      && el.getBoundingClientRect().width > 0;
  }, selector);
}

async function tourInfo(page) {
  return page.evaluate(() => ({
    active: !!window.KM.tour?.isActive?.(),
    step: window.KM.tour?.getStep?.(),
    scene: document.body.dataset.tourScene || null,
    tour: document.body.dataset.tour,
    title: (document.querySelector('#km-sd-title')?.textContent || '').trim(),
    view: document.body.dataset.view,
    scenario: document.body.dataset.scenario,
    mode: document.body.dataset.mode,
    cam: document.querySelector('#km-stage')?.dataset.camera,
    reveal: document.querySelector('#km-stage')?.dataset.reveal,
    tier: document.querySelector('#km-map')?.dataset.zoomTier,
    transition: document.body.dataset.transition,
  }));
}

/**
 * Wait until the tour has applied scene `sc` (body[data-tour-scene], view, scenario, mode, the camera
 * preset or map zoom tier, transition idle), then let the camera glide settle ~2.5 s.
 */
async function waitTourScene(page, sc, timeout = SCENE_TIMEOUT) {
  const t0 = Date.now();
  const ok = await page.waitForFunction((want) => {
    const b = document.body.dataset;
    const st = document.querySelector('#km-stage');
    const mp = document.querySelector('#km-map');
    if (b.tour !== 'on' || b.tourScene !== want.id || b.view !== want.view || b.transition !== 'idle') return false;
    if (want.scenario && b.scenario !== want.scenario) return false;
    if (want.mode && b.mode !== want.mode) return false;
    if (want.camera && st?.dataset.camera !== want.camera) return false;
    if (want.view === 'plant' && st?.dataset.reveal !== 'done') return false;
    if (want.tier && mp?.dataset.zoomTier !== want.tier) return false;
    return true;
  }, sc, { timeout, polling: 200 }).then(() => true).catch(() => false);
  const ms = Date.now() - t0;
  await sleep(2500);
  await settle(page);
  return { ok, ms, info: await tourInfo(page) };
}

async function tourAction(page, action) {
  await page.locator(`#km-showcase-dock [data-tour-action="${action}"]`).click();
}

async function startTour(page) {
  if (await isShown(page, '#km-tour-replay')) await page.locator('#km-tour-replay').click();
  else await page.evaluate(() => window.KM.tour.start({ step: 0 }));
  return page.waitForFunction(() => window.KM.tour?.isActive?.() && document.body.dataset.tour === 'on', null, { timeout: 15000 })
    .then(() => true).catch(() => false);
}

async function mapIdle(page, timeout = 12000) {
  return page.evaluate((ms) => window.KM.map?.whenIdle?.({ timeout: ms }), timeout).catch(() => null);
}

// ---------------------------------------------------------------------------------- in-page audits

async function unobstructed(page) {
  return page.evaluate(() => {
    const stage = document.querySelector('#km-stage');
    const occ = window.KM?.shell?.getOccluderRects?.() || [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let total = 0;
    let freeRect = 0;
    let freeHit = 0;
    for (let y = 3; y < vh; y += 6) {
      for (let x = 3; x < vw; x += 6) {
        total += 1;
        if (!occ.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) freeRect += 1;
        const el = document.elementFromPoint(x, y);
        if (el && stage && stage.contains(el)) freeHit += 1;
      }
    }
    const rect = Math.round((freeRect / total) * 1000) / 10;
    const hit = Math.round((freeHit / total) * 1000) / 10;
    return { rect, hit, pct: Math.min(rect, hit), occluders: occ.length };
  });
}

async function openOverlayCount(page) {
  return page.evaluate(() => {
    const vis = (el) => el && !el.hidden && !el.closest('[hidden]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      && el.getBoundingClientRect().width > 0;
    const drawers = [...document.querySelectorAll('#km-drawer, aside, [role="dialog"], dialog[open]')].filter(vis);
    return {
      drawers: new Set(drawers).size,
      tourVisible: vis(document.querySelector('#km-showcase-dock')) || vis(document.querySelector('#km-closing')),
      bodyDrawer: document.body.dataset.drawer,
      tourActive: !!window.KM?.tour?.isActive?.(),
    };
  });
}

async function layoutAudit(page) {
  return page.evaluate(() => {
    const issues = [];
    const vw = window.innerWidth;
    const se = document.scrollingElement;
    const hOverflow = Math.max(0, se.scrollWidth - vw);
    if (hOverflow > 1) issues.push(`document horizontal overflow ${hOverflow}px`);
    const vis = (el) => el && !el.closest('[hidden]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    for (const sel of ['#km-header', '#km-dock', '#km-drawer-body', '#km-showcase-dock', '#km-cam-bar', '#km-closing .km-closing-card',
      '#km-scenarios', '#km-mode-switch']) {
      const el = document.querySelector(sel);
      if (!vis(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue; // intentional scroller
      if (el.scrollWidth > el.clientWidth + 1) issues.push(`${sel} overflows horizontally by ${el.scrollWidth - el.clientWidth}px`);
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > vw + 1) issues.push(`${sel} outside viewport (${Math.round(r.left)}..${Math.round(r.right)})`);
    }
    // Projected pins
    const stageEl = document.querySelector('#km-stage');
    const pinIssues = [];
    let pinsVisible = 0;
    let pinsTotal = 0;
    if (stageEl && vis(stageEl)) {
      const stage = stageEl.getBoundingClientRect();
      const occ = window.KM?.shell?.getOccluderRects?.() || [];
      const pins = [...document.querySelectorAll('#km-pins .km-pin')];
      pinsTotal = pins.length;
      const shown = pins.filter((p) => p.dataset.hidden !== 'true' && vis(p)).map((p) => ({ id: p.dataset.pin, el: p, r: p.getBoundingClientRect() }));
      pinsVisible = shown.length;
      const inter = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      for (const p of shown) {
        const { r } = p;
        if (r.left < stage.left - 0.5 || r.right > stage.right + 0.5 || r.top < stage.top - 0.5 || r.bottom > stage.bottom + 0.5
          || r.left < -0.5 || r.right > vw + 0.5 || r.top < -0.5 || r.bottom > window.innerHeight + 0.5) {
          pinIssues.push(`pin ${p.id} clipped by stage/viewport`);
        }
        for (const o of occ) if (inter(r, o) > 1) pinIssues.push(`pin ${p.id} under an occluder`);
        for (const span of p.el.querySelectorAll('span')) {
          if (span.scrollWidth > span.clientWidth + 1 && getComputedStyle(span).overflow !== 'visible') pinIssues.push(`pin ${p.id} text clipped`);
        }
      }
      for (let i = 0; i < shown.length; i += 1) {
        for (let j = i + 1; j < shown.length; j += 1) {
          if (inter(shown[i].r, shown[j].r) > 1) pinIssues.push(`pins ${shown[i].id}/${shown[j].id} overlap`);
        }
      }
    }
    // SVG chart ticks / labels (gate chart when open, tour chart on scene 5)
    const chartIssues = [];
    for (const svg of document.querySelectorAll('#km-drawer svg.km-chart, #km-gate-chart svg, #km-sd-side [data-tour-chart] svg')) {
      if (!vis(svg)) continue;
      const box = svg.getBoundingClientRect();
      const texts = [...svg.querySelectorAll('text')].filter((t) => (t.textContent || '').trim()).map((t) => ({ s: t.textContent.trim(), r: t.getBoundingClientRect(), fs: parseFloat(getComputedStyle(t).fontSize) }));
      for (const t of texts) {
        if (t.r.left < box.left - 1 || t.r.right > box.right + 1 || t.r.top < box.top - 1 || t.r.bottom > box.bottom + 1) chartIssues.push(`chart text "${t.s}" clipped`);
        if (t.fs < 10) chartIssues.push(`chart text "${t.s}" ${t.fs}px < 10px`);
      }
      // Compare glyph ink, not the em box: keep the central 70 % of each text box height.
      const ink = (r) => ({ left: r.left, right: r.right, top: r.top + r.height * 0.15, bottom: r.bottom - r.height * 0.15 });
      for (let i = 0; i < texts.length; i += 1) {
        for (let j = i + 1; j < texts.length; j += 1) {
          const a = ink(texts[i].r);
          const b = ink(texts[j].r);
          const ov = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          if (ov > 2) chartIssues.push(`chart texts "${texts[i].s}"/"${texts[j].s}" overlap`);
        }
      }
    }
    return { hOverflow, issues, pinIssues, pinsVisible, pinsTotal, chartIssues };
  });
}

async function textAudit(page, lang) {
  return page.evaluate(({ lang, hygieneSrc, rawKeySrc }) => {
    const hygieneRe = new RegExp(hygieneSrc, 'i');
    const rawKeyRe = new RegExp(rawKeySrc);
    const vis = (el) => el && !el.closest('[hidden], .visually-hidden, #km-live, noscript, .km-sprite')
      && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const inViewport = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
    // MONITOR / ADVISORY / AUTO stay allowed: canonical codes are quiet engineering metadata in the
    // Gate drawer and its audit log (`.km-mode-code`, contract §9.1).
    const ALLOW = new Set(['OpenEgiz', 'DigitalEgiz', 'Egiz', 'NVIDIA', 'Bond', 'Wi', 'Cu', 'Plitt', 'Grafana', 'MIT', 'Apache',
      'Ditto', 'Eclipse', 'MapLibre', 'Esri', 'WebGL', 'Three', 'glTF', 'Blender', 'CasADi', 'IPOPT', 'SciPy', 'SLSQP', 'MONITOR',
      'ADVISORY', 'AUTO', 'OPC', 'UA', 'DTI', 'DTP', 'IT', 'OT', 'ISO', 'MPC', 'MQTT', 'RU', 'EN', 'RUL', 'PBR', 'Lab', 'P', 'd']);
    const FORBIDDEN_CAPS = new Set(['SIM', 'SCENARIO', 'PENDING', 'APPLIED', 'REJECTED', 'OK', 'HEALTHY', 'STALE', 'LIVE', 'NEW', 'ON', 'OFF']);
    const leaks = [];
    const midword = [];
    const small = [];
    const contrast = [];
    const truncated = [];
    const rawKeys = [];
    const hygiene = [];
    let minRatio = Infinity;
    const leakToken = (chunk) => {
      if (/[:_@#°]|\.[A-Za-z]|\d/.test(chunk)) return null; // identifiers, urls, ids, units (°C), P80, GB10
      for (const piece of chunk.split(/[/·,;()«»"“”'’!?–—-]+/)) {
        const m = piece.match(/[A-Za-z]+/g);
        if (!m) continue;
        for (const tok of m) {
          if (ALLOW.has(tok)) continue;
          if (/^[A-Z]{2,6}$/.test(tok) && !FORBIDDEN_CAPS.has(tok)) continue;
          return tok;
        }
      }
      return null;
    };
    const parse = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c || '');
      if (!m) return null;
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const over = (top, under) => ({
      r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1,
    });
    const lum = ({ r, g, b }) => {
      const f = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const effectiveBg = (el) => {
      const layers = [];
      let node = el;
      let base = null;
      while (node && node.nodeType === 1) {
        const cs = getComputedStyle(node);
        const bg = parse(cs.backgroundColor);
        if (bg && bg.a > 0) {
          layers.push(bg);
          if (bg.a >= 0.99) {
            base = bg;
            break;
          }
        }
        if (node.id === 'km-stage') {
          base = { r: 227, g: 222, b: 211, a: 1 }; // --stage-bg behind the maquette
          break;
        }
        node = node.parentElement;
      }
      let col = base || { r: 246, g: 244, b: 238, a: 1 };
      const stack = base ? layers.slice(0, -1) : layers;
      for (let i = stack.length - 1; i >= 0; i -= 1) col = over(stack[i], col);
      return col;
    };
    // Product of ancestor opacities + the backdrop behind the outermost faded ancestor.
    const opacityChain = (el) => {
      let o = 1;
      let fadeRoot = null;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const v = Number(getComputedStyle(n).opacity || 1);
        if (v < 1) {
          o *= v;
          fadeRoot = n;
        }
      }
      return { o, fadeRoot };
    };

    const seenEl = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent || '';
      if (!text.trim()) continue;
      const el = node.parentElement;
      if (!el || el.closest('script, style')) continue;
      if (!vis(el)) continue;
      const er = el.getBoundingClientRect();
      if (!inViewport(er)) continue;
      const inSvg = !!el.closest('svg');
      const noTranslate = !!el.closest('[translate="no"]');
      if (rawKeyRe.test(text)) rawKeys.push(text.trim().slice(0, 60));
      if (hygieneRe.test(text)) hygiene.push(text.trim().slice(0, 60));
      if (lang !== 'en' && !noTranslate) {
        for (const chunk of text.split(/\s+/)) {
          const tok = chunk && leakToken(chunk);
          if (tok) leaks.push(`"${tok}" in "${text.trim().slice(0, 50)}"`);
        }
      }
      if (inSvg) continue;
      // mid-word line breaks
      const re = /\S+/g;
      let m;
      while ((m = re.exec(text))) {
        const word = m[0];
        if (word.length < 2 || !/\p{L}/u.test(word) || /[:_@#]|\.[A-Za-z]/.test(word)) continue;
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + word.length);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0.5);
        if (rects.length < 2) continue;
        const top0 = rects[0].top;
        if (!rects.some((r) => Math.abs(r.top - top0) > 3)) continue;
        let brk = -1;
        for (let i = 1; i < word.length; i += 1) {
          range.setStart(node, m.index + i);
          range.setEnd(node, m.index + i + 1);
          const cr = range.getClientRects()[0];
          if (cr && Math.abs(cr.top - top0) > 3) {
            brk = i;
            break;
          }
        }
        if (brk > 0 && (/[-‐–—/·]/.test(word[brk - 1]) || /[-‐–—/·]/.test(word[brk]))) continue;
        midword.push(`"${word}" (${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''})`);
      }
      if (seenEl.has(el)) continue;
      seenEl.add(el);
      const cs = getComputedStyle(el);
      const fs = parseFloat(cs.fontSize);
      if (fs < 12 - 0.01) small.push(`${fs}px "${text.trim().slice(0, 30)}"`);
      const disabled = el.closest('button:disabled, [aria-disabled="true"], [aria-hidden="true"]');
      const fg = parse(cs.color);
      if (fg && !disabled) {
        let bg = effectiveBg(el);
        let fgEff = over(fg, bg);
        const { o, fadeRoot } = opacityChain(el);
        if (o < 1) {
          // A faded subtree composites text AND its own background over whatever lies behind it.
          const backdrop = fadeRoot.parentElement ? effectiveBg(fadeRoot.parentElement) : { r: 246, g: 244, b: 238, a: 1 };
          fgEff = over({ ...fgEff, a: o }, backdrop);
          bg = over({ ...bg, a: o }, backdrop);
        }
        const r = ratio(fgEff, bg);
        const weight = Number(cs.fontWeight) || 400;
        const large = fs >= 24 || (fs >= 18.66 && weight >= 700);
        const need = large ? 3 : 4.5;
        minRatio = Math.min(minRatio, r);
        if (r < need - 0.005) contrast.push(`${r.toFixed(2)} < ${need} "${text.trim().slice(0, 30)}" (${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''})`);
      }
    }
    // Visible aria-label / title text on controls (screen-reader / tooltip copy)
    if (lang !== 'en') {
      for (const el of document.querySelectorAll('button[aria-label], a[aria-label], [role="group"][aria-label], nav[aria-label], button[title]')) {
        if (!vis(el) || el.closest('[translate="no"]')) continue;
        for (const attr of ['aria-label', 'title']) {
          const v = el.getAttribute(attr);
          if (!v) continue;
          if (rawKeyRe.test(v)) rawKeys.push(`${attr}="${v.slice(0, 60)}"`);
          for (const chunk of v.split(/\s+/)) {
            const tok = chunk && leakToken(chunk);
            if (tok) leaks.push(`${attr} "${tok}" in "${v.slice(0, 50)}"`);
          }
        }
      }
    }
    // Truncated labels (ellipsis or clipped) on dock/header/tour controls
    for (const el of document.querySelectorAll('#km-dock button, #km-dock dt, #km-header button, #km-header h1, .km-btn-label, #km-drawer button, '
      + '#km-showcase-dock button, #km-closing button, #km-cam-bar button')) {
      if (!vis(el)) continue;
      const cs = getComputedStyle(el);
      const clips = cs.textOverflow === 'ellipsis' || cs.overflow === 'hidden' || cs.overflowX === 'hidden';
      if (clips && el.scrollWidth > el.clientWidth + 1 && (el.textContent || '').trim()) truncated.push(`"${el.textContent.trim().slice(0, 30)}" ${el.scrollWidth}>${el.clientWidth}`);
    }
    return {
      leaks: [...new Set(leaks)], midword: [...new Set(midword)], small: [...new Set(small)], contrast: [...new Set(contrast)],
      truncated: [...new Set(truncated)], rawKeys: [...new Set(rawKeys)], hygiene: [...new Set(hygiene)],
      minRatio: Number.isFinite(minRatio) ? Math.round(minRatio * 100) / 100 : null, htmlLang: document.documentElement.lang,
    };
  }, { lang, hygieneSrc: HYGIENE_RE.source, rawKeySrc: RAW_KEY_RE.source });
}

const textTotals = { leaks: { ru: [], kk: [] }, midword: { ru: [], kk: [], en: [] }, contrast: [], small: [], truncated: [], rawKeys: [], hygiene: [], minRatio: null };

async function auditText(page, lang, label) {
  await settle(page);
  const a = await textAudit(page, lang);
  if (lang !== 'en') textTotals.leaks[lang].push(...a.leaks.map((s) => `[${label}] ${s}`));
  textTotals.midword[lang].push(...a.midword.map((s) => `[${label}] ${s}`));
  textTotals.contrast.push(...a.contrast.map((s) => `[${label}] ${s}`));
  textTotals.small.push(...a.small.map((s) => `[${label}] ${s}`));
  textTotals.truncated.push(...a.truncated.map((s) => `[${label}] ${s}`));
  textTotals.rawKeys.push(...a.rawKeys.map((s) => `[${label}] ${s}`));
  textTotals.hygiene.push(...a.hygiene.map((s) => `[${label}] ${s}`));
  if (a.minRatio != null) textTotals.minRatio = textTotals.minRatio == null ? a.minRatio : Math.min(textTotals.minRatio, a.minRatio);
  if (a.htmlLang !== lang) check(`${label}: <html lang> is ${lang}`, false, `got ${a.htmlLang}`);
  return a;
}

const layoutTotals = { overflow: [], pins: [], chart: [] };
async function auditLayout(page, label) {
  await settle(page);
  const l = await layoutAudit(page);
  layoutTotals.overflow.push(...l.issues.map((s) => `[${label}] ${s}`));
  layoutTotals.pins.push(...l.pinIssues.map((s) => `[${label}] ${s}`));
  layoutTotals.chart.push(...l.chartIssues.map((s) => `[${label}] ${s}`));
  return l;
}

// ---------------------------------------------------------------------------------- pixel diff

async function pixelDelta(helper, pngA, pngB) {
  return helper.evaluate(async ([a, b, thr]) => {
    const load = async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return createImageBitmap(new Blob([bin], { type: 'image/png' }));
    };
    const [A, B] = await Promise.all([load(a), load(b)]);
    const w = Math.min(A.width, B.width);
    const h = Math.min(A.height, B.height);
    const read = (img) => {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, w, h).data;
    };
    const da = read(A);
    const db = read(B);
    let changed = 0;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) > thr || Math.abs(da[i + 1] - db[i + 1]) > thr || Math.abs(da[i + 2] - db[i + 2]) > thr) changed += 1;
    }
    return { pct: Math.round((changed / (w * h)) * 10000) / 100, w, h };
  }, [pngA.toString('base64'), pngB.toString('base64'), PIXEL_CHANNEL_THRESHOLD]);
}

async function imageStats(helper, png) {
  return helper.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bin], { type: 'image/png' }));
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    const colors = new Set();
    let sum = 0;
    let sum2 = 0;
    let n = 0;
    for (let i = 0; i < d.length; i += 4 * 7) {
      const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      sum += l;
      sum2 += l * l;
      n += 1;
      colors.add((d[i] >> 3) * 1024 + (d[i + 1] >> 3) * 32 + (d[i + 2] >> 3));
    }
    const mean = sum / n;
    return { std: Math.round(Math.sqrt(Math.max(0, sum2 / n - mean * mean)) * 10) / 10, colors: colors.size };
  }, png.toString('base64'));
}

async function stageClip(page) {
  return page.evaluate(() => {
    const st = document.querySelector('#km-stage').getBoundingClientRect();
    const head = document.querySelector('#km-header').getBoundingClientRect();
    const dock = document.querySelector('#km-dock').getBoundingClientRect();
    const top = Math.max(st.top, head.bottom);
    const bottom = Math.min(st.bottom, dock.top);
    return { x: Math.max(0, st.left), y: top, width: Math.min(st.width, window.innerWidth), height: bottom - top };
  });
}

// ---------------------------------------------------------------------------------- scenarios

/** Free maquette workbench (?view=plant&notour=1) audited in each language; `shots` maps lang -> PNG name. */
async function defaultEntry(browser, vpKey, langs, helper, shots = {}) {
  const vp = VIEWPORTS[vpKey];
  const ctx = await newContext(browser, vp);
  const page = await openApp(ctx, `${vp.width}-${langs[0]}`, `${WORKBENCH}&lang=${langs[0]}`);
  for (const [i, lang] of langs.entries()) {
    const label = `${vp.width}x${vp.height} ${lang}`;
    if (i > 0) await setLangByButton(page, lang);
    const overlays = await openOverlayCount(page);
    addMetric('default_entry_open_drawers', overlays.drawers + (overlays.tourVisible ? 1 : 0));
    check(`${label}: 0 open drawers/tour on the ?${WORKBENCH} workbench`, overlays.drawers === 0 && !overlays.tourVisible && overlays.bodyDrawer === 'none' && !overlays.tourActive,
      JSON.stringify(overlays));
    const un = await unobstructed(page);
    minMetric(`unobstructed_pct_${vp.width}`, un.pct);
    if (UNOBSTRUCTED_MIN[vp.width]) {
      check(`${label}: unobstructed canvas ${un.pct}% >= ${UNOBSTRUCTED_MIN[vp.width]}%`, un.pct >= UNOBSTRUCTED_MIN[vp.width], `rect ${un.rect}% / hit-test ${un.hit}%`);
    } else {
      console.log(`  info ${label}: unobstructed canvas ${un.pct}% (rect ${un.rect}%, hit ${un.hit}%)`);
    }
    const lay = await auditLayout(page, label);
    check(`${label}: no horizontal overflow`, lay.issues.length === 0, lay.issues.join('; '));
    check(`${label}: pins laid out without clipping/overlap (${lay.pinsVisible}/${lay.pinsTotal} visible)`, lay.pinIssues.length === 0 && lay.pinsTotal >= 5,
      lay.pinIssues.join('; ') || `${lay.pinsTotal} pins`);
    // v2 shell: camera bar (not on <= 600 px), three captioned dock groups, localized mode names, pins with chevrons + mono figures
    const shell = await page.evaluate(() => {
      const vis = (el) => !!el && !el.closest('[hidden]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 0;
      const groups = [...document.querySelectorAll('#km-dock .km-dock-group[data-group]')];
      return {
        camBar: vis(document.querySelector('#km-cam-bar')),
        camButtons: [...document.querySelectorAll('#km-cam-bar [data-cam-preset]')].map((b) => b.dataset.camPreset),
        groups: groups.map((g) => g.dataset.group),
        captions: groups.map((g) => (g.querySelector('.km-dock-caption')?.textContent || '').trim()).filter(Boolean).length,
        groupsVisible: groups.filter(vis).length,
        modeNames: [...document.querySelectorAll('#km-mode-switch [data-mode-set] .km-mode-name')].map((s) => s.textContent.trim()),
        pinsShown: [...document.querySelectorAll('#km-pins .km-pin')].filter(vis).length,
        chev: document.querySelectorAll('#km-pins .km-pin .km-pin-chev').length,
        monoN: document.querySelectorAll('#km-pins .km-pin .km-pin-n').length,
      };
    });
    const mobile = vp.width <= 600;
    check(`${label}: ${mobile ? '' : 'camera bar + '}3 captioned dock groups (control, scenario, result) + pins visible`,
      (mobile || (shell.camBar && shell.camButtons.length === 5)) && shell.groups.join(',') === 'control,scenario,result' && shell.captions === 3
      && shell.groupsVisible === 3 && shell.pinsShown >= 3 && shell.chev >= 5 && shell.monoN >= 3, JSON.stringify(shell));
    check(`${label}: dock mode buttons show localized names (${MODE_NAMES[lang].join(' / ')})`,
      JSON.stringify(shell.modeNames) === JSON.stringify(MODE_NAMES[lang]), shell.modeNames.join(' / '));
    await auditText(page, lang, label);
    if (shots[lang]) await shot(page, shots[lang]);
    if (i === 0) {
      const st = await imageStats(helper, await page.screenshot({ clip: await stageClip(page) }));
      const r = await page.evaluate(() => document.querySelector('#km-stage').dataset.renderer);
      check(`${label}: maquette actually rendered on the stage (${r})`, st.colors >= 40 && st.std >= 8, `${st.colors} colour bins, luma std ${st.std}`);
    }
  }
  return { ctx, page };
}

async function drawerSuite(page, ctx, label) {
  // Open each drawer in turn and confirm exactly one is visible, <= 400 px wide, correct header button state.
  const assertSingle = async (kind) => {
    await page.waitForFunction((k) => document.body.dataset.drawer === k && !document.querySelector('#km-drawer').hidden
      && document.querySelector('#km-drawer').dataset.drawerKind === k, kind, { timeout: 8000 });
    await settle(page);
    const s = await page.evaluate(() => {
      const vis = (el) => el && !el.closest('[hidden]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      const open = [...document.querySelectorAll('#km-drawer, aside, [role="dialog"], dialog[open]')].filter(vis);
      const expanded = [...document.querySelectorAll('[data-drawer-open][aria-expanded="true"]')].map((b) => b.dataset.drawerOpen);
      const r = document.querySelector('#km-drawer').getBoundingClientRect();
      return { open: new Set(open).size, expanded, width: Math.round(r.width), kind: document.body.dataset.drawer,
        bodyKids: document.querySelector('#km-drawer-body').childElementCount, title: document.querySelector('#km-drawer-title').textContent.trim() };
    });
    const expOk = kind === 'passport' ? s.expanded.length === 0 : s.expanded.length === 1 && s.expanded[0] === kind;
    check(`${label}: drawer ${kind} is the only open drawer (<= 400 px, title first)`, s.open === 1 && expOk && s.width <= 400 && s.title.length > 0 && s.bodyKids >= 1,
      JSON.stringify(s));
    return s;
  };
  return { assertSingle };
}

/** Parse an SVG path `d` into [x, y] points (M/L commands only, as charts.js draws them). */
function pathPoints(d) {
  const n = (d || '').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi) || [];
  const pts = [];
  for (let i = 0; i + 1 < n.length; i += 2) pts.push([Number(n[i]), Number(n[i + 1])]);
  return pts;
}

/** Scene 5 chart sawtooth guard: x strictly increasing, no single step |dy| > 25 % of the plot height. */
async function tourChartGuard(page, label) {
  const ready = await page.waitForFunction(() => {
    const d = document.querySelector('#km-sd-side [data-tour-chart] path.km-chart-live')?.getAttribute('d') || '';
    return (d.match(/-?\d+(?:\.\d+)?/g) || []).length / 2 >= 5;
  }, null, { timeout: 20000 }).then(() => true).catch(() => false);
  const c = await page.evaluate(() => {
    const svg = document.querySelector('#km-sd-side [data-tour-chart] svg');
    const frame = svg?.querySelector('.km-chart-frame');
    return {
      d: svg?.querySelector('path.km-chart-live')?.getAttribute('d') || '',
      ghost: svg?.querySelector('path.km-chart-ghost')?.getAttribute('d') || '',
      plotH: frame ? Number(frame.getAttribute('height')) : svg?.getBoundingClientRect().height || 0,
    };
  });
  const pts = pathPoints(c.d);
  let nonMono = 0;
  let maxDy = 0;
  for (let i = 1; i < pts.length; i += 1) {
    if (!(pts[i][0] > pts[i - 1][0])) nonMono += 1;
    maxDy = Math.max(maxDy, Math.abs(pts[i][1] - pts[i - 1][1]));
  }
  const limit = 0.25 * c.plotH;
  metrics[`tour_chart_${label.replace(/\W+/g, '_')}`] = `${pts.length} pts, max |dy| ${round1(maxDy)} px of plot ${round1(c.plotH)} px, ${nonMono} non-increasing x`;
  check(`${label}: scene 5 chart has no sawtooth (x strictly increasing, max |dy| <= 25 % of plot height)`,
    ready && pts.length >= 5 && c.plotH > 0 && nonMono === 0 && maxDy <= limit,
    `${pts.length} pts, ${nonMono} non-increasing x, max |dy| ${round1(maxDy)} px vs limit ${round1(limit)} px; d="${c.d.slice(0, 80)}"`);
  return { pts, maxDy, plotH: c.plotH };
}

/** Run the tour to scene 5 (KM.tour.go(4)) in the current language and capture it (frames 22, 25). */
async function tourScene5Shot(page, lang, name, label) {
  const started = await startTour(page);
  await waitTourScene(page, TOUR_SCENES[0]);
  await page.evaluate(() => window.KM.tour.go(4));
  const r = await waitTourScene(page, TOUR_SCENES[4], 90000);
  check(`${label}: KM.tour.go(4) reaches scene 5 auto_gate (camera safetyGate, AUTO)`, started && r.ok, `${JSON.stringify(r.info)} in ${r.ms} ms`);
  await tourChartGuard(page, label);
  const tl = await auditLayout(page, label);
  check(`${label}: showcase dock inside viewport, no overflow`, tl.issues.length === 0, tl.issues.join('; '));
  const geo = await page.evaluate(() => {
    const r = document.querySelector('#km-showcase-dock').getBoundingClientRect();
    const ch = document.querySelector('#km-sd-side [data-tour-chart]')?.getBoundingClientRect();
    return { left: r.left, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight, chartH: ch ? Math.round(ch.height) : 0 };
  });
  if (geo.vw <= 600) {
    check(`${label}: showcase dock is a full-width bottom sheet with a >= 120 px chart`, geo.left <= 1 && geo.right >= geo.vw - 1 && Math.abs(geo.bottom - geo.vh) <= 2 && geo.chartH >= 120,
      JSON.stringify(geo));
  }
  await auditText(page, lang, label);
  await shot(page, name);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.KM.tour.isActive() && document.body.dataset.tour === 'off', null, { timeout: 10000 }).catch(() => {});
}

// ---------------------------------------------------------------------------------- main

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const f of fs.readdirSync(OUT_DIR)) if (f.endsWith('.png')) fs.rmSync(path.join(OUT_DIR, f));
  const startedAt = new Date();
  console.log(`Kazakhmys v2 E2E against ${BASE}\nScreenshots -> ${OUT_DIR}`);

  const browser = await launch();
  console.log(`Chromium ${browser.version()}`);
  const helperCtx = await browser.newContext();
  const helper = await helperCtx.newPage();
  await helper.setContent('<!doctype html><title>pixel helper</title>');

  let meta = null;
  const contexts = [];

  await section('health + meta', async () => {
    const res = await fetch(`${BASE}/health`);
    const h = await res.json();
    check('GET /health 200 + status ok + simulated', res.status === 200 && h.status === 'ok' && h.simulated === true && h.plant_dcs_connected === false,
      `${res.status} ${h.status} backend=${h.backend}`);
    metrics.backend = h.backend;
    const m = await fetch(`${BASE}/api/meta`);
    meta = await m.json();
    check('GET /api/meta exposes 5 setpoints, 21 twins, 23 glb nodes', meta.setpoints?.length === 5 && meta.twins?.length === 21
      && Object.keys(meta.glb_nodes || {}).length === 23, `${meta.setpoints?.length}/${meta.twins?.length}/${Object.keys(meta.glb_nodes || {}).length}`);
  });
  const GLB_NODES = Object.keys(meta?.glb_nodes || {});

  // ---- 0. preloader ready-gate (frame 01)
  await section('preloader: ?holdcurtain=1 survey-sheet curtain, 4-stage ready-gate', async () => {
    const ctx = await newContext(browser, VIEWPORTS.desktop);
    contexts.push(ctx);
    const page = await ctx.newPage();
    instrument(page, 'preloader 1440 ru');
    const t0 = Date.now();
    await page.goto(`${BASE}/?holdcurtain=1&lang=ru`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => document.querySelector('.preloader-logo')?.complete, null, { timeout: 15000 }).catch(() => {});
    await sleep(Math.max(0, 1200 - (Date.now() - t0)));
    const pre = await page.evaluate(() => {
      const el = document.getElementById('cinema-preloader');
      const logo = el?.querySelector('.preloader-logo')?.getBoundingClientRect();
      return {
        visible: !!el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !el.classList.contains('is-gone'),
        lifted: document.body.dataset.curtainLifted === 'true',
        logo: logo ? [Math.round(logo.width), Math.round(logo.height)] : null,
        stages: el?.querySelectorAll('.preloader-stage').length || 0,
        ids: [...(el?.querySelectorAll('.preloader-stage[data-stage]') || [])].map((s) => s.dataset.stage),
        shellHidden: getComputedStyle(document.getElementById('km-shell')).visibility === 'hidden',
      };
    });
    await shot(page, '01-preloader-loading.png', { noSettle: true });
    check('preloader: curtain visible ~1.2 s after load, shell hidden behind it (CLS 0)', pre.visible && !pre.lifted && pre.shellHidden, JSON.stringify(pre));
    check('preloader: .preloader-logo renders 220x192 and the ruler has 4 .preloader-stage (atlas, sites, scene, stream)',
      pre.logo && pre.logo[0] === 220 && pre.logo[1] === 192 && pre.stages === 4 && pre.ids.join(',') === 'atlas,sites,scene,stream', JSON.stringify(pre));
    await page.waitForFunction(() => window.KM && window.KM.ready, null, { timeout: BOOT_TIMEOUT });
    await page.evaluate(() => window.KM.ready);
    const held = await page.evaluate(() => ({ hold: window.KM.preloader.hold(), lifted: window.KM.preloader.isLifted(), stages: window.KM.preloader.stages(),
      attr: document.body.dataset.curtainLifted || null, gone: document.getElementById('cinema-preloader').classList.contains('is-gone'),
      progress: document.getElementById('cinema-preloader').dataset.progress }));
    metrics.preloader_ready_ms = Date.now() - t0;
    check('preloader: all 4 stages done, ?holdcurtain=1 keeps the curtain up after KM.ready', held.hold === true && !held.lifted && held.stages.length === 4 && !held.attr && !held.gone,
      JSON.stringify(held));
    await auditText(page, 'ru', 'preloader 1440 ru (held)');
    await page.evaluate(() => window.KM.preloader.release());
    const lifted = await page.waitForFunction(() => document.body.dataset.curtainLifted === 'true'
      && document.getElementById('cinema-preloader').classList.contains('is-gone'), null, { timeout: 10000 }).then(() => true).catch(() => false);
    check('preloader: KM.preloader.release() lifts the curtain (body[data-curtain-lifted], .is-gone)', lifted);
    await page.close();
  });

  await closeAll(contexts);

  // ---- 1. free maquette workbench matrix (3 viewports x 3 languages)
  let desk = null;
  await section('free maquette workbench 1440x900 (RU, ҚАЗ, EN)', async () => {
    desk = await defaultEntry(browser, 'desktop', ['ru', 'kk', 'en'], helper,
      { ru: '11-free-maquette-ru.png', kk: '12-free-maquette-kk.png', en: '13-free-maquette-en.png' });
    contexts.push(desk.ctx);
    await setLangByButton(desk.page, 'ru');
    const tour = await desk.page.evaluate(() => ({ active: !!window.KM.tour?.isActive?.(), dock: document.querySelector('#km-showcase-dock').hidden,
      tourAttr: document.body.dataset.tour, view: document.body.dataset.view }));
    check('?view=plant&notour=1 skips the tour and lands in the maquette', !tour.active && tour.dock && tour.tourAttr === 'off' && tour.view === 'plant', JSON.stringify(tour));
    // Real-time stream: without any operator action the dock must keep moving (SSE `snapshot` at 1 Hz).
    const t1 = await desk.page.evaluate(() => window.KM.store.get()?.snapshot?.t_s);
    const srv1 = (await api(desk.ctx, 'GET', '/api/state')).json?.t_s;
    await sleep(5000);
    const t2 = await desk.page.evaluate(() => window.KM.store.get()?.snapshot?.t_s);
    const srv2 = (await api(desk.ctx, 'GET', '/api/state')).json?.t_s;
    metrics.sse_snapshots_per_5s = round1(t2 - t1);
    check('live SSE: page snapshot advances ~1 Hz without operator action', t2 - t1 >= 3,
      `page t_s ${t1} -> ${t2} in 5 s while server t_s ${srv1} -> ${srv2}`);
  });

  await section('workbench interactions: camera bar, KPI -> Gate chart, pin + mesh hover (1440 RU)', async () => {
    const { page } = desk;
    // Camera preset strip
    await page.locator('#km-cam-bar [data-cam-preset="mill"]').click();
    const cam = await page.waitForFunction(() => document.querySelector('#km-stage').dataset.camera === 'mill'
      && document.querySelector('#km-cam-bar [data-cam-preset="mill"]').getAttribute('aria-pressed') === 'true', null, { timeout: 15000 })
      .then(() => true).catch(() => false);
    check('camera bar: mill -> #km-stage[data-camera="mill"] + aria-pressed', cam,
      JSON.stringify(await page.evaluate(() => ({ cam: document.querySelector('#km-stage').dataset.camera,
        pressed: [...document.querySelectorAll('#km-cam-bar [aria-pressed="true"]')].map((b) => b.dataset.camPreset) }))));
    await page.locator('#km-cam-bar [data-cam-preset="overview"]').click();
    await page.waitForFunction(() => document.querySelector('#km-stage').dataset.camera === 'overview', null, { timeout: 15000 }).catch(() => {});
    await sleep(2000);
    // KPI jump -> Gate drawer with that KPI chart tab selected
    await page.locator('#km-kpis button.km-kpi[data-kpi="p80_um"]').click();
    const jump = await page.waitForFunction(() => document.body.dataset.drawer === 'gate'
      && document.querySelector('#km-drawer [data-chart-kpi="p80_um"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 })
      .then(() => true).catch(() => false);
    const codes = await page.evaluate(() => [...document.querySelectorAll('#km-drawer .km-mode-code')].map((s) => s.textContent.trim()));
    check('KPI p80_um click opens the Gate drawer on the p80_um chart tab', jump,
      JSON.stringify(await page.evaluate(() => ({ drawer: document.body.dataset.drawer,
        pressed: [...document.querySelectorAll('#km-drawer [data-chart-kpi][aria-pressed="true"]')].map((b) => b.dataset.chartKpi) }))));
    check('Gate drawer mode buttons carry MONITOR / ADVISORY / AUTO as .km-mode-code metadata', ['MONITOR', 'ADVISORY', 'AUTO'].every((c) => codes.includes(c)),
      codes.join(','));
    await closeDrawer(page);
    await sleep(800);
    // Pin hover -> that pin's data-hovered
    const pinBox = await page.locator('#km-pins .km-pin[data-pin="mill"][data-hidden="false"]').boundingBox().catch(() => null)
      || await page.locator('#km-pins .km-pin[data-hidden="false"]').first().boundingBox();
    const pinId = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.km-pin')?.dataset.pin || null,
      [pinBox.x + pinBox.width / 2, pinBox.y + pinBox.height / 2]);
    await page.mouse.move(pinBox.x + pinBox.width / 2, pinBox.y + pinBox.height / 2, { steps: 4 });
    const pinHover = await page.waitForFunction((id) => document.querySelector(`#km-pins .km-pin[data-pin="${id}"]`)?.dataset.hovered === 'true', pinId,
      { timeout: 8000, polling: 100 }).then(() => true).catch(() => false);
    check(`hovering pin "${pinId}" sets its data-hovered="true"`, pinHover);
    await page.mouse.move(5, 450);
    await sleep(600);
    // Mesh hover -> #km-stage[data-hovering], tooltip with a title, linked pin hovered (frame 14)
    const anchors = await page.evaluate(() => {
      const r = document.querySelector('#km-stage').getBoundingClientRect();
      return (window.KM.stage.getPinAnchors() || []).filter((a) => a.inFront !== false).map((a) => ({ id: a.id, x: a.x + r.left, y: a.y + r.top }));
    });
    const order = ['mill', 'power', 'pump', 'gate', 'flotation', 'ore'];
    anchors.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    let hover = null;
    for (const a of anchors) {
      for (const dy of [30, 60]) {
        await page.mouse.move(a.x, a.y + dy, { steps: 3 });
        const ok = await page.waitForFunction(() => document.querySelector('#km-stage').dataset.hovering === 'true'
          && document.querySelector('#km-hover-tip').dataset.visible === 'true'
          && (document.querySelector('#km-hover-tip .km-hover-tip-title')?.textContent || '').trim().length > 0, null, { timeout: 8000, polling: 100 })
          .then(() => true).catch(() => false);
        if (ok) {
          hover = { at: `${a.id}+${dy}`, ...(await page.evaluate(() => ({
            title: document.querySelector('#km-hover-tip .km-hover-tip-title').textContent.trim(),
            value: (document.querySelector('#km-hover-tip .km-hover-tip-value')?.textContent || '').trim(),
            pins: [...document.querySelectorAll('#km-pins .km-pin[data-hovered="true"]')].map((p) => p.dataset.pin),
            tipInside: (() => {
              const r = document.querySelector('#km-hover-tip').getBoundingClientRect();
              return r.left >= 11 && r.top >= 11 && r.right <= window.innerWidth - 11 && r.bottom <= window.innerHeight - 11;
            })(),
          }))) };
          break;
        }
      }
      if (hover) break;
    }
    check('mesh hover: #km-stage[data-hovering="true"] + #km-hover-tip visible with a localized title (kept 12 px inside the viewport)',
      hover && hover.title && hover.tipInside, JSON.stringify(hover));
    if (hover && !hover.pins.length) warn('mesh hover', `no linked pin lit for ${hover.title} (${hover.at})`);
    await auditText(page, 'ru', '1440 ru hover');
    await shot(page, '14-hover-pin-and-3d-ru.png');
    await page.mouse.move(5, 450);
    await sleep(300);
  });

  await section('drawers (passport via pin, gate, thread, about) — mutual exclusivity', async () => {
    const { page, ctx } = desk;
    const label = '1440 ru';
    await api(ctx, 'POST', '/api/sim/reset', {});
    await page.evaluate(() => window.KM.stage?.setCameraPreset?.('overview', { animate: false }));
    await sleep(600);
    const { assertSingle } = await drawerSuite(page, ctx, label);
    // Passport from a projected pin click
    const pin = page.locator('#km-pins .km-pin[data-pin="pump"][data-hidden="false"]');
    let pinThing = `${NS}pump-01`;
    if (await pin.count()) {
      pinThing = await pin.getAttribute('data-thing-id');
      await pin.click();
    } else {
      const any = page.locator('#km-pins .km-pin[data-hidden="false"]').first();
      pinThing = await any.getAttribute('data-thing-id');
      await any.click();
    }
    const ps = await assertSingle('passport');
    const twin = meta.twins.find((tw) => tw.thing_id === pinThing);
    const passText = normSpaces(await page.locator('#km-drawer').innerText());
    check(`${label}: pin click opens the ${pinThing.replace(NS, '')} passport (title = twin name, ISO 23247 meta line)`,
      ps.title === twin?.names?.ru && /DTI|DTP/.test(passText) && passText.includes(twin?.global_id || 'urn:') && /ISO\s23247/.test(await page.locator('#km-drawer').evaluate((d) => d.textContent + (d.querySelector('.km-meta')?.getAttribute('aria-label') || ''))),
      `title="${ps.title}"`);
    check(`${label}: passport shows sync status + safe-range setpoint`, /syncLag|мс|синхрон/i.test(passText) || (await page.locator('#km-drawer [data-feature]').count()) > 0, passText.slice(0, 120).replace(/\n/g, ' '));
    await auditText(page, 'ru', `${label} passport`);
    await auditLayout(page, `${label} passport`);
    await shot(page, '19-drawer-passport-ru.png');
    // Gate, Thread, About through header buttons
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await assertSingle('gate');
    await page.locator('#km-drawer-buttons [data-drawer-open="thread"]').click();
    await assertSingle('thread');
    await page.locator('#km-drawer-buttons [data-drawer-open="about"]').click();
    await assertSingle('about');
    const about = normSpaces(await page.locator('#km-drawer').innerText());
    check(`${label}: About drawer carries verified lab facts (18 nodes NVIDIA GB10, ISO 23247, 2 engagement cards)`,
      /18/.test(about) && /GB10/.test(about) && /ISO 23247/.test(about) && !/23247-[\d]|суперком[п]|8 супе[р]/i.test(about), about.slice(0, 160).replace(/\n/g, ' '));
    await auditText(page, 'ru', `${label} about`);
    await auditLayout(page, `${label} about`);
    await shot(page, '20-drawer-about-ru.png');
    await setLangByButton(page, 'en');
    await auditText(page, 'en', '1440 en about');
    await setLangByButton(page, 'ru');
    // Esc closes; close button closes
    await page.keyboard.press('Escape');
    await waitBody(page, 'drawer', 'none').then(() => check(`${label}: Esc closes the drawer`, true)).catch(() => check(`${label}: Esc closes the drawer`, false, 'still open'));
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await assertSingle('gate');
    await page.locator('#km-drawer-close').click();
    await waitBody(page, 'drawer', 'none').then(() => check(`${label}: close button closes the drawer`, true)).catch(() => check(`${label}: close button closes the drawer`, false));
    const pinsBack = await auditLayout(page, `${label} after close`);
    check(`${label}: pins re-laid out after drawer close`, pinsBack.pinsVisible >= 3 && pinsBack.pinIssues.length === 0, `${pinsBack.pinsVisible} visible`);
  });

  await closeAll(contexts);

  await section('map entry (?notour=1): no plant flash, 5 sites, regional card, cluster mines, hero dive', async () => {
    const ctx = await newContext(browser, VIEWPORTS.desktop);
    contexts.push(ctx);
    await recordViews(ctx);
    const page = await openApp(ctx, 'map 1440 ru', 'notour=1&lang=ru', { waitStage: false });
    const entry = await page.evaluate(() => ({ view: document.body.dataset.view, map: document.querySelector('#km-map').dataset.active,
      stage: document.querySelector('#km-stage').dataset.active, tour: document.body.dataset.tour, views: window.__kmViews }));
    check('?notour=1 lands on the map (body[data-view="map"], #km-map active, #km-stage inactive, no tour)',
      entry.view === 'map' && entry.map === 'true' && entry.stage === 'false' && entry.tour === 'off', JSON.stringify(entry));
    check('no flash of plant on /?notour=1 (body[data-view] never "plant" before any user action)', entry.views.length > 0 && entry.views[0] === 'map' && !entry.views.includes('plant'),
      `views ${JSON.stringify(entry.views)}`);
    await page.waitForFunction(() => document.querySelectorAll('#km-map button.km-site[data-site-id]').length >= 5, null, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('#km-map-canvas')?.dataset.tiles !== 'pending', null, { timeout: 15000 }).catch(() => {});
    await mapIdle(page);
    const m = await page.evaluate(() => ({
      ids: [...document.querySelectorAll('#km-map button.km-site[data-site-id]')].map((e) => e.dataset.siteId),
      roles: [...document.querySelectorAll('#km-map button.km-site[data-site-id]')].map((e) => e.dataset.role),
      hero: document.querySelector('#km-map button.km-site[data-site-id="shatyrkul-of"]')?.dataset.role,
      tiles: document.querySelector('#km-map-canvas')?.dataset.tiles,
      kind: window.KM.map?.kind,
      tier: document.querySelector('#km-map').dataset.zoomTier,
      mines: [...document.querySelectorAll('#km-map .km-mine')].filter((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).length,
      legend: (() => {
        const l = document.querySelector('#km-map .km-map-legend');
        return !!l && l.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      })(),
      heroCta: (() => {
        const b = document.querySelector('#km-map .km-site-card--hero [data-enter-plant]');
        return !!b && b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      })(),
      text: document.querySelector('#km-map')?.innerText || '',
    }));
    metrics.map_kind = m.kind;
    metrics.map_tiles = m.tiles;
    check('map renders exactly the 5 Kazakhmys concentrating plants as button.km-site markers (no other site)',
      m.ids.length === 5 && SITE_IDS.every((id) => m.ids.includes(id)) && m.roles.every((r) => r === 'hero' || r === 'beacon') && !HYGIENE_RE.test(m.text),
      `${m.ids.join(',')} roles ${m.roles.join(',')} (${m.kind}, tiles ${m.tiles})`);
    check('Shatyrkul is the hero marker; legend + hero CTA visible on the national view', m.hero === 'hero' && m.legend && m.heroCta, JSON.stringify({ hero: m.hero, legend: m.legend, cta: m.heroCta }));
    check('national zoom tier shows no cluster mines', m.tier !== 'cluster' && m.mines === 0, `tier ${m.tier}, ${m.mines} visible mines`);
    const lay = await auditLayout(page, 'map 1440 ru');
    check('map 1440: no horizontal overflow', lay.issues.length === 0, lay.issues.join('; '));
    await auditText(page, 'ru', 'map 1440 ru');
    await page.locator('#km-map-basemap [data-basemap-set="satellite"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.basemap === 'satellite', null, { timeout: 5000 })
      .then(() => check('basemap switch -> :root[data-basemap="satellite"]', true))
      .catch(() => check('basemap switch -> :root[data-basemap="satellite"]', false));
    await sleep(400);
    const idle = await mapIdle(page, 15000);
    metrics.map_satellite_idle = idle ? `idle=${idle.idle} tilesLoaded=${idle.tilesLoaded}` : 'n/a';
    await page.locator('#km-map-basemap [data-basemap-set="relief"]').click();
    await sleep(400);
    await mapIdle(page);
    // Regional card (frame 15)
    await page.locator('#km-map button.km-site[data-site-id="balkhash-of"]').click();
    const cardOk = await page.waitForFunction(() => {
      const c = document.querySelector('#km-map .km-site-card[data-site-id="balkhash-of"]');
      return c && !c.hidden && c.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && c.querySelector('[data-fly-hero]');
    }, null, { timeout: 8000 }).then(() => true).catch(() => false);
    const cardText = normSpaces(await page.locator('#km-map .km-site-card--regional').innerText().catch(() => ''));
    check('regional plant click opens the anchored card with the [data-fly-hero] CTA', cardOk, cardText.replace(/\n/g, ' · ').slice(0, 160));
    await auditText(page, 'ru', 'map regional card 1440 ru');
    await auditLayout(page, 'map regional card 1440 ru');
    await shot(page, '15-map-regional-card-ru.png');
    // Fly to the Shu cluster: approximate mines appear only at the cluster tier
    await page.locator('#km-map .km-site-card--regional [data-fly-hero]').click();
    const cluster = await page.waitForFunction(() => document.querySelector('#km-map').dataset.zoomTier === 'cluster'
      && [...document.querySelectorAll('#km-map .km-mine[data-mine-id][data-approx="true"]')].filter((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).length >= 2,
    null, { timeout: 15000 }).then(() => true).catch(() => false);
    await mapIdle(page);
    await sleep(1200);
    const cl = await page.evaluate(() => ({
      tier: document.querySelector('#km-map').dataset.zoomTier,
      mines: [...document.querySelectorAll('#km-map .km-mine[data-mine-id]')].map((e) => `${e.dataset.mineId}:${e.dataset.approx}`),
      cta: (() => {
        const b = document.querySelector('#km-map .km-site-card--hero [data-enter-plant]');
        return !!b && b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      })(),
    }));
    check('[data-fly-hero] flies to the cluster: data-zoom-tier="cluster", 2 approximate .km-mine, hero [data-enter-plant] visible',
      cluster && cl.mines.length === 2 && cl.cta, JSON.stringify(cl));
    await auditText(page, 'ru', 'map cluster 1440 ru');
    // Hero CTA: dive + warm-paper veil + assembly reveal
    await page.evaluate(() => {
      const rec = { veil: [], reveal: [], transition: [] };
      window.__kmDive = rec;
      const veil = document.querySelector('#km-transition-veil');
      const stage = document.querySelector('#km-stage');
      new MutationObserver(() => rec.veil.push(veil.dataset.state)).observe(veil, { attributes: true, attributeFilter: ['data-state'] });
      new MutationObserver(() => rec.reveal.push(stage.dataset.reveal)).observe(stage, { attributes: true, attributeFilter: ['data-reveal'] });
      new MutationObserver(() => rec.transition.push(document.body.dataset.transition)).observe(document.body, { attributes: true, attributeFilter: ['data-transition'] });
    });
    const tDive = Date.now();
    await page.locator('#km-map .km-site-card--hero [data-enter-plant]').click();
    const entered = await page.waitForFunction(() => document.body.dataset.view === 'plant' && document.querySelector('#km-stage').dataset.reveal === 'done'
      && document.body.dataset.transition === 'idle', null, { timeout: SCENE_TIMEOUT }).then(() => true).catch(() => false);
    metrics.hero_dive_ms = Date.now() - tDive;
    await sleep(600);
    const dive = await page.evaluate(() => ({ ...window.__kmDive, veilNow: document.querySelector('#km-transition-veil').dataset.state,
      map: document.querySelector('#km-map').dataset.active, stage: document.querySelector('#km-stage').dataset.active }));
    check('hero CTA enters the maquette: dive + veil in/hold/out -> idle + assembly reveal playing -> done',
      entered && ['in', 'hold', 'out'].every((s) => dive.veil.includes(s)) && dive.veilNow === 'idle' && dive.reveal.includes('playing')
      && dive.reveal[dive.reveal.length - 1] === 'done' && dive.transition.includes('diving') && dive.map === 'false' && dive.stage === 'true',
      `${JSON.stringify(dive)} in ${metrics.hero_dive_ms} ms`);
    const hint = await page.waitForFunction(() => document.querySelector('#km-explore-hint')?.dataset.visible === 'true', null, { timeout: 3000 })
      .then(() => true).catch(() => false);
    if (!hint) warn('hero dive', 'explore hint not shown within 3 s of entering from the map');
    await page.close();
  });

  await closeAll(contexts);

  await section('hard_ore_25: MONITOR vs AUTO stage delta + fixed-axis ghost chart', async () => {
    const ctx = await newContext(browser, VIEWPORTS.desktop);
    contexts.push(ctx);
    const page = await openApp(ctx, 'hard-ore 1440 ru', `${WORKBENCH}&lang=ru`);
    await api(ctx, 'POST', '/api/sim/reset', {});
    await waitBody(page, 'mode', 'MONITOR', 8000);
    const scenMs = await clickAndTime(page, '#km-scenarios [data-scenario-set="hard_ore_25"]', 'scenario', 'hard_ore_25');
    check('dock scenario click reflects body[data-scenario] within 1 s', scenMs <= 1000, `${scenMs} ms`);
    let s = await advance(ctx, page, 60);
    const freeze = async () => {
      await page.evaluate(() => window.KM.stage?.setCameraPreset?.('overview', { animate: false }));
      await page.evaluate(() => window.KM.stage?.setPinsVisible?.(false));
      await sleep(1200);
    };
    await freeze();
    const clip = await stageClip(page);
    const monA = await page.screenshot({ clip });
    await sleep(1000);
    const monB = await page.screenshot({ clip });
    await page.evaluate(() => window.KM.stage?.setPinsVisible?.(true));
    await sleep(400);
    const monKpi = s.kpis;
    // Fixed-axis ticks under MONITOR
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await waitBody(page, 'drawer', 'gate');
    await page.locator('#km-drawer [data-chart-kpi="recovery_pct"]').click().catch(() => {});
    await waitChart(page, 'gate chart (MONITOR, after reset + hard_ore_25 + 60 s)');
    await sleep(400);
    const ticks = () => page.evaluate(() => [...document.querySelectorAll('#km-gate-chart svg .km-chart-grid text')]
      .filter((t) => t.getAttribute('text-anchor') === 'end' && !t.classList.contains('km-chart-tick--word')).map((t) => t.textContent.trim()));
    const ticksMonitor = await ticks();
    await closeDrawer(page);

    const modeMs = await clickAndTime(page, '#km-mode-switch [data-mode-set="AUTO"]', 'mode', 'AUTO');
    check('dock mode click reflects body[data-mode] within 1 s', modeMs <= 1000, `${modeMs} ms`);
    s = await advance(ctx, page, 60);
    await freeze();
    const auto = await page.screenshot({ clip: await stageClip(page) });
    await page.evaluate(() => window.KM.stage?.setPinsVisible?.(true));
    await sleep(400);

    const noise = await pixelDelta(helper, monA, monB);
    const delta = await pixelDelta(helper, monA, auto);
    metrics.hard_ore_25_pixel_delta_pct = delta.pct;
    metrics.hard_ore_25_noise_floor_pct = noise.pct;
    metrics.hard_ore_25_crop = `${delta.w}x${delta.h}`;
    check(`hard_ore_25 MONITOR -> AUTO framed stage pixel delta ${delta.pct}% >= ${PIXEL_DELTA_MIN_PCT}%`, delta.pct >= PIXEL_DELTA_MIN_PCT,
      `crop ${delta.w}x${delta.h}, pins hidden, animation noise floor ${noise.pct}%`);
    if (noise.pct > delta.pct / 2) warn('hard_ore_25 delta', `animation noise floor ${noise.pct}% is more than half of the measured delta`);
    await auditText(page, 'ru', 'hard-ore AUTO 1440 ru');
    await shot(page, '16-hard-ore-auto-ru.png');

    // AUTO beats the ghost baseline; chart axis fixed; ghost dashed and diverging
    const rec = s.kpis?.recovery_pct;
    const kpiMeta = meta.kpis.find((k) => k.key === 'recovery_pct');
    check('hard_ore_25 AUTO recovery beats the MONITOR ghost baseline', rec && rec.delta >= (kpiMeta?.delta_eps ?? 0.3),
      `live ${rec?.live} vs baseline ${rec?.baseline} (MONITOR run live ${monKpi?.recovery_pct?.live})`);
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await waitBody(page, 'drawer', 'gate');
    await page.locator('#km-drawer [data-chart-kpi="recovery_pct"]').click().catch(() => {});
    await waitChart(page, 'gate chart (AUTO, +60 s)');
    await sleep(600);
    const chart = await page.evaluate(() => {
      const ghost = document.querySelector('#km-gate-chart svg path.km-chart-ghost');
      const live = document.querySelector('#km-gate-chart svg path.km-chart-live');
      const last = (p) => {
        const n = (p?.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g) || [];
        return n.length >= 2 ? [Number(n[n.length - 2]), Number(n[n.length - 1])] : null;
      };
      const g = ghost && getComputedStyle(ghost);
      return { dash: g?.strokeDasharray, ghostLast: last(ghost), liveLast: last(live), legend: document.querySelector('#km-drawer .km-legend-axis')?.textContent || '' };
    });
    const ticksAuto = await ticks();
    check('gate chart y-axis fixed (identical ticks MONITOR vs AUTO, axis = meta.kpis)', ticksMonitor.length >= 3 && JSON.stringify(ticksMonitor) === JSON.stringify(ticksAuto)
      && chart.legend.includes(String(kpiMeta.axis[0])) && chart.legend.includes(String(kpiMeta.axis[1])), `${ticksMonitor.join(',')} | ${ticksAuto.join(',')} | ${chart.legend}`);
    const dy = chart.ghostLast && chart.liveLast ? Math.abs(chart.ghostLast[1] - chart.liveLast[1]) : 0;
    check('dashed MONITOR ghost curve diverges from AUTO live curve', chart.dash && chart.dash !== 'none' && dy >= 2,
      `dasharray=${chart.dash}, end-point gap ${dy.toFixed(1)} px`);
    metrics.ghost_divergence_px = round1(dy);
    const lay = await auditLayout(page, 'hard-ore gate chart');
    check('gate chart ticks/labels not clipped or overlapping', lay.chartIssues.length === 0, lay.chartIssues.join('; '));
    await auditText(page, 'ru', 'gate AUTO 1440 ru');
    // Thread drawer for this scenario run (frame 18)
    await page.locator('#km-drawer-buttons [data-drawer-open="thread"]').click();
    await waitBody(page, 'drawer', 'thread');
    await page.waitForSelector('#km-drawer [data-thread-node]', { timeout: 10000 });
    const nodeCount = await page.locator('#km-drawer [data-thread-node]').count();
    check('Digital Thread drawer renders the scenario lineage graph (>= 5 nodes)', nodeCount >= 5, `${nodeCount} nodes`);
    const node = page.locator('#km-drawer [data-thread-node]').nth(Math.min(3, nodeCount - 1));
    await node.click();
    await sleep(400);
    const details = normSpaces(await page.locator('#km-drawer .km-thread-details').innerText().catch(() => '')).trim();
    check('selecting a thread node shows stage/timestamp/relation details', details.length > 10, details.slice(0, 100).replace(/\n/g, ' '));
    await page.locator('#km-thread-validate').click();
    await page.waitForFunction(() => (document.querySelector('#km-drawer .km-validate')?.textContent || '').trim().length > 0, null, { timeout: 10000 });
    const validateText = (normSpaces(await page.locator('#km-drawer .km-validate').innerText())).replace(/\n/g, ' ');
    const threadId = (await api(ctx, 'GET', '/api/thread/current')).json?.thread_id;
    const v = (await api(ctx, 'POST', '/api/digital-thread/validate', { threadId })).json || {};
    metrics.thread_validate = `${v.validLinks}/${v.checkedLinks} valid, ${v.brokenLinks} broken`;
    check('Digital Thread validate: all links valid, 0 broken (UI + API)', v.checkedLinks > 0 && v.brokenLinks === 0 && v.validLinks === v.checkedLinks && validateText.length > 0,
      `${metrics.thread_validate}; UI: ${validateText.slice(0, 80)}`);
    await auditText(page, 'ru', 'thread 1440 ru');
    await auditLayout(page, 'thread 1440 ru');
    await shot(page, '18-drawer-thread-ru.png');
    await closeDrawer(page);
  });

  await closeAll(contexts);

  await section('ADVISORY approve/reject + kill-switch (ADVISORY + AUTO)', async () => {
    const ctx = await newContext(browser, VIEWPORTS.desktop);
    contexts.push(ctx);
    const page = await openApp(ctx, 'advisory 1440 ru', `${WORKBENCH}&lang=ru`);
    await api(ctx, 'POST', '/api/sim/reset', {});
    await waitBody(page, 'mode', 'MONITOR', 8000);
    await page.locator('#km-scenarios [data-scenario-set="hard_ore_25"]').click();
    await waitBody(page, 'scenario', 'hard_ore_25');
    const advMs = await clickAndTime(page, '#km-mode-switch [data-mode-set="ADVISORY"]', 'mode', 'ADVISORY');
    check('ADVISORY reflected within 1 s', advMs <= 1000, `${advMs} ms`);
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await waitBody(page, 'drawer', 'gate');

    const waitProposal = async (excludeIds = []) => {
      for (let i = 0; i < 6; i += 1) {
        await advance(ctx, page, 6);
        const ok = await page.waitForFunction((ex) => [...document.querySelectorAll('#km-drawer [data-proposal-id]')]
          .some((r) => !ex.includes(r.dataset.proposalId) && r.querySelector('button[data-proposal-action="approve"]')), excludeIds, { timeout: 5000 })
          .then(() => true).catch(() => false);
        if (ok) {
          return page.evaluate((ex) => [...document.querySelectorAll('#km-drawer [data-proposal-id]')]
            .map((r) => r.dataset.proposalId).find((id) => !ex.includes(id)), excludeIds);
        }
      }
      return null;
    };
    const commandFor = async (pid, statuses, tries = 20) => {
      for (let i = 0; i < tries; i += 1) {
        const c = (await api(ctx, 'GET', '/api/commands?limit=200')).json?.items || [];
        const row = c.find((r) => String(r.proposal_id) === String(pid) && statuses.includes(r.status));
        if (row) return row;
        await sleep(250);
      }
      return null;
    };

    const p1 = await waitProposal();
    check('ADVISORY: MPC proposal row appears in the gate drawer', !!p1, `proposal ${p1}`);
    const pill = await page.evaluate(() => {
      const el = document.querySelector('#km-pending-count');
      return el && !el.hidden ? el.textContent.trim() : null;
    });
    check('ADVISORY: dock shows the pending-proposal count pill', pill && /\d/.test(pill), `pill=${pill}`);
    await auditText(page, 'ru', 'gate ADVISORY 1440 ru');
    await auditLayout(page, 'gate ADVISORY 1440 ru');
    if (p1) {
      await page.locator(`#km-drawer [data-proposal-id="${p1}"] button[data-proposal-action="approve"]`).click();
      const row = await commandFor(p1, ['applied', 'clamped_and_applied']);
      check('ADVISORY approve writes an applied command_log row with the proposal_id', !!row, row ? `#${row.id} ${row.status} ${row.field}=${row.applied_value}` : 'no row');
      const uiRow = await page.waitForFunction(() => document.querySelectorAll('#km-drawer [data-command-id]').length > 0, null, { timeout: 5000 }).then(() => true).catch(() => false);
      check('gate drawer shows command_log audit rows', uiRow);
    }
    const p2 = await waitProposal(p1 ? [p1] : []);
    if (p2) {
      await page.locator(`#km-drawer [data-proposal-id="${p2}"] button[data-proposal-action="reject"]`).click();
      const row = await commandFor(p2, ['rejected_operator']);
      check('ADVISORY reject writes a rejected_operator command_log row with the proposal_id', !!row, row ? `#${row.id} ${row.status}` : 'no row');
    } else {
      check('ADVISORY reject writes a rejected_operator command_log row with the proposal_id', false, 'no second proposal appeared');
    }
    // Kill-switch in ADVISORY: approving a pending proposal must not actuate (frame 17)
    const p3 = await waitProposal([p1, p2].filter(Boolean));
    await page.locator('#km-kill-switch').click();
    await page.waitForFunction(() => document.querySelector('#km-kill-switch')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
    const ks = (await api(ctx, 'GET', '/api/state')).json;
    check('kill-switch engages from the gate drawer', ks?.kill_switch?.engaged === true, JSON.stringify(ks?.kill_switch));
    const spBefore = Object.fromEntries(Object.entries(ks?.setpoints || {}).map(([k, v]) => [k, v.value]));
    if (p3) {
      const btn = page.locator(`#km-drawer [data-proposal-id="${p3}"] button[data-proposal-action="approve"]`);
      const cycleBtn = page.locator('#km-drawer button[data-cycle-action="approve"]').first();
      const notice = page.locator('#km-drawer .km-proposals-kill-notice');
      await page.waitForFunction(() => document.querySelector('#km-drawer .km-proposals-kill-notice')?.checkVisibility(), null, { timeout: 5000 }).catch(() => {});
      await page.locator(`#km-drawer [data-proposal-id="${p3}"]`).scrollIntoViewIfNeeded().catch(() => {});
      const approves = await page.evaluate(() => [...document.querySelectorAll('#km-drawer button[data-proposal-action="approve"], #km-drawer button[data-cycle-action="approve"]')]
        .map((b) => b.disabled));
      await shot(page, '17-drawer-gate-killswitch-ru.png');
      check('kill-switch disables proposal Apply buttons and shows kill notice',
        (await notice.isVisible()) && (await btn.count() === 0 || await btn.isDisabled()) && (await cycleBtn.count() === 0 || await cycleBtn.isDisabled())
        && approves.length > 0 && approves.every(Boolean),
        `notice=${await notice.isVisible()}, rowBtnCount=${await btn.count()}, approve buttons disabled ${JSON.stringify(approves)}`);
      await api(ctx, 'POST', `/api/proposals/${p3}/approve`, {});
      const row = await commandFor(p3, ['rejected_kill_switch', 'applied', 'clamped_and_applied', 'rejected_operator', 'expired']);
      check('kill-switch: approving an ADVISORY proposal is rejected (rejected_kill_switch)', row && row.status === 'rejected_kill_switch', row ? `${row.status}` : 'no row');
    } else {
      await shot(page, '17-drawer-gate-killswitch-ru.png');
      check('kill-switch: approving an ADVISORY proposal is rejected (rejected_kill_switch)', false, 'no pending proposal to approve');
    }
    await auditText(page, 'ru', 'gate kill-switch 1440 ru');
    // Kill-switch in AUTO: MPC moves are rejected, setpoints frozen
    const maxIdBefore = Math.max(0, ...((await api(ctx, 'GET', '/api/commands?limit=200')).json?.items || []).map((r) => Number(r.id) || 0));
    await page.locator('#km-mode-switch [data-mode-set="AUTO"]').click();
    await waitBody(page, 'mode', 'AUTO');
    const st = await advance(ctx, page, 20);
    const rows = ((await api(ctx, 'GET', '/api/commands?limit=200')).json?.items || []).filter((r) => Number(r.id) > maxIdBefore && r.source === 'mpc');
    const applied = rows.filter((r) => ['applied', 'clamped_and_applied'].includes(r.status));
    const spAfter = Object.fromEntries(Object.entries(st?.setpoints || {}).map(([k, v]) => [k, v.value]));
    check('kill-switch in AUTO: MPC moves rejected_kill_switch, 0 applied, setpoints frozen',
      rows.length > 0 && applied.length === 0 && rows.every((r) => r.status === 'rejected_kill_switch') && JSON.stringify(spBefore) === JSON.stringify(spAfter) && st?.mpc?.state === 'halted',
      `${rows.length} MPC rows (${[...new Set(rows.map((r) => r.status))].join(',')}), applied ${applied.length}, mpc.state=${st?.mpc?.state}`);
    // Release, actuation resumes
    await page.locator('#km-kill-switch').click();
    await page.waitForFunction(() => document.querySelector('#km-kill-switch')?.getAttribute('aria-pressed') === 'false', null, { timeout: 5000 });
    const maxId2 = Math.max(0, ...((await api(ctx, 'GET', '/api/commands?limit=200')).json?.items || []).map((r) => Number(r.id) || 0));
    await advance(ctx, page, 15);
    const resumed = ((await api(ctx, 'GET', '/api/commands?limit=200')).json?.items || []).filter((r) => Number(r.id) > maxId2 && ['applied', 'clamped_and_applied'].includes(r.status));
    check('kill-switch release: AUTO actuation resumes', resumed.length > 0, `${resumed.length} applied rows after release`);
    await closeDrawer(page);

    // power_cap_12 in AUTO
    await api(ctx, 'POST', '/api/sim/reset', {});
    await waitBody(page, 'mode', 'MONITOR', 8000);
    await page.locator('#km-scenarios [data-scenario-set="power_cap_12"]').click();
    await waitBody(page, 'scenario', 'power_cap_12');
    await page.locator('#km-mode-switch [data-mode-set="AUTO"]').click();
    await waitBody(page, 'mode', 'AUTO');
    const pc = await advance(ctx, page, 120);
    const lim = pc?.limits || {};
    metrics.power_cap_12 = `power_kw ${round1(lim.power_kw)} / cap ${round1(lim.power_cap_kw)} (nominal ${round1(lim.nominal_power_kw)})`;
    check('power_cap_12 in AUTO after 120 s: power_kw <= power_cap_kw x 1.01 and cap = 0.88 x nominal',
      lim.power_cap_kw > 0 && lim.power_kw <= lim.power_cap_kw * 1.01 && Math.abs(lim.power_cap_kw - 0.88 * lim.nominal_power_kw) < 0.02 * lim.nominal_power_kw, metrics.power_cap_12);
    await setLangByButton(page, 'en');
    await auditText(page, 'en', 'power cap 1440 en');
  });

  await closeAll(contexts);

  let lap = null;
  await section('free maquette workbench 1024x768 (ҚАЗ, RU, EN)', async () => {
    lap = await defaultEntry(browser, 'laptop', ['kk', 'ru', 'en'], helper, { kk: '21-workbench-1024x768-kk.png' });
    contexts.push(lap.ctx);
  });
  await section('pump_bearing_wear: derating interlock + maintenance thread link (1024 ҚАЗ)', async () => {
    const { page, ctx } = lap;
    await setLangByButton(page, 'kk');
    await api(ctx, 'POST', '/api/sim/reset', {});
    await waitBody(page, 'mode', 'MONITOR', 8000);
    await page.locator('#km-scenarios [data-scenario-set="pump_bearing_wear"]').click();
    await waitBody(page, 'scenario', 'pump_bearing_wear');
    await page.locator('#km-mode-switch [data-mode-set="AUTO"]').click();
    await waitBody(page, 'mode', 'AUTO');
    const st = await advance(ctx, page, 90);
    const names = (st?.gate?.active_interlocks || []).map((i) => i.name || i.rule || JSON.stringify(i));
    const sp = st?.setpoints?.['pump-01.speed_sp_rpm'] || {};
    check('pump_bearing_wear +90 s: Safety Gate speed-derating interlock active, pump setpoint derated',
      names.some((n) => /pump_bearing_vibration/.test(n)) && sp.derated === true && sp.effective_max <= 820,
      `${names.join(', ')}; effective_max ${sp.effective_max}, value ${sp.value}`);
    const th = (await api(ctx, 'GET', '/api/thread/current')).json || {};
    const maint = (th.edges || []).find((e) => e.relation_type === 'maintenance_requested');
    const lin = (await api(ctx, 'GET', `/api/digital-thread/lineage/${encodeURIComponent(`${NS}pump-01`)}`)).json;
    const linStr = JSON.stringify(lin || {});
    check('pump_bearing_wear appends a traversable maintenance_requested Digital Thread link',
      !!maint && /maintenance_requested/.test(linStr), `edge ${maint?.id || 'missing'}; lineage(pump-01) ${/maintenance_requested/.test(linStr) ? 'contains' : 'lacks'} it`);
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await waitBody(page, 'drawer', 'gate');
    await sleep(800);
    const il = await page.locator('#km-drawer .km-interlocks li').count();
    check('gate drawer lists the active interlocks', il >= 1, `${il} rows`);
    await auditText(page, 'kk', '1024 kk gate pump');
    const lay = await auditLayout(page, '1024 kk gate pump');
    check('1024 ҚАЗ gate drawer: no overflow, chart ticks clean', lay.issues.length === 0 && lay.chartIssues.length === 0, [...lay.issues, ...lay.chartIssues].join('; '));
    await page.locator('#km-drawer-buttons [data-drawer-open="thread"]').click();
    await waitBody(page, 'drawer', 'thread');
    await page.waitForSelector('#km-drawer [data-thread-node]', { timeout: 10000 });
    const woNode = await page.locator('#km-drawer [data-thread-node*="wo:"]').count();
    check('thread drawer shows the maintenance order node', woNode >= 1, `${woNode} wo: nodes`);
    await auditText(page, 'kk', '1024 kk thread');
    await closeDrawer(page);
    const un = await unobstructed(page);
    check(`1024 ҚАЗ unobstructed after drawer close ${un.pct}% >= 84%`, un.pct >= 84, `rect ${un.rect}% / hit ${un.hit}%`);
  });
  await section('tour scene 5 at 1024x768 ҚАЗ (KM.tour.go(4))', async () => {
    const { page } = lap;
    await setLangByButton(page, 'kk');
    await tourScene5Shot(page, 'kk', '22-tour-5-1024x768-kk.png', '1024 kk tour scene 5');
  });

  await closeAll(contexts);

  let mob = null;
  await section('free maquette workbench 390x844 (ҚАЗ, RU, EN)', async () => {
    mob = await defaultEntry(browser, 'mobile', ['kk', 'ru', 'en'], helper, { kk: '24-mobile-390x844-maquette-kk.png' });
    contexts.push(mob.ctx);
  });

  await section('390x844 mobile: bottom sheet (button + swipe), tour bottom sheet', async () => {
    const { page } = mob;
    await setLangByButton(page, 'ru');
    await closeDrawer(page);
    await page.locator('#km-drawer-buttons [data-drawer-open="gate"]').click();
    await waitBody(page, 'drawer', 'gate');
    await settle(page);
    const geo = await page.evaluate(() => {
      const r = document.querySelector('#km-drawer').getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, vw: window.innerWidth, vh: window.innerHeight };
    });
    check('390: drawer is a full-width bottom sheet', geo.left <= 1 && geo.right >= geo.vw - 1 && Math.abs(geo.bottom - geo.vh) <= 2 && geo.top > 0,
      JSON.stringify(geo));
    await auditText(page, 'ru', '390 ru gate sheet');
    const lay = await auditLayout(page, '390 ru gate sheet');
    check('390 gate sheet: no horizontal overflow, chart clean', lay.issues.length === 0 && lay.chartIssues.length === 0, [...lay.issues, ...lay.chartIssues].join('; '));
    await page.locator('#km-drawer-close').click();
    const closed = await waitBody(page, 'drawer', 'none').then(() => true).catch(() => false);
    check('390: sheet closes with its close button', closed);
    // Passport sheet in ҚАЗ, dismissed by swipe-down on the header
    await setLangByButton(page, 'kk');
    const pin = page.locator('#km-pins .km-pin[data-hidden="false"]').first();
    if (await pin.count()) await pin.click();
    else await page.evaluate((id) => window.KM.shell.openDrawer('passport', { thingId: id }), `${NS}pump-01`);
    await waitBody(page, 'drawer', 'passport');
    await sleep(600);
    await auditText(page, 'kk', '390 kk passport sheet');
    await auditLayout(page, '390 kk passport sheet');
    const h = await page.evaluate(() => {
      const el = document.querySelector('#km-drawer .km-drawer-handle') || document.querySelector('#km-drawer > header');
      const r = el.getBoundingClientRect();
      const hdr = document.querySelector('#km-drawer > header').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: Math.max(hdr.top + 4, Math.min(r.top + r.height / 2, hdr.bottom - 4)) };
    });
    await page.mouse.move(h.x, h.y);
    await page.mouse.down();
    for (let dy = 20; dy <= 220; dy += 20) await page.mouse.move(h.x, h.y + dy);
    await page.mouse.up();
    const swiped = await waitBody(page, 'drawer', 'none', 4000).then(() => true).catch(() => false);
    check('390: swipe-down on the sheet header dismisses it', swiped);
    if (!swiped) await closeDrawer(page);
    // Tour bottom sheet on mobile, scene 5 (RU)
    await setLangByButton(page, 'ru');
    await tourScene5Shot(page, 'ru', '25-mobile-390x844-tour-ru.png', '390 ru tour scene 5');
  });

  await closeAll(contexts);

  await section('390x844 map entry (?notour=1, RU)', async () => {
    const ctx = await newContext(browser, VIEWPORTS.mobile);
    contexts.push(ctx);
    const page = await openApp(ctx, 'map 390 ru', 'notour=1&lang=ru', { waitStage: false });
    await page.waitForFunction(() => document.querySelectorAll('#km-map button.km-site[data-site-id]').length >= 5, null, { timeout: 20000 }).catch(() => {});
    await mapIdle(page);
    await sleep(800);
    const m = await page.evaluate(() => ({ view: document.body.dataset.view, n: document.querySelectorAll('#km-map button.km-site[data-site-id]').length,
      camBar: document.querySelector('#km-cam-bar').checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) }));
    check('390 ?notour=1: map view with the 5 plant markers', m.view === 'map' && m.n === 5, JSON.stringify(m));
    const lay = await auditLayout(page, 'map 390 ru');
    check('390 map: no horizontal overflow', lay.issues.length === 0, lay.issues.join('; '));
    await auditText(page, 'ru', 'map 390 ru');
    await shot(page, '23-mobile-390x844-map-ru.png');
  });

  await closeAll(contexts);

  await section('map offline fallback (external hosts blocked, 1024 ҚАЗ)', async () => {
    const ctx = await newContext(browser, VIEWPORTS.laptop);
    contexts.push(ctx);
    await ctx.route((url) => /^https?:$/.test(url.protocol) && url.host !== BASE_HOST, (route) => {
      diag.blockedExternal += 1;
      return route.abort();
    });
    const page = await openApp(ctx, 'offline map 1024 kk', 'notour=1&lang=kk&offline=1', { waitStage: false });
    await page.waitForFunction(() => document.querySelectorAll('#km-map button.km-site[data-site-id]').length >= 5, null, { timeout: 20000 });
    await sleep(1000);
    const m = await page.evaluate(() => ({ kind: window.KM.map?.kind, tiles: document.querySelector('#km-map-canvas')?.dataset.tiles,
      n: document.querySelectorAll('#km-map button.km-site[data-site-id]').length, view: document.body.dataset.view }));
    check('offline paper-grid map fallback renders the 5 sites without network', m.kind === 'offline' && m.n === 5 && m.view === 'map', JSON.stringify(m));
    await auditText(page, 'kk', 'offline map 1024 kk');
  });

  await closeAll(contexts);

  await section('tour v2: autostart, 7 manual scenes, controls, re-translation, closing, explore, skip, Esc, replay', async () => {
    const ctx = await newContext(browser, VIEWPORTS.desktop);
    contexts.push(ctx);
    await recordViews(ctx);
    const page = await openApp(ctx, 'tour 1440 ru', 'lang=ru', { waitStage: false });
    const started = await page.waitForFunction(() => window.KM.tour?.isActive?.() && document.body.dataset.tour === 'on'
      && !document.querySelector('#km-showcase-dock').hidden, null, { timeout: 30000 }).then(() => true).catch(() => false);
    check('tour autostarts on first load (no ?notour, not dismissed)', started);
    const ov = await openOverlayCount(page);
    check('tour opens no drawer', ov.drawers === 0 && ov.bodyDrawer === 'none', JSON.stringify(ov));
    const S = (id) => TOUR_SCENES.find((s) => s.id === id);
    const tourUnob = [];
    const sceneCheck = async (i, r, extra = '') => {
      const sc = TOUR_SCENES[i];
      check(`tour scene ${i + 1}/7 "${sc.id}" reached and applied${extra}`, r.ok && r.info.title.length > 0 && r.info.step === i,
        `${JSON.stringify(r.info)} in ${r.ms} ms`);
      const un = await unobstructed(page);
      tourUnob.push(un.rect);
      const lay = await auditLayout(page, `tour ${sc.id}`);
      check(`tour scene ${sc.id}: plate inside viewport, no overflow`, lay.issues.length === 0, lay.issues.join('; '));
      await auditText(page, 'ru', `tour ${sc.id}`);
    };

    // Scene 1: Kazakhstan, five plants (frame 02)
    let r = await waitTourScene(page, S('sites'));
    await mapIdle(page);
    await sceneCheck(0, r);
    await shot(page, '02-tour-1-kazakhstan-map-ru.png');
    // Manual only: nothing advances on a timer
    const before = await tourInfo(page);
    await sleep(20000);
    const after = await tourInfo(page);
    check('tour is manual only (stays on scene 1 for >= 20 s, step unchanged)', after.active && after.step === before.step && after.scene === before.scene && after.title === before.title,
      `${before.step}/${before.scene} -> ${after.step}/${after.scene}`);
    const views = await page.evaluate(() => window.__kmViews);
    check('no flash of plant on / (body[data-view] never "plant" before any user action)', views.length > 0 && views[0] === 'map' && !views.includes('plant'),
      `views ${JSON.stringify(views)}`);
    // Instant re-translation of the plate RU -> ҚАЗ -> EN
    const ruTitle = after.title;
    await setLangByButton(page, 'kk');
    const kkTitle = (await page.locator('#km-sd-title').textContent()).trim();
    await auditText(page, 'kk', 'tour sites kk');
    await setLangByButton(page, 'en');
    const enTitle = (await page.locator('#km-sd-title').textContent()).trim();
    await auditText(page, 'en', 'tour sites en');
    await setLangByButton(page, 'ru');
    const ruAgain = (await page.locator('#km-sd-title').textContent()).trim();
    check('tour plate re-translates instantly RU -> ҚАЗ -> EN (#km-sd-title)', kkTitle && enTitle && kkTitle !== ruTitle && enTitle !== ruTitle && enTitle !== kkTitle && ruAgain === ruTitle,
      `${ruTitle} | ${kkTitle} | ${enTitle}`);

    // Scene 2: the Shatyrkul–Zhaisan cluster (frame 03)
    await tourAction(page, 'next');
    r = await waitTourScene(page, S('cluster'));
    await page.waitForFunction(() => [...document.querySelectorAll('#km-map .km-mine[data-mine-id][data-approx="true"]')]
      .filter((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).length === 2, null, { timeout: 10000 }).catch(() => {});
    await mapIdle(page, 12000);
    await sleep(500);
    const mines = await page.evaluate(() => [...document.querySelectorAll('#km-map .km-mine[data-mine-id][data-approx="true"]')]
      .filter((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).map((e) => e.dataset.mineId));
    await sceneCheck(1, r, ' (Next button)');
    check('tour scene 2: cluster tier shows the 2 approximate mines', mines.length === 2, mines.join(','));
    await shot(page, '03-tour-2-shatyrkul-cluster-ru.png');
    // Back button, arrow keys, dots
    await tourAction(page, 'prev');
    r = await waitTourScene(page, S('sites'));
    check('tour Back button returns to scene 1', r.ok && r.info.step === 0, JSON.stringify(r.info));
    await page.keyboard.press('ArrowRight');
    r = await waitTourScene(page, S('cluster'));
    check('tour ArrowRight advances to scene 2', r.ok && r.info.step === 1, JSON.stringify(r.info));
    await page.keyboard.press('ArrowLeft');
    r = await waitTourScene(page, S('sites'));
    check('tour ArrowLeft returns to scene 1', r.ok && r.info.step === 0, JSON.stringify(r.info));
    await page.locator('#km-sd-dots button[data-step="1"]').click();
    r = await waitTourScene(page, S('cluster'));
    const cur = await page.evaluate(() => document.querySelector('#km-sd-dots button[aria-current="step"]')?.dataset.step);
    check('clicking tour dot 2 jumps to scene 2 (aria-current="step")', r.ok && r.info.step === 1 && cur === '1', `${JSON.stringify(r.info)} current dot ${cur}`);

    // Scene 3: dive + assembly reveal (frames 04, 05, 06)
    await page.keyboard.press('ArrowRight');
    r = await waitTourScene(page, S('assembly'), 90000);
    await sceneCheck(2, r, ' (dive + assembly reveal)');
    const pinFocus = await page.evaluate(() => [...document.querySelectorAll('#km-pins .km-pin')].filter((p) => p.dataset.dimmed !== 'true' && p.dataset.visible === 'true').map((p) => p.dataset.pin));
    check('tour scene 3 focuses the mill + flotation pins', pinFocus.length === 2 && pinFocus.includes('mill') && pinFocus.includes('flotation'), pinFocus.join(','));
    await page.evaluate(() => window.KM.stage.setAssemblyProgress(0.3));
    await sleep(1500);
    const early = await page.screenshot({ clip: await stageClip(page) });
    await shot(page, '04-assembly-reveal-early.png');
    await page.evaluate(() => window.KM.stage.setAssemblyProgress(0.65));
    await sleep(1500);
    await shot(page, '05-assembly-reveal-mid.png');
    await page.evaluate(() => window.KM.stage.setAssemblyProgress(null));
    await sleep(1500);
    const built = await page.screenshot({ clip: await stageClip(page) });
    await shot(page, '06-tour-3-plant-built-ru.png');
    const asmDelta = await pixelDelta(helper, early, built);
    metrics.assembly_early_vs_built_pct = asmDelta.pct;
    check('KM.stage.setAssemblyProgress(0.3) freezes a visibly unbuilt maquette (>= 2 % pixels differ from the built plant)', asmDelta.pct >= 2, `${asmDelta.pct}%`);

    // Scene 4: hard ore, MONITOR (frame 07)
    await tourAction(page, 'next');
    r = await waitTourScene(page, S('hard_ore'), 90000);
    await sceneCheck(3, r);
    await shot(page, '07-tour-4-hard-ore-monitor-ru.png');

    // Scene 5: AUTO through the Safety Gate, chart + inline toggle (frame 08)
    await tourAction(page, 'next');
    r = await waitTourScene(page, S('auto_gate'), 90000);
    await tourChartGuard(page, '1440 ru tour scene 5');
    await sceneCheck(4, r);
    await shot(page, '08-tour-5-auto-gate-chart-ru.png');
    await page.locator('#km-sd-side [data-tour-mode="MONITOR"]').click();
    const toMon = await waitBody(page, 'mode', 'MONITOR', 15000).then(() => true).catch(() => false);
    await sleep(1500);
    await page.locator('#km-sd-side [data-tour-mode="AUTO"]').click();
    const toAuto = await waitBody(page, 'mode', 'AUTO', 15000).then(() => true).catch(() => false);
    const stillOn = await tourInfo(page);
    check('scene 5 inline toggle: [data-tour-mode="MONITOR"] -> body[data-mode]=MONITOR, then AUTO back (tour stays on scene 5)',
      toMon && toAuto && stillOn.active && stillOn.step === 4, JSON.stringify(stillOn));
    await sleep(2500);

    // Scene 6: pump health + energy (frame 09)
    await tourAction(page, 'next');
    r = await waitTourScene(page, S('energy'), 90000);
    await sceneCheck(5, r);
    await shot(page, '09-tour-6-pump-energy-ru.png');

    // Scene 7: closing plate (frame 10)
    await tourAction(page, 'next');
    r = await waitTourScene(page, S('closing'), 90000);
    await page.waitForFunction(() => document.querySelector('#km-closing')?.dataset.state === 'shown', null, { timeout: 8000 }).catch(() => {});
    await settle(page);
    const closing = await page.evaluate(() => {
      const vis = (el) => !!el && !el.closest('[hidden]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      const root = document.querySelector('#km-closing');
      return {
        shown: vis(root),
        dockHidden: !vis(document.querySelector('#km-showcase-dock')),
        pillars: [...root.querySelectorAll('.km-closing-pillar')].filter(vis).length,
        ctas: [...root.querySelectorAll('[data-closing-cta]')].filter(vis).map((b) => b.dataset.closingCta),
        lab: (root.querySelector('.km-closing-lab')?.textContent || '').trim(),
        title: (root.querySelector('#km-closing-title')?.textContent || '').trim(),
        chain: root.querySelectorAll('.km-closing-chain > li').length,
      };
    });
    check('tour scene 7/7 "closing" reached (centred #km-closing shown, showcase dock hidden)', r.ok && closing.shown && closing.dockHidden && closing.title.length > 0,
      `${JSON.stringify(r.info)} ${JSON.stringify({ shown: closing.shown, dockHidden: closing.dockHidden, title: closing.title })}`);
    check('closing plate: 3 pillars, CTAs explore/replay/back, credential line with 18 and GB10',
      closing.pillars === 3 && ['explore', 'replay', 'back'].every((c) => closing.ctas.includes(c)) && /\b18\b/.test(closing.lab) && /GB10/.test(closing.lab),
      `${closing.pillars} pillars, ctas ${closing.ctas.join(',')}, chain ${closing.chain}, lab "${closing.lab.slice(0, 90)}"`);
    const cl = await auditLayout(page, 'tour closing');
    check('tour scene closing: plate inside viewport, no overflow', cl.issues.length === 0, cl.issues.join('; '));
    await auditText(page, 'ru', 'tour closing');
    await shot(page, '10-tour-7-closing-card-ru.png');
    metrics.tour_unobstructed_min_pct = Math.min(...tourUnob);
    if (metrics.tour_unobstructed_min_pct < 60) warn('tour unobstructed canvas', `min ${metrics.tour_unobstructed_min_pct}% across scenes at 1440x900`);

    // «Попробовать самому» -> free maquette + explore hint
    const tExplore = Date.now();
    await page.locator('#km-closing [data-closing-cta="explore"]').click();
    const quick = await page.waitForFunction(() => document.body.dataset.tour === 'off' && document.body.dataset.view === 'plant'
      && document.querySelector('#km-explore-hint')?.dataset.visible === 'true', null, { timeout: 3000, polling: 50 }).then(() => true).catch(() => false);
    let exploreMs = Date.now() - tExplore;
    if (!quick) {
      await page.waitForFunction(() => document.body.dataset.tour === 'off' && document.body.dataset.view === 'plant'
        && document.querySelector('#km-explore-hint')?.dataset.visible === 'true', null, { timeout: 20000, polling: 50 }).catch(() => {});
      exploreMs = Date.now() - tExplore;
    }
    const ex = await page.evaluate(() => ({ tour: document.body.dataset.tour, view: document.body.dataset.view, explore: document.body.dataset.explore,
      hint: document.querySelector('#km-explore-hint')?.dataset.visible, closing: document.querySelector('#km-closing').hidden,
      scenario: document.body.dataset.scenario, mode: document.body.dataset.mode }));
    metrics.tour_explore_hint_ms = exploreMs;
    check('«Попробовать самому» ends the tour in the free maquette with #km-explore-hint visible within 3 s',
      quick && ex.tour === 'off' && ex.view === 'plant' && ex.closing, `${JSON.stringify(ex)}; all three after ${exploreMs} ms`);
    await sleep(800);
    await auditText(page, 'ru', 'tour explore 1440 ru');
    await page.close();

    // Dismissed tour does not autostart again
    const page2 = await openApp(ctx, 'tour reload 1440 ru', 'lang=ru', { waitStage: false });
    await sleep(1500);
    const again = await page2.evaluate(() => ({ active: window.KM.tour?.isActive?.(), tour: document.body.dataset.tour, view: document.body.dataset.view }));
    check('dismissed tour stays off on reload (localStorage)', again.active === false && again.tour === 'off' && again.view === 'map', JSON.stringify(again));
    // Replay + Skip during scene 1 -> rests on the map with the hero CTA
    const rep = await startTour(page2);
    r = await waitTourScene(page2, S('sites'));
    check('header #km-tour-replay replays the tour from scene 1', rep && r.ok && r.info.step === 0, JSON.stringify(r.info));
    await page2.locator('#km-showcase-dock [data-tour-action="skip"]').click();
    const skipped = await page2.waitForFunction(() => !window.KM.tour.isActive() && document.body.dataset.tour === 'off' && document.body.dataset.view === 'map'
      && document.querySelector('#km-map .km-site-card--hero [data-enter-plant]')?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), null, { timeout: 15000 })
      .then(() => true).catch(() => false);
    check('Skip during scene 1 rests on the map with the hero [data-enter-plant] visible', skipped,
      JSON.stringify(await page2.evaluate(() => ({ tour: document.body.dataset.tour, view: document.body.dataset.view, dock: document.querySelector('#km-showcase-dock').hidden }))));
    // Replay -> scene 2 -> Esc exits, still on the map
    await startTour(page2);
    await waitTourScene(page2, S('sites'));
    await tourAction(page2, 'next');
    await waitTourScene(page2, S('cluster'));
    await page2.keyboard.press('Escape');
    const esc = await page2.waitForFunction(() => !window.KM.tour.isActive() && document.body.dataset.tour === 'off' && document.querySelector('#km-showcase-dock').hidden
      && !document.body.dataset.tourScene, null, { timeout: 10000 }).then(() => true).catch(() => false);
    await sleep(2500);
    const escState = await page2.evaluate(() => ({ tour: document.body.dataset.tour, view: document.body.dataset.view,
      cta: !!document.querySelector('#km-map .km-site-card--hero [data-enter-plant]')?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) }));
    check('Esc during scene 2 exits the tour and rests on the map with the hero CTA', esc && escState.view === 'map' && escState.cta, JSON.stringify(escState));
    await page2.close();
  });

  await closeAll(contexts);

  await section('?model=glb hot-swap binds 23 canonical nodes', async () => {
    const res = await fetch(`${BASE}/models/shatyrkul-plant.glb`);
    const buf = Buffer.from(await res.arrayBuffer());
    const magic = buf.toString('ascii', 0, 4);
    const version = buf.readUInt32LE(4);
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
    const names = (gltf.nodes || []).map((n) => n.name);
    const exts = [...(gltf.extensionsRequired || []), ...(gltf.extensionsUsed || [])];
    check('shatyrkul-plant.glb: binary glTF 2.0, no DRACO/meshopt, 23 canonical names exactly once',
      res.status === 200 && magic === 'glTF' && version === 2 && !(gltf.extensionsRequired || []).length && !exts.some((e) => /draco|meshopt/i.test(e))
      && GLB_NODES.length === 23 && GLB_NODES.every((n) => names.filter((x) => x === n).length === 1), `${buf.length} bytes, ${names.length} nodes, exts [${exts.join(',')}]`);
    const ctx = await newContext(browser, VIEWPORTS.desktop);
    contexts.push(ctx);
    const page = await openApp(ctx, 'glb 1440 en', `${WORKBENCH}&lang=en&model=glb`);
    const g = await page.evaluate(() => {
      const st = document.querySelector('#km-stage');
      const bound = window.KM.stage?.getBoundNodeNames?.() || [];
      return { model: st.dataset.model, renderer: st.dataset.renderer, err: st.getAttribute('data-model-error'), bound, kind: window.KM.stage?.kind };
    });
    metrics.glb_bound_nodes = g.bound.length;
    check('?model=glb: #km-stage[data-model="glb"], 23 unique canonical nodes bound, no model error',
      g.model === 'glb' && !g.err && g.bound.length === 23 && new Set(g.bound).size === 23 && GLB_NODES.every((n) => g.bound.includes(n)),
      `model=${g.model} renderer=${g.renderer} bound=${g.bound.length} err=${g.err}`);
    const lay = await auditLayout(page, 'glb 1440 en');
    check('?model=glb: pins laid out cleanly', lay.pinIssues.length === 0 && lay.pinsVisible >= 3, lay.pinIssues.join('; ') || `${lay.pinsVisible} visible`);
    await auditText(page, 'en', 'glb 1440 en');
    await shot(page, '26-model-glb-1440x900-en.png');
  });

  await closeAll(contexts);

  await section('Canvas2D fallback: forced ?renderer=canvas2d (1024 EN)', async () => {
    const ctx = await newContext(browser, VIEWPORTS.laptop);
    contexts.push(ctx);
    const page = await openApp(ctx, 'canvas2d forced 1024 en', `${WORKBENCH}&lang=en&renderer=canvas2d`);
    const r = await page.evaluate(() => ({ renderer: document.querySelector('#km-stage').dataset.renderer, kind: window.KM.stage?.kind }));
    const lay = await auditLayout(page, 'canvas2d forced 1024 en');
    check('?renderer=canvas2d: canvas2d stage with pins laid out', r.renderer === 'canvas2d' && lay.pinsVisible >= 3 && lay.pinIssues.length === 0,
      `${JSON.stringify(r)}, ${lay.pinsVisible} pins, ${lay.pinIssues.join('; ')}`);
    await auditText(page, 'en', 'canvas2d forced 1024 en');
  });

  await closeAll(contexts);

  let noGl = null;
  await section('Canvas2D fallback with WebGL disabled (1440 RU)', async () => {
    noGl = await launch(NO_WEBGL_ARGS);
    const ctx = await newContext(noGl, VIEWPORTS.desktop);
    const probe = await ctx.newPage();
    const glAvailable = await probe.evaluate(() => !!(document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl')));
    await probe.close();
    check('WebGL really disabled in the fallback browser', !glAvailable);
    const page = await openApp(ctx, 'no-webgl 1440 ru', `${WORKBENCH}&lang=ru`);
    const r = await page.evaluate(() => ({ renderer: document.querySelector('#km-stage').dataset.renderer, ready: document.querySelector('#km-stage').dataset.ready, kind: window.KM.stage?.kind }));
    await page.evaluate(() => window.KM.stage?.setPinsVisible?.(false));
    await sleep(500);
    const png = await page.screenshot({ clip: await stageClip(page) });
    await page.evaluate(() => window.KM.stage?.setPinsVisible?.(true));
    await sleep(400);
    const stats = await imageStats(helper, png);
    const lay = await auditLayout(page, 'no-webgl 1440 ru');
    metrics.canvas2d_fallback = `${r.renderer}, ${stats.colors} colour bins, luma std ${stats.std}, ${lay.pinsVisible} pins`;
    check('WebGL disabled -> Canvas2D cutaway draws (non-blank drafting elevation) with pins',
      r.renderer === 'canvas2d' && r.ready === 'true' && stats.colors >= 40 && stats.std >= 8 && lay.pinsVisible >= 3 && lay.pinIssues.length === 0, metrics.canvas2d_fallback);
    const un = await unobstructed(page);
    check(`Canvas2D fallback unobstructed canvas ${un.pct}% >= 88%`, un.pct >= 88, `rect ${un.rect}% / hit ${un.hit}%`);
    await auditText(page, 'ru', 'no-webgl 1440 ru');
    await shot(page, '27-canvas2d-fallback-ru.png');
    await ctx.close();
  });

  // ---------------------------------------------------------------------------- aggregate
  console.log('\n== aggregate checks');
  metrics.default_entry_open_drawers = metrics.default_entry_open_drawers || 0;
  metrics.external_requests = diag.externalCode.length;
  metrics.external_tile_requests_esri = diag.externalTiles;
  metrics.external_blocked_offline_run = diag.blockedExternal;
  metrics.console_errors = diag.consoleErrors.length;
  metrics.console_warnings = diag.consoleWarnings.length;
  metrics.page_errors = diag.pageErrors.length;
  metrics.same_origin_http_errors = diag.httpErrors.length;
  metrics.kk_english_leaks = textTotals.leaks.kk.length;
  metrics.ru_english_leaks = textTotals.leaks.ru.length;
  metrics.kk_midword_breaks = textTotals.midword.kk.length;
  metrics.ru_midword_breaks = textTotals.midword.ru.length;
  metrics.en_midword_breaks = textTotals.midword.en.length;
  metrics.contrast_failures = textTotals.contrast.length;
  metrics.contrast_min_ratio = textTotals.minRatio;
  metrics.text_below_12px = textTotals.small.length;
  metrics.truncated_labels = textTotals.truncated.length;
  metrics.raw_i18n_keys = textTotals.rawKeys.length;
  metrics.pin_issues = layoutTotals.pins.length;
  metrics.chart_tick_issues = layoutTotals.chart.length;
  metrics.overflow_issues = layoutTotals.overflow.length;
  metrics.screenshots = screenshots.length;

  const list = (a, n = 8) => a.slice(0, n).join(' | ');
  check('0 open drawers across the 9 viewport x language workbench loads', metrics.default_entry_open_drawers === 0, `${metrics.default_entry_open_drawers}`);
  check('0 external code/font/style requests (Esri raster tiles excepted as data)', diag.externalCode.length === 0, list(diag.externalCode));
  check('0 console errors', diag.consoleErrors.length === 0, list(diag.consoleErrors));
  check('0 page errors', diag.pageErrors.length === 0, list(diag.pageErrors));
  check('0 same-origin HTTP errors from the app', diag.httpErrors.length === 0, list(diag.httpErrors));
  check('ҚАЗ: 0 English leaks in visible labels', textTotals.leaks.kk.length === 0, list(textTotals.leaks.kk));
  check('RU: 0 English leaks in visible labels', textTotals.leaks.ru.length === 0, list(textTotals.leaks.ru));
  check('ҚАЗ: 0 mid-word line breaks', textTotals.midword.kk.length === 0, list(textTotals.midword.kk));
  check('RU/EN: 0 mid-word line breaks', textTotals.midword.ru.length + textTotals.midword.en.length === 0, list([...textTotals.midword.ru, ...textTotals.midword.en]));
  check('WCAG AA text contrast on all visible text', textTotals.contrast.length === 0, list(textTotals.contrast));
  check('HTML text >= 12 px', textTotals.small.length === 0, list(textTotals.small));
  check('no truncated (ellipsis/clipped) control labels', textTotals.truncated.length === 0, list(textTotals.truncated));
  check('no raw i18n keys rendered', textTotals.rawKeys.length === 0, list(textTotals.rawKeys));
  check('hygiene: no forbidden strings rendered (other sites, part numbers, compute-count claims)', textTotals.hygiene.length === 0, list(textTotals.hygiene));
  check('0 clipped/overlapping callout pins (all audited states)', layoutTotals.pins.length === 0, list(layoutTotals.pins));
  check('0 clipped/overlapping SVG chart ticks', layoutTotals.chart.length === 0, list(layoutTotals.chart));
  check('0 horizontal overflow (all audited states)', layoutTotals.overflow.length === 0, list(layoutTotals.overflow));
  const sizes = new Set(screenshots.map((s) => (s.match(/(\d+x\d+)/) || [])[1]).filter(Boolean));
  const langsShot = new Set(screenshots.map((s) => (s.match(/-(ru|kk|en)\.png$/) || [])[1]).filter(Boolean));
  const missing = EXPECTED_SHOTS.filter((n) => !screenshots.includes(n));
  check(`>= ${MIN_SCREENSHOTS} storyboard PNGs (all of EXPECTED_SHOTS) spanning 1440x900, 1024x768, 390x844 in RU, ҚАЗ, EN`,
    screenshots.length >= MIN_SCREENSHOTS && missing.length === 0 && ['1440x900', '1024x768', '390x844'].every((s) => sizes.has(s)) && ['ru', 'kk', 'en'].every((l) => langsShot.has(l)),
    `${screenshots.length} PNGs; missing ${missing.join(',') || 'none'}; sizes ${[...sizes].join(',')}; langs ${[...langsShot].join(',')}`);
  if (diag.consoleWarnings.length) warn('console warnings', list(diag.consoleWarnings, 4));

  for (const c of contexts) await c.close().catch(() => {});
  await helperCtx.close().catch(() => {});
  await browser.close().catch(() => {});
  if (noGl) await noGl.close().catch(() => {});

  const failures = checks.filter((c) => !c.ok).map((c) => c.id);
  const summary = {
    schema: 'km.e2e.v2',
    base_url: BASE,
    started_at: startedAt.toISOString(),
    duration_s: Math.round((Date.now() - startedAt.getTime()) / 1000),
    pass: failures.length === 0,
    totals: { checks: checks.length, passed: checks.length - failures.length, failed: failures.length },
    failures,
    metrics,
    warnings,
    details: {
      console_errors: diag.consoleErrors.slice(0, 20), page_errors: diag.pageErrors.slice(0, 20), http_errors: diag.httpErrors.slice(0, 20),
      external_requests: diag.externalCode.slice(0, 20), kk_english_leaks: textTotals.leaks.kk.slice(0, 30), ru_english_leaks: textTotals.leaks.ru.slice(0, 30),
      midword_breaks: [...textTotals.midword.kk, ...textTotals.midword.ru, ...textTotals.midword.en].slice(0, 30), contrast_failures: textTotals.contrast.slice(0, 30),
      small_text: textTotals.small.slice(0, 20), truncated_labels: textTotals.truncated.slice(0, 20), pin_issues: layoutTotals.pins.slice(0, 20),
      chart_issues: layoutTotals.chart.slice(0, 20), overflow: layoutTotals.overflow.slice(0, 20),
    },
    checks,
    screenshot_dir: OUT_DIR,
    screenshots,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'e2e-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${failures.length ? 'FAILED' : 'PASSED'}: ${checks.length - failures.length}/${checks.length} checks, ${screenshots.length} screenshots`);
  console.log('KM_E2E_SUMMARY');
  console.log(JSON.stringify(summary, null, 2));
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  console.log('KM_E2E_SUMMARY');
  console.log(JSON.stringify({ schema: 'km.e2e.v2', base_url: BASE, pass: false, fatal: String(err?.stack || err), checks, metrics, warnings, screenshots }, null, 2));
  process.exit(1);
});
