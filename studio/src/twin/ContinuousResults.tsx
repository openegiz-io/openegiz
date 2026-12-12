import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  ChartScatter,
  Download,
  GitFork,
  Maximize2,
  Minimize2,
  Pause,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Project } from '../domain/project';
import { download } from '../store';
import { Dialog, IconButton } from '../ui/common';
import { useWords } from '../ui/language';
import { execute, type Evaluation } from './engine';
import { type Block, type Blueprint } from './model';
import { Scope, type Trace } from './Scope';
import { timeUnit } from './terms';
import { ThresholdDialog } from './ThresholdDialog';
import { extrema, type Threshold } from './intervals';
import { TraceDialog } from './TraceDialog';
import { CalibrationDialog } from './CalibrationDialog';
import { candidates } from './calibration';
import { errorsCsv, interpolate, nearestIndex, residuals, trajectoryCsv } from './traces';

type Props = {
  doc: Blueprint;
  project: Project;
  result: Evaluation;
  index: number;
  seek: (i: number) => void;
  selected?: string;
  update: (patch: Partial<Project>) => Promise<void>;
  busy: boolean;
  close: () => void;
  process: (rule: Threshold) => Promise<void>;
  apply: (model: Blueprint) => void;
};
type Pane = 'metrics' | 'measure' | 'threshold' | 'fit' | null;
function trace(block: Block, result: Evaluation): Trace {
  return {
    values: result.series.get(block.id)!,
    unit: block.unit,
    hold: block.profile?.mode === 'hold',
    name: block.name,
  };
}
function Diagnostics({
  doc,
  result,
  choice,
  close,
}: {
  doc: Blueprint;
  result: Evaluation;
  choice: Block;
  close: () => void;
}) {
  const { t, precise } = useWords();
  const clock = doc.clock!;
  const { times, knots, stats } = result.trajectory!;
  const unit = timeUnit(t, clock.unit);
  const values = result.series.get(choice.id)!;
  const bounds = extrema(result, choice.id);
  const extreme = (v: number, at: number) =>
    precise(v) + ' ' + choice.unit + ' · t = ' + precise(at) + ' ' + unit;
  const rows = [
    [
      t('Integrator', 'Метод расчёта', 'Интегратор'),
      clock.method === 'adaptive' ? t('Adaptive RK4', 'Адаптивный RK4', 'Бейімделетін RK4') : 'RK4',
    ],
    [t('Accepted steps', 'Принято шагов', 'Қабылданған қадамдар'), stats.accepted],
    [t('Rejected steps', 'Отклонено шагов', 'Қабылданбаған қадамдар'), stats.rejected],
    [t('Derivative evaluations', 'Расчётов производной', 'Туынды есептеулері'), stats.evaluations],
    [
      t('Step range', 'Диапазон шага', 'Қадам аралығы'),
      precise(stats.smallest) + ' – ' + precise(stats.largest) + ' ' + unit,
    ],
    [t('Input change times', 'Изменений входа', 'Кіріс өзгерістері'), knots.length],
    [t('Output points', 'Точки графика', 'График нүктелері'), times.length],
  ];
  return (
    <Dialog title={t('Run details', 'Сведения о расчёте', 'Есеп туралы')} close={close}>
      <div className="dialog-content phys-details">
        <h3>
          {choice.name} · {choice.symbol}
        </h3>
        <div className="phys-list">
          <div>
            <span>{t('Minimum', 'Минимум', 'Ең кіші')}</span>
            <b>{extreme(bounds.min, bounds.minTime)}</b>
          </div>
          <div>
            <span>{t('Maximum', 'Максимум', 'Ең үлкен')}</span>
            <b>{extreme(bounds.max, bounds.maxTime)}</b>
          </div>
          <div>
            <span>{t('Final value', 'Конечное значение', 'Соңғы мән')}</span>
            <b>
              {precise(values.at(-1)!)} {choice.unit}
            </b>
          </div>
        </div>
        <small>
          {choice.kind === 'state'
            ? t(
                'State extrema use the solver’s internal steps. The plot can have fewer points.',
                'Для экстремумов состояния используются внутренние шаги расчёта. На графике точек может быть меньше.',
                'Күй экстремумдары ішкі қадамдардан алынады. Графикте нүктелер аз болуы мүмкін.',
              )
            : t(
                'Extrema are based on reported points. The first occurrence is shown.',
                'Экстремумы определены по точкам графика. Показан первый момент достижения.',
                'Экстремум график бойынша анықталады. Бірінші уақыт көрсетілген.',
              )}
        </small>
        <div className="phys-list">
          {rows.map(([key, value]) => (
            <div key={key}>
              <span>{key}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>
        <p>
          {t(
            'Each step advances all states together. A fixed step can shorten at an input change or the end. In adaptive mode the relative and absolute tolerances control the local error estimate.',
            'На каждом шаге все состояния меняются совместно. На границе входного сигнала и в конце расчёта фиксированный шаг может сокращаться. В адаптивном режиме допуски ограничивают оценку локальной ошибки.',
            'Әр қадамда күйлер бірге өзгереді. Кіріс өзгергенде және соңында тұрақты қадам қысқаруы мүмкін. Бейімделетін режимде дәлдік жергілікті қателік бағасын шектейді.',
          )}
        </p>
      </div>
    </Dialog>
  );
}

export function ContinuousResults({
  doc,
  result,
  project,
  index,
  seek,
  selected,
  close,
  update,
  busy,
  process,
  apply,
}: Props) {
  const { t, precise, error } = useWords();
  const clock = doc.clock!;
  const unit = timeUnit(t, clock.unit);
  const { times, knots, stats } = result.trajectory!;
  const options = doc.blocks.filter((b) => result.series.has(b.id));
  const states = options.filter((b) => b.kind === 'state');
  const [active, choose] = useState(
    () => states.find((b) => b.id === selected)?.id ?? states[0]?.id ?? options[0].id,
  );
  const [overlay, compare] = useState(() => {
    const primary = options.find((b) => b.id === active)!;
    const target = options.find((b) => b.id !== active && b.profile && b.unit === primary.unit && b.unit);
    return target?.id ?? states.find((b) => b.id !== active)?.id ?? '';
  });
  const [pane, open] = useState<Pane>(null);
  const [expanded, enlarge] = useState(false);
  const [zoom, magnify] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [playing, play] = useState(false);
  const [saving, save] = useState(false);
  const [notice, notify] = useState('');
  const instant = times[index];
  const block = options.find((b) => b.id === active) ?? options[0];
  const extra = options.find((b) => b.id === overlay && b.id !== block.id);
  const primary = trace(block, result);
  const range = useMemo(() => extrema(result, block.id), [result, block.id]);
  const secondary = extra ? trace(extra, result) : undefined;
  function show(id: string) {
    if (id === overlay) compare(block.id);
    choose(id);
  }
  useEffect(() => {
    if (selected && states.some((b) => b.id === selected) && selected !== active) show(selected);
  }, [selected]);
  useEffect(() => {
    if (!playing) return;
    const start = performance.now();
    const from = instant >= clock.duration ? 0 : instant;
    const timer = setInterval(() => {
      const next = Math.min(
        clock.duration,
        from + ((performance.now() - start) * speed * clock.duration) / 20000,
      );
      seek(nearestIndex(times, next));
      if (next === clock.duration) play(false);
    }, 50);
    return () => clearInterval(timer);
  }, [playing, speed, times, clock.duration, seek]);
  function move(i: number) {
    play(false);
    seek(i);
  }
  function dialog(value: Pane) {
    play(false);
    open(value);
  }
  const dismiss = () => open(null);

  const base = project.baseline;
  const baseline = useMemo(() => (base ? execute(base) : null), [base]);
  const matching = base?.blocks.find(
    (b) => b.symbol === block.symbol && b.kind === block.kind && b.unit === block.unit,
  );
  const reference =
    baseline?.trajectory && matching && base?.clock?.unit === clock.unit
      ? { ...trace(matching, baseline), times: baseline.trajectory.times }
      : undefined;
  const original = reference ? interpolate(reference.times, reference.values, instant, reference.hold) : null;
  const observation = project.observations;
  const canFit = useMemo(
    () => !!observation && candidates(doc, block.id).length > 0,
    [observation, doc, block.id],
  );
  const fit = useMemo(
    () =>
      block.kind === 'state' &&
      observation?.symbol === block.symbol &&
      observation.unit === block.unit &&
      observation.clock === clock.unit &&
      (observation.origin === undefined || observation.origin === doc.start)
        ? residuals(doc, block.id, observation.points)
        : null,
    [block, clock.unit, doc, observation],
  );
  async function pin() {
    play(false);
    save(true);
    notify('');
    try {
      await update({ drawing: doc, baseline: base ? undefined : doc });
    } catch (e) {
      notify(error(e));
    } finally {
      save(false);
    }
  }
  const title = t('Signal', 'Сигнал', 'Сигнал'),
    additional = t('Second signal', 'Второй сигнал', 'Екінші сигнал');
  const badge = (b: Block) => b.name + ' · ' + b.symbol;
  return (
    <section
      className={'phys-results' + (expanded ? ' expanded' : '')}
      aria-label={t('Continuous results', 'Результаты моделирования', 'Үлгілеу нәтижелері')}
    >
      <header>
        <div className="phys-signals">
          <label>
            <i />
            <select aria-label={title} value={block.id} onChange={(e) => show(e.target.value)}>
              {options.map((b) => (
                <option key={b.id} value={b.id}>
                  {badge(b)}
                </option>
              ))}
            </select>
            <strong>
              {precise(primary.values[index])} {block.unit}
            </strong>
          </label>
          <label className={secondary ? 'secondary' : 'absent'}>
            <i />
            <select aria-label={additional} value={extra?.id ?? ''} onChange={(e) => compare(e.target.value)}>
              <option value="">{'+ ' + additional}</option>
              {options
                .filter((b) => b.id !== block.id)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {badge(b)}
                  </option>
                ))}
            </select>
            {secondary && (
              <strong>
                {precise(secondary.values[index])} {secondary.unit}
              </strong>
            )}
          </label>
        </div>
        <div className="phys-actions">
          <IconButton
            label={
              base
                ? t('Unpin baseline', 'Открепить базовый расчёт', 'Негізгі есепті ажырату')
                : t('Pin baseline', 'Закрепить базовый расчёт', 'Негізгі есепті бекіту')
            }
            aria-pressed={!!base}
            disabled={saving}
            onClick={() => void pin()}
          >
            {base ? <PinOff /> : <Pin />}
          </IconButton>
          <IconButton
            label={t('Compare measurements', 'Сравнить с измерениями', 'Өлшемдермен салыстыру')}
            aria-pressed={!!fit}
            disabled={block.kind !== 'state'}
            onClick={() => dialog('measure')}
          >
            <ChartScatter />
          </IconButton>
          <IconButton
            label={t('State intervals', 'Интервалы состояния', 'Күй аралықтары') + ' · Process Mining'}
            disabled={block.kind !== 'state'}
            onClick={() => dialog('threshold')}
          >
            <GitFork />
          </IconButton>
          <IconButton
            label={t('Download signal CSV', 'Скачать сигналы CSV', 'Сигналды жүктеу CSV')}
            onClick={() => download(doc.name + '-signals.csv', '\uFEFF' + trajectoryCsv(doc, result))}
          >
            <Download />
          </IconButton>
          <IconButton
            label={
              expanded
                ? t('Restore plot', 'Свернуть график', 'Графикті қайтару')
                : t('Expand plot', 'Развернуть график', 'Графикті кеңейту')
            }
            onClick={() => enlarge(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
          <IconButton label={t('Hide results', 'Скрыть результаты', 'Нәтижені жасыру')} onClick={close}>
            <X />
          </IconButton>
        </div>
      </header>
      {(base || observation || notice) && (
        <div className="phys-legend">
          {notice && <span role="alert">{notice}</span>}
          {base && (
            <span className="phys-pinned">
              {t('Baseline', 'Базовый расчёт', 'Негізгі есеп')} ·{' '}
              {original === null
                ? t('No matching value', 'Нет сопоставимого значения', 'Сәйкес мән жоқ')
                : precise(original) + ' ' + block.unit + '   Δ ' + precise(primary.values[index] - original)}
            </span>
          )}
          {fit ? (
            <button
              className="phys-error-csv"
              onClick={() => download(doc.name + '-errors.csv', '\uFEFF' + errorsCsv(fit, clock))}
              title={t('Download errors CSV', 'Скачать ошибки CSV', 'Қате CSV жүктеу')}
            >
              {t('Measured', 'Замеры', 'Өлшемдер')} {fit.rows.length}/{observation!.points.length} · RMSE{' '}
              {precise(fit.rmse)} · MAE {precise(fit.mae)} {block.unit}
              <ArrowDownToLine />
            </button>
          ) : observation ? (
            <span>
              {t('Measurements', 'Замеры', 'Өлшемдер')} · {observation.symbol} ·{' '}
              {t(
                'Select matching state and units',
                'Выбери состояние и проверь единицы',
                'Күйді және өлшемді тексеріңіз',
              )}
            </span>
          ) : null}
          {fit && fit.rows.length >= 4 && canFit && (
            <button className="phys-fit-button" onClick={() => dialog('fit')}>
              <SlidersHorizontal />
              {t('Fit a parameter', 'Подобрать параметр', 'Параметрді таңдау')}
            </button>
          )}
        </div>
      )}
      <Scope
        times={times}
        primary={primary}
        secondary={secondary}
        baseline={reference}
        observed={fit ? observation!.points.filter((p) => p.time <= clock.duration) : undefined}
        knots={knots}
        timeUnit={unit}
        index={index}
        seek={move}
        expanded={expanded}
        zoom={zoom}
      />
      <footer>
        <IconButton
          label={
            playing
              ? t('Pause', 'Пауза', 'Кідірту')
              : t('Play signals', 'Проиграть сигналы', 'Сигналдарды ойнату')
          }
          onClick={() => play(!playing)}
        >
          {playing ? <Pause /> : <Play />}
        </IconButton>
        <IconButton label={t('Back to start', 'К началу', 'Басына')} onClick={() => move(0)}>
          <RotateCcw />
        </IconButton>
        <select
          value={speed}
          onChange={(e) => setSpeed(+e.target.value)}
          aria-label={t('Playback speed', 'Скорость воспроизведения', 'Ойнату жылдамдығы')}
        >
          {[0.25, 0.5, 1, 2, 4, 8].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <input
          type="range"
          aria-label={t('Model time', 'Модельное время', 'Модель уақыты')}
          min={0}
          max={clock.duration}
          step="any"
          value={instant}
          aria-valuetext={precise(instant) + ' ' + unit}
          onChange={(e) => move(nearestIndex(times, +e.target.value))}
          onKeyDown={(e) => {
            const step =
              e.key === 'ArrowRight' || e.key === 'ArrowUp'
                ? 1
                : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
                  ? -1
                  : 0;
            if (step) {
              e.preventDefault();
              move(Math.min(times.length - 1, Math.max(0, index + step)));
            }
          }}
        />
        <IconButton
          label={t('Zoom out in time', 'Расширить интервал', 'Аралықты кеңейту')}
          disabled={zoom === 1}
          onClick={() => magnify(zoom / 2)}
        >
          <ZoomOut />
        </IconButton>
        <IconButton
          label={t('Zoom in on time', 'Сузить интервал', 'Аралықты кішірейту')}
          disabled={zoom === 16}
          onClick={() => magnify(zoom * 2)}
        >
          <ZoomIn />
        </IconButton>
        <button
          className="phys-stats"
          aria-label={t('Run details', 'Сведения о расчёте', 'Есеп туралы')}
          title={t('Run details', 'Сведения о расчёте', 'Есеп туралы')}
          onClick={() => dialog('metrics')}
        >
          <Activity />
          <span>
            RK4 · {stats.accepted} {t('steps', 'шаг.', 'қадам')}
          </span>
        </button>
      </footer>
      {expanded && (
        <div className="phys-summary">
          <b>{block.name}</b>
          <span>
            Min {precise(range.min)} {block.unit}
          </span>
          <span>
            Max {precise(range.max)} {block.unit}
          </span>
          <span>
            {t('Final', 'Итог', 'Соңы')} {precise(primary.values.at(-1)!)} {block.unit}
          </span>
          {fit && (
            <span>
              {t('Mean error', 'Средняя ошибка', 'Орташа қате')} {precise(fit.bias)} {block.unit}
            </span>
          )}
        </div>
      )}
      {pane === 'metrics' && <Diagnostics doc={doc} result={result} choice={block} close={dismiss} />}
      {pane === 'fit' && observation && (
        <CalibrationDialog
          doc={doc}
          state={block}
          observations={observation}
          apply={(next) => {
            dismiss();
            apply(next);
          }}
          close={dismiss}
        />
      )}
      {pane === 'measure' && (
        <TraceDialog
          purpose="observation"
          block={block}
          doc={doc}
          close={dismiss}
          existing={observation}
          apply={(observations) => update({ drawing: doc, observations })}
        />
      )}
      {pane === 'threshold' && (
        <ThresholdDialog
          block={block}
          doc={doc}
          result={result}
          process={process}
          busy={busy}
          close={dismiss}
        />
      )}
    </section>
  );
}
