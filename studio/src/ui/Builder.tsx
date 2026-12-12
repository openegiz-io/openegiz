import { useState } from 'react';
import { ArrowDown, ArrowUp, Box, Plus, Trash2, Workflow } from 'lucide-react';
import { assets, generate, lineSchema, type Asset, type Line } from '../domain/examples';
import { newProject, type Project } from '../domain/project';
import { Alert, IconButton } from './common';
import { Machine } from './Machine';
import { useWords } from './language';

export function Builder({
  project,
  create,
}: {
  project: Project;
  create: (project: Project) => Promise<void>;
}) {
  const { t, label, error } = useWords();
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
    if (!project.line) return;
    const main = project.reference ?? project.line.stages.map((s) => s.name);
    const byName = new Map(project.line.stages.map((s) => [s.name, s]));
    const stages = main.map((n) => byName.get(n)).filter((s) => s !== undefined);
    if (!stages.length) return;
    setLine({ ...project.line, stages: stages.map((s) => ({ ...s, name: label(project, s.name) })) });
    setName((project.name + ' · ' + t('Copy', 'Копия', 'Көшірме')).slice(0, 120));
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
        {project.line && (
          <button className="btn toolbar-end" onClick={fromCurrent}>
            <Box />
            {t('Copy main route', 'Скопировать основной маршрут', 'Негізгі бағытты көшіру')}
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
                  value={Number.isNaN(line[key]) ? '' : line[key]}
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
            <div className="builder-steps">
              {line.stages.map((s, i) => (
                <div className="build-step" key={i}>
                  <div className="step-image">
                    <span className="mono">{String(i + 1).padStart(2, '0')}</span>
                    <Machine asset={s.asset} />
                  </div>
                  <label className="field">
                    {t('Activity', 'Операция', 'Операция')}
                    <input
                      value={s.name}
                      maxLength={100}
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
          {problem && <Alert>{problem}</Alert>}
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
