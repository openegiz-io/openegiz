// Verify the portable file in an offline browser, including the handoff to Process Mining.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../../tests/e2e/browser.mjs';

const browser = await launchChromium();
const url = pathToFileURL('dist/OpenEgiz-Physics.html').href;
try {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1536, height: 972 },
    offline: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const issues = [];
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) issues.push(m.text());
  });
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) issues.push(r.url());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const fill = async (name, v) => {
    await field(name).fill(String(v));
    await field(name).press('Tab');
  };
  const block = (id) => page.locator('[data-block="' + id + '"]');
  const plot = page.locator('.phys-scope svg');
  const persisted = () => page.locator('.tb-info').getByText('Local draft').waitFor();
  async function download(locator) {
    const [file] = await Promise.all([page.waitForEvent('download'), locator.click()]);
    return (await fs.readFile(await file.path(), 'utf8')).replace(/^\uFEFF/, '');
  }
  const drawing = async () => JSON.parse(await download(button('Download drawing')));
  const project = async () => {
    await click('Export');
    return JSON.parse(await download(page.getByRole('button', { name: /Project · JSON/ })));
  };
  const importJson = async (obj, name) => {
    await click('Import');
    await field('Choose file').setInputFiles({
      name,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(obj)),
    });
    await click('Open project');
    await page.locator('dialog').waitFor({ state: 'detached' });
  };
  async function fits() {
    const overflow = await page.evaluate(() => {
      const targets = [
        '.studio',
        '.tb',
        '.phys-results',
        '.phys-actions',
        '.phys-signals',
        '.phys-results > footer',
        'dialog[open]',
        '.dialog-content',
      ];
      return targets.flatMap((sel) =>
        Array.from(document.querySelectorAll(sel))
          .filter((el) => el.scrollWidth > el.clientWidth + 2)
          .map((el) => [sel, el.clientWidth, el.scrollWidth]),
      );
    });
    assert.deepEqual(overflow, []);
  }
  async function example(name) {
    await click('Projects');
    await page.locator('.phys-examples').getByRole('button', { name }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await click('Run');
    await plot.waitFor();
  }
  await page.goto(url + '?lang=en');
  await plot.waitFor();
  await fits();
  const oven = await drawing();
  assert.equal(oven.format, 'openegiz.twin/2');
  assert.equal(oven.clock.method, 'adaptive');
  assert.equal(await field('Derivative · dT/dt').inputValue(), '60 * (power - loss * (T - room)) / C');
  assert.equal(await field('Signal').inputValue(), 'n1');
  assert.equal(await field('Second signal').inputValue(), 'n3');
  assert.match(await block('n1').innerText(), /41.2789/);
  const csv = await download(button('Download signal CSV'));
  const lines = csv.split(/\r?\n/);
  assert.equal(lines.length, 242);
  assert.match(lines[0], /^time_utc,t_min,T \[°C\],power \[kW\],E \[kWh\]/);
  assert.equal(lines[91].split(',')[3], '0');
  assert.ok(Math.abs(+lines.at(-1).split(',')[4] - 13.5) < 1e-8);
  await click('Back to start');
  assert.equal(await field('Model time').inputValue(), '0');
  await field('Model time').press('ArrowRight');
  assert.equal(await field('Model time').inputValue(), '0.5');
  await click('Play signals');
  await page.waitForFunction(
    () => Number(document.querySelector('.phys-results input[type=range]').value) > 1,
  );
  await click('Pause');
  await click('Expand plot');
  await click('Zoom in on time');
  await click('Zoom out in time');
  await plot.click();
  assert.ok(Math.abs(+(await field('Model time').inputValue()) - 60) < 1);
  await click('Restore plot');
  await click('Run details');
  await page.getByText('Accepted steps').waitFor();
  await click('Close');
  console.log('ok  offline oven, two traces, exact elapsed CSV, zoom, scrubbing, playback and diagnostics');

  await click('Pin baseline');
  await button('Unpin baseline').waitFor();
  await block('n2').click();
  await fill('Initial value', 15);
  await persisted();
  await click('Run');
  await page.locator('.phys-pinned').filter({ hasText: /Δ -/ }).waitFor();
  await click('Compare measurements');
  const observations = [0, 15, 23, 30, 37, 45, 90, 120].map((time) => {
    const loss = time <= 45 ? 0.1 : 0.08;
    const value =
      20 +
      (15 / loss) *
        (1 - Math.exp((-loss * Math.min(time, 45)) / 3)) *
        Math.exp((-loss * Math.max(0, time - 45)) / 3);
    return time + ',' + value;
  });
  await field('Time series file').setInputFiles({
    name: 'trace.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('time,value\n' + observations.join('\n')),
  });
  await click('Apply');
  const metric = page.locator('.phys-legend button').filter({ hasText: /RMSE/ });
  await metric.waitFor();
  const errorRows = (await download(metric)).split(/\r?\n/);
  assert.equal(errorRows.length, 9);
  assert.equal(errorRows[1], '0,20,20,0');
  const copy = await project();
  assert.equal(copy.format, 'openegiz.studio/3');
  assert.equal(copy.drawing.blocks[1].value, 15);
  assert.equal(copy.baseline.blocks[1].value, 18);
  assert.equal(copy.observations.points.length, 8);
  await page.reload();
  await metric.waitFor();
  await importJson(copy, 'measured.studio.json');
  await metric.waitFor();
  await click('Fit a parameter');
  await click('Fit');
  await page.getByText('Error increased on the reserved points.').waitFor();
  const comparison = await download(button('CSV'));
  assert.equal(comparison.split(/\r?\n/).filter((s) => s.startsWith('check,')).length, 2);
  await click('Apply to draft');
  await persisted();
  assert.ok(Math.abs((await drawing()).blocks[3].value - 0.1) < 1e-6);
  await click('Undo · Ctrl Z');
  await persisted();
  assert.equal((await drawing()).blocks[3].value, 0.08);
  await click('Run');
  await metric.waitFor();
  await click('Compare measurements');
  await click('Remove');
  await metric.waitFor({ state: 'detached' });
  await click('Unpin baseline');
  await button('Pin baseline').waitFor();
  console.log('ok  pinned baseline, measurement CSV, residuals, local persistence and project round trip');

  await block('n2').click();
  await page.getByRole('button', { name: /Input profile/ }).click();
  await field('Time series').fill('time,value\n0,12\n45,10\n45,0');
  assert.ok(await button('Apply').isDisabled());
  await field('Time series').fill('time,value\n0,12\n60,0');
  await page.getByRole('combobox', { name: 'Between points' }).selectOption('linear');
  await click('Apply');
  await persisted();
  await click('Run settings');
  await page.getByRole('combobox', { name: 'Integrator' }).selectOption('rk4');
  await fill('Solver step, min', 1);
  await fill('Output points', 301);
  await click('Apply');
  await persisted();
  await click('Run');
  await plot.waitFor();
  const ramp = await drawing();
  assert.equal(ramp.blocks[1].profile.mode, 'linear');
  assert.equal(ramp.clock.method, 'rk4');
  assert.equal(ramp.clock.samples, 301);
  assert.match(await block('n3').innerText(), /6 kWh/);
  await click('Parameter study');
  await page.getByRole('combobox', { name: 'Measure' }).selectOption('max:n1');
  await click('Compare');
  await page.locator('.tb-samples button').first().waitFor();
  assert.ok((await page.locator('.tb-samples button').count()) >= 5);
  await page.locator('dialog footer').getByRole('button', { name: 'Close' }).click();
  assert.deepEqual(await drawing(), ramp);
  console.log('ok  step and linear profiles, invalid knots, solver controls and what-if peaks');

  await importJson(oven, 'oven.twin.json');
  await click('Run');
  await click('State intervals · Process Mining');
  await fill('Threshold · °C', 140);
  assert.equal(await page.locator('.phys-list > div').count(), 3);
  await click('Process Mining');
  await page.locator('.tb').waitFor({ state: 'detached' });
  const log = await project();
  await page.locator('.simulation-banner').filter({ hasText: 'T ≥ 140 °C' }).waitFor();
  assert.equal(log.origin, 'twin');
  assert.equal(log.executed.threshold.limit, 140);
  assert.equal(log.events.length, 3);
  assert.equal(log.events[0].end, log.events[1].start);
  await importJson(log, 'events.studio.json');
  assert.deepEqual((await project()).events, log.events);
  await example(/Quality checks/);
  await click('Cases · 24');
  await click('Play simulation');
  await click('Pause');
  await click('Process Mining');
  await page.locator('.tb').waitFor({ state: 'detached' });
  const inspected = await project();
  assert.equal(inspected.executed.engine, 'continuous-1');
  assert.equal(inspected.events.length, 48);
  assert.equal(inspected.events.filter((e) => e.activity === 'In range').length, 6);
  console.log('ok  threshold episodes, reproducible process files, hybrid case routing and process playback');

  await example(/Level control/);
  await page.locator('.react-flow__edge').nth(8).waitFor();
  assert.equal(await field('Signal').inputValue(), 'n1');
  assert.equal(await field('Second signal').inputValue(), 'n2');
  assert.match(await block('n1').innerText(), /1.25186/);
  await example(/Damped oscillator/);
  await page.locator('.react-flow__edge').nth(3).waitFor();
  assert.equal(await page.locator('.react-flow__edge').count(), 4);
  await block('n2').click();
  await fill('Variable', 'speed');
  await persisted();
  assert.equal((await drawing()).blocks[0].expr, 'speed');
  await fill('Derivative · dspeed/dt', 'prev');
  await click('Run');
  await page.locator('.tb-errors').first().filter({ hasText: /prev/ }).waitFor();
  await click('Undo · Ctrl Z');
  await click('Run');
  await plot.waitFor();
  await click('New drawing');
  await page.getByRole('button', { name: /Blank canvas/ }).click();
  await click('Add · State');
  await fill('Variable', 'z');
  await fill('Initial value', 2);
  await fill('Derivative · dz/dt', '-z / 20');
  await persisted();
  await click('Run');
  await plot.waitFor();
  await click('Run details');
  await page.getByText('Final value').waitFor();
  await click('Close');
  const built = await drawing();
  assert.equal(built.format, 'openegiz.twin/2');
  assert.equal(built.blocks[0].expr, '-z / 20');
  console.log(
    'ok  coupled states, symbol rebinding, sampled variable rejection, undo and authoring from scratch',
  );

  await importJson(oven, 'oven.twin.json');
  for (const [width, height, lang] of [
    [1440, 900, 'en'],
    [1024, 768, 'kk'],
    [390, 844, 'ru'],
    [320, 640, 'en'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(url + '?lang=' + lang);
    await plot.waitFor();
    await fits();
    await page.locator('.phys-actions button').nth(4).click();
    await page.locator('.phys-results.expanded').waitFor();
    await fits();
    await page.locator('.phys-actions button').nth(4).click();
    await page.locator('.phys-actions button').nth(1).click();
    await page.locator('dialog').waitFor();
    await fits();
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(issues, []);
  console.log(
    'ok  physical plots and dialogs in EN/RU/KK from phone to desktop, no network or console errors',
  );
} finally {
  await browser.close();
}
