import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, EquationError } from '../src/twin/expression';
import { execute, checkBlueprint } from '../src/twin/engine';
import { arrange, duplicate, fromLog } from '../src/twin/factory';
import {
  blank,
  newBlock,
  addLink,
  editBlock,
  linkIssue,
  remove,
  parseBlueprint,
  type Kind,
} from '../src/twin/model';
import { exampleProject, newProject } from '../src/domain/project';
import { discover } from '../src/domain/mining';
import { MINUTE } from '../src/domain/examples';

function chain(...kinds: Kind[]) {
  const doc = blank('Test');
  for (const kind of kinds) doc.blocks.push(newBlock(doc, kind, kind, 0, 0));
  return doc;
}
const names = { entry: 'Entry', exit: 'Exit', rate: 'Oven speed' };
test('equations use bounded arithmetic, lazy if, explicit symbols and standard precedence', () => {
  const read = (s: string) =>
    compile(s).read(
      new Map([
        ['x', 2],
        ['xx', 3],
      ]),
    );
  assert.equal(read('2 + 3*4 ^ 2 - x'), 48);
  assert.equal(read('-2^2'), -4);
  assert.equal(read('2^3^2'), 512);
  assert.equal(read('x + xx * .5'), 3.5);
  assert.equal(read('if(x>=1, clamp(sqrt(16)+5,1,7),1/0)'), 7);
  assert.equal(read('max(1, round(3.2)) % 2'), 1);
  for (const s of [
    'x.y',
    'globalThis',
    'log(x)',
    'x=1',
    '1/0',
    'sqrt(-1)',
    '2 +',
    '3x',
    '2e999',
    '2**3',
    'min(3)',
    'sin[0]',
    'a;1',
    '('.repeat(150) + '2' + ')'.repeat(150),
  ]) {
    assert.throws(() => read(s), EquationError, s);
  }
});
test('linked scalar values affect service times and share resource queues across batches', () => {
  let doc = chain('input', 'formula', 'station', 'station');
  doc.count = 3;
  doc.cadence = 1;
  doc = editBlock(doc, 'n1', { symbol: 'mass', value: 3 });
  doc = editBlock(doc, 'n2', { symbol: 'time', expr: 'mass * 2' });
  doc = editBlock(doc, 'n3', { expr: 'time' });
  doc = editBlock(doc, 'n4', { minutes: 1 });
  doc = addLink(doc, 'n1', 'n2', 'signal');
  doc = addLink(doc, 'n2', 'n3', 'signal');
  doc = addLink(doc, 'n3', 'n4', 'flow');
  const run = execute(doc);
  assert.deepEqual(run.issues, []);
  assert.equal(run.run!.span, 19 * MINUTE);
  assert.equal(run.run!.wait, 5 * MINUTE);
  assert.equal(run.values.get('n3'), 6);
  const fast = editBlock(doc, 'n3', { capacity: 2 });
  assert.equal(execute(fast).run!.span, 13 * MINUTE);
  const changed = editBlock(doc, 'n1', { symbol: 'weight', value: 2 });
  assert.equal(changed.blocks[1].expr, 'weight * 2');
  assert.equal(execute(changed).run!.span, 13 * MINUTE);
  assert.equal(checkBlueprint(remove(doc, new Set(['n1']))).issues[0].code, 'undefined');
  const pair = duplicate(doc, new Set(['n1', 'n2']));
  assert.equal(pair.selected.length, 2);
  assert.equal(execute(pair.doc).values.get(pair.selected[1]), 6);
  assert.deepEqual(parseBlueprint(JSON.parse(JSON.stringify(doc))), doc);
  assert.equal(doc.blocks[1].expr, 'mass * 2');
});
test('branch expressions, multiple visits and exit conditions produce distinct case traces', () => {
  let doc = chain('source', 'station', 'station', 'sink');
  doc.count = 4;
  doc.cadence = 60;
  doc = addLink(doc, 'n1', 'n2', 'flow');
  doc = addLink(doc, 'n2', 'n3', 'flow', 'n % 2 == 0');
  doc = addLink(doc, 'n2', 'n4', 'flow', 'n % 2 != 0');
  doc = addLink(doc, 'n3', 'n3', 'flow', 'visit < 2');
  doc = addLink(doc, 'n3', 'n4', 'flow', 'visit == 2');
  const run = execute(doc);
  assert.equal(run.run!.log.variants.length, 2);
  assert.equal(run.counts.get('n3'), 4);
  assert.equal(run.counts.get('n4'), 4);
  assert.equal(run.run!.log.events.length, 8);
  assert.deepEqual(execute(arrange(doc)).run, run.run);
  const stuck = structuredClone(doc);
  stuck.links.at(-1)!.weight = '0';
  stuck.links[3].weight = '1';
  assert.equal(execute(stuck).issues[0].code, 'loop');
  assert.equal(execute(stuck).run, null);
  assert.equal(execute(remove(doc, new Set([doc.links.at(-1)!.id]))).issues[0].code, 'noExit');
  const bad = editBlock(doc, 'n3', { expr: '1 / (2-n)' });
  assert.deepEqual(execute(bad).issues[0], { code: 'nonFinite', detail: '', id: 'n3', caseNumber: 2 });
});
test('enforce port types, single parent and acyclic numeric dependencies', () => {
  let doc = chain('group', 'group', 'input', 'formula', 'formula', 'station');
  assert.equal(linkIssue(doc, 'n3', 'n6', 'flow'), 'ports');
  doc = addLink(doc, 'n1', 'n2', 'part');
  doc = addLink(doc, 'n1', 'n3', 'part');
  assert.equal(linkIssue(doc, 'n2', 'n1', 'part'), 'cycle');
  assert.equal(linkIssue(doc, 'n2', 'n3', 'part'), 'parent');
  doc = addLink(doc, 'n4', 'n5', 'signal');
  assert.equal(linkIssue(doc, 'n5', 'n4', 'signal'), 'cycle');
  assert.equal(linkIssue(doc, 'n4', 'n5', 'signal'), 'duplicateLink');
  assert.throws(() =>
    parseBlueprint({ ...doc, links: [{ id: 'e1', from: 'x', to: 'n2', kind: 'part', weight: '1' }] }),
  );
  assert.throws(() => parseBlueprint({ ...doc, blocks: [doc.blocks[0], doc.blocks[0]] }));
});
test('mined routes support starts, alternate endings and rework, without mutating the input log', () => {
  const project = newProject('Loads', 'csv', [
    { caseId: 'one', activity: 'A', start: 0, end: MINUTE },
    { caseId: 'two', activity: 'B', start: MINUTE, end: 2 * MINUTE },
    { caseId: 'two', activity: 'A', start: 2 * MINUTE, end: 3 * MINUTE },
    { caseId: 'three', activity: 'A', start: 3 * MINUTE, end: 4 * MINUTE },
    { caseId: 'three', activity: 'B', start: 4 * MINUTE, end: 5 * MINUTE },
  ]);
  for (const p of [project, exampleProject('bakery', 'Bakery'), exampleProject('mine', 'Mine')]) {
    const input = structuredClone(p.events);
    const doc = fromLog(
      discover(p.events),
      p,
      names,
      (n) => n,
      () => 'machine',
    );
    const result = execute(doc);
    assert.deepEqual(result.issues, []);
    assert.equal(result.run!.log.cases.length, doc.count);
    assert.deepEqual(result.run, execute(doc).run);
    assert.deepEqual(input, p.events);
    assert.ok(doc.blocks.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y)));
  }
});

test('edits undo together and branching from history clears redo without changing its saved model', async () => {
  const { initialHistory, revise, travel } = await import('../src/twin/history');
  const src = chain('station', 'station');
  const step = revise(initialHistory(src), addLink(src, 'n1', 'n2', 'flow'));
  const back = travel(step, 'undo');
  assert.equal(back.now.links.length, 0);
  assert.equal(travel(back, 'redo').now.links.length, 1);
  const alt = revise(back, editBlock(src, 'n1', { minutes: 3 }));
  assert.equal(travel(alt, 'redo').now.links.length, 0);
  assert.equal(src.blocks[0].minutes, 5);
});

test('a drawing can start without any events, while old Studio projects keep their original format', async () => {
  const { designProject, projectJson, parseProject } = await import('../src/domain/project');
  const isolated = designProject('Site');
  assert.deepEqual(parseProject(projectJson(isolated)), isolated);
  assert.equal(isolated.events.length, 0);
  const old = exampleProject('bakery', 'Bakery');
  assert.equal(old.format, 'openegiz.studio/1');
  assert.deepEqual(parseProject(projectJson(old)), old);
  assert.throws(() => parseProject(JSON.stringify({ ...isolated, format: 'openegiz.studio/1' })));
  assert.throws(() => parseProject(JSON.stringify({ ...isolated, events: old.events })));
  assert.throws(() => parseProject(JSON.stringify({ ...old, events: [] })));
});

test('parameter study keeps the reference, isolates failed runs and never mutates the draft', async () => {
  const { factors, sample, vary, inputs } = await import('../src/twin/study');
  let doc = chain('input', 'formula');
  doc = editBlock(doc, 'n2', { expr: '10/x1' });
  doc = addLink(doc, 'n1', 'n2', 'signal');
  const input = factors(doc)[0];
  assert.deepEqual(inputs(input, -2, 2, 3), [-2, 0, 1, 2]);
  assert.equal(sample(doc, input, -2, 'formula:n2').result, -5);
  assert.equal(sample(doc, input, 0, 'formula:n2').issue?.code, 'nonFinite');
  assert.equal(sample(doc, input, 2, 'formula:n2').result, 5);
  assert.equal(doc.blocks[0].value, 1);
  assert.throws(() => vary(doc, input, Infinity));
  const queue = chain('station');
  queue.cadence = 2;
  queue.count = 3;
  const slots = factors(queue)[0];
  assert.deepEqual(inputs(slots, 1, 3, 6), [1, 2, 3]);
  assert.equal(sample(queue, slots, 1, 'cycle').result, 8 * MINUTE);
  assert.equal(sample(queue, slots, 3, 'cycle').result, 5 * MINUTE);
});

test('saved assemblies recursively include members and inputs, rebind symbols on insertion and keep the original independent', async () => {
  const { capture, insert } = await import('../src/twin/factory');
  let doc = chain('group', 'input', 'formula', 'station', 'station');
  doc = editBlock(doc, 'n2', { symbol: 'a', value: 5 });
  doc = editBlock(doc, 'n3', { symbol: 'time', expr: 'a * 2' });
  doc = editBlock(doc, 'n4', { expr: 'time' });
  doc = addLink(doc, 'n1', 'n4', 'part');
  doc = addLink(doc, 'n3', 'n4', 'signal');
  doc = addLink(doc, 'n2', 'n3', 'signal');
  doc = addLink(doc, 'n4', 'n5', 'flow');
  const part = capture(doc, ['n1'], 'Heater');
  assert.equal(part.blocks.length, 4);
  assert.equal(part.links.length, 3);
  const copy = insert(doc, part);
  assert.equal(copy.doc.blocks.length, 9);
  assert.equal(copy.doc.links.length, 7);
  const changed = editBlock(copy.doc, copy.selected[1], { value: 6 });
  const result = checkBlueprint(changed);
  assert.equal(result.values.get('n4'), 10);
  assert.equal(result.values.get(copy.selected[3]), 12);
  const standalone = insert(blank('Other'), part);
  assert.equal(execute(standalone.doc).run!.log.nodes.get('station')!.service, 10 * MINUTE);
});

test('sampled equations integrate the Example Oven profile and expose the last sample for parameter studies', async () => {
  const { energyModel } = await import('../src/twin/energy');
  const { sample, factors } = await import('../src/twin/study');
  const doc = energyModel((en) => en);
  const result = execute(doc);
  assert.deepEqual(result.issues, []);
  assert.equal(result.run, null);
  const readings = result.series.get('n3')!;
  assert.equal(readings.length, 16);
  // The first two hours run at 40% of 12 kW, six hours at full power.
  const kwh = 2 * 12 * 0.4 + 6 * 12;
  assert.ok(Math.abs(readings.at(-1)! - kwh) < 1e-8);
  assert.ok(Math.abs(result.series.get('n5')!.at(-1)! - kwh * 25) < 1e-8);
  const price = factors(doc).find((f) => f.block === 'n4')!;
  assert.ok(Math.abs(sample(doc, price, 30, 'formula:n5').result! - kwh * 30) < 1e-8);
  const invalid = editBlock(doc, 'n2', { expr: 'power/(n-4)' });
  assert.equal(execute(invalid).issues[0].caseNumber, 4);
  assert.equal(execute(invalid).series.size, 0);
});

test('an archived run is reproduced from its executed graph, independent of draft edits', async () => {
  const { parseProject, projectJson } = await import('../src/domain/project');
  const model = chain('station');
  const recorded = execute(model).run!.log.events;
  const project = newProject('Sample run', 'twin', recorded, { executed: { engine: 'graph-1', model } });
  project.drawing = editBlock(model, 'n1', { capacity: 2, minutes: 7 });
  assert.deepEqual(parseProject(projectJson(project)), project);
  project.events[0].resource = 'Other';
  assert.throws(() => parseProject(projectJson(project)), { code: 'differentRun' });
});
