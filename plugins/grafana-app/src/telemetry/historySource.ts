/**
 * Selects the Telemetry history adapter. Swapping storage (#74) changes this
 * file and adds an adapter; callers keep using `history.ts` types.
 */
import { TelemetryHistorySource } from './history';
import { createInfluxFluxHistorySource } from './influxFluxHistorySource';

export const DEFAULT_TELEMETRY_DATASOURCE_UID = 'openegiz-influxdb';

export function getTelemetryHistorySource(settings: { telemetryDatasourceUid?: string } = {}): TelemetryHistorySource {
  return createInfluxFluxHistorySource({ uid: settings.telemetryDatasourceUid || DEFAULT_TELEMETRY_DATASOURCE_UID });
}
