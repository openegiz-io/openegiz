import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Search, Workflow, X } from 'lucide-react';
import type { Project } from '../domain/project';
import type { Discovery } from '../domain/mining';
import { edgeKey } from '../domain/log';
import { writeCsv } from '../domain/csv';
import { download } from '../store';
import { useWords } from './language';
import { Empty, IconButton } from './common';
import type { Selection } from './Flow';

export function Journal({
  project,
  log,
  target,
  openMap,
}: {
  project: Project;
  log: Discovery;
  target: Selection | null;
  openMap: (key: string) => void;
}) {
  const { label, t, number, duration, resource } = useWords();
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState(target);
  const [caseId, setCaseId] = useState('');
  const [page, setPage] = useState(0);
  const items = useMemo(() => {
    const included = selection?.scope ? new Set(selection.scope) : null;
    const q = query.trim().toLocaleLowerCase();
    return log.cases
      .flatMap((c) =>
        c.events.flatMap((event, i) => {
          const previous = c.events[i - 1];
          if ((included && !included.has(event)) || (caseId && event.caseId !== caseId)) return [];
          if (
            selection?.kind === 'edge' &&
            (!previous || edgeKey(previous.activity, event.activity) !== selection.key)
          )
            return [];
          if (selection?.kind === 'node' && event.activity !== selection.key) return [];
          if (
            q &&
            ![
              event.activity,
              label(project, event.activity),
              event.caseId,
              event.resource,
              resource(project, event.resource ?? ''),
            ].some((s) => s?.toLocaleLowerCase().includes(q))
          )
            return [];
          return [{ event, gap: log.gapByEvent.get(event) }];
        }),
      )
      .sort((a, b) => a.event.start - b.event.start);
  }, [caseId, label, project, log, query, selection, resource]);
  const n = 50;
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(items.length / n) - 1));
  const edge = selection?.kind === 'edge' ? log.edges.get(selection.key) : null;
  const fmt = (time: number) =>
    new Date(time)
      .toISOString()
      .replace('T', ' ')
      .slice(0, time % 1000 ? 23 : 19);
  function reset() {
    setSelection(null);
    setCaseId('');
    setQuery('');
    setPage(0);
  }
  return (
    <section className="journal">
      <div className="work-toolbar">
        <h1>{t('Event log', 'Журнал событий', 'Оқиға журналы')}</h1>
        <button
          className="btn toolbar-end"
          disabled={!items.length}
          onClick={() => download(project.name + '.csv', writeCsv(items.map((row) => row.event)))}
        >
          <Download />
          {t('Export rows', 'Выгрузить строки', 'Жолдарды шығару')} · CSV
        </button>
      </div>
      <div className="log-filters row">
        <label className="search">
          <Search />
          <input
            aria-label={t('Search events', 'Поиск событий', 'Оқиғаларды іздеу')}
            value={query}
            type="search"
            placeholder={t(
              'Case, activity, resource',
              'Процесс, операция, ресурс',
              'Процесс, операция, ресурс',
            )}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </label>
        {selection && (
          <button
            className="btn filter-active"
            onClick={() => {
              setSelection(null);
              setPage(0);
            }}
          >
            {edge
              ? label(project, edge.from) + ' → ' + label(project, edge.to)
              : label(project, selection.key)}
            <X />
          </button>
        )}
        {caseId && (
          <button
            className="btn filter-active"
            onClick={() => {
              setCaseId('');
              setPage(0);
            }}
          >
            {caseId}
            <X />
          </button>
        )}
        <div className="muted toolbar-end">
          {project.file || t('Synthetic events', 'Синтетические события', 'Синтетикалық оқиғалар')} · UTC
        </div>
      </div>
      {project.derivation && project.events === log.events && (
        <div className="state-report">
          <span>
            {t('Cycle start', 'Начало цикла', 'Цикл басы')} <b>{project.derivation.startState}</b>
          </span>
          <span>
            {t('Twin count', 'Двойники', 'Егіздер')} <b>{project.derivation.twins}</b>
          </span>
          <span>
            {t('Readings', 'Показания', 'Көрсеткіштер')} <b>{number(project.derivation.samples)}</b>
          </span>
          <span>
            {t('Breaks', 'Разрывы', 'Үзілістер')} <b>{project.derivation.breaks}</b>
          </span>
          {project.derivation.ignored.length > 0 && (
            <span>
              {t('As gaps', 'Паузы', 'Үзілістер')} <b>{project.derivation.ignored.join(', ')}</b>
            </span>
          )}
        </div>
      )}
      <div className="data-scroll">
        <table>
          <thead>
            <tr>
              <th>{t('Case ID', 'ID процесса', 'Процесс ID')}</th>
              <th>{t('Activity', 'Операция', 'Операция')}</th>
              <th>{t('Resource', 'Ресурс', 'Ресурс')}</th>
              <th>{t('Start', 'Начало', 'Басталуы')}</th>
              <th>{t('End', 'Окончание', 'Аяқталуы')}</th>
              <th>{t('Duration', 'Длительность', 'Ұзақтығы')}</th>
              <th>{t('Prior gap', 'Пауза до', 'Алдыңғы үзіліс')}</th>
            </tr>
          </thead>
          <tbody>
            {items.slice(pageIndex * n, (pageIndex + 1) * n).map(({ event: e, gap }, i) => (
              <tr key={i}>
                <td>
                  <button
                    className="text-button mono"
                    onClick={() => {
                      reset();
                      setCaseId(e.caseId);
                    }}
                  >
                    {e.caseId}
                  </button>
                </td>
                <td>
                  <button className="text-button" onClick={() => openMap(e.activity)}>
                    <Workflow />
                    {label(project, e.activity)}
                  </button>
                </td>
                <td>{resource(project, e.resource || '—')}</td>
                <td className="mono">{fmt(e.start)}</td>
                <td className="mono">{e.end === null ? '—' : fmt(e.end)}</td>
                <td>{duration(e.end === null ? null : e.end - e.start)}</td>
                <td>{duration(gap ?? null)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!items.length && (
          <Empty>
            <p>{t('No matching events', 'События не найдены', 'Оқиға табылмады')}</p>
            <button className="btn" onClick={reset}>
              {t('Clear filters', 'Сбросить фильтры', 'Сүзгілерді тазарту')}
            </button>
          </Empty>
        )}
      </div>
      <footer className="row pager">
        <span>
          {number(items.length ? pageIndex * n + 1 : 0)}–{number(Math.min((pageIndex + 1) * n, items.length))}{' '}
          / {number(items.length)}
        </span>
        <IconButton
          label={t('Previous page', 'Назад', 'Артқа')}
          disabled={!pageIndex}
          onClick={() => setPage(pageIndex - 1)}
        >
          <ChevronLeft />
        </IconButton>
        <IconButton
          label={t('Next page', 'Далее', 'Әрі қарай')}
          disabled={(pageIndex + 1) * n >= items.length}
          onClick={() => setPage(pageIndex + 1)}
        >
          <ChevronRight />
        </IconButton>
      </footer>
    </section>
  );
}
