#!/usr/bin/env node
/**
 * Playwright headless browser E2E test suite for the OpenEgiz Hydro Portal (#91).
 *
 * Verifies the canvas-first, progressive-disclosure Atlas against a live portal:
 *   1. Load with zero console/page errors: single-row header (no KPI strip, no debug
 *      badge), full-bleed MapLibre canvas, profile drawer / passport / filter sheet /
 *      popovers all closed, calm default layers (SWOT + no-go off), >= 75% of the
 *      1440x900 viewport left to the map.
 *   2. Layers popover: legend rows are the layer toggles (SWOT reaches, blind zones).
 *   3. Filter sheet: active-filter count badge, Reset.
 *   4. Top Rivers popover -> river profile drawer with rounded ticks and correct
 *      "N cascade step(s)" grammar; close button hides it.
 *   5. Selecting a cascade step opens the Site Passport (human heading, raw ID chip,
 *      4 KPI tiles incl. LCOE, sticky primary CTA) and auto-collapses the filter sheet;
 *      >= 60% map with the passport open; River Profile toggles the drawer.
 *   6. Passport tabs: 3D Cutaway & What-If (Three.js canvas, H-Q, hydrograph, live
 *      What-If), Digital Twin, Overview SWOT & Validation accordion.
 *   7. Validation view: no Atlas chrome, stats merged into scatter cards, residual
 *      table above the fold, row click opens the plant on the Atlas.
 *   8. Twins view: human titles, no stack prose, View on Atlas opens the passport.
 *   9. EN <-> KZ switch with zero raw translation keys.
 *  10. 1024x768: >= 55% map with the passport open; filter sheet collapses.
 *  Also: basemap switcher (relief/topo/satellite) with aria-pressed + html[data-basemap],
 *  3D terrain toggle, cursor telemetry + scale ruler, and the expanded cutaway dialog
 *  (camera presets, scenario sync with the passport, engineering callout pins).
 *  Screenshots go to SCREENSHOT_DIR for visual QA.
 */

import fs from 'node:fs';
import path from 'node:path';
import { launchChromium, saveScreenshot } from './browser.mjs';

const HYDRO_PORTAL_URL = (process.env.HYDRO_PORTAL_URL || 'http://127.0.0.1:8088').replace(/\/$/, '');
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || path.resolve('tests/e2e/screenshots');
const MOBILE_SCREENSHOT_DIR = process.env.MOBILE_SCREENSHOT_DIR || SCREENSHOT_DIR;

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
fs.mkdirSync(MOBILE_SCREENSHOT_DIR, { recursive: true });

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
  console.log(`  ok   ${msg}`);
}

const RAW_I18N_KEY_RE =
  /\b(?:app|nav|atlas|profile|stats|filter|basin|camera|legend|cad|passport|ext|cutaway|whatif|hq|swot|val|validation|twin|status|unit|turbine|field|engineering|guide|tour|siting)\.[a-z][a-z0-9_]+\b/;

// Floating chrome that covers the map; the rest of the viewport is unobstructed map.
const MAP_OVERLAYS = [
  '.top-bar',
  '.map-toolbar',
  '#filter-sheet',
  '.camera-cluster',
  '.summary-pill',
  '#rivers-popover',
  '#layers-popover',
  '#btn-layers',
  '#cad-plane',
  '#passport-drawer',
  '#map-telemetry',
  '#map-hover-tooltip',
];

async function unobstructedMapPct(page) {
  return page.evaluate((selectors) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rects = selectors
      .flatMap((s) => [...document.querySelectorAll(s)])
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none')
      .map((el) => el.getBoundingClientRect());
    let free = 0;
    let total = 0;
    for (let y = 2; y < vh; y += 6) {
      for (let x = 2; x < vw; x += 6) {
        total += 1;
        if (!rects.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) free += 1;
      }
    }
    return Math.round((free / total) * 1000) / 10;
  }, MAP_OVERLAYS);
}

async function checkNoRawTranslationKeys(page, label) {
  const rawMatch = await page.evaluate((patternSrc) => {
    const re = new RegExp(patternSrc);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest('script, style, .hidden')) continue;
      const style = window.getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const txt = (node.textContent || '').trim();
      if (!txt) continue;
      const m = txt.match(re);
      if (m) return `${m[0]} in "${txt.slice(0, 80)}"`;
    }
    return null;
  }, RAW_I18N_KEY_RE.source);
  assert(!rawMatch, `${label}: zero raw translation keys${rawMatch ? ` (found ${rawMatch})` : ''}`);
}

const isHidden = (page, selector) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return !el || el.classList.contains('hidden') || el.getClientRects().length === 0;
  }, selector);

async function openPortal(context, pageErrors, consoleErrors, tileResponses = null) {
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  if (tileResponses) {
    page.on('response', (resp) => {
      if (resp.url().includes('/api/tiles/')) tileResponses.push({ url: resp.url(), status: resp.status() });
    });
  }
  await page.goto(HYDRO_PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const startedAt = Date.now();
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout: 30000 });
  await page.waitForSelector('body[data-map-ready="true"]', { state: 'attached', timeout: 45000 });
  console.log(`  ..   portal + map ready after ${Date.now() - startedAt} ms`);
  await page.waitForFunction(
    () => {
      const el = document.getElementById('atlas-summary');
      return el && /\d/.test(el.textContent || '');
    },
    { timeout: 30000 }
  );
  await page.waitForTimeout(2000);
  return page;
}

const WEBGL_ARGS = [
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
];

async function run() {
  console.log(`Hydro Portal URL:   ${HYDRO_PORTAL_URL}`);
  console.log(`Screenshot dir:     ${SCREENSHOT_DIR}`);

  let browser = await launchChromium(WEBGL_ARGS);

  const pageErrors = [];
  const consoleErrors = [];
  const tileResponses = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await openPortal(context, pageErrors, consoleErrors, tileResponses);

    // 1. Calm Layer 0 (defaults to Kazakh / ҚАЗ on fresh load + auto-starts spotlight tour)
    const defaultLang = await page.evaluate(() => document.documentElement.lang);
    assert(defaultLang === 'kk', `Fresh load defaults to Kazakh (lang="${defaultLang}")`);
    const langButtons = await page.locator('.lang-switcher .lang-btn').allTextContents();
    assert(
      langButtons.map((s) => s.trim()).join('|') === 'ҚАЗ|РУ|EN',
      `Trilingual header switcher displays ҚАЗ|РУ|EN (${langButtons.map((s) => s.trim()).join(' | ')})`
    );
    assert(
      await page.locator('.lang-btn[data-lang="kz"]').evaluate((el) => el.classList.contains('active')),
      'ҚАЗ language button active by default'
    );
    const threeBeforeCutaway = await page.evaluate(() => typeof window.THREE);
    assert(threeBeforeCutaway === 'undefined', `Three.js deferred off initial load (typeof THREE="${threeBeforeCutaway}")`);

    const kzSummary = (await page.locator('#atlas-summary').textContent()).trim();
    assert(/[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzSummary) && /\d/.test(kzSummary), `KZ result summary populated ("${kzSummary}")`);

    // 1a. Interactive 7-step spotlight onboarding tour auto-starts on first visit
    await page.waitForSelector('#tour-coachmark:not(.hidden)', { timeout: 10000 });
    const step1Badge = (await page.locator('#tour-step-badge').textContent()).trim();
    const step1TitleKz = (await page.locator('#tour-step-title').textContent()).trim();
    assert(step1Badge === '1 / 7', `Spotlight tour auto-starts at step 1 ("${step1Badge}")`);
    assert(
      /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(step1TitleKz),
      `Tour step 1 renders in Kazakh ("${step1TitleKz}")`
    );
    const ringBox1 = await page.locator('#tour-spotlight-ring').boundingBox();
    const cardBox1 = await page.locator('#tour-coachmark').boundingBox();
    assert(
      ringBox1 &&
        ringBox1.width > 40 &&
        ringBox1.height > 20 &&
        cardBox1 &&
        cardBox1.x >= 0 &&
        cardBox1.y >= 0 &&
        cardBox1.x + cardBox1.width <= 1440 &&
        cardBox1.y + cardBox1.height <= 900,
      `Spotlight ring and coachmark fit within 1440x900 viewport (card=${Math.round(cardBox1?.x || 0)},${Math.round(cardBox1?.y || 0)} ${Math.round(cardBox1?.width || 0)}x${Math.round(cardBox1?.height || 0)})`
    );
    await checkNoRawTranslationKeys(page, 'Atlas + Tour Step 1 KZ');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-00-tour-step1-kz.png', { fullPage: false });

    // Switch language mid-tour: ҚАЗ -> РУ -> EN -> ҚАЗ
    await page.locator('.lang-btn[data-lang="ru"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'ru', { timeout: 5000 });
    await page.waitForTimeout(250);
    const step1TitleRu = (await page.locator('#tour-step-title').textContent()).trim();
    const ruHeaderBox = await page.locator('.top-bar').boundingBox();
    assert(
      step1TitleRu !== step1TitleKz && /[А-Яа-яЁё]/.test(step1TitleRu),
      `Mid-tour switch to РУ re-renders coachmark immediately ("${step1TitleRu}")`
    );
    assert(ruHeaderBox && ruHeaderBox.height <= 49, `Single-row header in РУ (${Math.round(ruHeaderBox?.height || 0)} px)`);
    await checkNoRawTranslationKeys(page, 'Atlas + Tour Step 1 RU');

    await page.locator('.lang-btn[data-lang="en"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'en', { timeout: 5000 });
    await page.waitForTimeout(250);
    const step1TitleEn = (await page.locator('#tour-step-title').textContent()).trim();
    assert(
      step1TitleEn !== step1TitleRu && /[A-Za-z]{4,}/.test(step1TitleEn),
      `Mid-tour switch to EN re-renders coachmark immediately ("${step1TitleEn}")`
    );
    await checkNoRawTranslationKeys(page, 'Atlas + Tour Step 1 EN');

    // Walk through all 7 tour steps live
    await page.locator('#tour-btn-next').click(); // -> Step 2 (Filters & Objective)
    await page.waitForFunction(() => document.getElementById('tour-step-badge')?.textContent?.trim() === '2 / 7', { timeout: 5000 });
    assert(true, 'Tour step 2/7 highlights Filters & Objective');

    await page.locator('#tour-btn-next').click(); // -> Step 3 (3D Camera & Tian Shan fly)
    await page.waitForFunction(() => document.getElementById('tour-step-badge')?.textContent?.trim() === '3 / 7', { timeout: 5000 });
    await page.waitForTimeout(450);
    assert(
      await page.locator('#btn-cam-3d').evaluate((el) => el.classList.contains('active')),
      'Tour step 3/7 keeps 3D mode active and triggers Tian Shan camera fly'
    );

    await page.locator('#tour-btn-next').click(); // -> Step 4 (Top Rivers)
    await page.waitForFunction(() => document.getElementById('tour-step-badge')?.textContent?.trim() === '4 / 7', { timeout: 5000 });
    assert(true, 'Tour step 4/7 highlights Top Rivers');

    await page.locator('#tour-btn-next').click(); // -> Step 5 (Auto-opens Tian Shan Site Passport)
    await page.waitForFunction(
      () =>
        document.getElementById('tour-step-badge')?.textContent?.trim() === '5 / 7' &&
        !document.getElementById('passport-drawer')?.classList.contains('hidden') &&
        document.querySelectorAll('#passport-kpis .kpi-tile').length === 4,
      { timeout: 15000 }
    );
    assert(true, 'Tour step 5/7 opens a real candidate Site Passport with 4 KPI tiles');

    await page.locator('#tour-btn-next').click(); // -> Step 6 (Activates 3D Cutaway + lazy-loads Three.js)
    await page.waitForFunction(
      () =>
        document.getElementById('tour-step-badge')?.textContent?.trim() === '6 / 7' &&
        document.querySelector('#passport-panel-cutaway .scen-btn[data-scenario="drought_30"]') !== null,
      { timeout: 15000 }
    );
    await page.waitForSelector('#eng-cutaway-viewport canvas', { timeout: 15000 });
    await page.waitForTimeout(400);
    const threeDuringTour = await page.evaluate(() => typeof window.THREE);
    assert(threeDuringTour === 'object', `Tour step 6/7 lazy-loads Three.js 3D cutaway (typeof THREE="${threeDuringTour}")`);
    const energyBeforeTourDrought = (await page.locator('#wkpi-energy').textContent()).trim();
    await page.locator('#passport-panel-cutaway .scen-btn[data-scenario="drought_30"]').click();
    await page.waitForTimeout(300);
    const energyAfterTourDrought = (await page.locator('#wkpi-energy').textContent()).trim();
    assert(
      energyAfterTourDrought !== energyBeforeTourDrought,
      `Tour step 6/7 keeps Drought -30% clickable inside spotlight (${energyBeforeTourDrought} -> ${energyAfterTourDrought})`
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-00b-tour-step6-cutaway.png', { fullPage: false });

    await page.locator('#tour-btn-next').click(); // -> Step 7 (Validation & Twins + Finish CTA)
    await page.waitForFunction(
      () =>
        document.getElementById('tour-step-badge')?.textContent?.trim() === '7 / 7' &&
        document.getElementById('passport-drawer')?.classList.contains('hidden'),
      { timeout: 10000 }
    );
    const finishText = (await page.locator('#tour-btn-next').textContent()).trim();
    assert(finishText === 'Start Exploring', `Tour step 7/7 shows final CTA ("${finishText}")`);
    assert(
      await page.locator('#tour-step-note').isVisible(),
      'Tour step 7/7 displays honest pre-feasibility screening note'
    );
    await page.locator('#tour-btn-next').click();
    await page.waitForFunction(() => document.getElementById('tour-coachmark')?.classList.contains('hidden'), { timeout: 5000 });
    const tourDoneFlag = await page.evaluate(() => window.localStorage.getItem('openegiz_hydro_tour_done'));
    assert(tourDoneFlag === '1', 'Completing tour writes openegiz_hydro_tour_done="1"');

    // Reload: tour does NOT auto-open again, and Three.js stays deferred until Cutaway opens
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('body[data-map-ready="true"]', { state: 'attached', timeout: 45000 });
    await page.waitForTimeout(600);
    assert(await isHidden(page, '#tour-coachmark'), 'Reload after completion does not re-open the tour');
    const threeAfterReload = await page.evaluate(() => typeof window.THREE);
    assert(threeAfterReload === 'undefined', `Three.js deferred on reload (typeof THREE="${threeAfterReload}")`);

    // Relaunch via #btn-guide, close with Escape, relaunch again and close with Skip
    await page.locator('#btn-guide').click();
    await page.waitForSelector('#tour-coachmark:not(.hidden)', { timeout: 5000 });
    assert((await page.locator('#tour-step-badge').textContent()).trim() === '1 / 7', '#btn-guide relaunches tour from step 1');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('tour-coachmark')?.classList.contains('hidden'), { timeout: 5000 });
    const focusAfterEsc = await page.evaluate(() => document.activeElement?.id || '');
    assert(focusAfterEsc === 'btn-guide', `Escape closes tour and restores focus to #btn-guide ("${focusAfterEsc}")`);

    await page.locator('#btn-guide').click();
    await page.waitForSelector('#tour-coachmark:not(.hidden)', { timeout: 5000 });
    await page.locator('#tour-btn-skip').click();
    await page.waitForFunction(() => document.getElementById('tour-coachmark')?.classList.contains('hidden'), { timeout: 5000 });
    assert(await isHidden(page, '#tour-coachmark'), 'Skip button closes relaunched tour cleanly');

    // Ensure EN is active for the English walkthrough assertions
    if ((await page.evaluate(() => document.documentElement.lang)) !== 'en') {
      await page.locator('.lang-btn[data-lang="en"]').click();
      await page.waitForFunction(() => document.documentElement.lang === 'en', { timeout: 5000 });
      await page.waitForTimeout(300);
    }

    const summary = (await page.locator('#atlas-summary').textContent()).trim();
    assert(/sites?\b/.test(summary) && /GW|MW/.test(summary), `Result summary populated ("${summary}")`);

    const headerBox = await page.locator('.top-bar').boundingBox();
    assert(headerBox && headerBox.height <= 49, `Single-row header (${Math.round(headerBox?.height || 0)} px)`);
    assert(
      (await page.locator('.kpi-strip, #tile-mode-badge, .brand-subtitle, .profile-switcher').count()) === 0,
      'No KPI strip, debug tile badge, subtitle, or header profile bar'
    );
    assert((await page.locator('#filter-strict').count()) === 0, 'Redundant Strict BOKU checkbox removed (Objective is the single source)');
    const objectiveOptions = await page.locator('#filter-profile option').count();
    assert(objectiveOptions === 3, `Objective dropdown offers ${objectiveOptions} optimization profiles`);

    const mapCanvasBox = await page.locator('#map-canvas canvas').first().boundingBox();
    assert(
      mapCanvasBox && mapCanvasBox.width >= 1400 && mapCanvasBox.height >= 840,
      `Full-bleed MapLibre canvas (${Math.round(mapCanvasBox?.width || 0)}x${Math.round(mapCanvasBox?.height || 0)})`
    );
    for (const [sel, label] of [
      ['#cad-plane', 'River profile drawer'],
      ['#passport-drawer', 'Site Passport'],
      ['#filter-sheet', 'Filter sheet'],
      ['#layers-popover', 'Layers popover'],
      ['#rivers-popover', 'Top Rivers popover'],
    ]) {
      assert(await isHidden(page, sel), `${label} closed on first load`);
    }
    assert(
      !(await page.locator('#toggle-swot-reaches').isChecked()) &&
        !(await page.locator('#toggle-blind-zones').isChecked()) &&
        !(await page.locator('#toggle-excluded').isChecked()) &&
        !(await page.locator('#toggle-ctx-hv-lines').isChecked()) &&
        !(await page.locator('#toggle-ctx-substations').isChecked()) &&
        !(await page.locator('#toggle-ctx-protected').isChecked()),
      'SWOT reaches, SWOT blind zones, no-go highlighting and OSM context layers start OFF'
    );
    const atlasMapPct = await unobstructedMapPct(page);
    assert(atlasMapPct >= 75, `Unobstructed map on default Atlas at 1440x900: ${atlasMapPct}% (>= 75%)`);

    if (tileResponses.length > 0) {
      const okTiles = tileResponses.filter((r) => r.status === 200 || r.status === 204).length;
      assert(okTiles > 0, `Martin same-origin MVT tile proxy returned ${okTiles}/${tileResponses.length} 200/204 tiles`);
    }

    await checkNoRawTranslationKeys(page, 'Atlas EN');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-01-atlas-en.png', { fullPage: false });

    // 1b. Terrain toggle, cursor telemetry + scale ruler, basemap switcher
    assert(
      (await page.locator('#toggle-terrain').count()) === 1 && (await page.locator('#toggle-terrain').isChecked()),
      '3D terrain layer toggle exists and starts ON'
    );
    assert(await page.locator('#map-telemetry').isVisible(), 'Cursor telemetry strip is visible');
    await page.waitForFunction(
      () => /^\d[\d\u00a0\u202f ,.]*\s(km|m)$/.test((document.getElementById('map-scale-label')?.textContent || '').trim()),
      { timeout: 10000 }
    );
    const scaleLabel = (await page.locator('#map-scale-label').textContent()).trim();
    const scaleRuleW = (await page.locator('#map-scale-rule').boundingBox())?.width || 0;
    assert(
      /^\d[\d\u00a0\u202f ,.]*\s(km|m)$/.test(scaleLabel) && scaleRuleW >= 8 && scaleRuleW <= 100,
      `Scale ruler reads "${scaleLabel}" over ${Math.round(scaleRuleW)} px`
    );
    await page.mouse.move(700, 500);
    await page.waitForFunction(() => /\d+\.\d{4}°/.test(document.getElementById('tele-lat')?.textContent || ''), {
      timeout: 5000,
    });
    const teleLat = (await page.locator('#tele-lat').textContent()).trim();
    const teleLon = (await page.locator('#tele-lon').textContent()).trim();
    assert(/^\d+\.\d{4}° N$/.test(teleLat) && /^\d+\.\d{4}° E$/.test(teleLon), `Cursor telemetry reads ${teleLat} / ${teleLon}`);
    await page.mouse.move(720, 20);
    await page.waitForTimeout(200);
    assert(await isHidden(page, '#map-hover-tooltip'), 'Map hover tooltip hidden when the cursor leaves the map');

    const basemapState = () =>
      page.evaluate(() => ({
        root: document.documentElement.dataset.basemap,
        pressed: [...document.querySelectorAll('[data-basemap-option]')]
          .filter((b) => b.getAttribute('aria-pressed') === 'true')
          .map((b) => b.dataset.basemapOption),
      }));
    const bmStart = await basemapState();
    assert(bmStart.root === 'relief' && bmStart.pressed.join() === 'relief', 'Relief basemap is the pressed default');
    await page.locator('#btn-basemap-satellite').click();
    await page.waitForSelector('html[data-basemap="satellite"]', { state: 'attached', timeout: 5000 });
    const bmSat = await basemapState();
    assert(
      bmSat.pressed.join() === 'satellite' && (await page.locator('#btn-basemap-satellite').getAttribute('aria-pressed')) === 'true',
      'Satellite basemap: html[data-basemap="satellite"] and only its button aria-pressed'
    );
    await page.waitForTimeout(1500);
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-01b-atlas-satellite.png', { fullPage: false });
    await page.locator('#btn-basemap-relief').click();
    await page.waitForSelector('html[data-basemap="relief"]', { state: 'attached', timeout: 5000 });
    const bmBack = await basemapState();
    assert(bmBack.pressed.join() === 'relief', 'Back to the Relief basemap');

    // 2. Layers & Legend popover: each legend row is its layer toggle
    await page.locator('#btn-layers').click();
    assert(!(await isHidden(page, '#layers-popover')), 'Layers popover opens from [Layers]');
    assert(
      (await page.locator('#btn-layers').getAttribute('aria-expanded')) === 'true',
      'Layers trigger reports aria-expanded="true"'
    );
    await page.locator('#toggle-blind-zones').check();
    await page.locator('#toggle-swot-reaches').check();
    await page.locator('#toggle-ctx-hv-lines').check();
    await page.locator('#toggle-ctx-protected').check();
    await page.waitForTimeout(400);
    assert(
      (await page.locator('#toggle-blind-zones').isChecked()) &&
        (await page.locator('#toggle-swot-reaches').isChecked()) &&
        (await page.locator('#toggle-ctx-hv-lines').isChecked()) &&
        (await page.locator('#toggle-ctx-protected').isChecked()),
      'SWOT & OSM siting context layers toggled ON from the legend rows'
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-02-layers-swot-on.png', { fullPage: false });
    await page.locator('#toggle-blind-zones').uncheck();
    await page.locator('#toggle-swot-reaches').uncheck();
    await page.locator('#toggle-ctx-hv-lines').uncheck();
    await page.locator('#toggle-ctx-protected').uncheck();
    await page.keyboard.press('Escape');
    assert(await isHidden(page, '#layers-popover'), 'Escape closes the Layers popover');

    // 3. Filter sheet with active-filter count, siting funnel & export links
    await page.locator('#btn-filters').click();
    assert(!(await isHidden(page, '#filter-sheet')), 'Filter sheet opens on demand');
    const funnelSummary = (await page.locator('#filter-funnel-summary').textContent()).trim();
    assert(/\d/.test(funnelSummary), `Filter sheet siting funnel populated ("${funnelSummary}")`);
    const csvHref = await page.locator('#btn-export-csv').getAttribute('href');
    const gjHref = await page.locator('#btn-export-geojson').getAttribute('href');
    assert(
      csvHref?.startsWith('/api/export.csv') && gjHref?.startsWith('/api/export.geojson'),
      `Export buttons wired (${csvHref} | ${gjHref})`
    );
    await page.locator('#filter-min-power').fill('1');
    await page.locator('#filter-min-power').dispatchEvent('change');
    await page.waitForFunction(() => document.getElementById('filter-count')?.textContent === '1', { timeout: 10000 });
    assert(true, 'Filters trigger shows "1" active filter');
    await page.locator('#filter-protected').selectOption('exclude_overlap');
    await page.waitForFunction(() => document.getElementById('filter-count')?.textContent === '2', { timeout: 10000 });
    assert(true, 'Protected area filter increments active filter count to "2"');
    await page.locator('#btn-reset-filters').click();
    await page.waitForFunction(() => document.getElementById('filter-count')?.classList.contains('hidden'), {
      timeout: 10000,
    });
    assert(true, 'Reset clears the active-filter count');

    // 4. Top Rivers / Top Sites popover -> river profile drawer
    await page.locator('#btn-rivers').click();
    await page.waitForSelector('#backbone-list .backbone-item', { timeout: 15000 });
    await page.locator('#tab-popover-sites').click();
    await page.waitForSelector('#top-sites-list .top-site-item', { timeout: 10000 });
    const topSiteCount = await page.locator('#top-sites-list .top-site-item').count();
    assert(topSiteCount >= 1 && topSiteCount <= 25, `Top Sites tab lists ${topSiteCount} ranked candidate sites`);
    await page.locator('#tab-popover-rivers').click();
    await page.waitForSelector('#backbone-list .backbone-item', { timeout: 10000 });
    const firstRiver = (await page.locator('#backbone-list .backbone-item-main').first().textContent()).trim();
    assert(!/Backbone #/i.test(firstRiver) && /\p{L}{3,}/u.test(firstRiver), `Top Rivers uses human labels ("${firstRiver}")`);
    await page.locator('#backbone-list .backbone-item').first().click();
    await page.waitForFunction(() => !document.getElementById('cad-plane').classList.contains('hidden'), { timeout: 15000 });
    await page.waitForSelector('#cad-svg .cad-step-hit', { timeout: 15000 });
    await page.waitForTimeout(1500);
    const cadMeta = (await page.locator('#cad-backbone-meta').textContent()).trim();
    assert(
      /\b1 cascade step\b|\b\d+ cascade steps\b/.test(cadMeta) && !/\b1 cascade steps\b/.test(cadMeta),
      `River profile meta uses correct step grammar ("${cadMeta}")`
    );
    const tickLabels = await page.locator('#cad-svg text').allTextContents();
    const numericTicks = tickLabels.map((s) => s.replace(/,/g, '')).filter((s) => /^\d+(\.\d+)?$/.test(s));
    assert(
      numericTicks.length >= 4 && numericTicks.every((s) => !/\.\d*[1-9]\d*$/.test(s) || /\.5$/.test(s)),
      `River profile axis ticks are rounded (${numericTicks.slice(0, 6).join(', ')}...)`
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-03-river-profile.png', { fullPage: false });

    // 5. Cascade step -> Site Passport (filter sheet auto-collapses)
    await page.locator('#btn-filters').click();
    assert(!(await isHidden(page, '#filter-sheet')), 'Filter sheet re-opened before selecting a site');
    await page.locator('#cad-svg .cad-step-hit').first().click({ force: true });
    await page.waitForFunction(() => !document.getElementById('passport-drawer').classList.contains('hidden'), {
      timeout: 15000,
    });
    await page.waitForTimeout(1200);
    assert(await isHidden(page, '#filter-sheet'), 'Filter sheet auto-collapses when the passport opens');

    const passportTitle = (await page.locator('#passport-title').textContent()).trim();
    const passportId = (await page.locator('#passport-id').textContent()).trim();
    assert(
      passportTitle.length > 3 && !passportTitle.includes(':') && !/^(max|min|strict)_/.test(passportTitle),
      `Passport heading is human-readable ("${passportTitle}")`
    );
    assert(passportId.includes(':'), `Raw site ID lives in the metadata chip ("${passportId}")`);
    const kpiLabels = await page.locator('#passport-kpis .kpi-tile-label').allTextContents();
    assert(
      kpiLabels.length === 4 && kpiLabels.some((l) => /LCOE/.test(l)),
      `4 headline KPI tiles incl. LCOE (${kpiLabels.join(' | ')})`
    );
    const tabNames = await page.locator('.passport-tabs .tab-btn').allTextContents();
    assert(tabNames.length === 3, `Passport has 3 tabs (${tabNames.map((s) => s.trim()).join(' | ')})`);
    const primaryText = (await page.locator('#btn-passport-primary').textContent()).trim();
    assert(
      (await page.locator('#btn-passport-primary').isVisible()) && /Promote to OpenEgiz Twin|Open Live Twin/.test(primaryText),
      `Sticky primary CTA visible ("${primaryText}")`
    );
    assert(
      (await page.locator('#btn-passport-fly').textContent()).trim() === 'Focus on Map',
      'Secondary action reads "Focus on Map"'
    );
    const osmHref = await page.locator('#passport-osm-link').getAttribute('href');
    assert(
      Boolean(osmHref && osmHref.startsWith('https://www.openstreetmap.org/')),
      `Site Passport includes Open in OSM link (${osmHref})`
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-04-passport-overview.png', { fullPage: false });

    await page.locator('#btn-close-cad').click();
    assert(await isHidden(page, '#cad-plane'), 'River profile drawer closes with ×');
    const passportMapPct = await unobstructedMapPct(page);
    assert(passportMapPct >= 60, `Unobstructed map with passport open at 1440x900: ${passportMapPct}% (>= 60%)`);
    await page.locator('#btn-passport-backbone').click();
    await page.waitForFunction(() => !document.getElementById('cad-plane').classList.contains('hidden'), { timeout: 15000 });
    assert(
      (await page.locator('#btn-passport-backbone').getAttribute('aria-expanded')) === 'true',
      'Passport "River Profile" re-opens the drawer'
    );

    // 6a. 3D Cutaway & What-If
    await page.locator('.passport-tabs .tab-btn[data-tab="cutaway"]').click();
    await page.waitForSelector('[data-testid="passport-engineering-suite"]', { timeout: 15000 });
    await page.waitForSelector('#eng-cutaway-viewport canvas', { timeout: 15000 });
    await page.waitForSelector('#eng-hydrograph-host svg', { timeout: 10000 });
    await page.waitForSelector('#eng-hq-host svg', { timeout: 10000 });
    await page.waitForTimeout(1000);

    const cutawayBox = await page.locator('#eng-cutaway-viewport canvas').first().boundingBox();
    assert(
      cutawayBox && cutawayBox.width > 120 && cutawayBox.height > 100,
      `Three.js 3D cutaway canvas rendered (${Math.round(cutawayBox?.width || 0)}x${Math.round(cutawayBox?.height || 0)})`
    );
    const threeAfterCutaway = await page.evaluate(() => typeof window.THREE);
    assert(threeAfterCutaway === 'object', `Three.js lazy-loaded on Cutaway tab (typeof THREE="${threeAfterCutaway}")`);

    const normalEnergy = (await page.locator('#wkpi-energy').textContent()).trim();
    const normalLcoe = (await page.locator('#wkpi-lcoe').textContent()).trim();
    assert(normalEnergy !== '—' && normalLcoe !== '—', `What-If KPIs computed in Normal mode (Energy=${normalEnergy}, LCOE=${normalLcoe})`);

    await page.locator('.scen-btn[data-scenario="drought_30"]').click();
    await page.waitForTimeout(300);
    const droughtEnergy = (await page.locator('#wkpi-energy').textContent()).trim();
    const droughtLcoe = (await page.locator('#wkpi-lcoe').textContent()).trim();
    assert(
      droughtEnergy !== normalEnergy || droughtLcoe !== normalLcoe,
      `Drought -30% updates What-If outputs live (Energy=${droughtEnergy}, LCOE=${droughtLcoe})`
    );

    await page.locator('.scen-btn[data-scenario="wet_25"]').click();
    await page.waitForTimeout(300);
    const wetEnergy = (await page.locator('#wkpi-energy').textContent()).trim();
    assert(wetEnergy !== droughtEnergy, `Wet +25% updates What-If outputs live (Energy=${wetEnergy})`);

    await page.locator('.scen-btn[data-scenario="normal"]').click();
    await page.waitForTimeout(200);
    const lcoeBeforeSlider = (await page.locator('#wkpi-lcoe').textContent()).trim();
    await page.locator('#slider-capex').evaluate((el) => {
      el.value = '4800';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(200);
    const lcoeAfterSlider = (await page.locator('#wkpi-lcoe').textContent()).trim();
    assert(lcoeAfterSlider !== lcoeBeforeSlider, `What-If CAPEX slider updates LCOE live (${lcoeBeforeSlider} -> ${lcoeAfterSlider})`);
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-05-passport-cutaway-whatif.png', { fullPage: false });

    // 6a'. Expanded cutaway dialog: camera presets, shared scenario, engineering callouts
    await page.locator('#btn-expand-cutaway').click();
    await page.waitForFunction(() => document.getElementById('cutaway-modal')?.open === true, { timeout: 5000 });
    await page.waitForSelector('#cutaway-modal-canvas canvas', { timeout: 15000 });
    const theaterBox = await page.locator('#cutaway-modal-canvas canvas').first().boundingBox();
    assert(
      theaterBox && theaterBox.width > 600 && theaterBox.height > 300,
      `Expanded cutaway opens as a modal dialog (${Math.round(theaterBox?.width || 0)}x${Math.round(theaterBox?.height || 0)} canvas)`
    );
    await page.locator('#cutaway-modal [data-cam-preset="turbine"]').click();
    assert(
      (await page.locator('#cutaway-modal [data-cam-preset="turbine"]').getAttribute('aria-pressed')) === 'true',
      'Dialog camera preset "Turbine bay" is pressed'
    );
    await page.locator('.theater-scen-btn[data-theater-scenario="drought_30"]').click();
    await page.waitForTimeout(300);
    const scenSync = await page.evaluate(() => ({
      theater: document.querySelector('.theater-scen-btn.active')?.dataset.theaterScenario,
      passport: document.querySelector('.scen-btn.active')?.dataset.scenario,
      ecoTheater: document.getElementById('cutaway-modal-eco')?.textContent.trim(),
      ecoPassport: document.getElementById('eng-eco-badge')?.textContent.trim(),
    }));
    assert(
      scenSync.theater === 'drought_30' && scenSync.passport === 'drought_30' && scenSync.ecoTheater === scenSync.ecoPassport,
      `Dialog Drought -30% also activates the passport scenario (${scenSync.passport}, eco "${scenSync.ecoTheater}")`
    );
    const theaterMode = await page.evaluate(() => (document.querySelector('#cutaway-modal-canvas canvas') ? 'mounted' : 'none'));
    const pinStart = Date.now();
    await page.waitForFunction(() => document.querySelectorAll('#cutaway-modal-callouts .callout-pin').length >= 3, {
      timeout: 10000,
    });
    const pinStats = await page.evaluate(() => {
      const pins = [...document.querySelectorAll('#cutaway-modal-callouts .callout-pin')];
      return {
        total: pins.length,
        visible: pins.filter((p) => !p.classList.contains('is-hidden')).length,
        values: pins.map((p) => p.querySelector('.callout-val')?.textContent || ''),
      };
    });
    assert(
      pinStats.total >= 3 && pinStats.values.every((v) => /\d/.test(v) || v === '—'),
      `Engineering callout pins placed (${pinStats.total} pins, ${pinStats.visible} in view, ${Date.now() - pinStart} ms, ${theaterMode}: ${pinStats.values.join(' | ')})`
    );
    const readoutRows = await page.locator('#cutaway-modal-readouts dt').count();
    assert(readoutRows === 8, `Dialog readouts list ${readoutRows} engineering values`);
    await checkNoRawTranslationKeys(page, 'Cutaway dialog');
    await page.waitForTimeout(800);
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-05b-cutaway-theater.png', { fullPage: false });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('cutaway-modal')?.open === false, { timeout: 5000 });
    const afterClose = await page.evaluate(() => ({
      focus: document.activeElement?.id || '',
      canvases: document.querySelectorAll('#cutaway-modal-canvas canvas').length,
      passportOpen: !document.getElementById('passport-drawer').classList.contains('hidden'),
    }));
    assert(
      afterClose.focus === 'btn-expand-cutaway' && afterClose.canvases === 0 && afterClose.passportOpen,
      `Escape closes the dialog, frees its canvas, keeps the passport and returns focus to Expand (${JSON.stringify(afterClose)})`
    );
    await page.locator('.scen-btn[data-scenario="normal"]').click();
    await page.waitForTimeout(200);
    assert(
      (await page.locator('.theater-scen-btn[data-theater-scenario="normal"]').getAttribute('aria-pressed')) === 'true',
      'Passport Normal scenario restored and mirrored into the dialog buttons'
    );

    // 6b. Digital Twin tab renders status content
    await page.locator('.passport-tabs .tab-btn[data-tab="twin"]').click();
    await page.waitForFunction(() => (document.getElementById('passport-panel-twin')?.textContent || '').trim().length > 20, {
      timeout: 15000,
    });
    assert(
      (await page.locator('#passport-panel-twin #btn-promote-twin').count()) === 0,
      'Digital Twin tab renders without a duplicate promote button'
    );

    // 6c. Overview: SWOT & Validation accordion
    await page.locator('.passport-tabs .tab-btn[data-tab="core"]').click();
    const accordionCount = await page.locator('#passport-panel-core details.spec-accordion').count();
    assert(accordionCount >= 3, `Overview collapses specs into ${accordionCount} accordions`);
    await page.locator('#passport-swot-details > summary').click();
    await page.waitForTimeout(300);
    const swotText = (await page.locator('#passport-panel-swot').textContent()).trim();
    assert(swotText.length > 20, `SWOT & Validation accordion rendered (${swotText.slice(0, 50)}...)`);

    // 7. Validation view
    await page.locator('.top-nav .nav-btn[data-view="validation"]').click();
    await page.waitForSelector('#view-validation .val-table tbody tr', { timeout: 15000 });
    await page.waitForTimeout(600);
    assert(await isHidden(page, '#view-atlas'), 'Validation view shows no Atlas chrome');
    const valSvgCount = await page.locator('#view-validation svg.val-scatter-svg').count();
    const valRowCount = await page.locator('#view-validation tbody tr').count();
    const statCards = await page.locator('#view-validation .val-plot-card .val-stats').count();
    assert(valSvgCount === 3 && statCards === 3, `Validation: 3 scatter cards with merged MAE/Bias/MAPE/R² headers`);
    assert(valRowCount >= 10, `Validation lists ${valRowCount} plant rows`);
    const tableTop = (await page.locator('#view-validation .val-table').boundingBox())?.y ?? 9999;
    assert(tableTop < 900, `Residuals table starts above the fold (y=${Math.round(tableTop)})`);
    const valText = await page.locator('#view-validation').textContent();
    assert(!/-9999|sentinel/i.test(valText), 'No raw -9999 sentinel jargon in the Validation view');
    await checkNoRawTranslationKeys(page, 'Validation EN');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-06-validation-lab.png', { fullPage: false });

    await page.locator('#view-validation tbody tr').first().click();
    await page.waitForFunction(
      () =>
        !document.getElementById('view-atlas').classList.contains('hidden') &&
        !document.getElementById('passport-drawer').classList.contains('hidden') &&
        (document.getElementById('passport-badge')?.className || '').includes('existing'),
      { timeout: 15000 }
    );
    const plantTitle = (await page.locator('#passport-title').textContent()).trim();
    assert(plantTitle.length > 0, `Validation row opens the plant on the Atlas ("${plantTitle}")`);

    // 8. Twins view
    await page.locator('.top-nav .nav-btn[data-view="twins"]').click();
    await page.waitForSelector('#view-twins .twin-table, #view-twins .twin-feedback', { timeout: 20000 });
    await page.waitForTimeout(500);
    const twinsText = await page.locator('#view-twins').textContent();
    assert(!/Mosquitto|Telegraf/.test(twinsText), 'Twins view has no infrastructure stack prose');
    assert((await page.locator('#view-twins a', { hasText: 'Open in Grafana' }).count()) === 0, 'No duplicate global Grafana primary button');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-07-twins.png', { fullPage: false });
    const viewOnAtlas = page.locator('#view-twins .twin-view-atlas');
    if ((await viewOnAtlas.count()) > 0) {
      const names = await page.locator('#view-twins .twin-row-name').allTextContents();
      assert(names.every((n) => !/max_sustainable_energy:|org\.openegiz/.test(n)), `Twin titles are human-readable (${names[0]})`);
      await viewOnAtlas.first().click();
      await page.waitForFunction(
        () =>
          !document.getElementById('view-atlas').classList.contains('hidden') &&
          !document.getElementById('passport-drawer').classList.contains('hidden'),
        { timeout: 15000 }
      );
      assert(true, 'Twins "View on Atlas" returns to the Atlas with the passport open');
    } else {
      console.log('  skip Twins "View on Atlas" (no active twins in this stack)');
      await page.locator('.top-nav .nav-btn[data-view="atlas"]').click();
    }

    // Reset to a calm Kazakhstan overview before the KZ screenshot
    await page.locator('#btn-close-passport').click();
    if (!(await isHidden(page, '#cad-plane'))) await page.locator('#btn-close-cad').click();
    await page.locator('#btn-cam-kz').click();
    await page.waitForTimeout(1200);

    // 9. Trilingual switching: ҚАЗ -> РУ -> EN -> ҚАЗ (zero raw keys + header height)
    await page.locator('.lang-btn[data-lang="kz"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'kk', { timeout: 5000 });
    await page.waitForTimeout(500);
    const kzNavVal = (await page.locator('.nav-btn[data-view="validation"]').textContent()).trim();
    const kzFilters = (await page.locator('#btn-filters').textContent()).trim();
    assert(
      /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzNavVal) && /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzFilters),
      `KZ language switch translated UI chrome ("${kzNavVal}", "${kzFilters}")`
    );
    const kzHeaderBox = await page.locator('.top-bar').boundingBox();
    assert(kzHeaderBox && kzHeaderBox.height <= 49, `Single-row header in ҚАЗ (${Math.round(kzHeaderBox?.height || 0)} px)`);
    await checkNoRawTranslationKeys(page, 'Atlas KZ');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-08-atlas-kz.png', { fullPage: false });

    await page.locator('.lang-btn[data-lang="ru"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'ru', { timeout: 5000 });
    await page.waitForTimeout(500);
    const ruNavTwins = (await page.locator('.nav-btn[data-view="twins"]').textContent()).trim();
    const ruFilters = (await page.locator('#btn-filters').textContent()).trim();
    assert(
      ruNavTwins === 'Двойники' && ruFilters.includes('Фильтры'),
      `RU language switch translated UI chrome ("${ruNavTwins}", "${ruFilters}")`
    );
    await checkNoRawTranslationKeys(page, 'Atlas RU');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-08b-atlas-ru.png', { fullPage: false });

    await page.locator('.lang-btn[data-lang="en"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'en', { timeout: 5000 });
    await page.waitForTimeout(300);
    const enNavVal = (await page.locator('.nav-btn[data-view="validation"]').textContent()).trim();
    assert(enNavVal.includes('Validation'), `EN language switch verified ("${enNavVal}")`);
    await checkNoRawTranslationKeys(page, 'Atlas EN restored');

    await page.locator('.lang-btn[data-lang="kz"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'kk', { timeout: 5000 });
    await page.waitForTimeout(300);
    await checkNoRawTranslationKeys(page, 'Atlas KZ round-trip');
    await context.close();

    // 10. 1024x768 narrow viewport (fresh browser: SwiftShader WebGL is not reliably
    //     reusable after the long 1440 session with MapLibre + Three.js contexts)
    await browser.close();
    browser = await launchChromium(WEBGL_ARGS);
    const narrowCtx = await browser.newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
    const narrow = await openPortal(narrowCtx, pageErrors, consoleErrors);
    await narrow.waitForSelector('#tour-coachmark:not(.hidden)', { timeout: 10000 });
    const narrowCard = await narrow.locator('#tour-coachmark').boundingBox();
    assert(
      narrowCard &&
        narrowCard.x >= 0 &&
        narrowCard.y >= 0 &&
        narrowCard.x + narrowCard.width <= 1024 &&
        narrowCard.y + narrowCard.height <= 768,
      `1024x768: spotlight tour coachmark fits cleanly within viewport (card=${Math.round(narrowCard?.x || 0)},${Math.round(narrowCard?.y || 0)} ${Math.round(narrowCard?.width || 0)}x${Math.round(narrowCard?.height || 0)})`
    );
    for (const lang of ['kz', 'ru', 'en']) {
      await narrow.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await narrow.waitForTimeout(200);
      const hBox = await narrow.locator('.top-bar').boundingBox();
      assert(hBox && hBox.height <= 49, `1024x768: header height <= 49 px in ${lang.toUpperCase()} (${Math.round(hBox?.height || 0)} px)`);
    }
    await narrow.locator('#tour-btn-skip').click();
    await narrow.waitForFunction(() => document.getElementById('tour-coachmark')?.classList.contains('hidden'), { timeout: 5000 });
    const narrowAtlasPct = await unobstructedMapPct(narrow);
    assert(narrowAtlasPct >= 75, `Unobstructed map on default Atlas at 1024x768: ${narrowAtlasPct}%`);
    await saveScreenshot(narrow, SCREENSHOT_DIR, 'hydro-09-atlas-narrow-1024.png', { fullPage: false });
    await narrow.locator('#btn-filters').click();
    await narrow.evaluate(async () => {
      const resp = await fetch('/api/sites?limit=1');
      const data = await resp.json();
      await window.HydroPortal.selectSite(data.sites[0].site_id);
    });
    await narrow.waitForTimeout(2000);
    assert(await isHidden(narrow, '#filter-sheet'), '1024x768: filter sheet collapses when the passport opens');
    const narrowPassportPct = await unobstructedMapPct(narrow);
    assert(narrowPassportPct >= 55, `Unobstructed map with passport open at 1024x768: ${narrowPassportPct}% (>= 55%)`);
    await saveScreenshot(narrow, SCREENSHOT_DIR, 'hydro-10-passport-narrow-1024.png', { fullPage: false });
    await narrowCtx.close();

    // 11. Mobile phone layouts (390x844 iPhone + 360x800 Android, touch enabled)
    const assertNoHorizontalOverflow = async (p, label) => {
      const m = await p.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      }));
      assert(
        m.scrollW <= m.innerW,
        `${label}: zero horizontal overflow (scrollWidth=${m.scrollW} <= innerWidth=${m.innerW})`
      );
    };

    const assertInViewport = async (p, selector, vw, vh, label) => {
      const box = await p.locator(selector).boundingBox();
      assert(
        box && box.width > 10 && box.height > 10 && box.x >= -1 && box.y >= -1 && box.x + box.width <= vw + 1 && box.y + box.height <= vh + 1,
        `${label}: fits inside ${vw}x${vh} (${box ? `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}` : 'null'})`
      );
      return box;
    };

    const assertNoHudOverlap = async (p, label) => {
      const overlaps = await p.evaluate(() => {
        const sels = ['.map-toolbar', '.camera-cluster', '.summary-pill', '#btn-layers', '#map-telemetry'];
        const boxes = [];
        for (const s of sels) {
          const el = document.querySelector(s);
          if (!el || el.classList.contains('hidden')) continue;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') continue;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          boxes.push({ s, r });
        }
        const hits = [];
        for (let i = 0; i < boxes.length; i += 1) {
          for (let j = i + 1; j < boxes.length; j += 1) {
            const a = boxes[i].r;
            const b = boxes[j].r;
            const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ox > 1 && oy > 1) hits.push(`${boxes[i].s} x ${boxes[j].s} (${Math.round(ox)}x${Math.round(oy)}px)`);
          }
        }
        return hits;
      });
      assert(overlaps.length === 0, `${label}: zero floating HUD overlap${overlaps.length ? ` (${overlaps.join(', ')})` : ''}`);
    };

    // 11a. iPhone 390x844 full mobile flow
    const iphoneCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const iphone = await openPortal(iphoneCtx, pageErrors, consoleErrors);

    // Spotlight tour coachmark fits cleanly on 390x844
    await iphone.waitForSelector('#tour-coachmark:not(.hidden)', { timeout: 10000 });
    await iphone.waitForTimeout(250);
    await assertInViewport(iphone, '#tour-coachmark', 390, 844, '390x844 tour step 1 coachmark');
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-00-tour-390.png', { fullPage: false });
    await iphone.locator('#tour-btn-next').click();
    await iphone.waitForFunction(() => document.getElementById('tour-step-badge')?.textContent?.trim() === '2 / 7', { timeout: 5000 });
    await iphone.waitForTimeout(250);
    await assertInViewport(iphone, '#tour-coachmark', 390, 844, '390x844 tour step 2 coachmark');
    await iphone.locator('#tour-btn-skip').click();
    await iphone.waitForFunction(() => document.getElementById('tour-coachmark')?.classList.contains('hidden'), { timeout: 5000 });

    // Default Atlas on 390x844: >= 70% map, zero HUD overlap, zero overflow in KZ/RU/EN
    for (const lang of ['kz', 'ru', 'en']) {
      await iphone.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await iphone.waitForTimeout(200);
      await assertNoHorizontalOverflow(iphone, `390x844 Atlas ${lang.toUpperCase()}`);
      await assertNoHudOverlap(iphone, `390x844 Atlas ${lang.toUpperCase()}`);
      await checkNoRawTranslationKeys(iphone, `390x844 Atlas ${lang.toUpperCase()}`);
    }
    const mobileAtlasPct = await unobstructedMapPct(iphone);
    assert(mobileAtlasPct >= 70, `390x844 default Atlas unobstructed map: ${mobileAtlasPct}% (>= 70%)`);
    const coordsHidden = await isHidden(iphone, '#map-coords-readout');
    assert(coordsHidden, '390x844: cursor-only coordinate hover readout hidden on mobile');
    const selectFontPx = await iphone.locator('#filter-profile').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    assert(selectFontPx >= 16, `390x844: profile <select> font-size ${selectFontPx}px (>= 16px, no iOS auto-zoom)`);
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-01-atlas-390.png', { fullPage: false });

    // Filter bottom sheet: funnel + export links + 16px inputs
    await iphone.locator('#btn-filters').click();
    await iphone.waitForSelector('#filter-sheet:not(.hidden)', { timeout: 5000 });
    await assertInViewport(iphone, '#filter-sheet', 390, 844, '390x844 Filter bottom sheet');
    const mobileFunnel = (await iphone.locator('#filter-funnel-summary').textContent()).trim();
    assert(/\d/.test(mobileFunnel), `390x844 Filter sheet funnel populated ("${mobileFunnel}")`);
    assert(
      (await iphone.locator('#btn-export-csv').isVisible()) && (await iphone.locator('#btn-export-geojson').isVisible()),
      '390x844 Filter sheet CSV & GeoJSON export buttons visible'
    );
    const inputFontPx = await iphone.locator('#filter-min-power').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    assert(inputFontPx >= 16, `390x844: filter <input> font-size ${inputFontPx}px (>= 16px, no iOS auto-zoom)`);
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-02-filters-390.png', { fullPage: false });

    // Top Rivers / Top Sites bottom sheet (mutual exclusion closes Filter sheet)
    await iphone.locator('#btn-close-filters').click();
    await iphone.locator('#btn-rivers').click();
    await iphone.waitForSelector('#rivers-popover:not(.hidden)', { timeout: 5000 });
    assert(await isHidden(iphone, '#filter-sheet'), '390x844: Filter sheet closed when Top Rivers opens');
    await assertInViewport(iphone, '#rivers-popover', 390, 844, '390x844 Top Rivers/Sites bottom sheet');
    await iphone.locator('#tab-popover-sites').click();
    await iphone.waitForSelector('#top-sites-list .top-site-item', { timeout: 10000 });
    await iphone.waitForTimeout(220);
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-03-top-sites-390.png', { fullPage: false });

    // Layers bottom sheet (mutual exclusion closes Top Rivers; includes camera/basemap + HV grid + ООПТ toggles)
    await iphone.locator('#btn-close-rivers').click();
    await iphone.locator('#btn-layers').click();
    await iphone.waitForSelector('#layers-popover:not(.hidden)', { timeout: 5000 });
    assert(await isHidden(iphone, '#rivers-popover'), '390x844: Top Rivers closed when Layers opens');
    await assertInViewport(iphone, '#layers-popover', 390, 844, '390x844 Layers bottom sheet');
    assert(
      (await iphone.locator('#layers-popover [data-mobile-cam-mode="2d"]').isVisible()) &&
        (await iphone.locator('#layers-popover [data-mobile-basemap="satellite"]').isVisible()) &&
        (await iphone.locator('#layers-popover [data-mobile-cam-preset="btn-cam-tianshan"]').isVisible()),
      '390x844 Layers sheet exposes 2D/3D, Basemap, and Region quick-jump controls'
    );
    await iphone.waitForTimeout(180);
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-04a-layers-top-390.png', { fullPage: false });
    await iphone.locator('#layers-popover [data-mobile-basemap="topo"]').click();
    await iphone.waitForSelector('html[data-basemap="topo"]', { state: 'attached', timeout: 5000 });
    await iphone.locator('#layers-popover [data-mobile-basemap="relief"]').click();
    await iphone.waitForSelector('html[data-basemap="relief"]', { state: 'attached', timeout: 5000 });
    await iphone.locator('#toggle-ctx-hv-lines').check();
    await iphone.locator('#toggle-ctx-protected').check();
    assert(
      (await iphone.locator('#toggle-ctx-hv-lines').isChecked()) && (await iphone.locator('#toggle-ctx-protected').isChecked()),
      '390x844 Layers sheet toggles HV Grid and OSM Protected Areas (ООПТ)'
    );
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-04-layers-390.png', { fullPage: false });
    await iphone.locator('#toggle-ctx-hv-lines').uncheck();
    await iphone.locator('#toggle-ctx-protected').uncheck();
    await iphone.locator('#btn-close-layers').click();

    // Site Passport bottom sheet: Overview (Siting Context + Open in OSM), 3D Cutaway & What-If, Digital Twin
    await iphone.locator('#btn-rivers').click();
    await iphone.waitForSelector('#top-sites-list .top-site-item', { timeout: 10000 });
    await iphone.locator('#top-sites-list .top-site-item').first().click();
    await iphone.waitForSelector('#passport-drawer:not(.hidden)', { timeout: 15000 });
    await iphone.waitForTimeout(500);
    assert(await isHidden(iphone, '#rivers-popover'), '390x844: Top Sites closes when Site Passport opens');
    await assertInViewport(iphone, '#passport-drawer', 390, 844, '390x844 Site Passport bottom sheet');
    await assertNoHorizontalOverflow(iphone, '390x844 Site Passport Overview');
    const mobileOsmHref = await iphone.locator('#passport-osm-link').getAttribute('href');
    assert(
      Boolean(mobileOsmHref && mobileOsmHref.startsWith('https://www.openstreetmap.org/')),
      `390x844 Site Passport includes Open in OSM link (${mobileOsmHref})`
    );
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-05-passport-overview-390.png', { fullPage: false });

    // 3D Cutaway & What-If tab on 390x844
    await iphone.locator('.passport-tabs .tab-btn[data-tab="cutaway"]').click();
    await iphone.waitForSelector('#eng-cutaway-viewport canvas', { timeout: 15000 });
    await iphone.waitForSelector('#eng-hydrograph-host svg', { timeout: 10000 });
    await iphone.waitForSelector('#eng-hq-host svg', { timeout: 10000 });
    await iphone.waitForTimeout(700);
    const mobileCutawayBox = await iphone.locator('#eng-cutaway-viewport canvas').first().boundingBox();
    assert(
      mobileCutawayBox && mobileCutawayBox.width > 200 && mobileCutawayBox.width <= 390 && mobileCutawayBox.height > 150,
      `390x844 3D cutaway canvas fits width (${Math.round(mobileCutawayBox?.width || 0)}x${Math.round(mobileCutawayBox?.height || 0)})`
    );
    const mobileEnergyNormal = (await iphone.locator('#wkpi-energy').textContent()).trim();
    await iphone.locator('.scen-btn[data-scenario="drought_30"]').click();
    await iphone.waitForTimeout(250);
    const mobileEnergyDrought = (await iphone.locator('#wkpi-energy').textContent()).trim();
    assert(
      mobileEnergyDrought !== mobileEnergyNormal,
      `390x844 What-If Drought -30% updates live (${mobileEnergyNormal} -> ${mobileEnergyDrought})`
    );
    await assertNoHorizontalOverflow(iphone, '390x844 Site Passport 3D & What-If');
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-06-passport-3d-whatif-390.png', { fullPage: false });

    // Digital Twin tab on 390x844
    await iphone.locator('.passport-tabs .tab-btn[data-tab="twin"]').click();
    await iphone.waitForFunction(() => (document.getElementById('passport-panel-twin')?.textContent || '').trim().length > 20, {
      timeout: 15000,
    });
    await assertNoHorizontalOverflow(iphone, '390x844 Site Passport Digital Twin');
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-06b-passport-twin-390.png', { fullPage: false });

    // CAD River Profile bottom sheet (mutually exclusive with Site Passport on mobile)
    await iphone.locator('#btn-passport-backbone').click();
    await iphone.waitForSelector('#cad-plane:not(.hidden)', { timeout: 15000 });
    await iphone.waitForSelector('#cad-svg .cad-step-hit', { timeout: 15000 });
    await iphone.waitForTimeout(400);
    assert(await isHidden(iphone, '#passport-drawer'), '390x844: Site Passport closes when CAD River Profile opens');
    await assertInViewport(iphone, '#cad-plane', 390, 844, '390x844 CAD River Profile bottom sheet');
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-07-cad-profile-390.png', { fullPage: false });
    await iphone.locator('#btn-close-cad').click();
    assert(await isHidden(iphone, '#cad-plane'), '390x844: CAD River Profile closes cleanly');

    // Validation Lab & Twins views on 390x844 (zero horizontal page overflow across KZ/RU/EN)
    await iphone.locator('.top-nav .nav-btn[data-view="validation"]').click();
    await iphone.waitForSelector('#view-validation .val-table tbody tr', { timeout: 15000 });
    await iphone.waitForTimeout(400);
    for (const lang of ['kz', 'ru', 'en']) {
      await iphone.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await iphone.waitForTimeout(250);
      await assertNoHorizontalOverflow(iphone, `390x844 Validation ${lang.toUpperCase()}`);
    }
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-08-validation-390.png', { fullPage: false });

    await iphone.locator('.top-nav .nav-btn[data-view="twins"]').click();
    await iphone.waitForSelector('#view-twins .twin-table, #view-twins .twin-feedback', { timeout: 20000 });
    await iphone.waitForTimeout(400);
    for (const lang of ['kz', 'ru', 'en']) {
      await iphone.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await iphone.waitForTimeout(250);
      await assertNoHorizontalOverflow(iphone, `390x844 Twins ${lang.toUpperCase()}`);
    }
    await saveScreenshot(iphone, MOBILE_SCREENSHOT_DIR, 'mobile-09-twins-390.png', { fullPage: false });
    await iphoneCtx.close();

    // 11b. Android 360x800 narrow phone check (KZ, RU, EN across Atlas, Validation, Twins + Tour)
    const androidCtx = await browser.newContext({
      viewport: { width: 360, height: 800 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const android = await openPortal(androidCtx, pageErrors, consoleErrors);
    await android.waitForSelector('#tour-coachmark:not(.hidden)', { timeout: 10000 });
    await android.waitForTimeout(250);
    await assertInViewport(android, '#tour-coachmark', 360, 800, '360x800 tour step 1 coachmark');
    await saveScreenshot(android, MOBILE_SCREENSHOT_DIR, 'mobile-10a-tour-360.png', { fullPage: false });
    await android.locator('#tour-btn-skip').click();
    await android.waitForFunction(() => document.getElementById('tour-coachmark')?.classList.contains('hidden'), { timeout: 5000 });

    for (const lang of ['kz', 'ru', 'en']) {
      await android.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await android.waitForTimeout(200);
      await assertNoHorizontalOverflow(android, `360x800 Atlas ${lang.toUpperCase()}`);
      await assertNoHudOverlap(android, `360x800 Atlas ${lang.toUpperCase()}`);
      const headerFits = await android.evaluate(() => {
        const vw = window.innerWidth;
        const els = document.querySelectorAll('.top-bar .brand-mark, .top-bar .nav-btn, .top-bar .guide-btn, .top-bar .lang-btn');
        return [...els].every((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.left >= -1 && r.right <= vw + 1;
        });
      });
      assert(headerFits, `360x800: all header controls fit within 360px in ${lang.toUpperCase()}`);
    }
    await saveScreenshot(android, MOBILE_SCREENSHOT_DIR, 'mobile-10b-atlas-360.png', { fullPage: false });

    await android.locator('.top-nav .nav-btn[data-view="validation"]').click();
    await android.waitForSelector('#view-validation .val-table tbody tr', { timeout: 15000 });
    await assertNoHorizontalOverflow(android, '360x800 Validation');
    await saveScreenshot(android, MOBILE_SCREENSHOT_DIR, 'mobile-11-validation-360.png', { fullPage: false });
    await android.locator('.top-nav .nav-btn[data-view="twins"]').click();
    await android.waitForSelector('#view-twins .twin-table, #view-twins .twin-feedback', { timeout: 20000 });
    await assertNoHorizontalOverflow(android, '360x800 Twins');
    await saveScreenshot(android, MOBILE_SCREENSHOT_DIR, 'mobile-12-twins-360.png', { fullPage: false });
    await androidCtx.close();

    // Zero uncaught console or page errors
    assert(pageErrors.length === 0, `Zero uncaught page errors${pageErrors.length ? `: ${pageErrors.join(' | ')}` : ''}`);
    assert(consoleErrors.length === 0, `Zero console errors${consoleErrors.length ? `: ${consoleErrors.join(' | ')}` : ''}`);

    console.log('\nHydro Portal Playwright E2E passed.');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(`\nHydro Portal Playwright E2E FAILED:\n${err.stack || err}`);
  process.exit(1);
});
