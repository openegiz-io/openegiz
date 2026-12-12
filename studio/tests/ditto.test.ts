import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blank, newBlock, parseBlueprint } from '../src/twin/model';
import { attachThings } from '../src/twin/factory';
import { Ditto, applyReadings, numericFeatures, parseThings, readSignal } from '../src/twin/ditto';
import { checkBlueprint } from '../src/twin/engine';

const local = { url: 'http://127.0.0.1:8080', auth: 'basic' as const, user: 'ditto', secret: 'test-only' };
test('import the existing OpenEgiz Twin files, including hierarchy and only numeric signals', () => {
  const mine = parseThings(JSON.parse(readFileSync('../examples/mine/twins.json', 'utf8')));
  const model = attachThings(blank('Mine'), mine);
  assert.equal(model.blocks.filter((b) => b.kind === 'group').length, 5);
  assert.equal(model.links.filter((e) => e.kind === 'part').length, model.blocks.length - 1);
  assert.equal(model.blocks.find((b) => b.feature === 'payload')?.unit, 't');
  assert.ok(!model.blocks.some((b) => b.feature === 'state'));
  assert.deepEqual(checkBlueprint(model).issues, []);
  const ovens = parseThings(JSON.parse(readFileSync('../examples/oven/twins.json', 'utf8')));
  assert.equal(ovens.length, 2);
  assert.ok(numericFeatures(ovens[0]).some((s) => s.feature === 'active_power_kw'));
  const doc = attachThings(model, ovens);
  assert.deepEqual(parseBlueprint(JSON.parse(JSON.stringify(doc))), doc);
  assert.throws(() => parseThings([]));
  assert.throws(() => parseThings([{ thingId: 'no-namespace' }]));
});

test('only an explicit trusted endpoint receives requests, without following redirects or sending cookies', async () => {
  for (const url of [
    'http://remote.invalid',
    'ftp://localhost',
    'https://user@demo.invalid',
    'https://demo.invalid/?query=1',
    'junk',
  ])
    assert.throws(() => new Ditto({ ...local, url }), { code: 'endpoint' });
  const calls: string[] = [];
  const api = new Ditto(
    { ...local, url: 'https://ditto.example/test/api/2/', auth: 'bearer' },
    async (url, options) => {
      calls.push(String(url));
      assert.equal(options?.credentials, 'omit');
      assert.equal(options?.redirect, 'error');
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer test-only');
      return new Response('{}', { status: 404 });
    },
  );
  await assert.rejects(api.inspect('bad/id'), { code: 'identity' });
  assert.equal(calls.length, 0);
  const missing = await api.inspect('demo:line');
  assert.equal(missing.model, null);
  assert.deepEqual(calls, ['https://ditto.example/test/api/2/things/demo%3Aline']);
  await assert.rejects(api.publish({ ...missing, origin: 'other' }, blank('Draft'), 'default:basic_policy'), {
    code: 'conflict',
  });
  await assert.rejects(
    new Ditto(local, async () =>
      Response.json({ thingId: 'demo:line', attributes: { kind: 'oven' } }),
    ).inspect('demo:line'),
    { code: 'protected' },
  );
});

test('conditional save reads the attribute hash and confirms content, never replaces a physical Twin', async () => {
  let attribute = blank('Existing');
  const paths: string[] = [];
  const api = new Ditto(local, async (url, options) => {
    paths.push(options!.method + ' ' + new URL(url.toString()).pathname);
    if (options?.method === 'PUT') {
      const headers = new Headers(options.headers);
      assert.equal(headers.get('If-Match'), '"attr"');
      assert.equal(headers.get('condition'), 'eq(attributes/kind,"openegiz-studio-model")');
      attribute = JSON.parse(String(options.body));
      return new Response(null, { status: 204 });
    }
    if (String(url).endsWith('/attributes/openegizStudio'))
      return Response.json(attribute, { headers: { ETag: '"attr"' } });
    return Response.json(
      { thingId: 'test:line', attributes: { kind: 'openegiz-studio-model', openegizStudio: attribute } },
      { headers: { ETag: '"thing"' } },
    );
  });
  const before = await api.inspect('test:line');
  await assert.rejects(api.publish({ ...before, tag: null }, blank('New'), 'p:1'), {
    code: 'unknownVersion',
  });
  const updated = await api.publish(before, blank('New'), 'p:1');
  assert.equal(updated.model?.name, 'New');
  assert.deepEqual(
    paths.filter((p) => p.startsWith('PUT')),
    ['PUT /api/2/things/test%3Aline/attributes/openegizStudio'],
  );
  assert.ok(!JSON.stringify(updated).includes('test-only'));
});
test('read a Twin once for all its parameters, preserve unit boundaries, apply explicitly', async () => {
  const thing = {
    thingId: 'org:oven',
    features: {
      heat: { properties: { value: 18, unit: 'kW' } },
      time: { properties: { value: 75, unit: 's' } },
    },
  };
  let reads = 0;
  const api = new Ditto(local, async () => {
    reads++;
    return Response.json(thing);
  });
  const draft = blank('Factory');
  for (const feature of ['heat', 'time'])
    draft.blocks.push({ ...newBlock(draft, 'input', feature, 0, 0), feature, thingId: thing.thingId });
  const items = await api.readInputs(draft);
  assert.equal(reads, 1);
  assert.equal(draft.blocks[0].value, 1);
  const next = applyReadings(draft, items);
  assert.deepEqual(
    next.blocks.map((b) => [b.value, b.unit]),
    [
      [18, 'kW'],
      [75, 's'],
    ],
  );
  assert.throws(() => readSignal(thing, { ...next.blocks[0], unit: 'W' }), { code: 'unit' });
  assert.throws(() => readSignal(thing, { ...next.blocks[0], feature: 'absent' }), { code: 'measurement' });
});
