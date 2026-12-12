import { ArrowRight, ChevronRight, FlaskConical, X } from 'lucide-react';
import { mean, percentile } from '../domain/log';
import type { Discovery } from '../domain/mining';
import type { Project } from '../domain/project';
import type { Selection } from './Flow';
import { assetFor, useWords } from './language';
import { Machine } from './Machine';
import { IconButton } from './common';

type Props = {
  log: Discovery;
  project: Project;
  selected: Selection;
  close: () => void;
  onScenario: (activity: string) => void;
  onEvents: (selection: Selection) => void;
  onResource: (resource: string) => void;
};
export function Inspector({ log, project, selected, close, onScenario, onEvents, onResource }: Props) {
  const { label, t, number, duration, resource } = useWords();
  const edge = selected.kind === 'edge' ? log.edges.get(selected.key) : undefined;
  const node = log.nodes.get(edge?.to ?? selected.key);
  if (!node) return null;
  const peak = node === log.mostWait && !edge;
  const gaps = edge?.gaps ?? node.gaps;
  const useService = !edge && !gaps.length;
  const values = useService ? node.durations : gaps;
  const avg = mean(values);
  const maximum = Math.max(...values, 1);
  const bars = Math.min(28, values.length);
  const count = edge?.count ?? node.visits.length;
  const cases = edge?.caseIds.size ?? node.cases.size;
  const name = label(project, node.name);
  return (
    <aside className="inspector">
      <div className="row inspector-top">
        <h3>{edge ? t('Transition', 'Переход', 'Өту') : t('Activity', 'Операция', 'Операция')}</h3>
        <IconButton label={t('Close details', 'Закрыть сведения', 'Мәліметті жабу')} onClick={close}>
          <X />
        </IconButton>
      </div>
      <div className="inspector-scroll">
        <div className="station-title">
          {!edge && <Machine asset={assetFor(project, node.name)} />}
          <div>
            {edge && (
              <div className="from-name">
                {label(project, edge.from)} <ArrowRight size={14} />
              </div>
            )}
            <h2>{name}</h2>
            {peak ? (
              <span className="hot-label">
                {t('Longest total gap', 'Наибольшая сумма пауз', 'Ең ұзақ жиынтық үзіліс')}
              </span>
            ) : (
              <small>
                {number((cases / log.cases.length) * 100)}%{' '}
                {t('of cases', 'от всех процессов', 'барлық процестерден')}
              </small>
            )}
          </div>
        </div>
        <dl className="facts">
          <div>
            <dt>
              {edge
                ? t('Transitions', 'Переходы', 'Өтулер')
                : t('Occurrences', 'Выполнения', 'Орындалу саны')}
            </dt>
            <dd>{number(count)}</dd>
          </div>
          <div>
            <dt>{t('Unique cases', 'Уникальные процессы', 'Бірегей процестер')}</dt>
            <dd>{number(cases)}</dd>
          </div>
          {edge ? (
            <div>
              <dt>{t('Start to start', 'От начала до начала', 'Басынан басына дейін')}</dt>
              <dd>{duration(mean(edge.delays))}</dd>
            </div>
          ) : (
            <>
              <div>
                <dt>{t('Mean service', 'Среднее время работы', 'Орташа жұмыс уақыты')}</dt>
                <dd>{duration(node.service)}</dd>
              </div>
              <div>
                <dt>{t('Peak concurrency', 'Одновременно, макс.', 'Бір мезетте, макс.')}</dt>
                <dd>{node.peak || '—'}</dd>
              </div>
            </>
          )}
          <div>
            <dt>{t('Mean gap', 'Средняя пауза', 'Орташа үзіліс')}</dt>
            <dd className={peak ? 'hot-text' : ''}>{duration(mean(gaps))}</dd>
          </div>
          <div>
            <dt>{t('Total gap', 'Сумма пауз', 'Жалпы үзіліс')}</dt>
            <dd>{duration(gaps.length ? gaps.reduce((s, n) => s + n, 0) : null)}</dd>
          </div>
        </dl>
        {values.length > 0 && (
          <section className="series">
            <h3>
              {useService
                ? t('Service time', 'Длительность работы', 'Жұмыс ұзақтығы')
                : t('Gap before activity', 'Пауза перед операцией', 'Операцияға дейінгі үзіліс')}
            </h3>
            <div className="row muted">
              <span>
                {t('Mean', 'Среднее', 'Орташа')} <strong>{duration(avg)}</strong>
              </span>
              <span>
                P90 <strong>{duration(percentile(values, 0.9))}</strong>
              </span>
            </div>
            <div
              className={'histogram' + (peak ? ' hot' : '')}
              role="img"
              aria-label={t(
                'Means by successive groups, in case start order',
                'Средние по группам в порядке начала процессов',
                'Процестің басталу ретімен топтық орташа мәндер',
              )}
            >
              {Array.from({ length: bars }, (_, i) => {
                const bucket = values.slice(
                  Math.floor((i * values.length) / bars),
                  Math.floor(((i + 1) * values.length) / bars),
                );
                const v = mean(bucket)!;
                return (
                  <div
                    key={i}
                    title={duration(v) + ' · n = ' + bucket.length}
                    style={{ height: Math.max(1, (100 * v) / maximum) + '%' }}
                  />
                );
              })}
            </div>
            <div className="row muted">
              <span>{t('First cases', 'Первые процессы', 'Алғашқы процестер')}</span>
              <span>{t('Last', 'Последние', 'Соңғы')}</span>
            </div>
          </section>
        )}
        {!edge && node.resources.size > 0 && (
          <section className="resources">
            <h3>
              {t('Resources', 'Ресурсы', 'Ресурстар')} <small>{node.resources.size}</small>
            </h3>
            <div className="resource-list">
              {[...node.resources].slice(0, 100).map((r) => (
                <button
                  key={r}
                  className="resource"
                  title={t(
                    'Show all cases using this resource',
                    'Показать все процессы с этим ресурсом',
                    'Осы ресурсты қолданған процестерді көрсету',
                  )}
                  onClick={() => onResource(r)}
                >
                  {resource(project, r)}
                  <ChevronRight />
                </button>
              ))}
            </div>
            {node.resources.size > 100 && (
              <small>
                {t(
                  'First 100. Search the event log for more.',
                  'Первые 100. Остальные можно найти в журнале событий.',
                  'Алғашқы 100. Қалғанын оқиға журналынан табыңыз.',
                )}
              </small>
            )}
          </section>
        )}
        <button className="text-button" onClick={() => onEvents({ ...selected, scope: log.events })}>
          {t('View in event log', 'События в журнале', 'Журналдан көру')}
          <ChevronRight />
        </button>
      </div>
      <div className="inspector-foot">
        <button className="btn primary" onClick={() => onScenario(node.name)}>
          <FlaskConical />
          {t('What if…', 'Что, если…', 'Егер…')}
        </button>
      </div>
    </aside>
  );
}
