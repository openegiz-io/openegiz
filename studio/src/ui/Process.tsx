import { useEffect, useMemo, useState } from 'react';
import {
  AlignEndHorizontal,
  CircleCheck,
  Clock3,
  Filter,
  GitFork,
  PanelRightOpen,
  Workflow,
  X,
} from 'lucide-react';
import { firstDifference, selectCases, type Discovery } from '../domain/mining';
import type { Project } from '../domain/project';
import { useWords } from './language';
import { Flow, type Selection } from './Flow';
import { IconButton, Bar } from './common';
import { Inspector } from './Inspector';
import { Replay } from './Replay';
import { usePlayhead } from './usePlayhead';

type Props = {
  log: Discovery;
  project: Project;
  onScenario: (n: string) => void;
  onEvents: (target: Selection) => void;
  setReference: (route: string[]) => void;
  focus: string | null;
};
export function Process({ project, log, onScenario, onEvents, setReference, focus }: Props) {
  const { t, duration, number, resource } = useWords();
  const [routes, showRoutes] = useState(false);
  const [variant, setVariant] = useState<string | null>(null);
  const [asset, setAsset] = useState<string | null>(null);
  const [deviations, setDeviations] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const reference = JSON.stringify(project.reference ?? log.variants[0].route);
  const refVariant = log.variants.find((v) => v.id === reference)!;
  const others = log.cases.length - refVariant.cases.length;
  const visible = useMemo(
    () => selectCases(log, variant, asset, deviations ? reference : null) ?? log,
    [log, variant, asset, deviations, reference],
  );
  const [choice, choose] = useState<Selection | null>(() => ({
    kind: 'node',
    key: focus ?? log.mostWait?.name ?? log.variants[0].route[0],
  }));
  const [showPanel, setShowPanel] = useState(() => !window.matchMedia('(max-width: 970px)').matches);
  const playhead = usePlayhead(visible);
  const current =
    choice && (choice.kind === 'node' ? visible.nodes : visible.edges).has(choice.key)
      ? choice
      : {
          kind: 'node' as const,
          key: visible.mostWait?.name ?? visible.variants[0].route[0],
        };
  const select = (s: Selection) => {
    choose(s);
    setExpanded(false);
    setShowPanel(true);
  };
  useEffect(() => {
    const query = window.matchMedia('(max-width: 970px)');
    const onChange = () => setShowPanel(!query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (expanded) setExpanded(false);
        else if (window.innerWidth < 971) setShowPanel(false);
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [expanded]);
  function filter(next: string | null, onlyDeviations = false) {
    setAsset(null);
    setVariant(next);
    setDeviations(onlyDeviations);
    showRoutes(false);
  }
  const panel = showPanel && !expanded;
  const filtered = variant !== null || deviations || !!asset;
  const referenceName = t('Reference', 'Эталон', 'Эталон');
  return (
    <div className={'process' + (expanded ? ' fullscreen' : '')}>
      {!expanded && (
        <div className="work-toolbar">
          <h1>Process Mining</h1>
          <div className="segmented">
            <button aria-pressed={!routes} onClick={() => showRoutes(false)}>
              <Workflow />
              {t('Map', 'Карта', 'Карта')}
            </button>
            <button
              aria-pressed={routes}
              onClick={() => {
                showRoutes(true);
                playhead.seek(null);
              }}
            >
              <GitFork />
              {t('Variants', 'Варианты', 'Нұсқалар')} <span>{log.variants.length}</span>
            </button>
          </div>
          {!routes && (
            <div className="toolbar-end">
              {filtered ? (
                <button className="btn filter-active" onClick={() => filter(null)}>
                  {asset ? (
                    <span title={asset}>{resource(project, asset)}</span>
                  ) : deviations ? (
                    t('Deviations', 'Отклонения', 'Ауытқулар')
                  ) : (
                    'V' + String(log.variants.findIndex((v) => v.id === variant) + 1).padStart(2, '0')
                  )}{' '}
                  <X />
                </button>
              ) : (
                <label className="select-pill">
                  <Filter />
                  <select
                    value=""
                    aria-label={t('Trace filter', 'Фильтр маршрутов', 'Бағыт сүзгісі')}
                    onChange={(e) =>
                      e.target.value === 'other' ? filter(null, true) : filter(e.target.value || null)
                    }
                  >
                    <option value="">{t('All variants', 'Все варианты', 'Барлық нұсқа')}</option>
                    {others > 0 && (
                      <option value="other">
                        {t('Deviations', 'Отклонения', 'Ауытқулар')} · {others}
                      </option>
                    )}
                    {log.variants.slice(0, 100).map((v, i) => (
                      <option key={v.id} value={v.id}>
                        {'V' + String(i + 1).padStart(2, '0')} · {number(v.cases.length)}{' '}
                        {reference === v.id ? ' · ' + referenceName : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!panel && (
                <IconButton
                  className="outline"
                  label={t('Show details', 'Открыть сведения', 'Мәліметтерді ашу')}
                  onClick={() => setShowPanel(true)}
                >
                  <PanelRightOpen />
                </IconButton>
              )}
            </div>
          )}
        </div>
      )}
      {routes ? (
        <Variants
          project={project}
          log={log}
          reference={refVariant.route}
          compare={setReference}
          filter={filter}
        />
      ) : (
        <div className="analysis-area">
          <div className="analysis-main">
            {!expanded && (
              <div className="flow-stats">
                <div>
                  <AlignEndHorizontal />
                  <span>
                    {project.origin === 'bakery'
                      ? t('Batches', 'Партии', 'Партиялар')
                      : t('Cases', 'Процессы', 'Процестер')}
                  </span>
                  <b>{number(visible.cases.length)}</b>
                </div>
                <div>
                  <span>{t('Events', 'События', 'Оқиғалар')}</span>
                  <b>{number(visible.events.length)}</b>
                </div>
                <div>
                  <Clock3 />
                  <span>{t('Mean cycle', 'Средний цикл', 'Орташа цикл')}</span>
                  <b>{duration(visible.cycle)}</b>
                </div>
                <div>
                  <span>P90</span>
                  <b>{duration(visible.p90)}</b>
                </div>
                <button
                  title={t(
                    'Compare exact routes with the reference',
                    'Сравнить маршруты с эталоном',
                    'Бағыттарды эталонмен салыстыру',
                  )}
                  onClick={() => {
                    showRoutes(true);
                    playhead.seek(null);
                  }}
                >
                  <CircleCheck />
                  <span>{t('Match', 'Совпадение', 'Сәйкестік')}</span>
                  <b>
                    {number(
                      (100 * visible.cases.filter((c) => c.variant === reference).length) /
                        visible.cases.length,
                    )}
                    %
                  </b>
                </button>
              </div>
            )}
            <Flow
              project={project}
              log={visible}
              selected={panel ? current : null}
              select={select}
              at={playhead.at}
              expanded={expanded}
              toggleExpand={() => setExpanded(!expanded)}
            />
            <Replay project={project} log={visible} playhead={playhead} select={select} />
          </div>
          {panel && (
            <Inspector
              project={project}
              log={visible}
              selected={current}
              close={() => setShowPanel(false)}
              onScenario={onScenario}
              onResource={(value) => {
                filter(null);
                setAsset(value);
                if (window.innerWidth <= 970) setShowPanel(false);
              }}
              onEvents={onEvents}
            />
          )}
        </div>
      )}
    </div>
  );
}

type RoutesProps = {
  log: Discovery;
  project: Project;
  reference: string[];
  compare: (route: string[]) => void;
  filter: (variant: string | null, deviations?: boolean) => void;
};
function Variants({ log, project, reference, compare, filter }: RoutesProps) {
  const { t, number, duration, label } = useWords();
  const [limit, setLimit] = useState(50);
  const referenceId = JSON.stringify(reference);
  const exceptions = log.cases.filter((c) => c.variant !== referenceId).length;
  return (
    <div className="page-scroll">
      <div className="page-inner">
        <div className="row page-lead">
          <div>
            <h2>{t('Route conformance', 'Соответствие маршрутам', 'Бағыт сәйкестігі')}</h2>
            <p>
              {t(
                'Compare the exact sequence of each case with a chosen reference. The first difference is marked in amber.',
                'Эталон задаёт порядок операций. Янтарным отмечено первое расхождение. Отклонения могут быть штатными.',
                'Эталон операциялардың ретін белгілейді. Алғашқы айырмашылық сарымен белгіленген.',
              )}
            </p>
          </div>
          <button className="btn" disabled={!exceptions} onClick={() => filter(null, true)}>
            <Filter />
            {t('Deviations', 'Отклонения', 'Ауытқулар')} · {number(exceptions)}
          </button>
        </div>
        <div className="route-list">
          {log.variants.slice(0, limit).map((v, i) => {
            const diff = firstDifference(v.route, reference);
            const share = v.cases.length / log.cases.length;
            return (
              <article key={v.id}>
                <div className="row">
                  <strong className="mono">V{String(i + 1).padStart(2, '0')}</strong>
                  <strong>{number(100 * share)}%</strong>
                  <Bar value={share} max={1} />
                  <span>
                    {number(v.cases.length)} / {number(log.cases.length)}
                  </span>
                  <span className="muted">{duration(v.cycle)}</span>
                  {diff === -1 ? (
                    <span className="success-tag">
                      <CircleCheck />
                      {t('Reference', 'Эталон', 'Эталон')}
                    </span>
                  ) : (
                    <button className="text-button" onClick={() => compare(v.route)}>
                      {t('Set as reference', 'Сделать эталоном', 'Эталон ретінде белгілеу')}
                    </button>
                  )}
                  <button className="btn" onClick={() => filter(v.id)}>
                    <Workflow />
                    {t('Show map', 'На карте', 'Картада')}
                  </button>
                </div>
                <div className="route-steps">
                  {v.route.map((name, j) => (
                    <span className={j === diff ? 'different' : ''} key={j}>
                      {label(project, name)}
                    </span>
                  ))}
                  {diff === v.route.length && (
                    <span className="different">{t('Early end', 'Раннее завершение', 'Ерте аяқталды')}</span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
        {limit < log.variants.length && (
          <button className="btn" onClick={() => setLimit((v) => v + 50)}>
            {t('Show more', 'Показать ещё', 'Тағы көрсету')}
          </button>
        )}
      </div>
    </div>
  );
}
