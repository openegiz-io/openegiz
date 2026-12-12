import test from 'node:test';
import assert from 'node:assert/strict';
import { readTable } from '../src/domain/csv';
import { deriveCycles, stateHistory } from '../src/domain/telemetry';
import { discover } from '../src/domain/mining';

const headers = 'time,thing_id,feature,value_str\n';
function rows(resource: string, states: string[]) {
  return states.map(
    (name, i) =>
      '2026-10-09 05:00:' + String(i).padStart(2, '0') + '.123456+05,' + resource + ',state,' + name,
  );
}
test('state imports parse PostgreSQL timestamps, collapse readings, and split complete cycles by Twin', () => {
  const states = [
    'loading',
    'haul',
    'loading',
    'loading',
    'haul',
    'wait',
    'dump',
    'loading',
    'returning',
    'loading',
    'haul',
  ];
  const input = [...rows('B', states), ...rows('A', states), '2026-10-09 05:00:00+05,A,voltage,'];
  const history = stateHistory(readTable(headers + input.reverse().join('\n')))!;
  assert.equal(history.readings.size, 2);
  assert.equal(history.suggestedStart, 'loading');
  assert.equal(history.samples, 22);
  assert.equal(history.suggestedGap, 10);
  const { events, cycles, derivation } = deriveCycles(history, 'loading', ['wait'], 10);
  assert.equal(cycles, 4);
  assert.equal(derivation.twins, 2);
  assert.equal(events.length, 10);
  const log = discover(events);
  assert.equal(log.variants.length, 2);
  assert.equal(log.start, Date.parse('2026-10-09T00:00:02.123Z'));
  assert.equal(log.nodes.get('dump')?.wait, 1000);
  assert.equal(log.nodes.get('loading')?.durations[0], 2000);
  assert.equal(log.nodes.get('loading')?.peak, 2);
  for (const trace of log.cases) assert.equal(new Set(trace.events.map((e) => e.resource)).size, 1);
});
test('do not bridge data outages, ambiguous timestamps or truncated endpoints', () => {
  const interrupted = rows('T', ['x', 'a', 'b', 'b', 'b', 'a', 'b', 'a']).filter((_, i) => i !== 3);
  const history = stateHistory(readTable(headers + interrupted.join('\n')))!;
  assert.equal(deriveCycles(history, 'a', [], 0).cycles, 2);
  const derived = deriveCycles(history, 'a', [], 1);
  assert.equal(derived.cycles, 1);
  assert.equal(derived.derivation.breaks, 1);
  assert.throws(() => deriveCycles(history, 'x', [], 1), { code: 'noCycles' });
  assert.throws(() => deriveCycles(history, 'a', ['a'], 1), { code: 'invalidModel' });
  assert.throws(() => stateHistory(readTable(headers + [...interrupted, ...rows('T', ['y'])].join('\n'))), {
    code: 'ambiguousState',
  });
  assert.throws(() => stateHistory(readTable(headers + '2026-05-18 00:00:00+00,A,capacity,')), {
    code: 'noStates',
  });
  assert.equal(stateHistory(readTable('timestamp,activity,case_id\n2026-01-01T00:00,X,1')), null);
});
