import { useMemo, useRef, useState } from 'react';
import { FileUp, Trash2 } from 'lucide-react';
import { Alert, Dialog } from '../ui/common';
import { useWords } from '../ui/language';
import { StudioError } from '../domain/log';
import type { Block, Blueprint, Profile } from './model';
import { timeUnit } from './terms';
import { readTrace, type Observations, type Point } from './traces';

type TraceProps = { doc: Blueprint; block: Block; close: () => void } & (
  | { purpose: 'profile'; apply: (patch: Partial<Block>) => void }
  | {
      purpose: 'observation';
      existing?: Observations;
      apply: (data: Observations | undefined) => Promise<void>;
    }
);
function Preview({ points, hold }: { points: Point[]; hold: boolean }) {
  const { precise, t } = useWords();
  const min = Math.min(...points.map((p) => p.value)),
    max = Math.max(...points.map((p) => p.value));
  const from = points[0].time,
    to = points.at(-1)!.time;
  const x = (v: number) => 4 + (392 * (v - from)) / (to - from || 1);
  const y = (v: number) => (min === max ? 34 : 62 - (56 * (v - min)) / (max - min));
  const path = points
    .map((p, i) =>
      i && hold ? 'H' + x(p.time) + 'V' + y(p.value) : (i ? 'L' : 'M') + x(p.time) + ' ' + y(p.value),
    )
    .join(' ');
  return (
    <div className="phys-trace-preview">
      <svg
        viewBox="0 0 400 68"
        preserveAspectRatio="none"
        role="img"
        aria-label={t('Data preview', 'Предпросмотр данных', 'Деректерді қарау')}
      >
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {points.length <= 50 &&
          points.map((p) => <circle key={p.time} cx={x(p.time)} cy={y(p.value)} r={3} fill="currentColor" />)}
      </svg>
      <div className="row">
        <small>
          {t('Points', 'Точки', 'Нүктелер')} · {points.length}
        </small>
        <small>
          t = {precise(from)} … {precise(to)}
        </small>
        <small>
          {precise(min)} … {precise(max)}
        </small>
      </div>
    </div>
  );
}

export function TraceDialog(props: TraceProps) {
  const { doc, block, close } = props;
  const { t, error, precise } = useWords();
  const clock = doc.clock!;
  const unit = timeUnit(t, clock.unit);
  const profile = props.purpose === 'profile';
  const saved = profile ? undefined : props.existing;
  const [mode, setMode] = useState<Profile['mode']>(block.profile?.mode ?? 'hold');
  const [raw, setRaw] = useState(() => {
    const existing = profile ? [{ time: 0, value: block.value }, ...(block.profile?.points ?? [])] : [];
    return ['time,value', ...existing.map((p) => p.time + ',' + p.value), ''].join('\n');
  });
  const [problem, tell] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const parsed = useMemo<{ points?: Point[]; origin?: number; error?: string }>(() => {
    try {
      return readTrace(raw, clock, doc.start);
    } catch (e) {
      return { error: error(e) };
    }
  }, [raw, clock, doc.start, error]);
  const points = parsed.points;
  const rows = points?.filter((p) => p.time > 0);
  const overlap = points?.filter((p) => p.time <= clock.duration).length ?? 0;
  const invalid = !points || (!profile && !overlap);
  async function importCsv(blob?: File) {
    if (!blob) return;
    try {
      if (blob.size > 1024 * 1024) throw new StudioError('traceFormat');
      setRaw(new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer()));
      tell('');
    } catch {
      tell(error(new StudioError('traceFormat')));
    }
  }
  async function apply(clear = false) {
    if (!clear && (invalid || !points)) return;
    setBusy(true);
    try {
      if (props.purpose === 'profile') {
        const first = points?.[0];
        props.apply({
          value: !clear && first?.time === 0 ? first.value : block.value,
          profile: !clear && rows?.length ? { mode, points: rows } : undefined,
        });
      } else {
        await props.apply(
          clear
            ? undefined
            : {
                symbol: block.symbol,
                unit: block.unit,
                clock: clock.unit,
                points: points!,
                origin: parsed.origin,
              },
        );
      }
      close();
    } catch (e) {
      tell(error(e));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={
        profile
          ? t('Input profile', 'Входной сигнал', 'Кіріс сигналы')
          : t('Compare measurements', 'Сравнить с измерениями', 'Өлшемдермен салыстыру')
      }
      close={close}
    >
      <div className="dialog-content phys-import">
        <h3>
          {block.name} · {block.symbol} {block.unit}
        </h3>
        <p>
          {profile
            ? t(
                'Enter time and value pairs. A row at zero sets the initial value. The last value is held.',
                'Задай время и значение в каждой строке. Строка с нулевым временем задаёт начальное значение. После последней точки значение постоянно.',
                'Әр жолда уақыт пен мәнді беріңіз. Нөлдік уақыт бастапқы мәнді береді. Соңғы мән сақталады.',
              )
            : t(
                'Compare a state with measurements in the same units. This replaces the project’s previous set. Use at least four points to fit a connected constant.',
                'Сравни состояние с замерами в тех же единицах. Они заменят предыдущий набор в проекте. Для подбора подключённой константы нужны хотя бы четыре точки.',
                'Күйді сол бірліктегі өлшемдермен салыстырыңыз. Олар алдыңғы өлшемдерді алмастырады. Тұрақтыны таңдау үшін кемінде төрт нүкте қажет.',
              )}
        </p>
        {profile && (
          <label className="field">
            {t('Between points', 'Между точками', 'Нүктелер арасында')}
            <select value={mode} onChange={(e) => setMode(e.target.value as Profile['mode'])}>
              <option value="hold">
                {t('Hold the last value', 'Сохранять последнее значение', 'Соңғы мәнді сақтау')}
              </option>
              <option value="linear">
                {t('Linear interpolation', 'Линейная интерполяция', 'Сызықтық интерполяция')}
              </option>
            </select>
          </label>
        )}
        <div className="row">
          <small>
            0 … {precise(clock.duration)} {unit} · {t('or ISO time', 'или время ISO', 'немесе ISO уақыты')}
          </small>
          <button className="btn toolbar-end" onClick={() => file.current?.click()}>
            <FileUp />
            {t('Load CSV', 'Загрузить CSV', 'CSV жүктеу')}
          </button>
          <input
            ref={file}
            type="file"
            hidden
            accept=".csv,.tsv,.txt"
            aria-label={t('Time series file', 'Файл временного ряда', 'Уақыт қатарының файлы')}
            onChange={(e) => {
              void importCsv(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        <label className="field">
          {t('Time series', 'Временной ряд', 'Уақыт қатары')} · CSV
          <textarea
            aria-label={t('Time series', 'Временной ряд', 'Уақыт қатары')}
            maxLength={1024 * 1024}
            rows={5}
            spellCheck={false}
            className="mono"
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              tell('');
            }}
          />
        </label>
        <small>
          {t(
            'Header time,value. Use decimal points. Up to 2,000 rows in increasing time order.',
            'Первая строка time,value. Дробная часть через точку. До 2 000 строк по возрастанию времени.',
            'Тақырып time,value. Ондық бөлшекке нүкте қолданыңыз. Уақыт өсу ретімен 2 000 жолға дейін.',
          )}
        </small>
        {points && (
          <Preview
            points={profile && points[0].time > 0 ? [{ time: 0, value: block.value }, ...points] : points}
            hold={profile && mode === 'hold'}
          />
        )}
        {points && overlap < points.length && (
          <small className="tb-error">
            {t('Outside the run', 'За пределами расчёта', 'Есептен тыс')} · {points.length - overlap}
          </small>
        )}
        {saved && (
          <small>
            {t('Saved measurements', 'Сохранённые измерения', 'Сақталған өлшемдер')} · {saved.symbol} ·{' '}
            {saved.points.length}
          </small>
        )}
        {(problem || (!points && raw.trim() !== 'time,value')) && <Alert>{problem || parsed.error}</Alert>}
      </div>
      <footer>
        {(saved || block.profile) && (
          <button className="btn danger" onClick={() => void apply(true)} disabled={busy}>
            <Trash2 />
            {t('Remove', 'Убрать', 'Алып тастау')}
          </button>
        )}
        <button className="btn" onClick={close}>
          {t('Cancel', 'Отмена', 'Бас тарту')}
        </button>
        <button className="btn primary" disabled={invalid || busy} onClick={() => void apply()}>
          {t('Apply', 'Применить', 'Қолдану')}
        </button>
      </footer>
    </Dialog>
  );
}
