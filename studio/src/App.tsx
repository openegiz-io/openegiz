import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Boxes,
  Check,
  ChevronDown,
  CircleHelp,
  ClipboardCheck,
  Download,
  FlaskConical,
  FolderOpen,
  GitFork,
  Globe2,
  HardDrive,
  ListTree,
  Workflow,
  Upload,
  X,
} from 'lucide-react';
import logo from '../../docs/img/openegiz-icon-dark.svg';
import { discover } from './domain/mining';
import { simulate } from './domain/simulation';
import { writeCsv } from './domain/csv';
import { StudioError } from './domain/log';
import {
  designProject,
  exampleProject,
  parseProject,
  projectJson,
  projectFormat,
  workspaceEntry,
  sameLog,
  type Project,
  type Scenario,
} from './domain/project';
import { download, readProject, removeProject, saveProject } from './store';
import { LanguageContext, languages, useWords, type Language } from './ui/language';
import { energyModel } from './twin/energy';
import { physicalExample } from './twin/physics';
import { TwinBuilder } from './twin/TwinBuilder';
import { Process } from './ui/Process';
import { Journal } from './ui/Journal';
import { Builder } from './ui/Builder';
import { Experiments } from './ui/Experiments';
import { Validation } from './ui/Validation';
import { ImportDialog } from './ui/ImportDialog';
import { Projects, Guide } from './ui/Projects';
import { Alert, Dialog, IconButton, Empty } from './ui/common';
import type { Selection } from './ui/Flow';

type View = 'twin' | 'process' | 'log' | 'builder' | 'experiments' | 'validation';
type Modal = 'projects' | 'import' | 'export' | 'help' | 'verify' | null;
import { remember, physicsEntry, type State } from './session';
function Studio({ setup, switchLanguage }: { setup: State; switchLanguage: (language: Language) => void }) {
  const { t, language, exampleName, error, title } = useWords();
  const [project, setProject] = useState(setup.initial);
  const [catalog, setCatalog] = useState(setup.catalog);
  const [view, setView] = useState<View>(() =>
    setup.initial.origin === 'design' ||
    physicsEntry() ||
    document.documentElement.dataset.view === 'twin' ||
    new URLSearchParams(location.search).get('view') === 'twin' ||
    location.hash === '#twin'
      ? 'twin'
      : 'process',
  );
  const latest = useRef(setup.initial);
  const writes = useRef(Promise.resolve());
  const [modal, show] = useState<Modal>(null);
  const [message, notify] = useState('');
  const [focus, setFocus] = useState<string | null>(null);
  const [target, setTarget] = useState<Selection | null>(null);
  const [scenarioId, pick] = useState('');
  const [replay, setReplay] = useState(false);
  const scenario = project.scenarios.find((s) => s.id === scenarioId);
  const source = useMemo(() => (project.events.length ? discover(project.events) : null), [project.events]);
  const active = useMemo(
    () => (replay && scenario && source ? simulate(source, scenario.model).log : source),
    [replay, source, scenario],
  );
  const temporary = setup.temporary;
  const menu = [
    ['twin', Workflow, t('Twin', 'Двойник', 'Егіз')],
    ['process', GitFork, t('Process', 'Процесс', 'Процесс')],
    ['log', ListTree, t('Events', 'Журнал', 'Журнал')],
    ['builder', Box, t('Line', 'Линия', 'Желі')],
    ['experiments', FlaskConical, t('What if', 'Сценарии', 'Сценарий')],
    ['validation', ClipboardCheck, t('Validate', 'Проверка', 'Тексеру')],
  ] as const;
  function go(next: View) {
    setView(next);
    setTarget(null);
    setFocus(null);
    if (next !== 'process' && next !== 'log') setReplay(false);
    show(null);
  }
  function switchProject(next: Project) {
    latest.current = next;
    setProject(next);
    pick('');
    setReplay(false);
    go(next.origin === 'design' ? 'twin' : 'process');
    notify('');
    if (!temporary) remember(next.id);
  }
  async function persist(next: Project, previous?: number) {
    if (temporary) projectJson(next);
    else await saveProject(next, previous);
    const { id } = next;
    setCatalog((items) => [workspaceEntry(next), ...items.filter((item) => item.id !== id)]);
    if (temporary) setVolatile((items) => ({ ...items, [id]: next }));
  }
  const [volatile, setVolatile] = useState<Record<string, Project>>({ [setup.initial.id]: setup.initial });
  async function create(next: Project) {
    await persist(next);
    switchProject(next);
  }
  // Serialize committed editor actions so two quick moves cannot race the
  // previous-revision check. Other browser tabs still use optimistic locking.
  function update(patch: Partial<Project>) {
    const task = writes.current.then(async () => {
      const current = latest.current;
      if (current.id !== project.id) throw new StudioError('conflict');
      const next: Project = {
        ...current,
        ...patch,
        format: projectFormat({ ...current, ...patch }),
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };
      await persist(next, current.updatedAt);
      if (latest.current.id === current.id) {
        latest.current = next;
        setProject(next);
      }
    });
    writes.current = task.catch(() => {});
    return task;
  }
  async function save(s: Scenario) {
    try {
      const scenarios = project.scenarios.some((item) => item.id === s.id)
        ? project.scenarios.map((item) => (item.id === s.id ? s : item))
        : [s, ...project.scenarios];
      if (scenarios.length > 50) throw new StudioError('limit');
      await update({ scenarios });
      pick(s.id);
      return true;
    } catch (e) {
      notify(error(e));
      return false;
    }
  }
  const close = () => show(null);
  const openImport = () => show('import');
  const projectTitle = title(project);
  const rule = project.executed?.threshold;
  const trigger = rule && project.executed?.model.blocks.find((b) => b.id === rule.state);
  return (
    <div className="studio">
      <header className="app-header">
        <div className="brand">
          <img src={logo} alt="" />
          <span>
            OpenEgiz <b>Studio</b>
          </span>
        </div>
        <button className="project-switch" title={projectTitle} onClick={() => show('projects')}>
          <Boxes />
          <span>{projectTitle}</span>
          <ChevronDown />
        </button>
        <span className="source-label">
          {project.origin === 'design'
            ? t('Design', 'Проектирование', 'Жобалау')
            : project.origin === 'twin'
              ? t('Simulation', 'Симуляция', 'Үлгілеу')
              : project.origin === 'telemetry'
                ? 'OpenEgiz · ' + t('Telemetry', 'Телеметрия', 'Телеметрия')
                : project.origin === 'csv'
                  ? 'CSV'
                  : t('Sample data', 'Учебные данные', 'Оқу деректері')}
        </span>
        <div className="app-actions">
          <span
            className="local-indicator"
            title={t('Saved in this browser', 'Сохранено в этом браузере', 'Браузерде сақталған')}
          >
            <HardDrive />
            {temporary ? t('In memory', 'В памяти', 'Жадта') : t('Local', 'Локально', 'Жергілікті')}
            {!temporary && <Check />}
          </span>
          <button onClick={openImport} aria-label={t('Import', 'Импорт', 'Импорт')}>
            <Upload />
            <span>{t('Import', 'Импорт', 'Импорт')}</span>
          </button>
          <button onClick={() => show('export')} aria-label={t('Export', 'Экспорт', 'Экспорт')}>
            <Download />
            <span>{t('Export', 'Экспорт', 'Экспорт')}</span>
          </button>
          <span className="separator" />
          <label className="language">
            <Globe2 />
            <select
              aria-label={t('Language', 'Язык', 'Тіл')}
              value={language}
              onChange={(e) => {
                const next = e.target.value as Language;
                switchLanguage(next);
                const url = new URL(location.href);
                if (url.searchParams.has('lang')) {
                  url.searchParams.set('lang', next);
                  history.replaceState(null, '', url);
                }
              }}
            >
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l.toUpperCase()}
                </option>
              ))}
            </select>
            <ChevronDown />
          </label>
        </div>
      </header>
      <div className="workbench">
        <nav aria-label={t('Workspace', 'Рабочее пространство', 'Жұмыс кеңістігі')}>
          {menu.map(([key, Icon, title]) => (
            <button
              key={key}
              aria-current={key === view ? 'page' : undefined}
              className="rail-key"
              onClick={() => go(key)}
            >
              <Icon />
              <span>{title}</span>
            </button>
          ))}
          <div className="rail-spacer" />
          <button className="rail-key project-menu" onClick={() => show('projects')}>
            <FolderOpen />
            <span>{t('Projects', 'Проекты', 'Жобалар')}</span>
          </button>
          <button className="rail-key" onClick={() => show('help')}>
            <CircleHelp />
            <span>{t('Help', 'Справка', 'Көмек')}</span>
          </button>
        </nav>
        <main key={project.id}>
          {temporary && (
            <Alert>
              {t(
                'Local storage unavailable. Use JSON export before reloading.',
                'Хранилище недоступно. До перезагрузки экспортируй JSON.',
                'Сақтау орны қолжетімсіз. Қайта жүктеу алдында JSON экспорттаңыз.',
              )}
            </Alert>
          )}
          {replay && scenario && (
            <div className="simulation-banner row">
              <FlaskConical />
              <strong>
                {t('Simulation', 'Симуляция', 'Үлгілеу')} · {scenario.name}
              </strong>
              <button
                className="text-button"
                onClick={() => {
                  setReplay(false);
                  go('process');
                }}
              >
                {t('Back to source log', 'К исходному журналу', 'Бастапқы журналға')}
                <X />
              </button>
            </div>
          )}
          {!replay && project.executed?.model.clock && (view === 'process' || view === 'log') && (
            <div className="simulation-banner row">
              <FlaskConical />
              <strong>
                {t('Simulation', 'Симуляция', 'Үлгілеу')} ·{' '}
                {rule && trigger
                  ? trigger.symbol + ' ≥ ' + rule.limit + ' ' + trigger.unit
                  : t(
                      'Signals at case release',
                      'Сигналы при поступлении партий',
                      'Партия келгендегі сигналдар',
                    )}
              </strong>
              <button className="text-button" onClick={() => go('twin')}>
                <Workflow />
                Twin Builder
              </button>
            </div>
          )}
          {view === 'twin' && <TwinBuilder project={project} log={source} update={update} create={create} />}
          {!active && view !== 'twin' && view !== 'builder' && (
            <Empty>
              <Workflow />
              <h2>{t('No events yet', 'Пока нет событий', 'Оқиғалар әлі жоқ')}</h2>
              <p>
                {t(
                  'Run your drawing and select Process Mining to create an event log, or import observed events in a new project.',
                  'Запусти модель и выбери Process Mining для создания журнала. Можно также загрузить наблюдения отдельным проектом.',
                  'Үлгіні іске қосып, журнал құру үшін Process Mining таңдаңыз. Немесе оқиғаларды жаңа жобаға жүктеңіз.',
                )}
              </p>
              <div className="row">
                <button className="btn primary" onClick={() => go('twin')}>
                  Twin Builder
                </button>
                <button className="btn" onClick={openImport}>
                  {t('Import', 'Импорт', 'Импорт')}
                </button>
              </div>
            </Empty>
          )}
          {view === 'process' && active && (
            <Process
              key={replay ? 'simulation' : 'log'}
              project={project}
              log={active}
              focus={focus}
              onEvents={(s) => {
                go('log');
                setTarget(s);
              }}
              onScenario={(n) => {
                if (!replay) pick('');
                go('experiments');
                setFocus(n);
              }}
              setReference={(reference) => void update({ reference }).catch((e) => notify(error(e)))}
            />
          )}
          {view === 'log' && active && (
            <Journal
              project={project}
              log={active}
              target={target}
              openMap={(n) => {
                go('process');
                setFocus(n);
              }}
            />
          )}
          {view === 'builder' && <Builder log={source} project={project} create={create} />}
          {view === 'experiments' && source && (
            <Experiments
              log={source}
              project={project}
              focus={focus}
              initial={scenario}
              save={save}
              importLog={openImport}
              inspect={(s) => {
                pick(s.id);
                go('process');
                setReplay(true);
              }}
              verify={(s) => {
                pick(s.id);
                go('validation');
              }}
            />
          )}
          {view === 'validation' && source && (
            <Validation
              create={create}
              log={source}
              project={project}
              initial={scenario}
              save={save}
              upload={(s) => {
                pick(s.id);
                show('verify');
              }}
              back={(s) => {
                pick(s?.id ?? '');
                go('experiments');
              }}
            />
          )}
          {message && (
            <div className="toast row" role="alert">
              {message}
              <IconButton label={t('Dismiss', 'Закрыть', 'Жабу')} onClick={() => notify('')}>
                <X />
              </IconButton>
            </div>
          )}
        </main>
      </div>
      {modal === 'projects' && (
        <Projects
          project={project}
          catalog={catalog}
          close={close}
          open={async (id) => {
            const data = temporary ? volatile[id] : await readProject(id);
            if (!data) throw new StudioError('invalidProject');
            switchProject(parseProject(JSON.stringify(data)));
          }}
          rename={async (name) => {
            await update({ name });
            close();
          }}
          duplicate={() =>
            create({
              ...project,
              id: crypto.randomUUID(),
              name: project.name.slice(0, 105) + ' · ' + t('Copy', 'Копия', 'Көшірме'),
              updatedAt: Date.now(),
            })
          }
          remove={async (item) => {
            if (item.id === project.id) return;
            if (!temporary) await removeProject(item);
            else
              setVolatile((prev) => {
                const next = { ...prev };
                delete next[item.id];
                return next;
              });
            setCatalog((items) => items.filter((p) => p.id !== item.id));
          }}
          example={(id) => create(exampleProject(id, exampleName(id)))}
          build={() => go('builder')}
          energy={() => {
            const model = energyModel(t);
            return create(designProject(model.name, model));
          }}
          physical={(kind) => {
            const model = physicalExample(t, kind);
            return create(designProject(model.name, model));
          }}
          design={(name) => create(designProject(name))}
          upload={openImport}
        />
      )}
      {(modal === 'import' || modal === 'verify') && (
        <ImportDialog
          close={close}
          open={create}
          followUp={
            modal === 'verify' && scenario && source
              ? async (followUp) => {
                  if (
                    sameLog(followUp.events, source.events) ||
                    sameLog(followUp.events, simulate(source, scenario.model).log.events)
                  )
                    throw new StudioError('sameLog');
                  await update({
                    scenarios: project.scenarios.map((s) => (s.id === scenario.id ? { ...s, followUp } : s)),
                  });
                  close();
                }
              : undefined
          }
        />
      )}
      {modal === 'export' && (
        <Dialog title={t('Export', 'Экспорт', 'Экспорт')} close={close}>
          <div className="dialog-content export-options">
            <button
              onClick={() => {
                download(project.name + '.studio.json', projectJson(project), 'application/json');
                close();
              }}
            >
              <Boxes />
              <span>
                <strong>{t('Project · JSON', 'Проект · JSON', 'Жоба · JSON')}</strong>
                <small>
                  {t(
                    'Source, model settings, decisions and follow-up logs',
                    'Исходный журнал, параметры, решения и данные проверки',
                    'Журнал, параметрлер, шешімдер мен тексеру деректері',
                  )}
                </small>
              </span>
            </button>
            {active && (
              <button
                onClick={() => {
                  download(project.name + (replay ? '-simulation' : '') + '.csv', writeCsv(active.events));
                  close();
                }}
              >
                <ListTree />
                <span>
                  <strong>
                    {replay
                      ? t('Simulation', 'Симуляция', 'Үлгілеу')
                      : t('Source events', 'Исходные события', 'Бастапқы оқиғалар')}{' '}
                    · CSV
                  </strong>
                  <small>
                    {t('All events, UTC', 'Все события, UTC', 'Барлық оқиғалар, UTC')} ·{' '}
                    {active.events.length}
                  </small>
                </span>
              </button>
            )}
          </div>
        </Dialog>
      )}
      {modal === 'help' && <Guide close={close} />}
    </div>
  );
}

export function App({ setup }: { setup: State }) {
  const [language, setLanguage] = useState(setup.lang);
  useEffect(() => {
    document.documentElement.lang = language;
    try {
      localStorage.setItem('openegiz.studio.language', language);
    } catch {
      /* Session only. */
    }
  }, [language]);
  return (
    <LanguageContext.Provider value={language}>
      <Studio setup={setup} switchLanguage={setLanguage} />
    </LanguageContext.Provider>
  );
}
