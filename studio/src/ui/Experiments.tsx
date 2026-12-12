import { useMemo, useState } from 'react';
import {
  ArrowRight,
  ChartNoAxesCombined,
  ClipboardCheck,
  Download,
  FlaskConical,
  Play,
  Plus,
  RotateCcw,
  Save,
  Workflow,
} from 'lucide-react';
import { mean, StudioError } from '../domain/log';
import type { Discovery } from '../domain/mining';
import { canSimulate, inferModel, modelSchema, simulate, type Model, type Run } from '../domain/simulation';
import type { Project, Scenario } from '../domain/project';
import { download } from '../store';
import { writeCsv } from '../domain/csv';
import { assetFor, useWords } from './language';
import { Machine } from './Machine';
import { Alert, Change, Empty, IconButton, Metric } from './common';

type Props = {
  project: Project;
  log: Discovery;
  focus: string | null;
  initial: Scenario | undefined;
  save: (s: Scenario) => Promise<boolean>;
  inspect: (s: Scenario) => void;
  verify: (s: Scenario) => void;
  importLog: () => void;
};

function trial(log: Discovery, model: Model) {
  try {
    return { run: simulate(log, model) };
  } catch (error) {
    return { error };
  }
}

export function Experiments(props: Props) {
  const { project, log } = props;
  const { t, error } = useWords();
  const unavailable = canSimulate(log);
  if (unavailable)
    return (
      <Empty>
        <FlaskConical size={36} />
        <h2>
          {t(
            'Simulation needs more information',
            'Для симуляции нужны другие данные',
            'Үлгілеуге қосымша дерек қажет',
          )}
        </h2>
        <p>{error(new StudioError(unavailable))}</p>
        <button className="btn" onClick={props.importLog}>
          {t('Import another log', 'Импортировать журнал', 'Басқа журналды жүктеу')}
        </button>
      </Empty>
    );
  return <ExperimentForm {...props} key={project.id} />;
}

function ExperimentForm({ project, log, focus, initial, save, inspect, verify }: Props) {
  const { t, label, duration, error } = useWords();
  const base = useMemo(() => inferModel(log), [log]);
  const baseline = useMemo(() => trial(log, base), [log, base]);
  const [id, setId] = useState(initial?.id ?? '');
  const existing = project.scenarios.find((s) => s.id === id);
  const [model, setModel] = useState<Model>(initial?.model ?? base);
  const [compareId, setCompareId] = useState('');
  const comparison = project.scenarios.find((s) => s.id === compareId && s.id !== id);
  const comparisonTrial = useMemo(
    () => (comparison ? trial(log, comparison.model) : baseline),
    [comparison, log, baseline],
  );
  const [step, choose] = useState(focus ?? log.mostWait?.name ?? base.stations[0].activity);
  const [name, setName] = useState(initial?.name ?? '');
  const [result, setResult] = useState(() => (initial ? trial(log, initial.model) : null));
  const [busy, setBusy] = useState(false);
  const [sweep, setSweep] = useState<{ capacity: number; cycle: number }[]>([]);
  const station = model.stations.find((s) => s.activity === step)!;
  const original = base.stations.find((s) => s.activity === step)!;
  const source = log.nodes.get(step)!;
  const suggested = label(project, step) + ' × ' + station.capacity;
  const fallback = t('Scenario', 'Сценарий', 'Сценарий') + ' ' + (project.scenarios.length + 1);
  const valid = modelSchema.safeParse(model).success;
  function update(next: Model, keepSweep = false) {
    if (id) {
      setName('');
      setId('');
    }
    if (id) setCompareId('');
    setModel(next);
    setResult(null);
    if (!keepSweep) setSweep([]);
  }
  function edit(diff: Partial<typeof station>, keepSweep = false) {
    update(
      { ...model, stations: model.stations.map((s) => (s === station ? { ...s, ...diff } : s)) },
      keepSweep,
    );
  }
  function load(selected: string) {
    const value = project.scenarios.find((s) => s.id === selected);
    setId(selected);
    setCompareId('');
    setName(value?.name ?? '');
    setSweep([]);
    setModel(value?.model ?? base);
    if (value) {
      const changed = value.model.stations.find((s) =>
        base.stations.some(
          (b) =>
            b.activity === s.activity && (b.capacity !== s.capacity || b.servicePercent !== s.servicePercent),
        ),
      );
      if (changed) choose(changed.activity);
    }
    setResult(value ? trial(log, value.model) : null);
  }
  function scan() {
    const rows = [];
    for (
      let capacity = Math.max(1, station.capacity - 2);
      capacity <= Math.min(256, Math.max(5, station.capacity + 2));
      capacity++
    ) {
      const test = trial(log, {
        ...model,
        stations: model.stations.map((s) => (s === station ? { ...s, capacity } : s)),
      });
      if (test.run) rows.push({ capacity, cycle: test.run.cycle });
    }
    setSweep(rows);
  }
  async function record() {
    const newScenario: Scenario = {
      model,
      createdAt: Date.now(),
      id: crypto.randomUUID(),
      name: name.trim() || suggestion,
    };
    setBusy(true);
    if (await save(newScenario)) {
      setId(newScenario.id);
      setName(newScenario.name);
    }
    setBusy(false);
  }
  const changed = model.stations.filter((s) =>
    base.stations.some(
      (b) => s.activity === b.activity && (s.capacity !== b.capacity || s.servicePercent !== 100),
    ),
  );
  const suggestion =
    changed.length === 1 && station.capacity !== original.capacity ? suggested.slice(0, 110) : fallback;
  const failure = baseline.error ?? result?.error ?? comparisonTrial.error;
  return (
    <section className="experiments">
      <div className="work-toolbar">
        <h1>{t('What-if experiments', 'Сценарии «Что, если»', '«Егер» сценарийлері')}</h1>
        <select
          className="control history"
          aria-label={t('Saved experiments', 'Сохранённые сценарии', 'Сақталған сценарийлер')}
          value={id}
          onChange={(e) => load(e.target.value)}
        >
          <option value="">{t('New experiment', 'Новый сценарий', 'Жаңа сценарий')}</option>
          {project.scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <button className="btn toolbar-end" onClick={() => load('')}>
          <Plus />
          {t('New', 'Новый', 'Жаңа')}
        </button>
      </div>
      <div className="two-pane">
        <div className="model-fields">
          <div className="row">
            <h2>{t('Parameters', 'Параметры', 'Параметрлер')}</h2>
            <IconButton
              label={t('Reset parameters', 'Сбросить параметры', 'Параметрлерді тазарту')}
              onClick={() => update(base)}
            >
              <RotateCcw />
            </IconButton>
          </div>
          <label className="field">
            {t('Activity', 'Операция', 'Операция')}
            <select
              value={step}
              onChange={(e) => {
                choose(e.target.value);
                setSweep([]);
              }}
            >
              {model.stations.map((s) => (
                <option key={s.activity} value={s.activity}>
                  {label(project, s.activity)}
                  {changed.includes(s) ? ' •' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="model-step row">
            <Machine asset={assetFor(project, step)} />
            <div>
              <span>{t('From the full log', 'По всему журналу', 'Толық журнал бойынша')}</span>
              <strong>
                {original.capacity} × {duration(source.service)}
              </strong>
            </div>
          </div>
          <label className="field">
            {t('Parallel slots', 'Параллельные места', 'Параллель орындар')}
            <input
              type="number"
              min={1}
              max={256}
              value={station.capacity || ''}
              onChange={(e) => edit({ capacity: +e.target.value })}
            />
          </label>
          <div className="field">
            <label htmlFor="service">
              {t('Service time', 'Время операции', 'Операция уақыты')} <b>{station.servicePercent}%</b>
            </label>
            <input
              type="range"
              id="service"
              min={10}
              max={400}
              step={5}
              value={station.servicePercent}
              onChange={(e) => edit({ servicePercent: +e.target.value })}
            />
            <small>
              {duration(source.service)} → {duration(((source.service ?? 0) * station.servicePercent) / 100)}
            </small>
          </div>
          <div className="field">
            <label htmlFor="arrival">
              {t('Arrival spacing', 'Интервал поступлений', 'Келу аралығы')} <b>{model.arrivalPercent}%</b>
            </label>
            <input
              type="range"
              id="arrival"
              min={20}
              max={400}
              step={5}
              value={model.arrivalPercent}
              onChange={(e) => update({ ...model, arrivalPercent: +e.target.value })}
            />
            <small>
              {t(
                'For all cases. Lower values increase load.',
                'Для всех процессов. Чем меньше интервал, тем выше нагрузка.',
                'Барлық процестер үшін. Аралық қысқарса, жүктеме өседі.',
              )}
            </small>
          </div>
          {changed.length > 0 && (
            <div className="changes">
              {changed.map((s) => (
                <button
                  key={s.activity}
                  onClick={() => {
                    choose(s.activity);
                    setSweep([]);
                  }}
                >
                  {label(project, s.activity)} · ×{s.capacity} · {s.servicePercent}%
                </button>
              ))}
            </div>
          )}
          {!valid && (
            <Alert>
              {t(
                'Use 1 to 256 whole slots.',
                'Укажи целое число мест от 1 до 256.',
                '1 мен 256 аралығында бүтін санды көрсетіңіз.',
              )}
            </Alert>
          )}
          <button
            className="btn primary full"
            disabled={!valid || busy}
            onClick={() => setResult(trial(log, model))}
          >
            <Play />
            {t('Run simulation', 'Запустить симуляцию', 'Үлгілеуді бастау')}
          </button>
          <button className="btn full" disabled={!valid || busy} onClick={scan}>
            <ChartNoAxesCombined />
            {t('Compare capacities', 'Сравнить число мест', 'Орын санын салыстыру')}
          </button>
        </div>
        <div className="experiment-output">
          {failure !== undefined && <Alert>{error(failure)}</Alert>}
          {sweep.length > 0 && (
            <section className="sheet">
              <h3>
                {label(project, step)} ·{' '}
                {t(
                  'Mean cycle by slot count',
                  'Средний цикл при разном числе мест',
                  'Орын санына қарай орташа цикл',
                )}
              </h3>
              <div className="sweep">
                {sweep.map((row) => (
                  <button
                    key={row.capacity}
                    aria-pressed={row.capacity === station.capacity}
                    onClick={() => edit({ capacity: row.capacity }, true)}
                  >
                    <span>× {row.capacity}</span>
                    <i
                      style={{
                        height: Math.max(2, (row.cycle / Math.max(1, ...sweep.map((s) => s.cycle))) * 82),
                      }}
                    />
                    <strong>{duration(row.cycle)}</strong>
                  </button>
                ))}
              </div>
            </section>
          )}
          {comparisonTrial.run && result?.run ? (
            <>
              {project.scenarios.some((s) => s.id !== id) && (
                <label className="compare-select row">
                  {t('Compare with', 'Сравнить с', 'Салыстыру')}
                  <select
                    className="control"
                    value={comparison?.id ?? ''}
                    onChange={(e) => setCompareId(e.target.value)}
                  >
                    <option value="">{t('Baseline replay', 'Базовый расчёт', 'Бастапқы есеп')}</option>
                    {project.scenarios
                      .filter((s) => s.id !== id)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <Results log={log} project={project} baseline={comparisonTrial.run} run={result.run} />
              <div className="sheet actions-panel">
                {existing ? (
                  <>
                    <span className="success-tag">{existing.name}</span>
                    <button className="btn" onClick={() => inspect(existing)}>
                      <Workflow />
                      {t('Replay', 'Воспроизвести', 'Ойнату')}
                    </button>
                    <button className="btn primary" onClick={() => verify(existing)}>
                      <ClipboardCheck />
                      {t('Validate', 'Проверить', 'Тексеру')}
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      aria-label={t('Scenario name', 'Название сценария', 'Сценарий атауы')}
                      maxLength={100}
                      className="control"
                      value={name}
                      placeholder={suggestion}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <button
                      className="btn primary"
                      disabled={busy || project.scenarios.length >= 50}
                      onClick={record}
                    >
                      <Save />
                      {t('Save scenario', 'Сохранить сценарий', 'Сценарийді сақтау')}
                    </button>
                  </>
                )}
                <button
                  className="btn"
                  onClick={() =>
                    download((name || suggestion) + '-simulation.csv', writeCsv(result.run!.log.events))
                  }
                >
                  <Download />
                  CSV
                </button>
                {project.scenarios.length >= 50 && !existing && (
                  <Alert>
                    {t(
                      'Limit of 50 saved scenarios reached.',
                      'Сохранено максимально возможное число сценариев (50).',
                      '50 сценарий шегіне жетті.',
                    )}
                  </Alert>
                )}
              </div>
            </>
          ) : (
            baseline.run && (
              <section className="sheet">
                <h2>{t('Baseline replay', 'Базовый расчёт', 'Бастапқы есеп')}</h2>
                <p>
                  {t(
                    'Compare the recorded process with the unmodified queue model before testing a change.',
                    'Сначала сравни исходный журнал и модель очередей без изменений. Затем выбери операцию и измени параметры.',
                    'Алдымен журнал мен өзгеріссіз кезек үлгісін салыстырыңыз. Содан кейін операция мен параметрлерді таңдаңыз.',
                  )}
                </p>
                <div className="stats-grid">
                  <Metric
                    label={t('Log · mean cycle', 'Журнал · средний цикл', 'Журнал · орташа цикл')}
                    value={duration(log.cycle)}
                  />
                  <Metric
                    label={t('Model · mean cycle', 'Модель · средний цикл', 'Үлгі · орташа цикл')}
                    value={duration(baseline.run.log.cycle)}
                  />
                  <Metric
                    label={t('Absolute gap', 'Абсолютная разница', 'Абсолютті айырма')}
                    value={duration(Math.abs(log.cycle - baseline.run.log.cycle))}
                  />
                </div>
                <div className="row trial-suggestion">
                  <FlaskConical />
                  <div>
                    <strong>
                      {label(project, step)} · {duration(source.wait)}
                    </strong>
                    <p>
                      {t(
                        'Average observed gap before this activity. Test one extra slot.',
                        'Средняя пауза перед операцией. Проверь, что изменит дополнительное место.',
                        'Операция алдындағы орташа үзіліс. Қосымша орынды сынап көріңіз.',
                      )}
                    </p>
                  </div>
                  <button
                    className="btn"
                    disabled={!valid || station.capacity >= 256}
                    onClick={() => edit({ capacity: station.capacity + 1 })}
                  >
                    +1 <ArrowRight />
                  </button>
                </div>
              </section>
            )
          )}
          <section className="sheet assumptions">
            <h3>{t('How the model works', 'Как устроен расчёт', 'Есептеу тәсілі')}</h3>
            <p>
              {t(
                'Deterministic FIFO replay of the full log. Each activity has a separate pool, sized to peak observed concurrency (at least one). Cases arrive at the first recorded start. Routes and individual service times come from the log. Transfers, outages and shared staff are not modelled.',
                'Для каждого этапа выделена своя очередь в порядке поступления. Число мест равно пику одновременной работы, минимум одно. Время поступления равно началу первой операции. Маршруты и длительности взяты из полного журнала. Перемещения, поломки и общие работники не учитываются.',
                'Әр кезеңнің өз кезегі бар. Орын саны бір мезетте жұмыс істеген ең көп орынға тең, кемі біреу. Кіріс — әр процестің басталу уақыты. Бағыттар мен ұзақтықтар толық журналдан алынады. Тасымал, ақаулар мен ортақ қызметкерлер есепке алынбайды.',
              )}
            </p>
            <p>
              {t(
                'Queue time is simulated. A gap in a real log can have other causes. Check predictions against an independent period.',
                'Пауза в журнале может иметь другие причины. Расчётную очередь и прогноз нужно проверить на отдельном периоде.',
                'Журналдағы үзілістің себебі басқа болуы мүмкін. Болжамды тәуелсіз кезеңмен тексеріңіз.',
              )}
            </p>
          </section>
        </div>
      </div>
    </section>
  );
}

function Results({
  project,
  log,
  baseline,
  run,
}: {
  project: Project;
  log: Discovery;
  baseline: Run;
  run: Run;
}) {
  const { t, label, duration } = useWords();
  const rows = [...log.nodes.keys()]
    .map((name) => ({
      name,
      base: mean(baseline.waits.get(name)!)!,
      value: mean(run.waits.get(name)!)!,
    }))
    .sort((a, b) => Math.max(b.base, b.value) - Math.max(a.base, a.value));
  const maximum = Math.max(...rows.map((r) => Math.max(r.base, r.value)), 1);
  return (
    <section className="sheet">
      <div className="row">
        <h2>{t('Simulation results', 'Результат симуляции', 'Үлгілеу нәтижесі')}</h2>
        <span className="tag">FIFO · {log.cases.length}</span>
      </div>
      <div className="stats-grid">
        <Metric
          label={t('Mean cycle', 'Средний цикл', 'Орташа цикл')}
          value={duration(run.cycle)}
          hint={
            <>
              {duration(baseline.cycle)} <Change from={baseline.cycle} to={run.cycle} />
            </>
          }
        />
        <Metric
          label={t('Queue per case', 'Очередь на процесс', 'Процеске шаққандағы кезек')}
          value={duration(run.wait)}
          hint={
            <>
              {duration(baseline.wait)} <Change from={baseline.wait} to={run.wait} />
            </>
          }
        />
        <Metric
          label={t('Time to finish', 'До завершения всех', 'Барлығын аяқтау уақыты')}
          value={duration(run.span)}
          hint={
            <>
              {duration(baseline.span)} <Change from={baseline.span} to={run.span} />
            </>
          }
        />
      </div>
      <p>
        {t(
          'Completed by the end of the source period',
          'Завершено к концу исходного периода',
          'Бастапқы кезең соңына дейін аяқталған',
        )}{' '}
        ({duration(run.horizon)}){' '}
        <strong>
          {baseline.completedWithin} → {run.completedWithin} / {log.cases.length}
        </strong>
      </p>
      <h3>{t('Queue per visit', 'Ожидание перед каждой операцией', 'Әр операцияны күту')}</h3>
      <div className="comparison-head">
        <span />
        <span />
        <span>{t('Base', 'База', 'База')}</span>
        <span>{t('Scenario', 'Сценарий', 'Сценарий')}</span>
      </div>
      {rows.map((r) => (
        <div key={r.name} className="comparison-row">
          <strong>{label(project, r.name)}</strong>
          <div>
            <i style={{ width: (100 * r.base) / maximum + '%' }} />
            <i style={{ width: (100 * r.value) / maximum + '%' }} />
          </div>
          <span>{duration(r.base)}</span>
          <span>{duration(r.value)}</span>
        </div>
      ))}
      <small>
        {t(
          'Both calculations include the entry queue. Figures below each KPI show the selected baseline and relative change.',
          'Оба расчёта включают очередь на входе. Под показателями — выбранная база сравнения и изменение относительно неё.',
          'Екі есеп те кіріс кезегін қамтиды. Көрсеткіштер астында негізгі есеп пен өзгеріс берілген.',
        )}
      </small>
    </section>
  );
}
