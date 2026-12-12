import test from 'node:test';
import assert from 'node:assert/strict';
import { MINUTE } from '../src/domain/examples';
import { newProject, designProject, parseProject, projectFormat, projectJson } from '../src/domain/project';
import { checkBlueprint, execute } from '../src/twin/engine';
import { compile } from '../src/twin/expression';
import { capture, duplicate, insert } from '../src/twin/factory';
import { extrema, intervals } from '../src/twin/intervals';
import {
  blank,
  continuous,
  editBlock,
  newBlock,
  addLink,
  parseBlueprint,
  linkIssue,
  type Blueprint,
  type Clock,
} from '../src/twin/model';
import { inputAt } from '../src/twin/ode';
import { factors, sample } from '../src/twin/study';
import { physicalExample, type PhysicalExample } from '../src/twin/physics';

const example = (kind: PhysicalExample = 'oven') => physicalExample((en) => en, kind);
function near(v: number, expected: number, margin = 1e-8) {
  assert.ok(Math.abs(v - expected) <= margin, v + ' differs from ' + expected + ' by more than ' + margin);
}
function scalar(expr: string, options: Partial<Clock> = {}) {
  const doc = continuous(blank('Initial value problem'), {
    duration: 1,
    maxStep: 0.1,
    samples: 11,
    ...options,
  });
  doc.blocks.push({ ...newBlock(doc, 'state', 'X', 0, 0), value: 1, expr, symbol: 'x' });
  return doc;
}
function run(doc: Blueprint) {
  const out = execute(doc);
  assert.deepEqual(out.issues, []);
  assert.ok(out.trajectory);
  return { ...out, trajectory: out.trajectory };
}

test('thermal balance matches the analytic heating and cooling curve at every reported time', () => {
  const doc = example();
  const check = checkBlueprint(doc);
  assert.equal(check.values.get('n1'), 20);
  assert.equal(check.rates.get('n1'), 6);
  assert.equal(check.rates.get('n3'), 0.3);
  const { trajectory, series } = run(doc);
  assert.equal(trajectory.times.length, 241);
  assert.equal(trajectory.times[0], 0);
  assert.equal(trajectory.times.at(-1), 120);
  assert.equal(trajectory.stats.accepted, 40);
  for (const [i, time] of trajectory.times.entries()) {
    const expected =
      20 + 225 * (1 - Math.exp(-Math.min(time, 45) / 37.5)) * Math.exp(-Math.max(0, time - 45) / 37.5);
    near(series.get('n1')![i], expected, 2e-6);
    near(series.get('n2')![i], time < 45 ? 18 : 0);
    near(series.get('n3')![i], (18 * Math.min(time, 45)) / 60);
  }
});
test('time profiles split integration and use the correct sides of a jump, even between reports', () => {
  const profile = {
    mode: 'hold' as const,
    points: [
      { time: 0.13, value: 2 },
      { time: 0.47, value: 0 },
      { time: 1, value: 999 },
    ],
  };
  assert.equal(inputAt(4, profile, 0.13, true), 4);
  assert.equal(inputAt(4, profile, 0.13), 2);
  assert.equal(inputAt(4, { ...profile, mode: 'linear' }, 0.065), 3);
  for (const method of ['rk4', 'adaptive'] as const) {
    let doc = scalar('u', { maxStep: 1, samples: 3, method });
    doc.blocks.push({ ...newBlock(doc, 'input', 'Load', 0, 0), symbol: 'u', value: 4, profile });
    doc = addLink(doc, 'n2', 'n1', 'signal');
    const { series, trajectory } = run(doc);
    assert.deepEqual(trajectory.times, [0, 0.13, 0.47, 0.5, 1]);
    assert.deepEqual(series.get('n2'), [4, 2, 0, 0, 999]);
    near(series.get('n1')!.at(-1)!, 1 + 0.13 * 4 + 0.34 * 2);
    const ramp = run(
      editBlock(doc, 'n2', { profile: { mode: 'linear', points: [{ time: 0.9, value: 0 }] } }),
    );
    near(ramp.series.get('n1')!.at(-1)!, 1 + (4 * 0.9) / 2);
  }
});
test('coupled states are simultaneous and independent of block ordering and report density', () => {
  const doc = example('oscillator');
  const { series, trajectory } = run(doc);
  const omega = 2,
    zeta = 0.12,
    w = omega * Math.sqrt(1 - zeta * zeta);
  for (const [i, t] of trajectory.times.entries()) {
    const a = Math.exp(-zeta * omega * t);
    near(series.get('n1')![i], a * (Math.cos(w * t) + ((zeta * omega) / w) * Math.sin(w * t)), 2e-6);
    near(series.get('n2')![i], ((-a * omega ** 2) / w) * Math.sin(w * t), 3e-6);
  }
  assert.ok(trajectory.stats.rejected > 0);
  const reverse = run({ ...doc, blocks: doc.blocks.slice().reverse() });
  assert.deepEqual(reverse.series, series);
  const sparse = run(continuous(doc, { samples: 21 }));
  assert.equal(sparse.trajectory.stats.accepted, trajectory.stats.accepted);
  for (const id of ['n1', 'n2'])
    assert.deepEqual(
      sparse.series.get(id),
      series.get(id)!.filter((_, i) => i % 20 === 0),
    );
  assert.deepEqual(run(doc).series, series);
});
test('RK4 converges at fourth order and adaptive tolerance controls the local estimate', () => {
  function exponential(options: Partial<Clock>) {
    const r = run(scalar('x', options));
    return { error: Math.abs(r.series.get('n1')!.at(-1)! - Math.E), steps: r.trajectory.stats.accepted };
  }
  const a = exponential({ method: 'rk4', maxStep: 0.1 }),
    b = exponential({ method: 'rk4', maxStep: 0.05 });
  assert.equal(a.steps, 10);
  assert.equal(b.steps, 20);
  assert.ok(a.error / b.error > 14 && a.error / b.error < 17);
  const loose = exponential({ maxStep: 1, relative: 1e-3, absolute: 1e-6 });
  const strict = exponential({ maxStep: 1, relative: 1e-10, absolute: 1e-12 });
  assert.ok(loose.error > strict.error * 100 && loose.steps < strict.steps);
  assert.ok(strict.error < 1e-8);
});
test('feedback through a state is legal, algebraic loops and hidden dependencies are rejected', () => {
  let doc = scalar('force');
  doc.blocks.push({ ...newBlock(doc, 'formula', 'Force', 0, 0), symbol: 'force', expr: '-x' });
  assert.ok(checkBlueprint(doc).issues.some((f) => f.code === 'undefined' && f.detail === 'x'));
  doc = addLink(doc, 'n1', 'n2', 'signal');
  doc = addLink(doc, 'n2', 'n1', 'signal');
  near(run(doc).series.get('n1')!.at(-1)!, Math.exp(-1), 1e-6);
  doc.blocks.push({ ...newBlock(doc, 'formula', 'Response', 0, 0), expr: 'force' });
  doc = addLink(doc, 'n2', 'n3', 'signal');
  assert.equal(linkIssue(doc, 'n3', 'n2', 'signal'), 'cycle');
  for (const expr of ['prev', 'n', 'step', 'visit', 'base', 'noSuchSignal']) {
    assert.ok(
      checkBlueprint(editBlock(doc, 'n1', { expr })).issues.some(
        (f) => f.code === 'undefined' && f.detail === expr,
      ),
    );
    assert.ok(
      checkBlueprint(editBlock(doc, 'n2', { expr })).issues.some(
        (f) => f.code === 'undefined' && f.detail === expr,
      ),
    );
  }
  near(run(scalar('cos(t)')).series.get('n1')!.at(-1)!, 1 + Math.sin(1), 1e-7);
  near(compile('log(exp(1)) + sin(0) + tan(0)', true).read(new Map()), 1);
  assert.throws(() => compile('sin(t)'));
  assert.throws(() => compile('Math.sin(t)', true));
});
test('bad dynamics terminate with time and component context and no partial series', () => {
  const broken = execute(scalar('if(t > 0.5, 1/0, 1)'));
  assert.equal(broken.issues[0].code, 'nonFinite');
  assert.equal(broken.issues[0].id, 'n1');
  assert.ok(broken.issues[0].time! > 0.5);
  assert.equal(broken.issues[0].caseNumber, undefined);
  assert.equal(broken.series.size, 0);
  assert.equal(execute(scalar('1', { method: 'rk4', maxStep: 1e-7 })).issues[0].code, 'solverLimit');
  assert.equal(execute({ ...scalar('x'), start: 7258118400000 }).issues[0].code, 'timeRange');
  assert.equal(execute(scalar('exp(1000)')).issues[0].code, 'nonFinite');
});
test('clock, profile and derivative formats cannot silently fall back to sampled equations', () => {
  const doc = example();
  assert.deepEqual(parseBlueprint(doc), doc);
  assert.throws(() => parseBlueprint({ ...doc, format: 'openegiz.twin/1' }));
  assert.throws(() => parseBlueprint({ ...doc, format: 'openegiz.twin/1', clock: undefined }));
  assert.throws(() => parseBlueprint({ ...doc, clock: undefined }));
  for (const settings of [
    { duration: 0 },
    { maxStep: 0 },
    { method: 'random' },
    { relative: 0 },
    { unit: 'day' },
    { samples: 4002 },
  ]) {
    assert.throws(() => parseBlueprint({ ...doc, clock: { ...doc.clock, ...settings } }));
  }
  for (const times of [[0], [1, 1], [2, 1], [-1], []]) {
    assert.throws(() =>
      parseBlueprint(
        editBlock(doc, 'n2', {
          profile: { mode: 'hold', points: times.map((time) => ({ time, value: 1 })) },
        }),
      ),
    );
  }
  assert.throws(() => parseBlueprint(editBlock(doc, 'n1', { profile: doc.blocks[1].profile })));
  const project = designProject('Thermal', doc);
  assert.equal(project.format, 'openegiz.studio/3');
  assert.deepEqual(parseProject(projectJson(project)), project);
  assert.throws(() => parseProject(projectJson({ ...project, format: 'openegiz.studio/2' })));
  assert.equal(projectFormat({ parts: [doc] }), 'openegiz.studio/3');
  assert.equal(projectFormat({ versions: [{ name: 'V', at: 10, model: doc }] }), 'openegiz.studio/3');
});
test('renaming, capturing and duplicating coupled states preserve self references and links', () => {
  const doc = editBlock(example('oscillator'), 'n2', { symbol: 'speed' });
  assert.equal(doc.blocks[0].expr, 'speed');
  assert.match(doc.blocks[1].expr, /omega \* speed$/);
  const part = capture(doc, ['n1'], 'System');
  assert.equal(part.blocks.length, 4);
  const copy = duplicate(part, new Set(part.blocks.map((b) => b.id)));
  const { series } = run(copy.doc);
  assert.deepEqual(series.get('n1'), series.get('n5'));
  assert.deepEqual(series.get('n2'), series.get('n6'));
  assert.throws(() => insert(example(), part));
  assert.deepEqual(insert(blank('New'), part).doc.clock, part.clock);
});
test('a physical signal can route process cases at exact releases, independent of chart samples', () => {
  const doc = example('inspection');
  const a = run(doc);
  assert.deepEqual(
    a.run!.log.variants.map((v) => v.cases.length),
    [18, 6],
  );
  const sparse = continuous(doc, { samples: 2 });
  const b = run(sparse);
  assert.equal(b.trajectory.times.length, 3);
  assert.deepEqual(a.run!.log.events, b.run!.log.events);
  assert.equal(execute(continuous(doc, { duration: 110 })).issues[0].code, 'horizon');
  const project = newProject('Inspections', 'twin', a.run!.log.events, {
    executed: { engine: 'continuous-1', model: doc },
  });
  assert.deepEqual(parseProject(projectJson(project)), project);
  assert.throws(() => parseProject(projectJson({ ...project, executed: { engine: 'graph-1', model: doc } })));
  const other = editBlock(doc, 'n2', { value: 0 });
  assert.throws(() =>
    parseProject(projectJson({ ...project, executed: { engine: 'continuous-1', model: other } })),
  );
});
test('studies vary initial conditions and heater power without modifying the reference', () => {
  const doc = example();
  const params = factors(doc);
  const heat = params.find((p) => p.block === 'n2')!;
  const initial = params.find((p) => p.block === 'n1')!;
  near(sample(doc, heat, 9, 'formula:n3').result!, 6.75);
  near(sample(doc, heat, 9, 'max:n1').result!, 20 + 112.5 * (1 - Math.exp(-45 / 37.5)), 2e-6);
  near(sample(doc, initial, 0, 'min:n1').result!, 0);
  assert.deepEqual(doc, example());
});
test('intervals use interpolated crossings, cover the run once and replay on import', () => {
  const doc = example();
  const threshold = { state: 'n1', limit: 140, above: 'Hot', below: 'Cold' };
  const events = intervals(doc, run(doc), threshold);
  assert.deepEqual(
    events.map((e) => e.activity),
    ['Cold', 'Hot', 'Cold'],
  );
  near((events[0].end! - doc.start) / MINUTE, -37.5 * Math.log(1 - 120 / 225), 0.002);
  assert.equal(events[1].start, events[0].end);
  assert.equal(events[1].end, events[2].start);
  assert.equal(events[2].end, doc.start + 120 * MINUTE);
  const project = newProject('Crossings', 'twin', events, {
    executed: { engine: 'continuous-1', model: doc, threshold },
  });
  assert.deepEqual(parseProject(projectJson(project)), project);
  events[1].end!++;
  assert.throws(() => parseProject(projectJson(project)));
  assert.throws(() => intervals(doc, run(doc), { ...threshold, state: 'n2' }));
  const simple = scalar('1');
  assert.equal(intervals(simple, run(simple), { ...threshold, limit: 2 }).length, 1);
  assert.equal(intervals(simple, run(simple), { ...threshold, limit: 1 })[0].activity, 'Hot');
});
test('event times are independent of chart density and detect two crossings within one RK4 step', () => {
  const pulse = scalar('4 - 8*t', { method: 'rk4', maxStep: 1, samples: 2 });
  const output = run(pulse);
  near(output.series.get('n1')![1], 1);
  const rule = { state: 'n1', limit: 1.75, above: 'A', below: 'B' };
  const events = intervals(pulse, output, rule);
  assert.deepEqual(
    events.map((e) => e.end! - pulse.start),
    [15000, 45000, 60000],
  );
  near(extrema(output, 'n1').max, 2);
  near(extrema(output, 'n1').maxTime, 0.5);
  assert.equal(intervals(pulse, output, { ...rule, limit: 2 }).length, 1);
  const doc = example();
  const sparse = continuous(doc, { samples: 2 });
  const hot = { ...rule, limit: 140 };
  const expected = intervals(doc, run(doc), hot);
  assert.deepEqual(intervals(sparse, run(sparse), hot), expected);
  near(expected[0].end! - doc.start, -37.5 * Math.log(1 - 120 / 225) * MINUTE, 1);
  const machine = example('oscillator');
  const sparseOsc = continuous(machine, { samples: 2 });
  assert.deepEqual(extrema(run(machine), 'n1'), extrema(run(sparseOsc), 'n1'));
  assert.deepEqual(
    intervals(machine, run(machine), { ...rule, limit: 0 }),
    intervals(sparseOsc, run(sparseOsc), { ...rule, limit: 0 }),
  );
});

test('hybrid releases convert minutes to model seconds for station service', () => {
  let doc = scalar('0.1', { unit: 's', duration: 120, maxStep: 2, samples: 2 });
  doc.count = 3;
  doc.cadence = 1;
  doc.blocks.push({ ...newBlock(doc, 'station', 'Process', 0, 0), expr: 'x' });
  doc = addLink(doc, 'n1', 'n2', 'signal');
  const run1 = run(doc).run!;
  assert.deepEqual(
    run1.log.events.map((e) => (e.end! - e.start) / MINUTE),
    [1, 7, 13],
  );
  assert.equal(run1.log.events[2].start, doc.start + 8 * MINUTE);
});
test('a case reads a held input at its actual millisecond release time', () => {
  let doc = continuous(blank('Clock'), { unit: 's', duration: 1, maxStep: 0.2, samples: 10 });
  doc.count = 2;
  doc.cadence = 0.001663;
  doc.blocks.push({
    ...newBlock(doc, 'input', 'Load', 0, 0),
    symbol: 'load',
    value: 1,
    profile: { mode: 'hold', points: [{ time: 0.1, value: 2 }] },
  });
  doc.blocks.push({ ...newBlock(doc, 'station', 'Press', 0, 0), expr: 'load', capacity: 2 });
  doc = addLink(doc, 'n1', 'n2', 'signal');
  const second = run(doc).run!.log.events[1];
  assert.equal(second.start - doc.start, 100);
  assert.equal(second.end! - second.start, 2 * MINUTE);
});
