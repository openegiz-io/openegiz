import { of } from 'rxjs';
import { numericFeaturePaths } from './history';
import { getTelemetryHistorySource } from './historySource';
import {
  aggregateWindowSeconds,
  buildFluxQuery,
  decodeHistoryFrames,
  fluxString,
  resolveFieldPaths,
} from './influxFluxHistorySource';

const mockFetch = jest.fn();
jest.mock('@grafana/runtime', () => ({ getBackendSrv: () => ({ fetch: mockFetch }) }));

const pressure = { feature: 'pressure', property: ['value'] };

// Verified against a live stack.
const liveFrame = {
  schema: {
    fields: [
      { name: 'Time', type: 'time' },
      { name: 'value_pressure_properties_value', type: 'number', labels: { thingId: 'org.openegiz.test:pump-01' } },
    ],
  },
  data: {
    values: [
      [1764431000000, 1764431002000, 1764431004000],
      [1, 2, 3],
    ],
  },
};

describe('numericFeaturePaths', () => {
  it('collects numeric leaves under features.*.properties only', () => {
    expect(
      numericFeaturePaths({
        thingId: 'ns:a',
        features: {
          temperature: { properties: { value: 21.5, unit: 'C', ok: true, list: [1, 2], none: null } },
          motor: { properties: { rpm: { actual: 1400, target: { max: 1500 } } } },
          desired: { desiredProperties: { value: 1 } },
          scalar: { properties: 5 },
          empty: {},
          broken: null,
        },
      })
    ).toEqual([
      { feature: 'temperature', property: ['value'] },
      { feature: 'motor', property: ['rpm', 'actual'] },
      { feature: 'motor', property: ['rpm', 'target', 'max'] },
    ]);
    expect(numericFeaturePaths({ thingId: '' })).toEqual([]);
  });
});

describe('Flux query', () => {
  it('escapes quotes, backslashes and interpolation', () => {
    expect(fluxString('a"b')).toBe('a\\"b');
    expect(fluxString('a\\')).toBe('a\\\\');
    expect(fluxString('${x}')).toBe('\\${x}');
    expect(fluxString('\\"')).toBe('\\\\\\"');
  });

  it('rejects control characters', () => {
    for (const value of ['a\nb', 'a\rb', 'a\u0000', 'a\u007f', 'a\t']) {
      expect(() => fluxString(value)).toThrow('control character');
    }
  });

  it('cannot be broken out of by a thingId or field name', () => {
    const query = buildFluxQuery('x") |> drop() //', ['f") or (true'], 0, 3600000, 30);
    expect(query).toContain('r.thingId == "x\\") |> drop() //"');
    expect(query).toContain('r._field == "f\\") or (true"');
  });

  it('builds one query for all fields', () => {
    expect(buildFluxQuery('ns:a', ['value_a_properties_x', 'value_b_properties_y_z'], 0, 3600000, 30)).toBe(
      [
        'from(bucket:"default")',
        '  |> range(start: 1970-01-01T00:00:00.000Z, stop: 1970-01-01T01:00:00.000Z)',
        '  |> filter(fn: (r) => r._measurement == "mqtt_consumer" and r.thingId == "ns:a" and (r._field == "value_a_properties_x" or r._field == "value_b_properties_y_z"))',
        '  |> aggregateWindow(every: 30s, fn: mean, createEmpty: false)',
      ].join('\n')
    );
  });

  it('derives the window from the range, at least 10 s', () => {
    expect(aggregateWindowSeconds(0, 3600000, 120)).toBe(30);
    expect(aggregateWindowSeconds(0, 3600000, 100)).toBe(36);
    expect(aggregateWindowSeconds(0, 60000, 100)).toBe(10);
    expect(aggregateWindowSeconds(0, 86400500, 100)).toBe(865);
  });

  it('maps fields and skips ambiguous or unqueryable paths', () => {
    const fields = resolveFieldPaths([
      { feature: 'a', property: ['b', 'c'] },
      { feature: 'a', property: ['b_c'] },
      { feature: 'a', property: ['bad\n'] },
      { feature: 'motor', property: ['rpm', 'actual'] },
    ]);
    expect([...fields]).toEqual([['value_motor_properties_rpm_actual', { feature: 'motor', property: ['rpm', 'actual'] }]]);
  });
});

describe('frame decoding', () => {
  const fields = resolveFieldPaths([pressure]);

  it('decodes a live frame to a series keyed by path', () => {
    expect(decodeHistoryFrames([liveFrame], fields)).toEqual({
      'pressure/value': {
        points: [
          [1764431000000, 1],
          [1764431002000, 2],
          [1764431004000, 3],
        ],
      },
    });
  });

  it('merges frames in time order and drops nulls, unknown fields and bad frames', () => {
    const frame = (name: string, times: number[], values: Array<number | null>) => ({
      schema: { fields: [{ name: 'Time', type: 'time' }, { name, type: 'number' }] },
      data: { values: [times, values] },
    });
    expect(
      decodeHistoryFrames(
        [
          frame('value_pressure_properties_value', [30, 40], [3, null]),
          frame('value_pressure_properties_value', [10], [1]),
          frame('other', [10], [9]),
          {},
        ],
        fields
      )
    ).toEqual({
      'pressure/value': {
        points: [
          [10, 1],
          [30, 3],
        ],
      },
    });
  });
});

describe('Flux history source', () => {
  const request = { thingId: 'ns:a', paths: [pressure], from: 0, to: 3600000, maxPoints: 120 };

  beforeEach(() => mockFetch.mockReset());

  it('posts one query to the configured datasource', async () => {
    mockFetch.mockReturnValue(of({ data: { results: { A: { frames: [liveFrame] } } } }));
    const result = await getTelemetryHistorySource({ telemetryDatasourceUid: 'custom' }).querySeries(request);
    expect(result['pressure/value'].points).toHaveLength(3);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toMatchObject({
      url: '/api/ds/query',
      method: 'POST',
      showErrorAlert: false,
      data: {
        from: '0',
        to: '3600000',
        queries: [{ refId: 'A', datasource: { uid: 'custom' }, maxDataPoints: 120, intervalMs: 30000 }],
      },
    });
  });

  it('uses the default datasource', async () => {
    mockFetch.mockReturnValue(of({ data: { results: { A: {} } } }));
    await expect(getTelemetryHistorySource({}).querySeries(request)).resolves.toEqual({});
    expect(mockFetch.mock.calls[0][0].data.queries[0].datasource).toEqual({ uid: 'openegiz-influxdb' });
  });

  it('rejects on a query error and skips the request without queryable paths', async () => {
    mockFetch.mockReturnValue(of({ data: { results: { A: { error: 'boom' } } } }));
    await expect(getTelemetryHistorySource({}).querySeries(request)).rejects.toThrow('boom');
    mockFetch.mockClear();
    await expect(getTelemetryHistorySource({}).querySeries({ ...request, paths: [] })).resolves.toEqual({});
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
