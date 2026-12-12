import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, candidates, calibrationCsv, type FitRequest } from '../src/twin/calibration';
import { physicalExample } from '../src/twin/physics';
import { execute, predictState } from '../src/twin/engine';
import { continuous, editBlock } from '../src/twin/model';

function request(loss: number): FitRequest {
  const doc = physicalExample((en) => en, 'oven');
  const points = Array.from({ length: 15 }, (_, i) => {
    const time = i * 8;
    const rate = (60 * loss) / 180;
    return {
      time,
      value:
        20 +
        (18 / loss) * (1 - Math.exp(-Math.min(time, 45) * rate)) * Math.exp(-Math.max(0, time - 45) * rate),
    };
  });
  return {
    doc,
    state: 'n1',
    parameter: 'n4',
    low: 0.04,
    high: 0.12,
    reserve: 4,
    observations: { unit: '°C', clock: 'min', symbol: 'T', points },
  };
}

test('parameter estimation recovers a known heat loss coefficient and never edits the source', async () => {
  const input = request(0.097);
  const result = (await calibrate(input))!;
  assert.ok(Math.abs(result.best - 0.097) < 1e-5);
  assert.ok(result.after.fit.rmse < 0.002);
  assert.ok(result.after.check.rmse < 0.002);
  assert.equal(result.before.fit.rows.length, 11);
  assert.equal(result.before.check.rows.length, 4);
  assert.equal(result.atBoundary, false);
  assert.deepEqual(input, request(0.097));
  assert.deepEqual(
    candidates(input.doc, input.state).map((b) => b.symbol),
    ['loss', 'room', 'C'],
  );
  const csv = calibrationCsv(result, input.observations);
  assert.equal(csv.split('\n').length, 16);
  assert.match(csv, /check,88,T,°C/);
  const sparse = await calibrate({ ...input, doc: continuous(input.doc, { samples: 2 }) });
  assert.equal(sparse!.best, result.best);
});
test('the held segment can get worse without influencing parameter selection', async () => {
  const input = request(0.1);
  const original = (await calibrate(input))!;
  const held = input.observations.points.slice(-input.reserve);
  const truth = predictState(
    input.doc,
    input.state,
    held.map((p) => p.time),
  )!;
  held.forEach((p, i) => {
    p.value = truth[i];
  });
  const result = (await calibrate(input))!;
  assert.equal(result.best, original.best);
  assert.equal(result.before.check.rmse, 0);
  assert.ok(result.after.check.rmse > 10);
  assert.ok(result.after.fit.rmse < result.before.fit.rmse);
});
test('calibration rejects incompatible units, respects cancellation and marks boundaries', async () => {
  const input = request(0.2);
  const result = (await calibrate(input))!;
  assert.equal(result.atBoundary, true);
  assert.equal(result.best, 0.12);
  assert.equal(await calibrate(input, async () => false), null);
  for (const patch of [
    { reserve: 0 },
    { reserve: 13 },
    { parameter: 'n2' },
    { high: 0 },
    { observations: { ...input.observations, unit: 'K' } },
    { observations: { ...input.observations, origin: 0 } },
  ])
    await assert.rejects(() => calibrate({ ...input, ...patch }));
});
test('tank controller adjusts inflow after a disturbance, with independently editable gains', () => {
  const model = physicalExample((en) => en, 'tank');
  const result = execute(model);
  assert.deepEqual(result.issues, []);
  const { times } = result.trajectory!;
  const value = (id: string, time: number) => result.series.get(id)![times.indexOf(time)];
  assert.equal(value('n1', 10), 1.2);
  assert.equal(value('n2', 10), 1.6);
  assert.ok(value('n6', 10) > 0.3);
  assert.ok(value('n1', 40) < 1.58);
  assert.ok(value('n6', 40) > value('n6', 38));
  assert.ok(Math.abs(value('n1', 64) - 1.6) < 0.002);
  assert.ok(Math.abs(value('n1', 100) - 1.25) < 0.002);
  assert.ok(result.series.get('n6')!.every((q) => q >= 0 && q <= 0.5));
  const open = execute(editBlock(model, 'n8', { value: 0 }));
  assert.ok(open.series.get('n1')!.at(-1)! < 1.1);
  assert.deepEqual(
    candidates(model, 'n1').map((b) => b.symbol),
    ['Kp', 'Ki'],
  );
});
