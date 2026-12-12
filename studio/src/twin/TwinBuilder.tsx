import { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import {
  AlertCircle,
  ChartNoAxesCombined,
  CheckCircle2,
  Clock3,
  Database,
  Download,
  FilePlus2,
  FolderOpen,
  History as HistoryIcon,
  Link2,
  LoaderCircle,
  Network,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  Save,
  Settings2,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import type { Asset } from '../domain/examples';
import { newProject, type Project } from '../domain/project';
import type { Discovery } from '../domain/mining';
import { MAX_FILE, StudioError } from '../domain/log';
import { assetFor, useWords } from '../ui/language';
import { physicsEntry } from '../session';
import { IconButton } from '../ui/common';
import { parseThings } from './ditto';
import { DittoDialog } from './DittoDialog';
import { arrange, duplicate, fromLog, attachThings, insert } from './factory';
import { checkBlueprint, execute, type Evaluation } from './engine';
import { initialHistory, revise, travel, type EditHistory } from './history';
import {
  addLink,
  blank,
  continuous,
  timeScale,
  linkIssue,
  newBlock,
  parseBlueprint,
  remove,
  NODE_H,
  NODE_W,
  type Blueprint,
  type Kind,
  type Relation,
} from './model';
import { captions, message, timeUnit } from './terms';
import { physicalExample } from './physics';
import { intervals, type Threshold } from './intervals';
import { ContinuousResults } from './ContinuousResults';
import { nearestIndex } from './traces';
import { Canvas } from './Canvas';
import { Parts } from './Parts';
import { Library } from './Library';
import { Inspector, IssueList, WireDialog } from './Inspector';
import { ModelDialog, NewModel, Versions, exportDrawing } from './BuilderDialogs';
import { Series } from './Series';
import { StudyDialog } from './StudyDialog';
import { Simulation, useActivity } from './Simulation';
import '@xyflow/react/dist/style.css';
import './twin.css';
import './physics.css';

type Props = {
  project: Project;
  log: Discovery | null;
  update: (patch: Partial<Project>) => Promise<void>;
  create: (project: Project) => Promise<void>;
};
type Window = 'settings' | 'versions' | 'connect' | 'new' | 'ditto' | 'signals' | 'study' | 'parts' | null;
export function TwinBuilder(props: Props) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}
function Editor({ project, log, update, create }: Props) {
  const { t, label, error, precise } = useWords();
  const names = captions(t);
  const api = useReactFlow();
  const file = useRef<HTMLInputElement>(null);
  const [dialog, open] = useState<Window>(null);
  const [notice, tell] = useState('');
  const [showIssues, setIssues] = useState(false);
  const [library, showLibrary] = useState(() => window.innerWidth > 1110);
  const [inspector, showInspector] = useState(() => window.innerWidth > 950);
  // A taller projection on phones changes only the view, never the stored drawing.
  const [stretch, setStretch] = useState(() => (window.innerWidth <= 610 ? 1.8 : 1));
  const [requestFit, request] = useState(0);
  const [evaluation, evaluate] = useState<Evaluation | null>(() =>
    project.origin === 'design' && project.drawing?.clock && physicsEntry() ? execute(project.drawing) : null,
  );
  const [sampleIndex, seek] = useState((evaluation?.trajectory?.times.length ?? 1) - 1);
  const [cases, showCases] = useState(false);
  const [pending, working] = useState(false);
  const [state, status] = useState<'ready' | 'saving' | 'saved' | 'error'>('ready');
  const writes = useRef(0);
  const close = () => open(null);
  const fit = () => request((n) => n + 1);
  function mined() {
    if (!log) return blank(project.name);
    return fromLog(
      log,
      project,
      {
        entry: names.kinds.source,
        exit: names.kinds.sink,
        rate: t('Oven rate', 'Темп выпечки', 'Пісіру қарқыны'),
      },
      (name) => label(project, name),
      (name) => assetFor(project, name),
    );
  }
  const [bootstrap] = useState(() => {
    if (project.drawing || project.executed)
      return { model: (project.drawing ?? project.executed?.model)!, issue: '' };
    try {
      return { model: mined(), issue: '' };
    } catch (e) {
      return { model: blank(project.name), issue: error(e) };
    }
  });
  const [history, set] = useState<EditHistory>(() => initialHistory(bootstrap.model));
  useEffect(() => {
    if (bootstrap.issue) tell(bootstrap.issue);
  }, [bootstrap]);
  const doc = history.now;
  const [ids, select] = useState<string[]>(() => {
    const first =
      doc.blocks.find((b) => b.kind === 'state') ??
      doc.blocks.find((b) => b.asset === 'oven') ??
      doc.blocks.find((b) => b.kind === 'station') ??
      doc.blocks.findLast((b) => b.kind === 'formula') ??
      doc.blocks[0];
    return first ? [first.id] : [];
  });
  const report = useMemo(() => checkBlueprint(doc), [doc]);
  const issues = evaluation?.issues ?? report.issues;
  const canStudy =
    doc.blocks.some((b) => b.kind === 'station' || b.kind === 'state') ||
    (doc.blocks.some((b) => b.kind === 'input') && doc.blocks.some((b) => b.kind === 'formula'));
  const physical = evaluation?.trajectory && evaluation.series.size ? evaluation : null;
  const showFlow = !physical || cases;
  const playback = useActivity(showFlow ? evaluation?.run?.log : undefined);
  const numeric = evaluation?.series.size && !evaluation.run && !physical ? evaluation.series : null;
  const index =
    physical && doc.clock && cases
      ? nearestIndex(
          physical.trajectory!.times,
          ((playback.clock.at ?? doc.start) - doc.start) / timeScale[doc.clock.unit],
        )
      : sampleIndex;
  const nodeReport = useMemo(() => {
    const data = physical?.series ?? numeric;
    if (!data) return evaluation ?? report;
    const values = new Map(report.values);
    for (const [key, samples] of data) values.set(key, samples[index]);
    return { issues, values };
  }, [numeric, physical, evaluation, report, issues, index]);

  useEffect(() => {
    const mobile = window.matchMedia('(max-width:950px)');
    const compact = window.matchMedia('(max-width:1110px)');
    const portrait = window.matchMedia('(max-width:610px)');
    const resize = () => setStretch(portrait.matches ? 1.8 : 1);
    portrait.addEventListener('change', resize);
    const panes = () => {
      showInspector(!mobile.matches);
      showLibrary(!compact.matches);
    };
    mobile.addEventListener('change', panes);
    compact.addEventListener('change', panes);
    return () => {
      mobile.removeEventListener('change', panes);
      compact.removeEventListener('change', panes);
      portrait.removeEventListener('change', resize);
    };
  }, []);
  function reveal() {
    if (window.innerWidth <= 1110) showLibrary(false);
    showInspector(true);
  }
  function focus(id: string) {
    select([id]);
    reveal();
    setIssues(false);
    const block = doc.blocks.find((b) => b.id === id);
    if (block)
      void api.setCenter(block.x + NODE_W / 2, (block.y + NODE_H / 2) * stretch, {
        zoom: Math.max(0.87, api.getZoom()),
        duration: 180,
      });
  }
  async function save(model: Blueprint, versions?: Project['versions']) {
    const ticket = ++writes.current;
    status('saving');
    try {
      await update(versions ? { drawing: model, versions } : { drawing: model });
      if (ticket === writes.current) status('saved');
      return true;
    } catch (e) {
      status('error');
      tell(error(e));
      return false;
    }
  }
  function apply(h: EditHistory, nextIds?: string[]) {
    if (h === history) return;
    set(h);
    // Changing layout is independent of the event stream and the playback clock.
    const spatialOnly =
      h.now.links.length === doc.links.length &&
      JSON.stringify({ ...h.now, blocks: h.now.blocks.map(({ x, y, ...block }) => block) }) ===
        JSON.stringify({ ...doc, blocks: doc.blocks.map(({ x, y, ...block }) => block) });
    if (!spatialOnly) evaluate(null);
    setIssues(false);
    tell('');
    if (nextIds) select(nextIds);
    else
      select((cur) =>
        cur.filter((id) => h.now.blocks.some((b) => b.id === id) || h.now.links.some((l) => l.id === id)),
      );
    void save(h.now);
  }
  function change(model: Blueprint, nextIds?: string[]) {
    try {
      apply(revise(history, parseBlueprint(model)), nextIds);
    } catch {
      tell(message(t, { code: 'structure' }));
    }
  }
  function replace(next: Blueprint) {
    close();
    change(next, []);
    fit();
  }
  function resetFromLog() {
    try {
      replace(mined());
    } catch (e) {
      close();
      tell(error(e));
    }
  }
  function undo(what: 'undo' | 'redo') {
    apply(travel(history, what));
    fit();
  }
  function add(kind: Kind, asset: Asset, at?: { x: number; y: number }) {
    const bounds = document.querySelector('.tb-canvas')?.getBoundingClientRect();
    const center = bounds
      ? api.screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 })
      : { x: 0, y: 0 };
    let x = at?.x ?? center.x - NODE_W / 2,
      y = at?.y ?? center.y / stretch - NODE_H / 2;
    if (!at) {
      // A palette click looks for an empty slot near the current viewport.
      for (
        let i = 0;
        i < 220 && doc.blocks.some((b) => Math.abs(b.x - x) < NODE_W + 20 && Math.abs(b.y - y) < NODE_H + 16);
        i++
      ) {
        const column = Math.floor(((i % 9) + 1) / 2) * (i % 2 ? 1 : -1);
        const row = Math.ceil(Math.floor(i / 9) / 2) * (Math.floor(i / 9) % 2 ? -1 : 1);
        x = center.x - NODE_W / 2 + column * 244;
        y = center.y / stretch - NODE_H / 2 + row * 180;
      }
    }
    const b = newBlock(
      doc,
      kind,
      kind === 'station' ? names.assets[asset] : names.kinds[kind],
      Math.round(x),
      Math.round(y),
      asset,
    );
    const base = kind === 'state' && !doc.clock ? continuous(doc) : doc;
    change({ ...base, blocks: [...doc.blocks, b] }, [b.id]);
    if (!at) fit();
    reveal();
  }
  function connect(a: string, b: string, kind: Relation, replaceId?: string) {
    const problem = linkIssue(doc, a, b, kind, replaceId);
    if (problem) {
      tell(message(t, { code: problem }));
      return;
    }
    if (replaceId) {
      change(
        {
          ...doc,
          links: doc.links.map((l) =>
            l.id === replaceId ? { ...l, from: a, to: b, kind, weight: l.kind === kind ? l.weight : '1' } : l,
          ),
        },
        [replaceId],
      );
    } else {
      try {
        const next = addLink(doc, a, b, kind);
        change(next, [next.links.at(-1)!.id]);
      } catch (e) {
        tell(error(e));
        return;
      }
    }
    reveal();
  }
  function copy() {
    try {
      const result = duplicate(doc, new Set(ids));
      change(result.doc, result.selected);
      fit();
    } catch (e) {
      tell(error(e));
    }
  }
  function addPart(part: Blueprint) {
    try {
      const result = insert(doc, part);
      change(result.doc, result.selected);
      fit();
      reveal();
    } catch (e) {
      tell(error(e));
    }
  }
  function discard() {
    if (ids.length) change(remove(doc, new Set(ids)), []);
  }
  function run() {
    try {
      tell('');
      const check = execute(doc);
      evaluate(check);
      showCases(false);
      seek((check.trajectory?.times.length ?? doc.count) - 1);
      if (check.issues.length) {
        setIssues(true);
        return;
      }
      if (!check.run && !check.series.size) {
        tell(
          t(
            'Add a parameter, formula or operation.',
            'Добавь параметр, формулу или операцию.',
            'Мәндер есептелді. Процесті үлгілеу үшін операция қосыңыз.',
          ),
        );
        return;
      }
      if (window.innerWidth <= 950) showInspector(false);
      fit();
    } catch (e) {
      tell(error(e));
    }
  }
  async function toProcess(threshold?: Threshold) {
    if (!evaluation || (!evaluation.run && !threshold)) return;
    working(true);
    try {
      const output = newProject(
        doc.name.slice(0, 100) + ' · ' + t('Run', 'Расчёт', 'Есеп'),
        'twin',
        threshold ? intervals(doc, evaluation, threshold) : evaluation.run!.log.events,
        { executed: { engine: doc.clock ? 'continuous-1' : 'graph-1', model: doc, threshold } },
      );
      await create(output);
    } catch (e) {
      tell(error(e));
    } finally {
      working(false);
    }
  }
  async function importFile(blob?: File) {
    if (!blob) return;
    try {
      if (blob.size > MAX_FILE) throw new StudioError('size');
      const parsed = JSON.parse(await blob.text());
      if (parsed?.format === 'openegiz.twin/1' || parsed?.format === 'openegiz.twin/2')
        replace(parseBlueprint(parsed));
      else replace(attachThings(doc, parseThings(parsed)));
    } catch {
      tell(
        t(
          'Choose a .twin.json drawing or a twins.json file with up to 100 total components.',
          'Выбери схему .twin.json или файл twins.json до 100 компонентов.',
          'Жарамды .twin.json сызбасын таңдаңыз.',
        ),
      );
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest('input,select,textarea,[contenteditable=true]')
      )
        return;
      if (e.ctrlKey || e.metaKey) {
        switch (e.code) {
          case 'KeyZ':
            e.preventDefault();
            undo(e.shiftKey ? 'redo' : 'undo');
            return;
          case 'KeyY':
            e.preventDefault();
            undo('redo');
            return;
          case 'KeyS':
            e.preventDefault();
            open('versions');
            return;
          case 'KeyD':
            e.preventDefault();
            if (ids.length) copy();
            return;
          case 'KeyA':
            e.preventDefault();
            select(doc.blocks.map((b) => b.id));
            return;
        }
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        discard();
      }
      if (e.key === 'Escape') {
        select([]);
        tell('');
        setIssues(false);
        if (window.innerWidth <= 950) showInspector(false);
        if (window.innerWidth <= 1110) showLibrary(false);
      }
      if (e.code === 'KeyF' && !e.altKey && !e.ctrlKey && !e.metaKey) fit();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return (
    <section className="tb">
      <div className="work-toolbar tb-toolbar">
        <IconButton
          label={t('Toggle library', 'Показать или скрыть библиотеку', 'Кітапхана панелі')}
          aria-pressed={library}
          onClick={() => {
            if (!library && window.innerWidth <= 950) showInspector(false);
            showLibrary(!library);
          }}
        >
          <PanelLeft />
        </IconButton>
        <h1>Twin Builder</h1>
        <div className="tb-toolset">
          <IconButton label={t('New drawing', 'Новая схема', 'Жаңа сызба')} onClick={() => open('new')}>
            <FilePlus2 />
          </IconButton>
          <IconButton
            label={t('Open drawing', 'Открыть схему', 'Сызбаны ашу')}
            onClick={() => file.current?.click()}
          >
            <FolderOpen />
          </IconButton>
          <input
            hidden
            ref={file}
            type="file"
            accept=".json"
            aria-label={t('Load drawing file', 'Файл схемы', 'Сызба файлы')}
            onChange={(e) => {
              void importFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <IconButton
            label={t('Download drawing', 'Скачать схему', 'Сызбаны жүктеу')}
            onClick={() => exportDrawing(doc)}
          >
            <Download />
          </IconButton>
          <span className="separator" />
          <IconButton
            label={t('Undo', 'Отменить', 'Болдырмау') + ' · Ctrl Z'}
            disabled={!history.past.length}
            onClick={() => undo('undo')}
          >
            <Undo2 />
          </IconButton>
          <IconButton
            label={t('Redo', 'Повторить', 'Қайталау') + ' · Ctrl Y'}
            disabled={!history.future.length}
            onClick={() => undo('redo')}
          >
            <Redo2 />
          </IconButton>
          <IconButton
            label={t('Auto layout', 'Упорядочить', 'Реттеу')}
            disabled={!doc.blocks.length}
            onClick={() => {
              change(arrange(doc));
              fit();
            }}
          >
            <Network />
          </IconButton>
          <IconButton
            label={t('Connect components', 'Соединить компоненты', 'Компоненттерді қосу')}
            disabled={!doc.blocks.length}
            onClick={() => open('connect')}
          >
            <Link2 />
          </IconButton>
          <IconButton
            label={t('Parameter study', 'Сравнение параметров', 'Параметрді зерттеу')}
            disabled={!canStudy}
            onClick={() => open('study')}
          >
            <ChartNoAxesCombined />
          </IconButton>
        </div>
        <div className="tb-toolset toolbar-end">
          <button
            className="tb-named"
            aria-label="Eclipse Ditto"
            title="Eclipse Ditto"
            onClick={() => open('ditto')}
          >
            <Database />
            <span>Ditto</span>
          </button>
          <button
            className="tb-named"
            aria-label={t('Versions', 'Версии', 'Нұсқалар')}
            onClick={() => open('versions')}
            title={t('Model versions', 'Версии модели', 'Үлгі нұсқалары')}
          >
            {project.versions?.length ? <HistoryIcon /> : <Save />}
            <span>{t('Versions', 'Версии', 'Нұсқалар')}</span>
          </button>
          <IconButton
            label={t('Run settings', 'Параметры запуска', 'Іске қосу')}
            onClick={() => open('settings')}
          >
            <Settings2 />
          </IconButton>
          <button className="btn primary tb-execute" onClick={run} disabled={!doc.blocks.length}>
            <Play />
            {t('Run', 'Запуск', 'Бастау')}
          </button>
          <IconButton
            label={t('Properties', 'Свойства', 'Қасиеттер')}
            aria-pressed={inspector}
            onClick={() => {
              if (inspector) showInspector(false);
              else reveal();
            }}
          >
            <PanelRight />
          </IconButton>
        </div>
      </div>
      <div className="tb-space">
        {library && (
          <Library
            parts={project.parts ?? []}
            insert={addPart}
            manage={() => open('parts')}
            doc={doc}
            add={add}
            focus={focus}
            selected={ids}
            close={() => showLibrary(false)}
          />
        )}
        <div className="tb-board">
          <div className="tb-meter">
            <button className="tb-model-title" title={doc.name} onClick={() => open('settings')}>
              {doc.name}
            </button>
            <button className="tb-schedule" onClick={() => open('settings')}>
              <Clock3 />
              {doc.clock
                ? '0–' + precise(doc.clock.duration) + ' ' + timeUnit(t, doc.clock.unit) + ' · RK4'
                : doc.count + ' × ' + precise(doc.cadence) + ' ' + t('min', 'мин', 'мин')}
            </button>
            <button
              className={'tb-status ' + (issues.length ? 'warn' : '')}
              onClick={() => setIssues(!showIssues)}
            >
              {issues.length ? <AlertCircle /> : <CheckCircle2 />}
              {issues.length
                ? t('Issues', 'Замечания', 'Қателер') + ' · ' + issues.length
                : t('Checks passed', 'Проверено', 'Тексерілді')}
            </button>
          </div>
          {notice && (
            <div className="tb-notice" role="alert">
              <span>{notice}</span>
              <IconButton label={t('Dismiss', 'Закрыть', 'Жабу')} onClick={() => tell('')}>
                <X />
              </IconButton>
            </div>
          )}
          {showIssues && (
            <div className="tb-insights">
              {issues.length ? (
                <IssueList
                  doc={doc}
                  issues={issues}
                  focus={(id) => {
                    setIssues(false);
                    focus(id);
                  }}
                />
              ) : (
                <small>
                  {doc.clock
                    ? t(
                        'Equations and initial conditions are valid. Run the model to check the full interval.',
                        'Уравнения и начальные условия проверены. Запусти модель для проверки всего интервала.',
                        'Теңдеулер мен бастапқы шарттар тексерілді. Толық аралықты тексеру үшін іске қосыңыз.',
                      )
                    : t(
                        'Connections and first-case expressions are consistent. Run to check every path taken.',
                        'Порты и формулы первой партии проверены. Запуск проверит каждый фактически пройденный путь.',
                        'Порттар мен алғашқы партия формулалары тексерілді. Барлық бағытты тексеру үшін іске қосыңыз.',
                      )}
                </small>
              )}
            </div>
          )}
          <Canvas
            doc={doc}
            selected={ids}
            setSelected={select}
            report={nodeReport}
            counts={evaluation?.run ? evaluation.counts : undefined}
            busy={playback.active}
            onChange={change}
            onConnect={connect}
            onDropPart={add}
            reveal={reveal}
            requestFit={requestFit}
            stretch={stretch}
          />
          {numeric && (
            <Series
              doc={doc}
              series={numeric}
              index={sampleIndex}
              seek={seek}
              initial={ids[0]}
              close={() => evaluate(null)}
            />
          )}
          {physical?.run && (
            <div className="phys-tabs">
              <button aria-pressed={!cases} onClick={() => showCases(false)}>
                {t('Signals', 'Сигналы', 'Сигналдар')}
              </button>
              <button aria-pressed={cases} onClick={() => showCases(true)}>
                {t('Cases', 'Партии', 'Партиялар')} · {doc.count}
              </button>
              {!cases && (
                <button onClick={() => void toProcess()} disabled={pending} className="toolbar-end">
                  Process Mining
                </button>
              )}
            </div>
          )}
          {physical && !cases && (
            <ContinuousResults
              doc={doc}
              result={physical}
              project={project}
              update={update}
              index={index}
              seek={seek}
              selected={ids[0]}
              process={toProcess}
              apply={(next) => {
                change(next);
                const checked = execute(next);
                evaluate(checked);
                seek((checked.trajectory?.times.length ?? 1) - 1);
              }}
              busy={pending}
              close={() => evaluate(null)}
            />
          )}
          {evaluation?.run && showFlow && (
            <Simulation
              run={evaluation.run}
              clock={playback.clock}
              close={() => evaluate(null)}
              open={() => void toProcess()}
              busy={pending}
            />
          )}
          <div className="tb-info">
            <span>
              {doc.blocks.length} {t('blocks', 'бл.', 'блок')} · {doc.links.length}{' '}
              {t('links', 'св.', 'байланыс')}
            </span>
            <div>
              {(['flow', 'signal', 'part'] as const).map((k) => (
                <span key={k} className={'kind-' + k}>
                  <i />
                  {names.links[k]}
                </span>
              ))}
            </div>
            <span>
              {state === 'error' ? <XCircle /> : state === 'saving' ? <LoaderCircle /> : <CheckCircle2 />}
              {state === 'error'
                ? t('Unsaved', 'Не сохранено', 'Сақталмады')
                : state === 'saving'
                  ? t('Saving', 'Сохранение', 'Сақталуда')
                  : state === 'ready' && !project.drawing
                    ? t('Draft', 'Черновик', 'Нобай')
                    : t('Local draft', 'Сохранено', 'Сақталды')}
            </span>
          </div>
        </div>
        {inspector && (
          <Inspector
            doc={doc}
            ids={ids}
            change={change}
            close={() => showInspector(false)}
            copy={copy}
            remove={discard}
            focus={focus}
            link={() => open('connect')}
            report={evaluation ? { ...report, issues: evaluation.issues } : report}
            sync={() => open('signals')}
          />
        )}
      </div>
      {(dialog === 'ditto' || dialog === 'signals') && (
        <DittoDialog
          initial={dialog === 'signals' ? 'signals' : 'drawing'}
          doc={doc}
          selected={doc.blocks.find((b) => b.id === ids[0])?.thingId}
          close={close}
          apply={replace}
        />
      )}
      {dialog === 'settings' && <ModelDialog doc={doc} change={change} close={close} />}
      {dialog === 'connect' && <WireDialog doc={doc} ids={ids} close={close} connect={connect} />}
      {dialog === 'new' && (
        <NewModel
          close={close}
          physical={(kind) => replace(physicalExample(t, kind))}
          blank={() => replace(blank(t('New twin', 'Новый двойник', 'Жаңа егіз')))}
          fromLog={log ? resetFromLog : undefined}
        />
      )}
      {dialog === 'study' && canStudy && (
        <StudyDialog
          doc={doc}
          selected={ids[0]}
          apply={(model) => {
            change(model);
            close();
          }}
          close={close}
        />
      )}
      {dialog === 'parts' && (
        <Parts
          doc={doc}
          selected={ids}
          parts={project.parts ?? []}
          save={(parts) => update({ drawing: doc, parts })}
          close={close}
          usePart={(part) => {
            close();
            addPart(part);
          }}
        />
      )}
      {dialog === 'versions' && (
        <Versions
          doc={doc}
          project={project}
          close={close}
          restore={replace}
          store={(name) => save(doc, [{ name, at: Date.now(), model: doc }, ...(project.versions ?? [])])}
        />
      )}
    </section>
  );
}
