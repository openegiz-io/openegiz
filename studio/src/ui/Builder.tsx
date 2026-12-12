import { useState } from 'react';
import { ArrowDown, ArrowUp, Box, Plus, Trash2, Workflow } from 'lucide-react';
import { assets, generate, lineSchema, type Asset, type Line } from '../domain/examples';
import { draftLine, lineLoad } from '../domain/line';
import type { Discovery } from '../domain/mining';
import { newProject, type Project } from '../domain/project';
import { Alert, IconButton } from './common';
import { Machine } from './Machine';
import { assetFor, useWords } from './language';

export function Builder({
  project,
  log,
  create,
}: {
  project: Project;
  log: Discovery | null;
  create: (project: Project) => Promise<void>;
}) {
  const { t, label, error, number, title } = useWords();
  const [name, setName] = useState(t('New line', 'Новая линия', 'Жаңа желі'));
  const newStep = (i: number) => ({
    name: t('Station', 'Участок', 'Бекет') + ' ' + i,
    asset: 'machine' as Asset,
    minutes: 5,
    capacity: 1,
  });
  const [line, setLine] = useState<Line>({
    count: 24,
    cadence: 8,
    seed: 1,
    spread: 10,
    stages: [
      { ...newStep(1), minutes: 6 },
      { ...newStep(2), minutes: 10 },
      { ...newStep(3), minutes: 4 },
    ],
  });
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState(false);
  const [dragged, setDragged] = useState<number | null>(null);
  const load = lineLoad(line);
  const [busy, setBusy] = useState(false);
  const titles: Record<Asset, string> = {
    mixer: t('Mixer', 'Смеситель', 'Араластырғыш'),
    former: t('Former', 'Формовщик', 'Қалыптағыш'),
    oven: t('Oven', 'Печь', 'Пеш'),
    proofer: t('Cabinet', 'Шкаф', 'Шкаф'),
    packer: t('Pack line', 'Упаковщик', 'Қаптағыш'),
    scale: t('Scale', 'Весы', 'Таразы'),
    loader: t('Loader', 'Погрузчик', 'Тиегіш'),
    truck: t('Truck', 'Самосвал', 'Самосвал'),
    crusher: t('Crusher', 'Дробилка', 'Ұсатқыш'),
    fuel: t('Tank', 'Ёмкость', 'Сыйымдылық'),
    machine: t('Machine', 'Станок', 'Станок'),
  };
  function update(changes: Partial<Line>) {
    setLine({ ...line, ...changes });
    setProblem('');
  }
  function move(i: number, by: number) {
    const stages = [...line.stages];
    stages.splice(i + by, 0, ...stages.splice(i, 1));
    update({ stages });
  }
  function stage(i: number, changes: Partial<Line['stages'][number]>) {
    update({ stages: line.stages.map((s, index) => (index === i ? { ...s, ...changes } : s)) });
  }
  function fromCurrent() {
    if (!log) return;
    const route = project.reference ?? log.variants[0].route;
    if (route.length > 20) {
      setProblem(
        t(
          'Choose a reference route of 20 visits or fewer.',
          'Выбери эталонный маршрут до 20 операций.',
          '20 операцияға дейінгі эталон бағытты таңдаңыз.',
        ),
      );
      return;
    }
    const draft = draftLine(log, route, project.line);
    const stages = draft.stages.map((stage, index) => ({
      ...stage,
      name: stage.name.replace(route[index], () => label(project, route[index])),
      asset: assetFor(project, route[index]),
    }));
    setLine({ ...draft, stages });
    setCopied(true);
    setName((title(project) + ' · ' + t('Copy', 'Копия', 'Көшірме')).slice(0, 120));
    setProblem('');
  }
  async function run() {
    setBusy(true);
    setProblem('');
    try {
      const result = lineSchema.safeParse(line);
      if (!result.success) {
        setProblem(
          t(
            'Enter valid parameters and a unique name for each activity.',
            'Проверь значения и задай уникальное имя каждой операции.',
            'Мәндерді тексеріп, әр операцияға бірегей атау беріңіз.',
          ),
        );
        return;
      }
      const events = generate(result.data);
      await create(newProject(name, 'builder', events, { line: result.data }));
    } catch (e) {
      setProblem(error(e));
    } finally {
      setBusy(false);
    }
  }
  const params = [
    ['count', t('Cases', 'Число партий', 'Партия саны'), 1, 500, 1],
    ['cadence', t('Interval, min', 'Интервал, мин', 'Аралық, мин'), 0.1, 1440, 0.1],
    ['spread', t('Variation, ±%', 'Разброс, ±%', 'Ауытқу, ±%'), 0, 75, 1],
    ['seed', t('Random seed', 'Зерно генератора', 'Бастапқы мән'), 0, 2147483647, 1],
  ] as const;
  return (
    <section className="builder">
      <div className="work-toolbar">
        <h1>{t('Line builder', 'Конструктор линии', 'Желі құрастыру')}</h1>
        {log && (
          <button className="btn toolbar-end" onClick={fromCurrent}>
            <Box />
            {t('Copy reference route', 'Взять эталонный маршрут', 'Эталон бағытты көшіру')}
          </button>
        )}
      </div>
      <div className="page-scroll">
        <form
          className="page-inner"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <div className="page-lead">
            <h2>{t('Create a process model', 'Новая модель процесса', 'Жаңа процесс үлгісі')}</h2>
            <p>
              {t(
                'Each case visits all stations in order. The simulation creates a new project with a synthetic log and keeps your current project intact.',
                'Каждая партия проходит все этапы по порядку. Для расчётного журнала будет создан отдельный проект. Исходные данные сохранятся.',
                'Әр партия барлық кезеңнен ретімен өтеді. Жасанды журнал үшін бөлек жоба құрылады. Бастапқы деректер сақталады.',
              )}
            </p>
          </div>
          {copied && (
            <div className="draft-notice">
              <strong>{title(project)}</strong> ·{' '}
              {t(
                'Review the draft. Repeated visits use separate slots.',
                'Проверь черновик. Повторные операции получают отдельные места.',
                'Жобаны тексеріңіз. Қайталанған операциялар жеке орындар алады.',
              )}
              {!project.line && (
                <>
                  {' '}
                  {t(
                    'Estimates use average service, peak concurrency and median time between starts. Up to 500 cases. Fill unknown durations.',
                    'Оценки основаны на среднем времени работы, пике параллельности и медианном интервале. До 500 партий. Заполни пропущенные длительности.',
                    'Орташа уақыт, ең көп қатарлас жұмыс және медианалық аралық алынды. 500 партияға дейін. Белгісіз ұзақтықты толтырыңыз.',
                  )}
                </>
              )}
            </div>
          )}
          {problem && <Alert>{problem}</Alert>}
          <div className="sheet builder-settings">
            <label className="field">
              {t('Project', 'Проект', 'Жоба')}
              <input maxLength={120} required value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {params.map(([key, title, min, max, step]) => (
              <label key={key} className="field">
                {title}
                <input
                  required
                  type="number"
                  min={min}
                  max={max}
                  step={step}
                  value={Number.isNaN(line[key]) || (key === 'cadence' && !line[key]) ? '' : line[key]}
                  onChange={(e) => update({ [key]: e.target.valueAsNumber })}
                />
              </label>
            ))}
          </div>
          <div className="sheet">
            <div className="row">
              <h3>{t('Activity sequence', 'Последовательность операций', 'Операциялар реті')}</h3>
              <span className="muted toolbar-end">{line.stages.length} / 20</span>
            </div>
            {load && (
              <div className="load-summary">
                <span>
                  {t('Service without queues', 'Работа без очередей', 'Кезексіз жұмыс')}{' '}
                  <b>
                    {number(load.service)} {t('min', 'мин', 'мин')}
                  </b>
                </span>
                <span>
                  {t('Highest nominal load', 'Наибольшая расчётная нагрузка', 'Ең жоғары есептік жүктеме')}{' '}
                  <b className={load.limit > 1 ? 'hot-text' : ''}>
                    {load.stage.name} · {number(load.limit * 100)}%
                  </b>
                </span>
                {load.limit > 1 && (
                  <small>
                    {t(
                      'Above 100% demand exceeds the nominal service rate. A queue can build up.',
                      'При нагрузке выше 100% партии поступают быстрее, чем участок их обрабатывает. Возможна очередь.',
                      '100%-дан асқанда сұраныс учаске қуатынан жоғары. Кезек болуы мүмкін.',
                    )}
                  </small>
                )}
              </div>
            )}
            <div className="builder-steps">
              {line.stages.map((s, i) => (
                <div
                  className={'build-step' + (dragged === i ? ' dragging' : '')}
                  key={i}
                  onDragOver={(e) => {
                    if (dragged !== null) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragged !== null) move(dragged, i - dragged);
                    setDragged(null);
                  }}
                >
                  <div
                    className="step-image"
                    draggable
                    title={t('Drag to reorder', 'Перетащи для перемещения', 'Ретін өзгерту үшін жылжытыңыз')}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', s.name);
                      setDragged(i);
                    }}
                    onDragEnd={() => setDragged(null)}
                  >
                    <span className="mono">{String(i + 1).padStart(2, '0')}</span>
                    <Machine asset={s.asset} />
                  </div>
                  <label className="field">
                    {t('Activity', 'Операция', 'Операция')}
                    <input
                      value={s.name}
                      maxLength={120}
                      required
                      onChange={(e) => stage(i, { name: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    {t('Symbol', 'Обозначение', 'Белгі')}
                    <select value={s.asset} onChange={(e) => stage(i, { asset: e.target.value as Asset })}>
                      {assets.map((a) => (
                        <option key={a} value={a}>
                          {titles[a]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    {t('Minutes', 'Минуты', 'Минут')}
                    <input
                      type="number"
                      min={0.1}
                      max={1440}
                      step={0.1}
                      value={s.minutes || ''}
                      required
                      onChange={(e) => stage(i, { minutes: +e.target.value })}
                    />
                  </label>
                  <label className="field">
                    {t('Slots', 'Места', 'Орындар')}
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={s.capacity || ''}
                      required
                      onChange={(e) => stage(i, { capacity: +e.target.value })}
                    />
                  </label>
                  <div className="row step-controls">
                    <IconButton
                      label={t('Move up', 'Выше', 'Жоғары') + ' ' + (i + 1)}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </IconButton>
                    <IconButton
                      label={t('Move down', 'Ниже', 'Төмен') + ' ' + (i + 1)}
                      disabled={i === line.stages.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </IconButton>
                    <IconButton
                      label={t('Remove activity', 'Удалить операцию', 'Операцияны жою') + ' ' + (i + 1)}
                      disabled={line.stages.length === 1}
                      onClick={() => update({ stages: line.stages.filter((_, j) => j !== i) })}
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
            <button
              className="btn"
              type="button"
              disabled={line.stages.length >= 20}
              onClick={() => {
                let i = line.stages.length + 1;
                while (line.stages.some((s) => s.name === newStep(i).name)) i++;
                update({ stages: [...line.stages, newStep(i)] });
              }}
            >
              <Plus />
              {t('Add activity', 'Добавить операцию', 'Операция қосу')}
            </button>
          </div>
          <div className="row build-footer">
            <small>
              {t(
                'Slots are parallel resources. Variation applies to each service time. The same seed reproduces the same samples.',
                'Места работают параллельно. Разброс задаётся для времени каждой операции. Одинаковое зерно воспроизводит расчёт.',
                'Орындар қатар жұмыс істейді. Ауытқу әр операция уақытына қолданылады. Бастапқы мән есепті қайталауға мүмкіндік береді.',
              )}
            </small>
            <button className="btn primary" type="submit" disabled={busy || !name.trim()}>
              <Workflow />
              {t('Simulate and open', 'Рассчитать и открыть', 'Есептеу және ашу')}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
