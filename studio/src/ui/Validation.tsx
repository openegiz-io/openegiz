import { useMemo, useState } from 'react';
import { Check, ClipboardCheck, FileUp, FlaskConical, Save } from 'lucide-react';
import { bakeryFollowUp, MINUTE } from '../domain/examples';
import { download } from '../store';
import { writeCsv } from '../domain/csv';
import { discover, type Discovery } from '../domain/mining';
import { nextPeriod, type Project, type Scenario } from '../domain/project';
import { simulate, validateAgainst } from '../domain/simulation';
import { useWords } from './language';
import { Alert, Empty, Metric } from './common';

type Props = {
  project: Project;
  log: Discovery;
  initial: Scenario | undefined;
  save: (s: Scenario) => Promise<boolean>;
  create: (project: Project) => Promise<void>;
  upload: (s: Scenario) => void;
  back: (s?: Scenario) => void;
};
export function Validation(props: Props) {
  const { project, initial, back } = props;
  const { t } = useWords();
  const [id, setId] = useState(initial?.id ?? project.scenarios[0]?.id ?? '');
  const scenario = project.scenarios.find((s) => s.id === id);
  if (!scenario)
    return (
      <Empty>
        <ClipboardCheck size={38} />
        <h2>{t('No saved scenario yet', 'Сначала сохрани сценарий', 'Алдымен сценарийді сақтаңыз')}</h2>
        <p>
          {t(
            'Record the decision and compare a simulated outcome with a later period.',
            'Здесь можно записать принятое решение и сопоставить прогноз со следующим периодом.',
            'Шешімді жазып, болжамды келесі кезеңмен салыстырыңыз.',
          )}
        </p>
        <button className="btn primary" onClick={() => back()}>
          <FlaskConical />
          {t('Create scenario', 'Создать сценарий', 'Сценарий құру')}
        </button>
      </Empty>
    );
  return (
    <section className="validation">
      <div className="work-toolbar">
        <h1>{t('Validation', 'Проверка сценария', 'Сценарийді тексеру')}</h1>
        <select
          value={id}
          aria-label={t('Saved experiments', 'Сохранённые сценарии', 'Сақталған сценарийлер')}
          className="control history"
          onChange={(e) => setId(e.target.value)}
        >
          {project.scenarios.map((s) => (
            <option value={s.id} key={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <button className="btn toolbar-end" onClick={() => back(scenario)}>
          <FlaskConical />
          {t('Open run', 'Открыть расчёт', 'Есепті ашу')}
        </button>
      </div>
      <div className="page-scroll">
        <Review key={id} {...props} scenario={scenario} />
      </div>
    </section>
  );
}

function Review({ project, scenario, log, save, upload, create }: Props & { scenario: Scenario }) {
  const { t, label, duration, number, date, title, error } = useWords();
  const [problem, setProblem] = useState('');
  const caseNoun =
    project.origin === 'bakery' ? t('Batches', 'Партии', 'Партиялар') : t('Cases', 'Процессы', 'Процестер');
  const [note, setNote] = useState(scenario.decision ?? '');
  const [busy, setBusy] = useState(false);
  const result = useMemo(() => simulate(log, scenario.model), [log, scenario.model]);
  const follow = scenario.followUp;
  const actual = useMemo(() => (follow ? discover(follow.events) : null), [follow]);
  const [measure, setMeasure] = useState<'wait' | 'service'>('wait');
  const comparison = useMemo(
    () => (actual ? validateAgainst(result.log, actual, measure) : null),
    [actual, result, measure],
  );
  const minutes = (ms: number) =>
    ms < MINUTE ? duration(ms) : number(ms / MINUTE) + ' ' + t('min', 'мин', 'мин');
  const d = comparison?.differences;
  const delta = actual ? Math.abs(actual.cycle - result.log.cycle) : 0;
  const match = actual && comparison ? comparison.matched / actual.cases.length : 0;
  const different = d?.some((row) => !result.log.nodes.has(row.activity) || !actual?.nodes.has(row.activity));
  async function record() {
    setBusy(true);
    await save({ ...scenario, decision: note.trim() });
    setNote(note.trim());
    setBusy(false);
  }
  async function loadExample() {
    setBusy(true);
    try {
      await save({ ...scenario, followUp: bakeryFollowUp() });
    } finally {
      setBusy(false);
    }
  }
  async function continueAnalysis() {
    if (!actual) return;
    setBusy(true);
    try {
      const name = title(project).slice(0, 95) + ' · ' + new Date(actual.start).toISOString().slice(0, 10);
      await create(nextPeriod(project, scenario, name));
    } catch (e) {
      setProblem(error(e));
    } finally {
      setBusy(false);
    }
  }
  const saved = (scenario.decision ?? '') === note.trim();
  return (
    <div className="page-inner">
      <div className="page-lead">
        <h2>{scenario.name}</h2>
        <p>
          {t('Created', 'Создан', 'Құрылды')} {date(scenario.createdAt)} · {project.engine} ·{' '}
          {t('Recorded log', 'Исходный журнал', 'Бастапқы журнал')} {date(log.start)}
        </p>
      </div>
      <section className="sheet">
        <h3>{t('Decision log', 'Принятое решение', 'Қабылданған шешім')}</h3>
        <textarea
          aria-label={t('Decision', 'Решение', 'Шешім')}
          rows={3}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t(
            'What changed, when and why?',
            'Что изменили, когда и почему?',
            'Нені, қашан және не үшін өзгерттіңіз?',
          )}
        />
        <div className="row">
          <small>
            {t(
              'Stored locally. No commands are sent to equipment.',
              'Решение хранится локально. Команды на оборудование не отправляются.',
              'Шешім жергілікті сақталады. Жабдыққа пәрмен жіберілмейді.',
            )}
          </small>
          <button className="btn toolbar-end" disabled={busy || saved} onClick={record}>
            {saved && scenario.decision ? (
              <>
                <Check />
                {t('Saved', 'Сохранено', 'Сақталды')}
              </>
            ) : (
              <>
                <Save />
                {t('Save note', 'Сохранить запись', 'Жазбаны сақтау')}
              </>
            )}
          </button>
        </div>
      </section>
      <section className="sheet">
        <div className="row review-actions">
          <div>
            <h3>{t('Follow-up observations', 'Наблюдения после изменения', 'Өзгерістен кейінгі бақылау')}</h3>
            <p>
              {follow
                ? follow.name
                : t(
                    'Choose a comparable shift with the same activity names and event boundaries.',
                    'Загрузи сопоставимую смену с теми же названиями и границами операций.',
                    'Операция атаулары мен шекаралары бірдей ауысымды жүктеңіз.',
                  )}
            </p>
          </div>
          <button
            className="btn primary toolbar-end"
            onClick={() => upload(scenario)}
            disabled={!saved || busy}
          >
            <FileUp />
            {follow
              ? t('Replace CSV', 'Заменить CSV', 'CSV ауыстыру')
              : t('Import CSV', 'Загрузить CSV', 'CSV жүктеу')}
          </button>
        </div>
        {project.origin === 'bakery' && !project.predecessor && !follow && (
          <div className="trial-suggestion row follow-up">
            <p>
              {t(
                'Try a second synthetic shift with three oven slots and a different random seed.',
                'Можно проверить на другой учебной смене с тремя печами. Для неё сгенерированы новые длительности операций.',
                'Үш пеш пен басқа бастапқы мән арқылы жасалған екінші оқу ауысымын қолданып көріңіз.',
              )}
            </p>
            <button className="btn" disabled={!saved || busy} onClick={loadExample}>
              {t('Use sample shift', 'Взять учебную смену', 'Оқу ауысымын пайдалану')}
            </button>
          </div>
        )}
        {follow && (
          <div className="row follow-up">
            {follow.example && (
              <span className="tag">
                {t('Synthetic · 3 ovens', 'Учебная смена · 3 печи', 'Оқу ауысымы · 3 пеш')}
              </span>
            )}
            <button className="btn" disabled={busy || !saved} onClick={continueAnalysis}>
              {t('Open as new project', 'Открыть как новый проект', 'Жаңа жоба ретінде ашу')}
            </button>
            <button
              className="text-button"
              onClick={() => download('follow-up.csv', writeCsv(follow.events))}
            >
              {t('Export follow-up CSV', 'Выгрузить второй журнал', 'Екінші журналды шығару')}
            </button>
          </div>
        )}
        {problem && <Alert>{problem}</Alert>}
        {!saved && (
          <small>
            {t(
              'Save the note before uploading.',
              'Сохрани запись перед загрузкой.',
              'Жүктемес бұрын жазбаны сақтаңыз.',
            )}
          </small>
        )}
        {actual && comparison && (
          <>
            {actual.start < log.end && actual.end > log.start && (
              <Alert>
                {t(
                  'Source and follow-up periods overlap. Confirm they are independent before using the results.',
                  'Периоды пересекаются. Проверь независимость журналов перед использованием результата.',
                  'Кезеңдер қабаттасады. Нәтижені қолданар алдында журналдар тәуелсіздігін тексеріңіз.',
                )}
              </Alert>
            )}
            {(different || actual.points > 0 || actual.overlaps > 0) && (
              <Alert>
                {t(
                  'The two logs differ in coverage, missing end times or concurrent steps. Check comparability before interpreting errors.',
                  'Различаются операции, присутствуют пересечения или отсутствуют окончания. Проверь сопоставимость журналов перед оценкой ошибки.',
                  'Операциялар әртүрлі, қабаттасу бар немесе аяқталу уақыты жоқ. Алдымен салыстыруға болатынын тексеріңіз.',
                )}
              </Alert>
            )}
            <div className="stats-grid">
              <Metric
                label={t('Mean cycle · prediction', 'Средний цикл · прогноз', 'Орташа цикл · болжам')}
                value={minutes(result.log.cycle)}
                hint={caseNoun + ' · ' + number(result.log.cases.length)}
              />
              <Metric
                label={t('Mean cycle · observed', 'Средний цикл · наблюдение', 'Орташа цикл · бақылау')}
                value={actual.points ? '—' : minutes(actual.cycle)}
                hint={caseNoun + ' · ' + number(actual.cases.length)}
              />
              <Metric
                label={t('Absolute error', 'Абсолютная ошибка', 'Абсолютті қате')}
                value={actual.points ? '—' : duration(delta)}
                hint={!actual.points && actual.cycle ? number((100 * delta) / actual.cycle) + '%' : undefined}
              />
            </div>
            <p>
              {t(
                'Cases on a known route',
                'Доля процессов с известным маршрутом',
                'Белгілі бағыттағы процестер',
              )}{' '}
              <strong>{number(100 * match)}%</strong> · {date(actual.start)}
              {date(actual.start) !== date(actual.end) ? ' — ' + date(actual.end) : ''}
            </p>
            <div className="segmented outcomes">
              <button aria-pressed={measure === 'wait'} onClick={() => setMeasure('wait')}>
                {t('Prior gaps', 'Паузы перед операциями', 'Алдыңғы үзілістер')}
              </button>
              <button aria-pressed={measure === 'service'} onClick={() => setMeasure('service')}>
                {t('Service times', 'Время работы', 'Жұмыс уақыты')}
              </button>
            </div>
            <div className="preview-table">
              <table>
                <thead>
                  <tr>
                    <th>
                      {measure === 'wait'
                        ? t('Mean gap', 'Средняя пауза', 'Орташа үзіліс')
                        : t('Mean operation time', 'Среднее время работы', 'Орташа жұмыс уақыты')}
                    </th>
                    <th>{t('Original', 'До изменения', 'Өзгеріске дейін')}</th>
                    <th>{t('Predicted', 'Прогноз', 'Болжам')}</th>
                    <th>{t('Observed', 'Наблюдение', 'Бақылау')}</th>
                    <th>{t('Observed − predicted', 'Наблюдение − прогноз', 'Бақылау − болжам')}</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.differences.map((row) => (
                    <tr key={row.activity}>
                      <td>{label(project, row.activity)}</td>
                      <td>{duration(log.nodes.get(row.activity)?.[measure] ?? null)}</td>
                      <td>{duration(row.predicted)}</td>
                      <td>{duration(row.observed)}</td>
                      <td>
                        {row.predicted === null || row.observed === null
                          ? '—'
                          : duration(row.observed - row.predicted)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>
              {t(
                'Measured from the first start to the last completion, excluding the entry queue. Agreement alone does not establish causation.',
                'Цикл от начала первой операции до окончания последней, без очереди на входе. Совпадение само по себе не доказывает причинную связь.',
                'Цикл алғашқы операциядан соңғысына дейін, кіріс кезегінсіз. Сәйкестік себептік байланысты дәлелдемейді.',
              )}
            </small>
          </>
        )}
      </section>
    </div>
  );
}
