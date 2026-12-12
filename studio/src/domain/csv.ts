import Papa from 'papaparse';
import { checkSize, eventSchema, MAX_EVENTS, MAX_FILE, StudioError, type LogEvent } from './log';

export const fields = ['caseId', 'activity', 'start', 'end', 'resource'] as const;
export type Mapping = Record<(typeof fields)[number], number>;
const aliases: Record<keyof Mapping, string[]> = {
  caseId: [
    'case',
    'caseid',
    'batch',
    'batchid',
    'orderid',
    'traceid',
    'партия',
    'идпартии',
    'заказ',
    'номерпартии',
    'кейс',
    'рейс',
  ],
  activity: [
    'activity',
    'activityname',
    'operation',
    'event',
    'step',
    'операция',
    'шаг',
    'этап',
    'событие',
    'действие',
  ],
  start: [
    'timestamp',
    'time',
    'start',
    'starttime',
    'starttimestamp',
    'startedat',
    'начало',
    'время',
    'дата',
    'времяначала',
  ],
  end: [
    'end',
    'endtime',
    'complete',
    'completedat',
    'endtimestamp',
    'finish',
    'окончание',
    'конец',
    'завершение',
    'времяокончания',
  ],
  resource: [
    'resource',
    'machine',
    'equipment',
    'asset',
    'objectid',
    'twinid',
    'thingid',
    'ресурс',
    'оборудование',
    'станок',
  ],
};

export function readTable(input: string) {
  if (input.length > MAX_FILE) throw new StudioError('size');
  const parsed = Papa.parse<string[]>(input.replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy',
    delimitersToGuess: [',', ';', '\t', '|'],
    preview: MAX_EVENTS + 2,
  });
  const [headers, ...rows] = parsed.data;
  if (!headers?.length || !rows.length) throw new StudioError('empty');
  if (rows.length > MAX_EVENTS) throw new StudioError('size');
  if (parsed.errors.length) throw new StudioError('format', (parsed.errors[0].row ?? 0) + 1);
  const normalized = headers.map((s) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[\s:_-]+/g, ''),
  );
  if (
    headers.length > 100 ||
    headers.some((s) => !s.trim() || s.length > 200) ||
    new Set(normalized).size !== headers.length
  )
    throw new StudioError('headers');
  const mapping = Object.fromEntries(
    fields.map((key) => [key, normalized.findIndex((h) => aliases[key].includes(h))]),
  ) as Mapping;
  return { headers, rows, mapping };
}
export type Table = ReturnType<typeof readTable>;

export function time(value: string) {
  // Parse ISO dates consistently, regardless of the operator's timezone. Reject
  // normalized invalid dates (for instance February 30) before offset conversion.
  const iso = value
    .trim()
    .replace(' ', 'T')
    .replace(/(\.\d{3})\d{1,6}(?=Z|[+-]|$)/, '$1')
    .replace(/([+-]\d{2})$/, '$1:00');
  const match =
    /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(
      iso,
    );
  if (!match) return NaN;
  const day = new Date(match[1] + 'T00:00:00Z');
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== match[1]) return NaN;
  return Date.parse(match[3] ? iso : iso + 'Z');
}

export function mapTable(table: Table, mapping: Mapping): LogEvent[] {
  const columns = fields.map((f) => mapping[f]).filter((v) => v >= 0);
  if (
    mapping.caseId < 0 ||
    mapping.activity < 0 ||
    mapping.start < 0 ||
    columns.some((v) => v >= table.headers.length) ||
    new Set(columns).size !== columns.length
  )
    throw new StudioError('headers');
  const events = table.rows.map((row, i) => {
    const result = eventSchema.safeParse({
      caseId: row[mapping.caseId],
      activity: row[mapping.activity],
      start: time(row[mapping.start] ?? ''),
      end: row[mapping.end]?.trim() ? time(row[mapping.end]) : null,
      resource: row[mapping.resource]?.trim() || undefined,
    });
    if (!result.success || row.length !== table.headers.length) throw new StudioError('invalidRow', i + 2);
    return result.data;
  });
  checkSize(events);
  return events;
}

export function writeCsv(events: LogEvent[]) {
  return (
    '\uFEFF' +
    Papa.unparse(
      {
        fields: ['case_id', 'activity', 'start', 'end', 'resource'],
        data: events.map((e) => [
          e.caseId,
          e.activity,
          new Date(e.start).toISOString(),
          e.end === null ? '' : new Date(e.end).toISOString(),
          e.resource ?? '',
        ]),
      },
      { escapeFormulae: true },
    )
  );
}
