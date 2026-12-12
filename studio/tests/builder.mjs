// Exercises real pointer gestures and the production graph engine.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { launchChromium } from '../../tests/e2e/browser.mjs';
const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  browser = await launchChromium();
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') errors.push(msg.text());
  });
  page.on('request', (req) => {
    if (![origin, 'null'].includes(new URL(req.url()).origin)) errors.push(req.url());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const fill = async (name, value) => {
    const control = field(name);
    await control.fill(String(value));
    await control.press('Tab');
  };
  const seen = (text) => page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
  const block = (id) => page.locator('[data-block="' + id + '"]');
  const wireCount = (n) =>
    page.waitForFunction((count) => document.querySelectorAll('.react-flow__edge').length === count, n);
  const persisted = () => page.locator('.tb-info').getByText('Local draft').waitFor();
  const drawing = async () => {
    const [result] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /^(Download drawing|Скачать схему|Сызбаны жүктеу)$/ }).click(),
    ]);
    return JSON.parse(await fs.readFile(await result.path(), 'utf8'));
  };
  function center(box) {
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  async function drag(from, to) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 14 });
    await page.mouse.up();
  }
  async function connect(a, b, kind = 'flow') {
    const start = center(
      await block(a)
        .locator('.' + kind + '-out')
        .boundingBox(),
    );
    const end = center(
      await block(b)
        .locator('.' + kind + '-in')
        .boundingBox(),
    );
    await drag(start, end);
  }
  const open = async (url = origin + '/?view=twin&lang=en') => {
    await page.goto(url);
    await seen('Twin Builder');
    await block('n1').waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  const fits = async () => {
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.studio,.workbench,main,.tb-toolbar,.tb-board,.tb-result,.tb-property-body,.tb-library,.tb-toolset,.tb-info,.tb-meter,.dialog-body',
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 3)
        .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
    );
    assert.deepEqual(overflow, []);
  };
  await open();
  await wireCount(8);
  const initial = await drawing();
  assert.equal(initial.format, 'openegiz.twin/1');
  assert.equal(initial.blocks.length, 7);
  assert.equal(await field('Duration formula').inputValue(), 'base / rate');
  await click('Versions');
  await fill('Version name', 'Two ovens');
  await click('Save version');
  await page.locator('dialog').waitFor({ state: 'hidden' });
  await click('Parameter study');
  await click('Compare');
  await page.locator('.tb-samples button').last().waitFor();
  assert.equal(await page.locator('.tb-samples button').count(), 5);
  const [table] = await Promise.all([page.waitForEvent('download'), click('CSV')]);
  const rows = (await fs.readFile(await table.path(), 'utf8')).trim().split(/\r?\n/);
  assert.equal(rows.length, 6);
  assert.match(rows[3], /Baking · Slots,3,cycle,min/);
  await page.locator('.tb-samples button').nth(2).click();
  await click('Use value');
  assert.equal(await field('Slots').inputValue(), '3');
  await persisted();
  await click('Run');
  await seen('Process Mining');
  await click('Play simulation');
  await page.waitForFunction(() => document.querySelector('.tb-node.active'));
  await click('Pause');
  await click('Process Mining');
  await seen('Bakery · Line 01 · Run');
  await seen('42');
  await click('Twin');
  assert.equal(await field('Slots').inputValue(), '3');
  await fill('Slots', 4);
  await persisted();
  await click('Versions');
  await click('Restore');
  assert.equal((await drawing()).blocks.find((n) => n.asset === 'oven').capacity, 3);
  await click('Projects');
  await page.locator('.project-link').filter({ hasNotText: 'Run' }).first().click();
  await click('Twin');
  await click('Versions');
  await click('Restore v1');
  await persisted();
  assert.deepEqual(await drawing(), initial);
  await page.reload();
  await block('n1').waitFor();
  assert.deepEqual(await drawing(), initial);
  console.log('ok  mined topology, saved versions, execution snapshot, timeline and Process Mining');
  await block('n7').click();
  await fill('Value', 2);
  await block('n4').click();
  await seen('11 min');
  await fill('Duration formula', 'base / unknown');
  await click('Run');
  await page
    .locator('.tb-errors')
    .getByText(/unknown/)
    .first()
    .waitFor();
  assert.equal(await page.locator('.tb-result').count(), 0);
  await click('Undo · Ctrl Z');
  await seen('Checks passed');
  await click('Redo · Ctrl Y');
  await fill('Duration formula', 'base / rate');
  await seen('11 min');
  await page.locator('.tb-parts-link').click();
  await fill('Component name', 'Oven assembly');
  await click('Save selection');
  await seen('Oven assembly');
  const [part] = await Promise.all([page.waitForEvent('download'), click('Download Oven assembly')]);
  const fragment = JSON.parse(await fs.readFile(await part.path(), 'utf8'));
  assert.equal(fragment.blocks.length, 2);
  assert.equal(fragment.links[0].kind, 'signal');
  await click('Insert');
  const expanded = await drawing();
  assert.equal(expanded.blocks.length, 9);
  assert.notEqual(expanded.blocks.at(-1).symbol, 'rate');
  await click('Undo · Ctrl Z');
  await persisted();
  assert.equal((await drawing()).blocks.length, 7);
  await click('New drawing');
  await page.getByRole('button', { name: /Blank canvas/ }).click();
  await seen('Empty canvas');
  const canvas = page.locator('.tb-canvas');
  await button('Add · Mixer').dragTo(canvas, { targetPosition: { x: 170, y: 235 } });
  await block('n1').waitFor();
  await click('Add · Oven');
  await block('n2').waitFor();
  await click('Auto layout');
  await persisted();
  const pre = await drawing();
  const p = center(await block('n2').boundingBox());
  await drag(p, { x: p.x + 20, y: p.y + 65 });
  await persisted();
  const moved = await drawing();
  assert.notEqual(pre.blocks[1].y, moved.blocks[1].y);
  await click('Undo · Ctrl Z');
  await persisted();
  assert.deepEqual(await drawing(), pre);
  await click('Redo · Ctrl Y');
  await persisted();
  assert.deepEqual(await drawing(), moved);
  await connect('n1', 'n2');
  await wireCount(1);
  await click('Run');
  await seen('Process Mining');
  const anchor = center(await block('n2').boundingBox());
  const firstStation = center(await block('n1').boundingBox());
  await drag(anchor, { x: firstStation.x, y: firstStation.y + 155 });
  await persisted();
  await wireCount(1);
  await seen('Process Mining');
  await click('Undo · Ctrl Z');
  await persisted();
  await wireCount(1);
  await click('Hide results');
  await click('Add · Parameter');
  await fill('Variable', 'speed');
  await fill('Value', 3);
  await block('n3').click();
  await click('Connect');
  await page.locator('dialog').getByRole('combobox', { name: 'To', exact: true }).selectOption('n2');
  await page.locator('dialog').getByRole('button', { name: 'Connect', exact: true }).click();
  await wireCount(2);
  await block('n2').click();
  await fill('Duration formula', 'base / speed');
  await seen('Checks passed');
  await click('Duplicate');
  assert.equal(await page.locator('.tb-node').count(), 4);
  await click('Delete selected');
  assert.equal(await page.locator('.tb-node').count(), 3);
  const created = await drawing();
  await click('New drawing');
  await page.getByRole('button', { name: /Blank canvas/ }).click();
  await seen('Empty canvas');
  await field('Load drawing file').setInputFiles({
    name: 'example.twin.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(created)),
  });
  await wireCount(2);
  await persisted();
  assert.deepEqual(await drawing(), created);
  await click('Run');
  await seen('Process Mining');
  console.log(
    'ok  drag, connect, move, undo and redo, variable editing, errors, duplication, delete and drawing import',
  );
  await field('Load drawing file').setInputFiles('../examples/oven/twins.json');
  await page.locator('.tb-kind-group').first().waitFor();
  assert.equal(await page.locator('.tb-kind-group').count(), 2);
  await click('Object tree');
  await page.locator('.tb-tree').filter({ hasText: 'Industrial oven 1' }).click();
  assert.equal(await field('Twin ID').inputValue(), 'org.openegiz:oven-01');
  await click('Eclipse Ditto');
  await fill('Password', 'unused-example-string');
  await click('Close');
  assert.ok(!JSON.stringify(await drawing()).includes('unused-example-string'));
  console.log('ok  offline Twin file, object tree and credential boundary');
  const savedGraph = await drawing();
  for (const [width, height, language] of [
    [1280, 720, 'en'],
    [1024, 768, 'kk'],
    [390, 844, 'ru'],
    [320, 640, 'en'],
  ]) {
    await page.setViewportSize({ width, height });
    await open(origin + '/?view=twin&lang=' + language);
    await fits();
    assert.deepEqual(await drawing(), savedGraph);
    await block('n1').click();
    await page.locator('.tb-inspector').waitFor();
    await fits();
    await page.locator('.tb-inspector header button').click();
    await page.locator('.tb-execute').click();
    await seen('Process Mining');
    await fits();
    await click('Eclipse Ditto');
    await fits();
    await page.keyboard.press('Escape');
  }
  console.log('ok  three locales, phone, tablet and laptop layouts');
  await page.setViewportSize({ width: 1440, height: 900 });
  await open();
  await click('Projects');
  await click('New Twin project');
  await fill('Twin project name', 'Test pump');
  await click('Create');
  await seen('Empty canvas');
  await seen('Test pump');
  await page.locator('.tb-parts-link').click();
  await field('Component file').setInputFiles({
    name: 'oven.twin.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fragment)),
  });
  await click('Insert');
  await wireCount(1);
  await click('Run');
  await seen('Process Mining');
  const importedPart = await drawing();
  assert.equal(importedPart.blocks.length, 2);
  assert.equal(importedPart.blocks[0].expr, 'base / rate');
  await click('Undo · Ctrl Z');
  await seen('Empty canvas');
  await persisted();
  await click('Events');
  await seen('No events yet');
  await click('Twin Builder');
  await click('Add · Machine');
  await fill('Name', 'Press');
  await persisted();
  await page.goto(origin);
  await seen('Twin Builder');
  await seen('Press');
  await click('Export');
  const [zip] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Project · JSON/ }).click(),
  ]);
  const project = JSON.parse(await fs.readFile(await zip.path(), 'utf8'));
  assert.equal(project.format, 'openegiz.studio/2');
  assert.deepEqual(project.events, []);
  assert.equal(project.drawing.blocks[0].name, 'Press');
  await click('Import');
  await field('Choose file').setInputFiles({
    name: 'parts.twin.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(created)),
  });
  await click('Open project');
  await wireCount(2);
  await click('Run');
  await seen('Process Mining');
  await click('Process Mining');
  await seen('24');
  console.log('ok  new Twin project without logs, drawing import and generated events');
  await click('Projects');
  await page.getByRole('button', { name: /Oven · Energy/ }).click();
  await seen('Oven · Energy');
  await click('Run');
  await seen('2,040 ₸');
  assert.equal(await page.locator('.tb-series select').inputValue(), 'n5');
  const [signals] = await Promise.all([page.waitForEvent('download'), click('Download signal CSV')]);
  const lines = (await fs.readFile(await signals.path(), 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines.length, 17);
  const last = lines.at(-1).split(',');
  assert.equal(last[0], '16');
  assert.ok(Math.abs(+last.at(-1) - 2040) < 1e-8);
  await field('Sample number').press('Home');
  await seen('60 ₸');
  await click('Parameter study');
  await page.getByRole('combobox', { name: 'Measure' }).selectOption('formula:n5');
  await click('Compare');
  await page.locator('.tb-samples .nominal').waitFor();
  assert.match(await page.locator('.tb-samples .nominal').innerText(), /2,040/);
  await page.keyboard.press('Escape');
  console.log('ok  numeric Twin with time, state, signal CSV and a controlled parameter sweep');
  await context.setOffline(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(pathToFileURL('dist/OpenEgiz-Twin-Builder.html').href + '?lang=en');
  await click('Run');
  await seen('Process Mining');
  await fits();
  assert.deepEqual(errors, []);
  console.log('ok  portable build with networking off, no unexpected network or console errors');
} finally {
  if (browser) await browser.close();
  server.httpServer.closeAllConnections();
  await server.close();
}
