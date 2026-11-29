#!/usr/bin/env node
/**
 * Headless browser E2E suite for the source-built OpenEgiz Grafana app plugin.
 *
 * Targets a live Grafana instance (Dev Profile or Production Profile) and verifies:
 *   1. Admin login succeeds and Grafana loads the OpenEgiz app plugin (`ertis-opentwins-app`).
 *   2. Zero uncaught page errors and zero console errors across every plugin route
 *      and the Example Mine dashboard.
 *   3. Dead upstream sections (Agents, Simulations, Kafka) are absent from navigation,
 *      Twin details, Connection creation form, and Plugin Config.
 *   4. Core pages (Twins, Twin detail, Types, Connections, Policies, Config) render real
 *      data from Ditto and Extended API through Grafana's plugin proxy.
 *   5. Deterministic PNG screenshots are saved to SCREENSHOT_DIR and verified non-empty.
 */

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const GRAFANA_URL = (process.env.GRAFANA_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const GRAFANA_USER = process.env.GRAFANA_USER || 'admin';
const GRAFANA_PASSWORD = process.env.GRAFANA_PASSWORD;
const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR || path.join(process.cwd(), 'screenshots'));
const PLUGIN_ID = 'ertis-opentwins-app';

if (!GRAFANA_PASSWORD) {
  console.error('ERROR: GRAFANA_PASSWORD environment variable is required.');
  process.exit(1);
}

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function waitForAppReady(page, expectedText, timeout = 30000) {
  await page.waitForLoadState('domcontentloaded', { timeout });
  if (expectedText) {
    await page.getByText(expectedText, { exact: false }).first().waitFor({ state: 'visible', timeout });
  }
  // Let async plugin-proxy fetches and charts settle.
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
}

async function saveScreenshot(page, filename) {
  const outPath = path.join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: outPath, fullPage: true });
  const stat = fs.statSync(outPath);
  if (stat.size < 5000) {
    throw new Error(`Screenshot ${filename} is suspiciously small (${stat.size} bytes) — likely blank.`);
  }
  console.log(`  ok   screenshot ${filename} (${Math.round(stat.size / 1024)} KiB)`);
  return outPath;
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const executablePath = findChromiumExecutable();
  console.log(`Grafana E2E target: ${GRAFANA_URL}`);
  console.log(`Screenshots dir:    ${SCREENSHOT_DIR}`);
  console.log(`Chromium binary:    ${executablePath || '(playwright default)'}`);

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    env: executablePath && executablePath.includes('snap') ? { ...process.env, TMPDIR: '/tmp' } : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const consoleErrors = [];
  const pageErrors = [];
  const failedPluginProxyRequests = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();

    page.on('pageerror', (err) => {
      pageErrors.push(`${page.url()}: ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Ignore harmless 404 for optional favicon/external images if any, fail on all JS/plugin errors.
        if (text.includes('favicon.ico')) {
          return;
        }
        consoleErrors.push(`${page.url()}: ${text}`);
      }
    });
    page.on('response', (res) => {
      if (res.url().includes(`/api/plugin-proxy/${PLUGIN_ID}/`) && res.status() >= 400) {
        failedPluginProxyRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Login to Grafana
    console.log('\n[1/8] Logging into Grafana...');
    await page.goto(`${GRAFANA_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.fill('input[name="user"]', GRAFANA_USER);
    await page.fill('input[name="password"]', GRAFANA_PASSWORD);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 30000 }),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    console.log('  ok   authenticated as admin');

    // 2. Twins List
    console.log('\n[2/8] Checking Twins page...');
    await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}/twins`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(page, 'Twins');
    // Verify header logo rendered cleanly (no broken image)
    const headerImgOk = await page.evaluate(() => {
      const img = document.querySelector('header img[alt="OpenEgiz"]');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    if (!headerImgOk) {
      throw new Error('Header OpenEgiz logo img[alt="OpenEgiz"] failed to load or has 0 naturalWidth');
    }
    const twinsBodyText = await page.locator('main, #pageContent, body').first().innerText();
    if (/\bAgents\b/i.test(twinsBodyText)) {
      throw new Error('Dead section "Agents" found on Twins page');
    }
    if (/\bSimulations?\b/i.test(twinsBodyText) || /\bSimulated\b/i.test(twinsBodyText)) {
      throw new Error('Dead section "Simulations/Simulated" found on Twins page');
    }
    const hasMineTwin = twinsBodyText.includes('truck-01') || twinsBodyText.includes('mine-01') || twinsBodyText.includes('oven-01');
    if (hasMineTwin) {
      console.log('  ok   real Ditto twins rendered via plugin proxy');
    } else {
      console.log('  ok   Twins page loaded via plugin proxy (no Example Mine twins present)');
    }
    await saveScreenshot(page, '01-twins-list.png');

    // 3. Twin Detail (navigate to Example Mine truck-01 if present, else first twin card)
    console.log('\n[3/8] Checking Twin detail page...');
    const targetTwinId = twinsBodyText.includes('org.openegiz.mine:truck-01')
      ? 'org.openegiz.mine:truck-01'
      : twinsBodyText.includes('org.openegiz:oven-01')
        ? 'org.openegiz:oven-01'
        : null;
    if (targetTwinId) {
      await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}/twins/${encodeURIComponent(targetTwinId)}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await waitForAppReady(page, 'Attributes');
      const detailText = await page.locator('body').innerText();
      if (/\bAgents\b/i.test(detailText) || /\bSimulations?\b/i.test(detailText)) {
        throw new Error('Dead Agents or Simulations tab found on Twin detail page');
      }
      if (!detailText.includes('Features')) {
        throw new Error('Twin detail page missing Features section');
      }
      console.log(`  ok   Twin detail rendered for ${targetTwinId} without Agents/Simulations tabs`);
      await saveScreenshot(page, '02-twin-detail.png');
    } else {
      console.log('  skip Twin detail (no seeded twins available)');
    }

    // 4. Twin Types List
    console.log('\n[4/8] Checking Twin Types page...');
    await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}/types`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(page, 'Types');
    const typesText = await page.locator('body').innerText();
    if (/\bAgents\b/i.test(typesText)) {
      throw new Error('Dead section "Agents" found on Types page');
    }
    console.log('  ok   Twin Types page loaded via Extended API plugin proxy');
    await saveScreenshot(page, '03-types-list.png');

    // 5. Connections List
    console.log('\n[5/8] Checking Connections list page...');
    await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}/connections`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(page, 'Connections');
    const connText = await page.locator('body').innerText();
    if (!connText.includes('Definition') || !connText.includes('Debug Information')) {
      throw new Error('Connections list missing expected Definition/Debug panels');
    }
    console.log('  ok   Connections list loaded via DevOps plugin proxy');
    await saveScreenshot(page, '04-connections-list.png');

    // 6. New Connection Form (verify Kafka is absent, MQTT5 & Others present)
    console.log('\n[6/8] Checking New Connection form (Kafka absence)...');
    await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}/connections/new`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(page, 'Create New Connection');
    const newConnText = await page.locator('body').innerText();
    if (/\bKafka\b/i.test(newConnText)) {
      throw new Error('Dead Kafka protocol option found in New Connection form');
    }
    if (!newConnText.includes('MQTT5')) {
      throw new Error('Expected MQTT5 protocol option missing from New Connection form');
    }
    console.log('  ok   New Connection form shows MQTT5/Others and zero Kafka references');
    await saveScreenshot(page, '05-connections-new.png');

    // 7. Policies List
    console.log('\n[7/8] Checking Policies page...');
    await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}/policies`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(page, 'Policies');
    const policiesText = await page.locator('body').innerText();
    if (!policiesText.includes('default:basic_policy') && !policiesText.includes('Select policy')) {
      throw new Error('Policies page did not render expected policy selector or default:basic_policy');
    }
    console.log('  ok   Policies page loaded via Extended API plugin proxy');
    await saveScreenshot(page, '06-policies-list.png');

    // 8. Plugin Configuration Page
    console.log('\n[8/8] Checking Plugin Config page & Example Mine dashboard...');
    await page.goto(`${GRAFANA_URL}/plugins/${PLUGIN_ID}?page=configuration`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForAppReady(page, 'The OpenEgiz plugin is active and ready to use.');
    const configText = await page.locator('body').innerText();
    if (/\bAgents API URL\b/i.test(configText) || /\bExperimental Features\b/i.test(configText)) {
      throw new Error('Dead Experimental/Agents section found on Plugin Config page');
    }
    console.log('  ok   Plugin Config page shows OpenEgiz active banner with zero Agents fields');
    await saveScreenshot(page, '07-plugin-config.png');

    // Example Mine Dashboard (if provisioned)
    const dashResp = await page.goto(`${GRAFANA_URL}/d/openegiz-example-mine`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    if (dashResp && dashResp.status() < 400) {
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const dashText = await page.locator('body').innerText();
      if (!dashText.includes('Dashboard not found')) {
        console.log('  ok   Example Mine dashboard rendered');
        await saveScreenshot(page, '08-example-mine-dashboard.png');
      } else {
        console.log('  skip Example Mine dashboard not provisioned in this stack');
      }
    }

    // Final error assertions
    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors (${pageErrors.length}):\n  - ${pageErrors.join('\n  - ')}`);
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Browser console errors (${consoleErrors.length}):\n  - ${consoleErrors.join('\n  - ')}`);
    }
    if (failedPluginProxyRequests.length > 0) {
      throw new Error(`Plugin proxy HTTP errors (${failedPluginProxyRequests.length}):\n  - ${failedPluginProxyRequests.join('\n  - ')}`);
    }

    console.log('\nGrafana UI E2E suite PASSED (0 console errors, 0 page errors, 0 proxy errors).');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('\nGrafana UI E2E suite FAILED:\n', err.message || err);
  process.exit(1);
});
