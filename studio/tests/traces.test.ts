import test from 'node:test';
import assert from 'node:assert/strict';
import { designProject, parseProject, projectJson } from '../src/domain/project';
import { execute, predictState } from '../src/twin/engine';
import { continuous } from '../src/twin/model';
import { physicalExample } from '../src/twin/physics';
import {
  readTrace,
  errorsCsv,
  interpolate,
  nearestIndex,
  residuals,
  trajectoryCsv,
} from '../src/twin/traces';

const oven = physicalExample((en) => en, 'oven');
const clock = oven.clock!;
test('elapsed and timestamped input traces use the declared time unit and strict time order', () => {
  const elapsed = readTrace('time,value\n0,20\n1.5,21', clock, oven.start);
  const utc = readTrace(
    'time_utc,T\n2026-05-18T06:00:00Z,20\n2026-05-18T08:01:30+02:00,21',
    clock,
    oven.start,
  );
  assert.equal(utc.origin, oven.start);
  assert.equal(elapsed.origin, undefined);
  assert.deepEqual(utc.points, elapsed.points);
  assert.deepEqual(readTrace('t_min;T\n0;20\n1,5;21', clock, oven.start).points, elapsed.points);
  for (const invalid of [
    'time,value\n1,12\n0,10',
    'time,value\n0,20\n0,21',
    'time,value\n0,NaN',
    'time,value\n-1,2',
    't_s,T\n1,2',
    'time,value\n1,0x10',
    'time,value\n0,20\n2026-05-18T06:01:00Z,21',
    'time_utc,T\n1,2',
    'time,value,extra\n0,2,3',
    'time,value\n0,',
    'time,value\n0,1e14',
    'time,value\n2026-02-30T00:00:00Z,12',
    'time,value\n' + Array.from({ length: 2001 }, (_, i) => i + ',1').join('\n'),
  ])
    assert.throws(() => readTrace(invalid, clock, oven.start));
});
test('model prediction at a sensor timestamp does not depend on the reporting grid', () => {
  const observations = [
    { time: 12.3, value: 80 },
    { time: 28, value: 138 },
    { time: 94.625, value: 62 },
    { time: 124, value: 0 },
  ];
  const coarse = continuous(oven, { samples: 2 });
  const regular = residuals(oven, 'n1', observations)!;
  const precise = residuals(coarse, 'n1', observations)!;
  assert.deepEqual(regular, precise);
  assert.equal(precise.rows.length, 3);
  assert.ok(Math.abs(precise.rows[0].predicted - (20 + 225 * (1 - Math.exp(-12.3 / 37.5)))) < 2e-6);
  const differences = regular.rows.map((r) => r.predicted - r.observed);
  assert.ok(Math.abs(regular.rmse - Math.sqrt(differences.reduce((s, x) => s + x * x, 0) / 3)) < 1e-12);
  assert.ok(Math.abs(regular.mae - differences.reduce((s, x) => s + Math.abs(x), 0) / 3) < 1e-12);
  assert.ok(Math.abs(regular.bias - differences.reduce((s, x) => s + x, 0) / 3) < 1e-12);
  assert.equal(errorsCsv(regular, clock).split('\n').length, 4);
  assert.equal(residuals(oven, 'n1', [observations.at(-1)!]), null);
  assert.equal(predictState(oven, 'n2', [1, 2]), null);
  assert.equal(predictState(oven, 'n1', [-1]), null);
  assert.equal(predictState(oven, 'n1', [121]), null);
  assert.equal(trajectoryCsv(coarse, execute(coarse)).split('\n').length, 4);
});
test('chart cursor interpolates only within a reference and respects a held signal', () => {
  const grid = [0, 1, 5],
    v = [10, 30, 70];
  assert.equal(nearestIndex(grid, 4.9), 2);
  assert.equal(interpolate(grid, v, 6), null);
  assert.equal(interpolate(grid, v, -1), null);
  assert.equal(interpolate(grid, v, 3), 50);
  assert.equal(interpolate(grid, v, 3, true), 30);
  assert.equal(interpolate(grid, v, 5, true), 70);
});
test('a project can carry reference parameters and measurements independently of the current draft', () => {
  const project = designProject('Comparison', oven);
  project.baseline = oven;
  project.observations = {
    symbol: 'T',
    clock: 'min',
    unit: '°C',
    origin: oven.start,
    points: [{ time: 15, value: 90 }],
  };
  assert.deepEqual(parseProject(projectJson(project)), project);
  project.observations.points.push({ time: 15, value: 91 });
  assert.throws(() => parseProject(projectJson(project)));
});
