import { useMemo, useState } from 'react';
import { FileInput, FileSpreadsheet, Upload } from 'lucide-react';
import { fields, mapTable, readTable, writeCsv, type Mapping, type Table } from '../domain/csv';
import { MAX_FILE, StudioError, type LogEvent } from '../domain/log';
import { parseBlueprint, blank } from '../twin/model';
import { parseThings } from '../twin/ditto';
import { attachThings } from '../twin/factory';
import { designProject, newProject, parseProject, type Project } from '../domain/project';
import { deriveCycles, stateHistory, type Derivation, type StateHistory } from '../domain/telemetry';
import { download } from '../store';
import { Alert, Dialog } from './common';
import { useWords } from './language';

type Props = {
  close: () => void;
  open: (project: Project) => Promise<void>;
  followUp?: (source: { name: string; events: LogEvent[]; derivation?: Derivation }) => Promise<void>;
};
export function ImportDialog({ close, open, followUp }: Props) {
  const { t, error, number } = useWords();
  const [file, setFile] = useState('');
  const [name, setName] = useState('');
  const [table, setTable] = useState<Table>();
  const [mapping, setMapping] = useState<Mapping>();
  const [history, setHistory] = useState<StateHistory | null>(null);
  const [anchor, setAnchor] = useState('');
  const [ignored, setIgnored] = useState<string[]>([]);
  const [gap, setGap] = useState(0);
  const cycles = useMemo(() => {
    if (!history) return null;
    try {
      return deriveCycles(history, anchor, ignored, gap);
    } catch (e) {
      return { error: e };
    }
  }, [history, anchor, ignored, gap]);
  const [project, setProject] = useState<Project>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const names = {
    caseId: t('Case ID', 'ID процесса', 'Процесс ID'),
    activity: t('Activity', 'Операция', 'Операция'),
    start: t('Start', 'Начало', 'Басталуы'),
    end: t('End', 'Окончание', 'Аяқталуы'),
    resource: t('Resource', 'Ресурс', 'Ресурс'),
  };
  async function load(f: File | undefined) {
    if (!f || busy) return;
    setProblem('');
    setTable(undefined);
    setHistory(null);
    setProject(undefined);
    setBusy(true);
    try {
      if (f.size > MAX_FILE) throw new StudioError('size');
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
      setFile(f.name.slice(0, 120));
      if (/\.json$/i.test(f.name)) {
        if (followUp) throw new StudioError('format');
        let data: Project;
        try {
          const obj = JSON.parse(content);
          if (obj?.format === 'openegiz.twin/1' || obj?.format === 'openegiz.twin/2') {
            const doc = parseBlueprint(obj);
            data = designProject(doc.name, doc);
          } else if (obj?.format) data = parseProject(content);
          else {
            const name =
              f.name
                .replace(/\.json$/i, '')
                .slice(0, 100)
                .trim() || 'OpenEgiz';
            data = designProject(name, attachThings(blank(name), parseThings(obj)));
          }
        } catch (e) {
          if (e instanceof StudioError) throw e;
          throw new StudioError('invalidProject');
        }
        setName(data.name);
        setProject(data);
      } else {
        const data = readTable(content);
        const telemetry = stateHistory(data);
        if (telemetry) {
          setHistory(telemetry);
          setAnchor(telemetry.suggestedStart);
          setGap(telemetry.suggestedGap);
          setIgnored(
            telemetry.states.filter(
              (key) => key.startsWith('queued_at_') && key !== telemetry.suggestedStart,
            ),
          );
        }
        setTable(data);
        setMapping(data.mapping);
        setName(f.name.replace(/\.[^.]+$/, '').slice(0, 100));
      }
    } catch (e) {
      setProblem(error(e instanceof TypeError ? new StudioError('format') : e));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    setBusy(true);
    setProblem('');
    try {
      if (project)
        await open({ ...project, name: name.trim(), id: crypto.randomUUID(), updatedAt: Date.now() });
      else if (table && mapping) {
        if (cycles && 'error' in cycles) throw cycles.error;
        const events = cycles?.events ?? mapTable(table, mapping);
        const derivation = cycles?.derivation;
        if (followUp) await followUp({ name: file, events, derivation });
        else await open(newProject(name, derivation ? 'telemetry' : 'csv', events, { file, derivation }));
      }
    } catch (e) {
      setProblem(error(e));
    } finally {
      setBusy(false);
    }
  }
  const ready = !!(table || project);
  function template() {
    const start = Date.UTC(2026, 0, 1, 6);
    download(
      'openegiz-events.csv',
      writeCsv(
        ['A', 'B', 'C'].flatMap((caseId, i) => {
          const at = start + i * 120000;
          return [
            { caseId, activity: 'Load', start: at, end: at + 60000, resource: 'Unit 01' },
            {
              caseId,
              activity: 'Pack',
              start: at + 120000 + i * 30000,
              end: at + 270000 + i * 30000,
              resource: 'Unit 02',
            },
          ];
        }),
      ),
    );
  }
  return (
    <Dialog
      wide
      title={
        followUp
          ? t('Import follow-up period', 'Загрузить журнал для проверки', 'Тексеру журналын жүктеу')
          : t('Import data', 'Импорт данных', 'Дерек импорттау')
      }
      close={close}
    >
      <div className="dialog-content">
        <label
          className={'drop' + (ready ? ' loaded' : '')}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void load(e.dataTransfer.files[0]);
          }}
        >
          <input
            type="file"
            aria-label={t('Choose file', 'Выбрать файл', 'Файл таңдау')}
            disabled={busy}
            accept={followUp ? '.csv,.tsv' : '.csv,.tsv,.json'}
            onChange={(e) => {
              void load(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {ready ? <FileSpreadsheet /> : <FileInput />}
          <div>
            <strong>
              {ready
                ? file
                : t(
                    'Drop a file or choose from disk',
                    'Перетащи файл или выбери на диске',
                    'Файлды сүйреп әкеліңіз не дискіден таңдаңыз',
                  )}
            </strong>
            <p>CSV / TSV · UTF-8 {followUp ? '' : ' / Studio, Twin Builder, Ditto JSON'} · 24 MiB</p>
          </div>
        </label>
        <div className="row import-info">
          <small>
            {t(
              'Processed in this browser. Up to 25,000 events.',
              'Обработка в этом браузере. До 25 000 событий.',
              'Осы браузерде өңделеді. 25 000 оқиғаға дейін.',
            )}
          </small>
          <button type="button" className="text-button" onClick={template}>
            {t('Sample CSV', 'Образец CSV', 'CSV үлгісі')}
          </button>
        </div>
        {ready && !followUp && (
          <label className="field">
            {t('New project name', 'Название нового проекта', 'Жаңа жоба атауы')}
            <input required value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        {project?.origin === 'design' && project.drawing && (
          <p>
            Twin Builder · {t('Components', 'Компоненты', 'Компоненттер')} {project.drawing.blocks.length} ·{' '}
            {t('Links', 'Связи', 'Байланыстар')} {project.drawing.links.length}
          </p>
        )}
        {project && project.origin !== 'design' && (
          <p>
            {t('Events', 'События', 'Оқиғалар')} · {number(project.events.length)} {' / '}
            {t('Saved scenarios', 'Сохранённые сценарии', 'Сақталған сценарийлер')} ·{' '}
            {number(project.scenarios.length)}
          </p>
        )}
        {table && mapping && (
          <>
            {history ? (
              <div className="telemetry-import">
                <h3>OpenEgiz · {t('State history', 'История состояний', 'Күйлер тарихы')}</h3>
                <p>
                  {t(
                    'Each Twin produces one case between two entries into the selected state. Studio omits incomplete cycles and splits the timeline at long sample gaps.',
                    'Два входа одного двойника в выбранное состояние ограничивают цикл. Неполные циклы пропускаются. Длинные разрывы в показаниях разделяют историю.',
                    'Бір егіздің таңдалған күйге екі рет кіруі циклді шектейді. Толық емес циклдер алынып тасталады. Ұзақ үзілістер тарихты бөледі.',
                  )}
                </p>
                <div className="telemetry-fields">
                  <label className="field">
                    {t('Cycle start', 'Начало цикла', 'Цикл басы')}
                    <select
                      value={anchor}
                      onChange={(e) => {
                        setAnchor(e.target.value);
                        setIgnored(ignored.filter((s) => s !== e.target.value));
                        setProblem('');
                      }}
                    >
                      {history.states.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    {t('Gap limit, s (0 disables)', 'Разрыв, с (0 выключает)', 'Үзіліс шегі, с (0 өшіреді)')}
                    <input
                      type="number"
                      min={0}
                      max={31536000}
                      value={Number.isNaN(gap) ? '' : gap}
                      onChange={(e) => {
                        setGap(e.target.valueAsNumber);
                        setProblem('');
                      }}
                    />
                  </label>
                </div>
                <strong>{t('Treat these states as gaps', 'Считать паузами', 'Үзіліс ретінде санау')}</strong>
                <div className="state-options">
                  {history.states
                    .filter((s) => s !== anchor)
                    .map((s) => (
                      <label key={s}>
                        <input
                          type="checkbox"
                          checked={ignored.includes(s)}
                          onChange={(e) => {
                            setIgnored(e.target.checked ? [...ignored, s] : ignored.filter((x) => x !== s));
                            setProblem('');
                          }}
                        />
                        {s}
                      </label>
                    ))}
                </div>
                {cycles &&
                  ('error' in cycles ? (
                    <Alert>{error(cycles.error)}</Alert>
                  ) : (
                    <div className="state-report" role="status">
                      <span>
                        {t('Readings', 'Показания', 'Көрсеткіштер')} <b>{number(history.samples)}</b>
                      </span>
                      <span>
                        {t('Twins used', 'Двойники', 'Егіздер')} <b>{number(cycles.derivation.twins)}</b>
                      </span>
                      <span>
                        {t('Full cycles', 'Полные циклы', 'Толық циклдер')} <b>{number(cycles.cycles)}</b>
                      </span>
                      <span>
                        {t('Breaks', 'Разрывы', 'Үзілістер')} <b>{number(cycles.derivation.breaks)}</b>
                      </span>
                    </div>
                  ))}
                <small>
                  {t(
                    'Durations are estimates between sampled changes. Only derived events and settings are saved.',
                    'Длительность оценивается по времени смены показаний. Сохраняются полученные события и настройки.',
                    'Ұзақтық көрсеткіштер арасындағы уақытпен бағаланады. Тек есептелген оқиғалар мен параметрлер сақталады.',
                  )}
                </small>
              </div>
            ) : (
              <>
                <h3>{t('Map CSV columns', 'Сопоставление столбцов', 'Бағандарды сәйкестендіру')}</h3>
                <div className="column-mapping">
                  {fields.map((field, i) => (
                    <label className="field" key={field}>
                      {names[field]}
                      {i < 3 ? ' *' : ''}
                      <select
                        value={mapping[field]}
                        onChange={(e) => {
                          setMapping({ ...mapping, [field]: +e.target.value });
                          setProblem('');
                        }}
                      >
                        <option value={-1}>—</option>
                        {table.headers.map((h, index) => (
                          <option key={index} value={index}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <small>
                  {t(
                    'ISO 8601, e.g. 2026-05-18T06:15:00+05:00. Times without an offset use UTC. End times enable simulation.',
                    'ISO 8601, например 2026-05-18T06:15:00+05:00. Без часового пояса используется UTC. Для симуляции укажи время окончания.',
                    'ISO 8601, мысалы 2026-05-18T06:15:00+05:00. Белдеусіз уақыт UTC ретінде оқылады. Үлгілеу үшін аяқталу уақытын көрсетіңіз.',
                  )}
                </small>
              </>
            )}
            <div className="preview-table">
              <table>
                <thead>
                  <tr>
                    {table.headers.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.slice(0, 3).map((row, i) => (
                    <tr key={i}>
                      {row.map((value, j) => (
                        <td key={j}>{value}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>
              {t('Rows', 'Строки', 'Жолдар')} · {number(table.rows.length)}
            </small>
          </>
        )}
        {problem && <Alert>{problem}</Alert>}
      </div>
      <footer>
        <button className="btn" onClick={close}>
          {t('Cancel', 'Отмена', 'Бас тарту')}
        </button>
        <button
          className="btn primary"
          onClick={submit}
          disabled={!ready || busy || !!(cycles && 'error' in cycles) || (!followUp && !name.trim())}
        >
          <Upload />
          {followUp
            ? t('Compare', 'Сравнить', 'Салыстыру')
            : t('Open project', 'Открыть проект', 'Жобаны ашу')}
        </button>
      </footer>
    </Dialog>
  );
}
