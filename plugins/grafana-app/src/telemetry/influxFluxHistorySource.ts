/**
 * Flux/InfluxDB 2 history source.
 *
 * Schema: bucket `default`, `_measurement == "mqtt_consumer"`, tag `thingId`,
 * field name `value_<feature>_properties_<prop1>_<prop2>`.
 *
 * All storage-specific knowledge lives in this file — consumers depend on
 * `history.ts` only.
 */
import { getBackendSrv } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import { FeaturePath, pathKey, TelemetryHistorySource, TelemetrySeries, TelemetrySeriesRequest } from './history';

const FLUX_BUCKET = 'default';
const FLUX_MEASUREMENT = 'mqtt_consumer';
/** Flux has no `auto` window; never aggregate finer than this. */
const MIN_WINDOW_SECONDS = 10;

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Escape a value for interpolation into a double-quoted Flux string literal. */
export function fluxString(value: string): string {
  if (CONTROL_CHARS.test(value)) {
    throw new Error('fluxString: control character in string');
  }
  // Backslashes first, so the ones added below are not escaped again.
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$\{/g, '\\${');
}

export function fieldNameForPath(p: FeaturePath): string {
  return `value_${p.feature}_properties_${p.property.join('_')}`;
}

/**
 * Map field names back to paths. Paths flattening to the same field name are
 * ambiguous and skipped, as are names that cannot be put into a query (so one
 * odd property does not break the history of the whole Twin).
 */
export function resolveFieldPaths(paths: FeaturePath[]): Map<string, FeaturePath> {
  const byField = new Map<string, FeaturePath[]>();
  for (const p of paths) {
    const field = fieldNameForPath(p);
    byField.set(field, [...(byField.get(field) ?? []), p]);
  }
  const fieldToPath = new Map<string, FeaturePath>();
  for (const [field, group] of byField) {
    if (group.length === 1 && !CONTROL_CHARS.test(field)) {
      fieldToPath.set(field, group[0]);
    }
  }
  return fieldToPath;
}

export function aggregateWindowSeconds(from: number, to: number, maxPoints: number): number {
  return Math.max(MIN_WINDOW_SECONDS, Math.ceil((to - from) / 1000 / Math.max(1, maxPoints)));
}

export function buildFluxQuery(
  thingId: string,
  fields: string[],
  from: number,
  to: number,
  windowSeconds: number
): string {
  const fieldCondition = fields.map((field) => `r._field == "${fluxString(field)}"`).join(' or ');
  return [
    `from(bucket:"${FLUX_BUCKET}")`,
    `  |> range(start: ${new Date(from).toISOString()}, stop: ${new Date(to).toISOString()})`,
    `  |> filter(fn: (r) => r._measurement == "${FLUX_MEASUREMENT}" and r.thingId == "${fluxString(
      thingId
    )}" and (${fieldCondition}))`,
    `  |> aggregateWindow(every: ${windowSeconds}s, fn: mean, createEmpty: false)`,
  ].join('\n');
}

export interface QueryFrame {
  schema?: { fields?: Array<{ name?: string; type?: string }> };
  data?: { values?: unknown[][] };
}

interface DsQueryResponse {
  results?: { A?: { error?: string; frames?: QueryFrame[] } };
}

/**
 * Decode data frames into series keyed by `pathKey`. Columns are position-aligned
 * with `schema.fields`. One field may arrive in several frames (one per InfluxDB
 * tag set), so points are merged and sorted by time.
 */
export function decodeHistoryFrames(
  frames: QueryFrame[],
  fieldToPath: Map<string, FeaturePath>
): Record<string, TelemetrySeries> {
  const out: Record<string, TelemetrySeries> = {};
  for (const frame of frames) {
    const fields = frame.schema?.fields ?? [];
    const values = frame.data?.values ?? [];
    const times = values[fields.findIndex((field) => field.type === 'time')];
    if (!times) {
      continue;
    }
    fields.forEach((field, column) => {
      const path = fieldToPath.get(field.name ?? '');
      if (!path) {
        return;
      }
      const points: Array<[number, number]> = [];
      times.forEach((time, row) => {
        const value = values[column]?.[row];
        if (typeof time === 'number' && typeof value === 'number' && Number.isFinite(value)) {
          points.push([time, value]);
        }
      });
      if (points.length > 0) {
        (out[pathKey(path)] ??= { points: [] }).points.push(...points);
      }
    });
  }
  for (const series of Object.values(out)) {
    series.points.sort((a, b) => a[0] - b[0]);
  }
  return out;
}

export function createInfluxFluxHistorySource({ uid }: { uid: string }): TelemetryHistorySource {
  return {
    async querySeries({ thingId, paths, from, to, maxPoints }: TelemetrySeriesRequest) {
      const fieldToPath = resolveFieldPaths(paths);
      if (fieldToPath.size === 0) {
        return {};
      }
      const windowSeconds = aggregateWindowSeconds(from, to, maxPoints);
      const response = await lastValueFrom(
        getBackendSrv().fetch<DsQueryResponse>({
          url: '/api/ds/query',
          method: 'POST',
          showErrorAlert: false,
          data: {
            from: String(from),
            to: String(to),
            queries: [
              {
                refId: 'A',
                datasource: { uid },
                query: buildFluxQuery(thingId, [...fieldToPath.keys()], from, to, windowSeconds),
                maxDataPoints: maxPoints,
                intervalMs: windowSeconds * 1000,
              },
            ],
          },
        })
      );
      const result = response.data?.results?.A;
      if (result?.error) {
        throw new Error(result.error);
      }
      return decodeHistoryFrames(result?.frames ?? [], fieldToPath);
    },
  };
}
