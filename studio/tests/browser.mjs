// Standalone production build on an ephemeral loopback port, no deployment needed.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { launchChromium } from '../../tests/e2e/browser.mjs';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false, strictPort: true } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  browser = await launchChromium();
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('request', (request) => {
    if (![origin, 'null'].includes(new URL(request.url()).origin))
      errors.push('Remote request ' + request.url());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const select = (name, value) => page.getByRole('combobox', { name, exact: true }).selectOption(value);
  const click = (name) => button(name).click();
  const seen = (value) => page.getByText(value, { exact: true }).filter({ visible: true }).first().waitFor();
  const input = (name, value) => page.getByRole('textbox', { name, exact: true }).fill(value);
  const imported = async (name, content) => {
    await page.getByLabel('Choose file').setInputFiles({
      name,
      mimeType: name.endsWith('.json') ? 'application/json' : 'text/csv',
      buffer: Buffer.from(content),
    });
    await seen(name);
  };
  const download = async (action) => {
    const [file] = await Promise.all([page.waitForEvent('download'), action()]);
    return fs.readFile(await file.path(), 'utf8');
  };
  const checkWidth = async () => {
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.studio,.workbench,main,.work-toolbar,.page-inner,.app-header,.dialog-body,.model-fields,.experiment-output,.sheet,.builder-settings',
        ),
      ]
        .filter((n) => n.scrollWidth > n.clientWidth + 2)
        .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
    );
    assert.deepEqual(overflow, []);
  };
  await page.goto(origin);
  await seen('Process Mining');
  await seen('Bakery · Line 01');
  await seen('225');
  assert.equal(await page.locator('.station').count(), 6);
  assert.equal(await page.locator('.connections .edge').count(), 7);
  await click('Baking · 1');
  await seen('21');
  assert.equal(await page.locator('.station').count(), 6);
  await page.locator('.btn.filter-active').click();
  await seen('225');
  await click('Variants 3');
  await seen('30 / 42');
  await click('Edit reference');
  await input('Required sequence', 'Mixing\nAudited quality check\nPacking');
  await seen('Matching cases · 0 / 42');
  await click('Save reference');
  await seen('Reference · no exact matches');
  await click('Map');
  await seen('Match');
  await seen('0%');
  await click('Variants 3');
  await page.locator('.route-list article').nth(1).getByRole('button', { name: 'Set as reference' }).click();
  await seen('Deviations · 33');
  await page.locator('.route-list article').first().getByRole('button', { name: 'Set as reference' }).click();
  await seen('Deviations · 12');
  await page.locator('.route-list article').last().getByRole('button', { name: 'Show map' }).click();
  await seen('V03');
  await page.locator('.station').getByText('Shaping', { exact: true }).click();
  await click('View in event log');
  await seen('1–6 / 6');
  await page.getByRole('searchbox').fill('B-005');
  await seen('1–2 / 2');
  await button('B-005').first().click();
  await seen('1–7 / 7');
  await click('Process');
  await click('Proofing → Baking · 42');
  await seen('Transition');
  await click('View in event log');
  await seen('1–42 / 42');
  await click('Process');
  await select('Playback speed', '8');
  await click('Play log');
  await page.waitForFunction(() => document.querySelector('.active-count'));
  await click('Pause');
  await click('Reset playback');
  await click('Zoom in');
  await click('Fit map');
  await click('Focus on map');
  await page.keyboard.press('Escape');
  await seen('Process Mining');
  console.log('ok  variants, reference, case drilldown, edges and playback');

  await click('What if…');
  await seen('Baseline replay');
  await click('+1');
  await click('Compare capacities');
  assert.equal(await page.locator('.sweep button').count(), 5);
  await click('Run simulation');
  await seen('Simulation results');
  await seen('1 h 7 min');
  await input('Scenario name', 'Oven 3');
  await click('Save scenario');
  await click('Replay');
  await seen('Simulation · Oven 3');
  await click('Back to source log');
  await seen('1 h 32 min');
  await click('Validate');
  await input('Decision', 'Check on the following shift');
  await click('Save note');
  await seen('Saved');
  await page.reload();
  await seen('Process Mining');
  await click('Validate');
  assert.equal(
    await page.getByRole('textbox', { name: 'Decision' }).inputValue(),
    'Check on the following shift',
  );
  await click('Export');
  const json = await download(() => page.getByRole('button', { name: /Project · JSON/ }).click());
  const saved = JSON.parse(json);
  assert.equal(saved.scenarios.length, 1);
  assert.equal(saved.scenarios[0].model.stations.find((s) => s.activity === 'Baking').capacity, 3);
  await click('Export');
  const csv = await download(() => page.getByRole('button', { name: /Source events · CSV/ }).click());
  assert.equal(csv.trim().split(/\r?\n/).length, 226);
  await click('Import CSV');
  await imported('same.csv', csv);
  await click('Compare');
  await seen('This log duplicates the source or prediction. Choose an independent period.');
  const holdout = csv.replaceAll('2026-05-18', '2026-05-19');
  await imported('day-two.csv', holdout);
  await click('Compare');
  await seen('Absolute error');
  await seen('day-two.csv');
  await click('Import');
  await imported('copy.studio.json', json);
  await input('New project name', 'Copy of bakery');
  await click('Open project');
  await seen('Copy of bakery');
  await click('Validate');
  await seen('Oven 3');
  await click('Use sample shift');
  await seen('Synthetic · 3 ovens');
  await seen('68.1 min');
  await seen('Batches · 42');
  const bakingRow = page.locator('.validation tbody tr').filter({ hasText: 'Baking' });
  const before = await bakingRow.locator('td').allTextContents();
  assert.deepEqual(before.slice(0, 4), ['Baking', '24 min', '0 min', '6.5 s']);
  await click('Service times');
  assert.deepEqual((await bakingRow.locator('td').allTextContents()).slice(0, 4), [
    'Baking',
    '22.2 min',
    '22.2 min',
    '22.4 min',
  ]);
  const follow = await download(() => click('Export follow-up CSV'));
  assert.ok(follow.includes('2026-05-19'));
  await click('Open run');
  await click('New');
  await click('Run simulation');
  await select('Compare with', saved.scenarios[0].id);
  assert.match(await page.locator('.metric-hint').first().textContent(), /1 h 7 min/);
  assert.equal(await page.locator('.metric-value').first().textContent(), '1 h 32 min');
  await click('Validate');
  await click('Open as new project');
  await seen('Copy of bakery · 2026-05-19');
  await seen('1 h 8 min');
  await click('Validate');
  await seen('No saved scenario yet');
  await click('Projects');
  await page.locator('.project-link').filter({ hasText: 'Copy of bakery' }).first().waitFor();
  await page
    .locator('.project-link')
    .filter({ hasText: 'Copy of bakery' })
    .filter({ hasNotText: '2026-05-19' })
    .click();
  await click('Validate');
  await seen('Synthetic · 3 ovens');
  console.log('ok  baseline, capacity sweep, scenario, decision, holdout, persistence and portable exports');

  await click('Import');
  await imported('bad.csv', 'case_id,activity,start,end\nfirst,a,2026-02-31T00:00Z,2026-02-01T10:00Z');
  await click('Open project');
  await page.getByRole('alert').getByText(/Row 2/).waitFor();
  await imported(
    'mapped.csv',
    'job;task;start;end\nA;Cut;2026-05-18 12:00;2026-05-18 12:05\nA;Test;2026-05-18 12:07;2026-05-18 12:10',
  );
  await select('Case ID *', '0');
  await select('Activity *', '1');
  await click('Open project');
  await seen('mapped');
  await seen('10 min');
  await click('What if…');
  await seen('2 min');
  await click('Builder');
  await click('Copy reference route');
  const stages = page.locator('.build-step');
  assert.equal(await stages.count(), 2);
  assert.equal(await stages.first().getByRole('textbox').inputValue(), 'Cut');
  assert.equal(await stages.last().getByLabel('Minutes').inputValue(), '3');
  await stages.first().locator('.step-image').dragTo(stages.last());
  assert.equal(await stages.first().getByRole('textbox').inputValue(), 'Test');
  await click('Import');
  await imported(
    'points.csv',
    'case_id,activity,timestamp\n1,Run,2026-05-18T06:00:00Z\n1,Stop,2026-05-18T07:20:00Z',
  );
  await click('Open project');
  await seen('points');
  await click('What if');
  await seen('Simulation needs more information');
  await click('Builder');
  await click('Copy reference route');
  assert.equal(await stages.first().getByLabel('Minutes').inputValue(), '');
  await click('Simulate and open');
  assert.equal(await page.locator('.build-step input:invalid').count(), 2);
  await click('Import');
  const history = execFileSync('python3', ['-B', 'scripts/example-mine-log.py'], {
    maxBuffer: 2 * 1024 * 1024,
  });
  await imported('Example-Mine.csv', history);
  await seen('OpenEgiz · State history');
  await seen('50');
  assert.equal(await page.getByLabel('Cycle start').inputValue(), 'loading');
  await click('Open project');
  await seen('Example-Mine');
  await seen('202');
  await seen('Variants 2');
  await click('Events');
  await seen('org.openegiz.mine:truck-01');
  await click('Export');
  const fromTelemetry = JSON.parse(
    await download(() => page.getByRole('button', { name: /Project · JSON/ }).click()),
  );
  assert.equal(fromTelemetry.derivation.samples, 11764);
  assert.equal(fromTelemetry.derivation.twins, 2);
  assert.deepEqual(fromTelemetry.derivation.ignored, ['queued_at_crusher', 'queued_at_excavator']);
  assert.equal(fromTelemetry.events.filter((e) => e.activity === 'refueling').length, 2);
  console.log('ok  Example Mine → 11,764 telemetry samples → 50 complete traces');
  await click('Import');
  await imported(
    'long.csv',
    'case_id,activity,start,end\n' +
      Array.from(
        { length: 12 },
        (_, i) =>
          'C,Station ' +
          (i + 1) +
          ',2026-05-18T' +
          String(i).padStart(2, '0') +
          ':00Z,2026-05-18T' +
          String(i).padStart(2, '0') +
          ':15Z',
      ).join('\n'),
  );
  await click('Open project');
  await select('Locate activity', 'Station 12');
  await page.getByRole('heading', { name: 'Station 12', exact: true }).waitFor();
  const selected = await page.locator('.station[aria-pressed=true]').boundingBox();
  const canvas = await page.locator('.flow').boundingBox();
  assert.ok(selected.x >= canvas.x && selected.x + selected.width <= canvas.x + canvas.width);
  await click('Builder');
  await input('Project', 'Mill');
  await click('Add activity');
  await click('Move up 4');
  await click('Remove activity 1');
  await click('Simulate and open');
  await seen('Mill');
  await seen('72');
  await click('Projects');
  await click('Open pit · Haul cycle');
  await seen('Crushing');
  await seen('249');
  await click('Projects');
  await click('Delete Mill');
  await click('Delete locally');
  await button('Delete Mill').waitFor({ state: 'hidden' });
  await click('Close');
  console.log('ok  import validation, column mapping, point logs, line builder and project switching');

  for (const [width, height] of [
    [1280, 720],
    [1024, 768],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/?lang=ru');
    await seen('Карьер · Перевозка руды');
    await checkWidth();
    await page.locator('.station').getByText('Дробление', { exact: true }).click();
    await click('Что, если…');
    await seen('Базовый расчёт');
    await checkWidth();
    await click('Запустить симуляцию');
    await seen('Результат симуляции');
    await checkWidth();
    await click('Модель');
    await seen('Конструктор линии');
    await checkWidth();
    await click('Импорт');
    await checkWidth();
    await click('Закрыть');
    await select('Язык', 'kk');
    await click('Процесс');
    await seen('Ұсақтау');
    await checkWidth();
  }
  console.log('ok  EN/RU/KK; desktop, tablet and phone layouts');
  const other = await context.newPage();
  other.setDefaultTimeout(6000);
  await other.goto(origin + '/?lang=en');
  await other.getByRole('button', { name: 'Variants 2' }).click();
  await page.goto(origin + '/?lang=en');
  await click('Variants 2');
  await click('Set as reference');
  await seen('Deviations · 51');
  await other.getByRole('button', { name: 'Set as reference' }).click();
  await other.getByText(/Another tab changed/).waitFor();
  await other.close();
  await page.reload();
  await click('Variants 2');
  await seen('Deviations · 51');
  const privateContext = await browser.newContext({ locale: 'en-US' });
  await privateContext.addInitScript(() =>
    Object.defineProperty(window, 'indexedDB', {
      get() {
        throw new Error('Storage disabled');
      },
    }),
  );
  const ephemeral = await privateContext.newPage();
  ephemeral.setDefaultTimeout(6000);
  await ephemeral.goto(origin);
  await ephemeral.getByText(/Local storage unavailable/).waitFor();
  await ephemeral.getByRole('button', { name: 'Export', exact: true }).click();
  const [ephemeralExport] = await Promise.all([
    ephemeral.waitForEvent('download'),
    ephemeral.getByRole('button', { name: /Project · JSON/ }).click(),
  ]);
  const ephemeralJson = JSON.parse(await fs.readFile(await ephemeralExport.path(), 'utf8'));
  assert.equal(ephemeralJson.events.length, 225);
  await privateContext.close();
  console.log('ok  stale tab writes refused and in-memory export available without IndexedDB');
  await context.setOffline(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL('dist/OpenEgiz-Studio.html').href + '?lang=ru');
  await seen('Хлебозавод · Линия 01');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  assert.ok(await page.locator('.brand img').evaluate((img) => img.complete && img.naturalWidth > 0));
  assert.ok(await page.evaluate(() => document.fonts.check('14px "Inter Variable"')));
  await click('Что, если…');
  await click('+1');
  await click('Запустить симуляцию');
  await seen('1 ч 7 мин');
  console.log('ok  self-contained file opened and ran offline');
  assert.deepEqual(errors, []);
  console.log('ok  no uncaught exceptions, console errors or external requests');
} finally {
  if (browser) await browser.close();
  server.httpServer.closeAllConnections();
  await server.close();
}
