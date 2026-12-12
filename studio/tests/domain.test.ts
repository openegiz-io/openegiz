import assert from 'node:assert/strict';
import test from 'node:test';
import { mapTable, readTable, writeCsv } from '../src/domain/csv';
import { bakery, bakeryFollowUp, generate, lineSchema } from '../src/domain/examples';
import { checkSize, edgeKey, MAX_EVENTS, percentile, type LogEvent } from '../src/domain/log';
import { discover, firstDifference, selectCases } from '../src/domain/mining';
import { exampleProject, parseProject, projectJson, sameLog, nextPeriod } from '../src/domain/project';
import { draftLine, lineLoad } from '../src/domain/line';
import { inferModel, simulate, validateAgainst } from '../src/domain/simulation';

const e = (
  caseId: string,
  activity: string,
  start: number,
  end: number | null,
  resource?: string,
): LogEvent => ({ caseId, activity, start, end, ...(resource ? { resource } : {}) });
function csv(text: string) {
  const t = readTable(text);
  return mapTable(t, t.mapping);
}

test('UTF-8 CSV, delimiters, mapped aliases, escaped names, offsets and milliseconds', () => {
  const log = csv(
    '\ufeffПартия;Операция;Начало;Конец;Ресурс\r\nA;"Load; \"вижу\"";2026-06-07T02:12:02.132+05:00;2026-06-06 21:13;Unit 1'.replace(
      '"вижу"',
      '""вижу""',
    ),
  );
  assert.deepEqual(log, [
    e('A', 'Load; "вижу"', Date.UTC(2026, 5, 6, 21, 12, 2, 132), Date.UTC(2026, 5, 6, 21, 13), 'Unit 1'),
  ]);
  assert.deepEqual(csv(writeCsv(log)), log);
  const withFormula = writeCsv([e('B', '=1+1', 0, 1)]);
  assert.ok(withFormula.includes("'=1+1"));
  const table = readTable('a\tb\tc\nx\t2026-12-01T00:00:00Z\ty');
  const mapped = mapTable(table, { caseId: 0, start: 1, activity: 2, end: -1, resource: -1 });
  assert.equal(mapped[0].end, null);
  assert.equal(mapped[0].activity, 'y');
});

test('invalid dates, shifted rows and ambiguous mapping fail before mining', () => {
  const h = 'case_id,activity,start,end\n';
  assert.throws(() => csv(h + 'a,X,2026-02-30T00:00Z,2026-03-01T00:00Z'), { code: 'invalidRow', line: 2 });
  assert.throws(() => csv(h + 'a,X,2026-02-28T00:00Z,2025-01-01T00:00Z'), { code: 'invalidRow', line: 2 });
  assert.throws(() => csv(h + 'a,X,2026-02-28T00:00Z,,'), { code: 'invalidRow', line: 2 });
  assert.throws(() => csv('case_id,activity,foo\na,b,1'), { code: 'headers' });
  assert.throws(() => csv('case_id,activity,activity,start\na,b,b,t'), { code: 'headers' });
  assert.throws(() => csv(''), { code: 'empty' });
  assert.throws(() => checkSize(Array(MAX_EVENTS + 1).fill(e('a', 'b', 0, 1))), { code: 'size' });
  assert.throws(() => checkSize(Array.from({ length: 61 }, (_, i) => e('a', String(i), i, i + 1))), {
    code: 'tooManyActivities',
  });
});

test('directly-follows graph counts loops, complete cases, waits and resources without mutating source', () => {
  const events = [
    e('b', 'X', 6, 7),
    e('a', 'X', 1, 2, 'one'),
    e('b', 'Y', 1, 6, 'one'),
    e('a', 'X', 5, 7, 'two'),
    e('a', 'Y', 8, 10, 'three'),
  ];
  const copy = structuredClone(events);
  const log = discover(events);
  assert.deepEqual(events, copy);
  assert.equal(log.cases.length, 2);
  assert.equal(log.nodes.get('X')?.peak, 2);
  assert.equal(log.nodes.get('X')?.cases.size, 2);
  assert.equal(log.nodes.get('X')?.wait, 1.5);
  assert.equal(log.edges.get(edgeKey('X', 'X'))?.count, 1);
  assert.equal(log.edges.get(edgeKey('Y', 'X'))?.gaps[0], 0);
  assert.equal(log.variants.length, 2);
  assert.deepEqual(log.variants[0].route, ['Y', 'X']);
  assert.equal(log.overlaps, 0);
  assert.equal(log.cycle, 7.5);
  assert.equal(log.mostWait?.name, 'X');
  assert.equal(log.totalWait, 4);
  assert.equal(log.gapByEvent.get(events[4]), 1);
  assert.equal(selectCases(log, null, 'two', null)?.events.length, 3);
  assert.equal(selectCases(log, log.variants[0].id, null, null)?.cases.length, 1);
  assert.equal(selectCases(log, null, 'two', log.variants[1].id), null);
  assert.equal(firstDifference(['X', 'Y'], ['X']), 1);
  assert.equal(firstDifference(['X'], ['X']), -1);
  assert.equal(percentile([4, 1, 2, 3], 0.5), 2.5);
  assert.equal(percentile([], 0.9), null);
});

test('tie order and names are data, not dictionary keys or separators', () => {
  const log = discover([
    e('__proto__', 'a/b', 1, 1),
    e('__proto__', 'constructor', 1, 8),
    e('x', 'a', 2, 3),
    e('x', 'b/constructor', 3, 4),
  ]);
  assert.equal(log.variants.length, 2);
  assert.equal(log.nodes.get('a/b')?.service, 0);
  assert.equal(log.nodes.get('constructor')?.peak, 1);
  assert.equal(log.cases[0].events[1].activity, 'constructor');
  assert.equal(simulate(log, inferModel(log)).log.cases.length, 2);
});

test('start-only events and overlapping tasks are inspectable, excluded from FIFO calibration', () => {
  const instant = discover([e('a', 'X', 0, null), e('a', 'Y', 2, null)]);
  assert.equal(instant.nodes.get('X')?.service, null);
  assert.deepEqual(instant.edges.get(edgeKey('X', 'Y'))?.delays, [2]);
  assert.equal(instant.nodes.get('Y')?.wait, null);
  assert.throws(() => simulate(instant, inferModel(instant)), { code: 'missingDuration' });
  const log = discover([e('a', 'X', 0, 9), e('a', 'Y', 2, 3), e('a', 'Z', 4, 5)]);
  assert.equal(log.overlaps, 2);
  assert.equal(log.cycle, 9);
  assert.throws(() => simulate(log, inferModel(log)), { code: 'overlap' });
});

test('calendar orders arrivals across cases rather than processing each case to completion', () => {
  const log = discover([e('A', 'X', 0, 20), e('A', 'Y', 20, 27), e('B', 'Y', 10, 24), e('C', 'Y', 25, 27)]);
  const model = inferModel(log);
  model.stations[1].capacity = 1;
  const run = simulate(log, model);
  assert.deepEqual(
    run.log.events.map((e) => [e.caseId, e.start, e.end]),
    [
      ['A', 0, 20],
      ['B', 10, 24],
      ['A', 24, 31],
      ['C', 31, 33],
    ],
  );
  assert.equal(run.wait, 10 / 3);
  assert.equal(run.cycle, (31 + 14 + 8) / 3);
  assert.equal(run.span, 33);
  assert.equal(run.completedWithin, 1);
  assert.equal(run.log.cycle, (31 + 14 + 2) / 3);
  assert.deepEqual(run.waits.get('Y'), [0, 4, 6]);
  assert.deepEqual(run, simulate(log, model));
  assert.throws(() => simulate(log, { ...model, stations: [] }), { code: 'invalidModel' });
});

test('every reference example recovers its baseline, and intervention remains isolated', () => {
  for (const id of ['bakery', 'mine'] as const) {
    const project = exampleProject(id, id);
    const log = discover(project.events);
    const model = inferModel(log);
    const base = simulate(log, model);
    assert.equal(base.cycle, log.cycle);
    assert.equal(base.span, log.span);
    assert.ok(sameLog(base.log.events, project.events));
    const scenario = structuredClone(model);
    scenario.stations.find((s) => s.activity === log.mostWait!.name)!.capacity++;
    const result = simulate(log, scenario);
    assert.ok(result.cycle < base.cycle);
    assert.equal(result.log.events.length, base.log.events.length);
    assert.deepEqual(
      result.log.variants.map((v) => v.id),
      log.variants.map((v) => v.id),
    );
    assert.deepEqual(
      validateAgainst(result.log, result.log).predicted,
      validateAgainst(result.log, result.log).observed,
    );
    assert.deepEqual(base, simulate(log, model));
    assert.equal(validateAgainst(base.log, result.log).matched, log.cases.length);
    assert.ok(log.mostWait);
    assert.equal(log.mostWait.name, id === 'bakery' ? 'Baking' : 'Crushing');
  }
});

test('line builder uses seeded samples, bounds workload and enforces distinct station keys', () => {
  assert.deepEqual(generate(bakery), generate(bakery));
  assert.notDeepEqual(generate(bakery), generate({ ...bakery, seed: 33 }));
  assert.equal(
    lineSchema.safeParse({ ...bakery, stages: [bakery.stages[0], bakery.stages[0]] }).success,
    false,
  );
  assert.throws(() => generate({ ...bakery, count: 1000 }), { code: 'invalidModel' });
});

test('portable projects validate the engine, routes, station identity and holdout', () => {
  const project = exampleProject('mine', 'Test');
  const model = inferModel(discover(project.events));
  project.scenarios.push({ id: '1', name: 'trial', createdAt: 1, model });
  assert.deepEqual(parseProject(projectJson(project)), project);
  assert.throws(() => parseProject('{}'), { code: 'invalidProject' });
  assert.throws(() => parseProject(JSON.stringify({ ...project, engine: 'old' })), {
    code: 'invalidProject',
  });
  assert.throws(() => parseProject(JSON.stringify({ ...project, reference: [''] })), {
    code: 'invalidProject',
  });
  project.scenarios[0].followUp = { name: 'same', events: [...project.events].reverse() };
  assert.throws(() => parseProject(projectJson(project)), { code: 'sameLog' });
  delete project.scenarios[0].followUp;
  model.stations[0].activity = 'no such station';
  assert.throws(() => parseProject(projectJson(project)), { code: 'invalidProject' });
});

test('a follow-up shift differs from both source and prediction and retains provenance', () => {
  const project = exampleProject('bakery', 'Bakery');
  const log = discover(project.events);
  const model = inferModel(log);
  model.stations.find((station) => station.activity === 'Baking')!.capacity = 3;
  const run = simulate(log, model);
  const next = bakeryFollowUp();
  const second = discover(next.events);
  const check = validateAgainst(run.log, second);
  assert.ok(second.start > log.end);
  assert.equal(second.nodes.get('Baking')?.peak, 3);
  assert.notEqual(check.predicted.cycle, check.observed.cycle);
  assert.equal(check.matched, 42);
  const oven = validateAgainst(run.log, second, 'wait').differences.find((row) => row.activity === 'Baking')!;
  assert.equal(oven.predicted, 0);
  assert.equal(oven.observed, ((117 + 148 + 6) * 1000) / 42);
  assert.ok(log.nodes.get('Baking')!.wait! > 20 * 60_000);
  project.scenarios.push({ id: 'S1', model, name: '3 ovens', createdAt: 1, followUp: next });
  assert.deepEqual(parseProject(projectJson(project)), project);
  project.scenarios[0].followUp = { name: 'renamed.csv', events: run.log.events };
  assert.throws(() => parseProject(projectJson(project)), { code: 'sameLog' });
});

test('draft a line from measured activity durations and flag overload without filling unknown service times', () => {
  const m = 60000;
  const log = discover([
    e('a', 'Cut', 0, m * 3),
    e('a', 'Check', m * 4, m * 5),
    e('a', 'Cut', m * 6, m * 9),
    e('b', 'Cut', m * 2, m * 5),
    e('b', 'Review', m * 5, null),
  ]);
  const line = draftLine(log, ['Cut', 'Check', 'Cut']);
  assert.equal(line.cadence, 2);
  assert.deepEqual(
    line.stages.map((s) => [s.name, s.minutes, s.capacity]),
    [
      ['Cut', 3, 2],
      ['Check', 1, 1],
      ['Cut (2)', 3, 2],
    ],
  );
  assert.equal(lineLoad(line)?.limit, 0.75);
  line.stages[0].capacity = 1;
  assert.equal(lineLoad(line)?.limit, 1.5);
  assert.equal(lineLoad(line)?.service, 7);
  const incomplete = draftLine(log, ['Review']);
  assert.equal(lineLoad(incomplete), null);
  assert.equal(lineSchema.safeParse(incomplete).success, false);
});

test('the next period keeps the prescribed route even when every case deviates', () => {
  const project = exampleProject('bakery', 'Bakery');
  const source = discover(project.events);
  project.reference = ['Mixing', 'Required inspection', 'Packing'];
  const scenario = {
    name: 'More ovens',
    id: 'experiment',
    createdAt: 0,
    model: inferModel(source),
    followUp: bakeryFollowUp(),
  };
  const next = nextPeriod(project, scenario, 'Tuesday');
  assert.notEqual(next.id, project.id);
  assert.deepEqual(next.predecessor, { scenarioId: scenario.id, projectId: project.id });
  assert.equal(next.scenarios.length, 0);
  assert.deepEqual(parseProject(projectJson(next)).reference, project.reference);
  const line = draftLine(discover(next.events), next.reference!);
  assert.equal(line.stages[1].minutes, 0);
  assert.equal(source.events[0].start + 86400000, next.events[0].start);
});
