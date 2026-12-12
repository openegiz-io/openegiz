import { useState } from 'react';
import { Box, Workflow, Check, Copy, FileInput, Folder, Pencil, Trash2 } from 'lucide-react';
import type { Project, Workspace } from '../domain/project';
import type { Example } from '../domain/examples';
import { Machine } from './Machine';
import { useWords } from './language';
import { Alert, Dialog, IconButton } from './common';
import { PhysicalExamples } from '../twin/PhysicalExamples';
import type { PhysicalExample } from '../twin/physics';

type Props = {
  project: Project;
  catalog: Workspace[];
  close: () => void;
  open: (id: string) => Promise<void>;
  duplicate: () => Promise<void>;
  rename: (name: string) => Promise<void>;
  remove: (p: Workspace) => Promise<void>;
  example: (kind: Example) => Promise<void>;
  energy: () => Promise<void>;
  physical: (kind: PhysicalExample) => Promise<void>;
  design: (name: string) => Promise<void>;
  build: () => void;
  upload: () => void;
};
export function Projects({
  project,
  catalog,
  close,
  open,
  rename,
  duplicate,
  remove,
  example,
  design,
  energy,
  physical,
  build,
  upload,
}: Props) {
  const { t, date, error, exampleName, title } = useWords();
  const [mode, setMode] = useState('');
  const [name, setName] = useState(title(project));
  const [draftName, setDraftName] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function action(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      await fn();
      setMode('');
    } catch (e) {
      setProblem(error(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t('Local projects', 'Локальные проекты', 'Жергілікті жобалар')} close={close} wide>
      <div className="dialog-content">
        {mode === 'design' ? (
          <form
            className="tb-new row"
            onSubmit={(e) => {
              e.preventDefault();
              void action(() => design(draftName.trim()));
            }}
          >
            <input
              autoFocus
              className="control"
              required
              maxLength={120}
              aria-label={t('Twin project name', 'Название проекта двойника', 'Егіз жобасының атауы')}
              placeholder={t('Project name', 'Название проекта', 'Жоба атауы')}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <button className="btn" onClick={() => setMode('')} type="button">
              {t('Cancel', 'Отмена', 'Бас тарту')}
            </button>
            <button className="btn primary" disabled={busy || !draftName.trim()}>
              {t('Create', 'Создать', 'Құру')}
            </button>
          </form>
        ) : (
          <button className="btn primary full tb-new" onClick={() => setMode('design')}>
            <Workflow />
            {t('New Twin project', 'Новый проект двойника', 'Жаңа егіз жобасы')}
          </button>
        )}
        <div className="new-projects">
          <button disabled={busy} onClick={build}>
            <Box />
            {t('Build a line', 'Создать линию', 'Желі құру')}
          </button>
          <button disabled={busy} onClick={upload}>
            <FileInput />
            {t('Import file', 'Импорт файла', 'Файл импорттау')}
          </button>
        </div>
        <h3>{t('Open a fresh example', 'Открыть новый пример', 'Жаңа мысал ашу')}</h3>
        <div className="new-projects">
          {(['bakery', 'mine'] as const).map((kind) => (
            <button disabled={busy} key={kind} onClick={() => action(() => example(kind))}>
              <Machine asset={kind === 'bakery' ? 'oven' : 'truck'} />
              {exampleName(kind)}
            </button>
          ))}
        </div>
        <button className="tb-energy" disabled={busy} onClick={() => action(energy)}>
          <Machine asset="oven" />
          <span>
            <strong>{t('Oven · Energy', 'Печь · Энергия', 'Пеш · Энергия')}</strong>
            <small>
              {t(
                'Twin Builder · Power, energy and cost over time',
                'Twin Builder · Мощность, энергия и стоимость по шагам',
                'Twin Builder · Қуат, энергия және құн',
              )}
            </small>
          </span>
        </button>
        <PhysicalExamples choose={(kind) => void action(() => physical(kind))} disabled={busy} />
        <h3>{t('Saved in this browser', 'Сохранено в этом браузере', 'Осы браузерде сақталған')}</h3>
        {catalog.map((p) => (
          <div className="project-line row" key={p.id}>
            {mode === 'rename' && p.id === project.id ? (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void action(() => rename(name.trim()));
                }}
              >
                <input
                  className="control"
                  aria-label={t('Name', 'Название', 'Атауы')}
                  maxLength={120}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button className="btn primary" disabled={busy || !name.trim()}>
                  <Check />
                  {t('Save', 'Сохранить', 'Сақтау')}
                </button>
              </form>
            ) : mode === 'delete-' + p.id ? (
              <>
                <span>
                  {t('Delete', 'Удалить', 'Жою')} «{title(p)}»?
                </span>
                <button className="btn toolbar-end" onClick={() => setMode('')}>
                  {t('Cancel', 'Отмена', 'Бас тарту')}
                </button>
                <button className="btn danger" disabled={busy} onClick={() => action(() => remove(p))}>
                  {t('Delete locally', 'Удалить локально', 'Жергілікті жою')}
                </button>
              </>
            ) : (
              <>
                <button
                  className="project-link"
                  disabled={busy}
                  onClick={() => (p.id === project.id ? close() : action(() => open(p.id)))}
                >
                  <Folder />
                  <span>
                    {title(p)}
                    <small>
                      {date(p.updatedAt)} ·{' '}
                      {p.origin === 'design'
                        ? 'Twin Builder'
                        : p.origin === 'telemetry'
                          ? 'OpenEgiz · ' + t('Telemetry', 'Телеметрия', 'Телеметрия')
                          : p.origin === 'csv'
                            ? 'CSV'
                            : t('Synthetic', 'Синтетика', 'Синтетика')}
                    </small>
                  </span>
                  {p.id === project.id && <Check className="checked" />}
                </button>
                {p.id === project.id ? (
                  <>
                    <IconButton
                      label={t('Rename', 'Переименовать', 'Атауын өзгерту')}
                      onClick={() => setMode('rename')}
                    >
                      <Pencil />
                    </IconButton>
                    <IconButton
                      disabled={busy}
                      label={t('Duplicate', 'Создать копию', 'Көшірме жасау')}
                      onClick={() => action(duplicate)}
                    >
                      <Copy />
                    </IconButton>
                  </>
                ) : (
                  <IconButton
                    disabled={busy}
                    label={t('Delete', 'Удалить', 'Жою') + ' ' + p.name}
                    onClick={() => setMode('delete-' + p.id)}
                  >
                    <Trash2 />
                  </IconButton>
                )}
              </>
            )}
          </div>
        ))}
        <small>
          {t(
            'Export JSON for backups or to use a project on a different device. Clearing site data removes local projects.',
            'Для резервной копии и переноса на другое устройство экспортируй JSON. Очистка данных сайта удалит локальные проекты.',
            'Сақтық көшірме немесе басқа құрылғыға көшіру үшін JSON экспорттаңыз. Сайт деректерін тазарту жобаларды жояды.',
          )}
        </small>
        {problem && <Alert>{problem}</Alert>}
      </div>
    </Dialog>
  );
}

export function Guide({ close }: { close: () => void }) {
  const { t } = useWords();
  return (
    <Dialog title={t('Working in Studio', 'Работа в Studio', 'Studio қолдану')} close={close}>
      <div className="dialog-content guide">
        <h3>Twin Builder</h3>
        <p>
          {t(
            'Open Twin to derive a drawing from the current log, or start a new Twin project in Projects. Drag equipment onto the canvas or click a library item. Use the object tree to find a block.',
            'Открой «Двойник», чтобы построить схему из журнала. Для чистого холста выбери «Проекты → Новый проект двойника». Перетащи оборудование или нажми на него в библиотеке. Дерево объектов поможет найти блок.',
            'Журналдан сызба жасау үшін «Егіз» ашыңыз. Бос кенеп үшін «Жобалар → Жаңа егіз жобасы» таңдаңыз. Жабдықты кітапханадан сүйреңіз немесе басыңыз. Блокты нысан ағашынан табуға болады.',
          )}
        </p>
        <p>
          {t(
            'Connect filled outputs to hollow inputs of the same colour, or use Connect. Circles carry cases, purple squares carry numbers, and grey sockets attach components to an assembly. A signal takes effect when its variable is used in a formula.',
            'Соедини закрашенный выход с пустым входом того же цвета или нажми «Соединить». Зелёные порты передают партии, фиолетовые — числа. Серые связывают части с узлом. Для расчёта укажи подключённую переменную в формуле.',
            'Боялған шығысты бір түстес бос кіріспен жалғаңыз немесе «Қосу» басыңыз. Жасыл порттар партияларды, күлгін порттар сандарды, сұр порттар құрамды көрсетеді. Айнымалыны формулаға қосыңыз.',
          )}
        </p>
        <p>
          {t(
            'Run checks the model and generates a new workload. Open Process Mining to keep the run as a separate project. Use Parameter study to compare inputs. Try Oven · Energy for a sampled numeric Twin.',
            '«Запуск» проверит схему и рассчитает новую нагрузку. Кнопка Process Mining сохранит результат в отдельном проекте. «Сравнение параметров» покажет эффект изменения одного входа. Для расчёта по времени открой пример «Печь · Энергия».',
            '«Бастау» сызбаны тексеріп, жаңа жүктемені есептейді. Process Mining нәтижені бөлек жобаға сақтайды. «Параметрді зерттеу» бір кірістің өзгерісін салыстырады. Уақыт бойынша есептеу үшін «Пеш · Энергия» мысалын ашыңыз.',
          )}
        </p>
        <p className="mono">
          Ctrl/⌘ Z · {t('Undo', 'Отмена', 'Болдырмау')}　 Ctrl/⌘ D · {t('Duplicate', 'Копия', 'Көшірме')}　 F
          · {t('Fit', 'Уместить', 'Сыйғызу')}
        </p>
        <h3>{t('Continuous simulation', 'Непрерывное моделирование', 'Үздіксіз модельдеу')}</h3>
        <p>
          {t(
            'Try Oven · Heating and cooling in Projects. Pin the baseline on the plot, change the heater power and run again. Check both curves at 45 minutes. The tank example closes the loop between the measured level and simulated pump.',
            'Открой «Печь · Нагрев и остывание» в проектах. Закрепи базовый расчёт на графике, измени мощность нагревателя и запусти модель снова. Сравни кривые на 45-й минуте. В примере резервуара регулятор меняет приток по текущему уровню.',
            'Жобалардан «Пеш · Қыздыру және суыту» мысалын ашыңыз. Негізгі есепті бекітіп, қуатты өзгертіп, қайта бастаңыз. 45 минуттағы қисықтарды салыстырыңыз. Резервуарда реттегіш ағынды деңгей бойынша өзгертеді.',
          )}
        </p>
        <p>
          {t(
            'Add a State for each quantity that accumulates over time. Set its initial value and derivative. Set the time unit and maximum step in Run settings. The plot can compare measurements or create state intervals for Process Mining.',
            'Для каждой накапливаемой величины добавь «Состояние». Задай начальное значение и производную. В параметрах запуска выбери единицу времени и максимальный шаг. С графика можно загрузить замеры для сравнения и создать журнал интервалов для Process Mining.',
            'Уақыт бойынша өзгеретін әр шама үшін «Күй» қосыңыз. Бастапқы мән мен туындыны беріңіз. Іске қосу баптауларында уақыт бірлігін және қадамды таңдаңыз. Графиктен өлшемдерді салыстыруға және Process Mining үшін аралықтар жасауға болады.',
          )}
        </p>
        <h3>01 · Process Mining</h3>
        <p>
          {t(
            'Each case is a sequence of events ordered by start. Labels on the paths count hand-offs. Mean service time appears beneath each station. Select a transition or activity to inspect the source.',
            'Каждый процесс — цепочка событий по времени начала. На стрелках указано число переходов, под оборудованием — среднее время работы. Выбери операцию или переход для разбора событий.',
            'Әр процесс басталу уақыты бойынша реттелген оқиғалар тізбегі. Көрсеткілер өту санын, жабдық астындағы жазу орташа жұмыс уақытын көрсетеді. Операцияны не өтуді таңдаңыз.',
          )}
        </p>
        <p>
          {t(
            'The frequent routes use at least half the count of the busiest link. A gap is the time between a completion and the next start. Overlaps and missing ends are excluded from gap averages. P90 is the 90th percentile.',
            'Сплошная линия означает не менее половины частоты самого частого перехода. Пауза — время между концом операции и следующим началом. Пересечения и пропущенные окончания исключаются из среднего. P90 — 90-й процентиль.',
            'Жиі өтулер ең танымал өтудің кемінде жартысындай кездеседі. Үзіліс бір операцияның соңы мен келесісінің басталуы арасындағы уақыт. Қабаттасу мен аяқталмаған оқиғалар орташа үзіліске кірмейді. P90 — 90-процентиль.',
          )}
        </p>
        <h3>02 · {t('Replay and experiment', 'Воспроизведение и сценарии', 'Ойнату және сценарийлер')}</h3>
        <p>
          {t(
            'Drag the timeline to inspect a moment. At 1× the full log plays in 45 seconds. Choose What if to change capacity, service times or arrival spacing across the full log. Save a run to replay it.',
            'Перемещай курсор по шкале времени. При скорости 1× журнал воспроизводится за 45 секунд. В «Что, если» меняй число мест, время работы или интервал поступления. Расчёт идёт по полному журналу. Сохрани результат для воспроизведения.',
            'Уақыт жүгірткісін жылжытыңыз. 1× жылдамдықпен журнал 45 секундта ойнатылады. «Егер» бөлімінде орын санын, жұмыс уақытын, келу аралығын өзгертіңіз. Толық журнал қолданылады. Ойнату үшін нәтижені сақтаңыз.',
          )}
        </p>
        <h3>03 · {t('Check the outcome', 'Проверка результата', 'Нәтижені тексеру')}</h3>
        <p>
          {t(
            'Record your decision and import a separate period for validation. The examples are synthetic. Projects stay on this device. Use JSON export to keep a copy.',
            'Запиши решение и загрузи отдельный период для проверки. Примеры синтетические. Проекты хранятся в браузере. Экспортируй JSON для резервной копии.',
            'Шешімді жазып, тексеру үшін бөлек кезеңді жүктеңіз. Мысалдар жасанды. Жобалар браузерде сақталады. Сақтық көшірме үшін JSON экспорттаңыз.',
          )}
        </p>
      </div>
    </Dialog>
  );
}
