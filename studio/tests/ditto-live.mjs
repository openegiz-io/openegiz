// Run via make e2e-studio-ditto against the disposable local Compose project.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { preview } from 'vite';
import { launchChromium } from '../../tests/e2e/browser.mjs';
import { Ditto } from '../src/twin/ditto.ts';
import { blank, editBlock } from '../src/twin/model.ts';
import { physicalExample } from '../src/twin/physics.ts';
import { execute } from '../src/twin/engine.ts';

const url = process.env.TEST_DITTO,
  secret = process.env.TEST_DITTO_PASSWORD;
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(url) && new URL(url).port !== '8080' && secret);
const id = 'org.openegiz.studio:' + randomUUID();
const modelId = id + '-test',
  equipmentId = id + '-pump';
const client = new Ditto({ url, user: 'ditto', auth: 'basic', secret });
const policyId = 'default:basic_policy';
async function setup(path, body, ifNew = false) {
  const headers = {
    Authorization: 'Basic ' + Buffer.from('ditto:' + secret).toString('base64'),
    'Content-Type': 'application/json',
  };
  if (ifNew) headers['If-None-Match'] = '*';
  for (let attempt = 0; attempt < 25; attempt++) {
    const result = await fetch(url + '/api/2/' + path, {
      method: 'PUT',
      body: JSON.stringify(body),
      headers,
    });
    if (result.ok) return;
    if (result.status < 500 && result.status !== 408) throw new Error('Fixture setup HTTP ' + result.status);
    await new Promise((resolve) => setTimeout(resolve, 1800));
  }
  throw new Error('Ditto did not become ready');
}
await setup(
  'policies/' + policyId,
  JSON.parse(await readFile('../deploy/compose/init/basic-policy.json', 'utf8')),
);
const equipment = {
  policyId,
  attributes: { name: 'Pump', kind: 'pump' },
  features: { power: { properties: { value: 23, unit: 'kW' } } },
};
await setup('things/' + equipmentId, equipment, true);
const original = await client.inspect(modelId);
assert.equal(original.model, null);
const first = await client.publish(original, blank('Pilot'), policyId);
assert.ok(first.tag);
await assert.rejects(client.publish(original, blank('Duplicate'), policyId), { code: 'conflict' });
await setup('things/' + modelId + '/attributes/site', 'Lab');
const next = await client.publish(first, blank('Review'), policyId);
await assert.rejects(client.publish(first, blank('Stale'), policyId), { code: 'conflict' });
assert.equal((await client.inspect(modelId)).model.name, 'Review');
await assert.rejects(client.inspect(equipmentId), { code: 'protected' });
const other = await fetch(url + '/api/2/things/' + modelId + '/attributes/site', {
  headers: { Authorization: 'Basic ' + Buffer.from('ditto:' + secret).toString('base64') },
});
assert.equal(await other.json(), 'Lab');
console.log('ok  real document creation, conditional update, conflict and unrelated attribute preservation');

const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
let browser;
try {
  browser = await launchChromium();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  page.setDefaultTimeout(12000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.name));
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const seen = (text) => page.getByText(text, { exact: true }).first().waitFor();
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/?lang=en&view=twin');
  async function open() {
    await click('Eclipse Ditto');
    await fill('Ditto URL', url);
    await fill('Password', secret);
  }
  await open();
  await fill('Model Twin ID', id);
  await click('Read');
  await page.locator('dialog .tb-remote, dialog [role=alert]').first().waitFor();
  await click('Create model Twin');
  await seen('In sync');
  await click('Close');
  const saved = await client.inspect(id);
  assert.equal(saved.model.blocks.length, 7);
  assert.ok(!JSON.stringify(saved).includes(secret));
  await open();
  await fill('Model Twin ID', modelId);
  await click('Read');
  await seen('Review');
  await client.publish(next, blank('Another editor'), policyId);
  await click('Update model');
  await page.getByRole('alert').filter({ hasText: '412' }).waitFor();
  await click('Read');
  await seen('Another editor');
  await click('Use remote');
  await seen('Empty canvas');
  await open();
  await click('Import Twin');
  await fill('Twin ID', equipmentId);
  await click('Read');
  await click('Add to drawing');
  await page.locator('.tb-node').filter({ hasText: 'power' }).waitFor();
  await setup('things/' + equipmentId + '/features/power/properties/value', 31);
  await open();
  await click('Read signals');
  await click('Read');
  await seen('31 kW');
  await click('Apply locally');
  await page.locator('.tb-node').filter({ hasText: '31 kW' }).waitFor();
  await open();
  await fill('Model Twin ID', id);
  await click('Read');
  await click('Update model');
  await seen('In sync');
  await click('Close');
  const changed = await client.inspect(id);
  assert.equal(changed.model.blocks.find((b) => b.kind === 'input').value, 31);
  assert.equal(changed.model.blocks.length, 2);
  assert.ok(!JSON.stringify(changed).includes(secret));
  const oven = physicalExample((en) => en, 'oven');
  const bound = editBlock(oven, 'n2', { thingId: equipmentId, feature: 'power' });
  await client.publish(changed, bound, policyId);
  await open();
  await fill('Model Twin ID', id);
  await click('Read');
  await click('Use remote');
  await page.locator('[data-block="n2"]').filter({ hasText: '18 kW' }).waitFor();
  await open();
  await click('Read signals');
  await click('Read');
  await seen('31 kW');
  await click('Apply locally');
  await page.locator('[data-block="n2"]').filter({ hasText: '31 kW' }).waitFor();
  await click('Run');
  await page.locator('[data-block="n3"]').filter({ hasText: '23.25 kWh' }).waitFor();
  await click('Pin baseline');
  await page.getByRole('button', { name: 'Unpin baseline' }).waitFor();
  await click('Compare measurements');
  await fill('Time series', 'time,value\n0,20\n30,195');
  await click('Apply');
  await page.locator('.phys-error-csv').waitFor();
  await open();
  await fill('Model Twin ID', id);
  await click('Read');
  await click('Update model');
  await seen('In sync');
  await click('Close');
  const thermal = (await client.inspect(id)).model;
  assert.deepEqual(thermal, editBlock(bound, 'n2', { value: 31 }));
  assert.ok(Math.abs(execute(thermal).series.get('n3').at(-1) - 23.25) < 1e-8);
  console.log(
    'ok  continuous drawing, timed heater after snapshot, local observations and baseline kept private',
  );
  const payload = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('openegiz.studio');
        request.onsuccess = () => {
          const all = request.result.transaction('projects').objectStore('projects').getAll();
          all.onsuccess = () => resolve(JSON.stringify(all.result));
          all.onerror = reject;
        };
        request.onerror = reject;
      }),
  );
  assert.ok(!payload.includes(secret));
  assert.equal((await client.readThing(equipmentId)).features.power.properties.value, 31);
  assert.deepEqual(problems, []);
  console.log(
    'ok  browser CORS, create, conflict, pull, import, refresh signals, update and credential isolation',
  );
} finally {
  await browser?.close();
  server.httpServer.closeAllConnections();
  await server.close();
}
