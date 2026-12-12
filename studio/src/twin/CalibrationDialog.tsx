import { useEffect, useRef, useState } from 'react';
import { Check, Download, Play } from 'lucide-react';
import { download } from '../store';
import { Alert, Dialog } from '../ui/common';
import { useWords } from '../ui/language';
import { calibrate, calibrationCsv, candidates, ROUNDS, type Calibration } from './calibration';
import type { Block, Blueprint } from './model';
import type { Observations } from './traces';
import { timeUnit } from './terms';

type Props = {
  doc: Blueprint;
  state: Block;
  observations: Observations;
  apply: (doc: Blueprint) => void;
  close: () => void;
};
function range(input: Block) {
  const margin = Math.abs(input.value) * 0.5 || 1;
  return {
    low: Math.max(-1e12, Number((input.value - margin).toPrecision(10))),
    high: Math.min(1e12, Number((input.value + margin).toPrecision(10))),
  };
}
export function CalibrationDialog({ doc, state, observations, apply, close }: Props) {
  const { t, precise } = useWords();
  const clock = doc.clock!;
  const options = candidates(doc, state.id);
  const [parameter, select] = useState(options[0].id);
  const input = options.find((b) => b.id === parameter)!;
  const points = observations.points.filter((p) => p.time <= clock.duration);
  const [reserve, hold] = useState(Math.max(1, Math.floor(points.length / 4)));
  const [bounds, set] = useState(() => range(input));
  const [progress, report] = useState(0);
  const [result, show] = useState<Calibration | null>(null);
  const [failed, warn] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const reset = () => {
    show(null);
    warn(false);
  };
  async function run() {
    reset();
    report(1);
    try {
      const out = await calibrate(
        { doc, state: state.id, observations, parameter, ...bounds, reserve },
        async (round) => {
          report(1 + round);
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          return active.current;
        },
      );
      if (active.current) show(out);
    } catch {
      if (active.current) warn(true);
    } finally {
      if (active.current) report(0);
    }
  }
  const improvement = result && result.after.fit.rmse < result.before.fit.rmse;
  return (
    <Dialog title={t('Fit a parameter', 'Подобрать параметр', 'Параметрді таңдау')} close={close} wide>
      <form
        className="dialog-content phys-calibration"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <h3>
          {state.name} · {points.length} {t('measurements', 'измер.', 'өлшем')}
        </h3>
        <p>
          {t(
            'Search one constant input for the lowest RMSE on the first measurements. The last points are reserved for a separate check. A fitted value is a candidate within your range.',
            'Подбор ищет значение одного постоянного входа с наименьшей ошибкой RMSE на первых измерениях. Последние точки используются только для проверки. Выбор ограничен заданным диапазоном.',
            'Алғашқы өлшемдер бойынша бір тұрақты параметрдің ең кіші RMSE мәнін іздейді. Соңғы нүктелер тек тексеруге қолданылады. Іздеу берілген аралықпен шектеледі.',
          )}
        </p>
        <fieldset disabled={!!progress}>
          <div className="tb-pair">
            <label className="field">
              {t('Parameter', 'Параметр', 'Параметр')}
              <select
                value={parameter}
                onChange={(e) => {
                  reset();
                  select(e.target.value);
                  set(range(options.find((b) => b.id === e.target.value)!));
                }}
              >
                {options.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · {b.symbol} {b.unit}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t('Reserve final points', 'Оставить для проверки', 'Тексеруге қалдыру')}
              <input
                type="number"
                min={1}
                max={points.length - 3}
                required
                value={Number.isFinite(reserve) ? reserve : ''}
                onChange={(e) => {
                  reset();
                  hold(e.target.valueAsNumber);
                }}
              />
            </label>
            {(['low', 'high'] as const).map((key) => (
              <label key={key} className="field">
                {key === 'low'
                  ? t('Lower bound', 'Нижняя граница', 'Төменгі шек')
                  : t('Upper bound', 'Верхняя граница', 'Жоғарғы шек')}
                <input
                  type="number"
                  min={-1e12}
                  max={1e12}
                  required
                  step="any"
                  value={Number.isFinite(bounds[key]) ? bounds[key] : ''}
                  onChange={(e) => {
                    reset();
                    set({ ...bounds, [key]: e.target.valueAsNumber });
                  }}
                />
              </label>
            ))}
          </div>
          <div className="row">
            <small>
              {t('Current', 'Сейчас', 'Ағымдағы')} · {precise(input.value)} {input.unit}
            </small>
            <button type="submit" className="btn primary toolbar-end" disabled={bounds.low >= bounds.high}>
              <Play />
              {progress ? progress + ' / ' + ROUNDS : t('Fit', 'Подобрать', 'Іздеу')}
            </button>
          </div>
        </fieldset>
        {failed && (
          <Alert>
            {t(
              'No usable candidate. Check the parameter bounds, equations and solver limits.',
              'Не удалось рассчитать вариант. Проверь диапазон, уравнения и ограничения расчёта.',
              'Мән табылмады. Аралықты, теңдеулерді және есептеу шектерін тексеріңіз.',
            )}
          </Alert>
        )}
        {result && (
          <section className="phys-fit">
            <h3>
              {result.parameter} · {precise(result.initial)} → {precise(result.best)} {result.unit}
            </h3>
            <small>
              {t('Trials', 'Расчёты', 'Есептер')} · {result.count} · {t('Skipped', 'Пропущено', 'Өткізілді')}{' '}
              {result.failed}
            </small>
            <div className="phys-fit-table">
              <b>RMSE {state.unit}</b>
              <b>{t('Before', 'До', 'Бұрын')}</b>
              <b>{t('After', 'После', 'Кейін')}</b>
              {(['fit', 'check'] as const).map((key) => {
                const before = result.before[key],
                  after = result.after[key];
                return (
                  <div key={key}>
                    <span>
                      {key === 'fit' ? t('Fit', 'Подбор', 'Іздеу') : t('Check', 'Проверка', 'Тексеру')} ·{' '}
                      {before.rows.length}
                      <small>
                        {precise(before.rows[0].time)} – {precise(before.rows.at(-1)!.time)}{' '}
                        {timeUnit(t, clock.unit)}
                      </small>
                    </span>
                    <strong>{precise(before.rmse)}</strong>
                    <strong className={after.rmse > before.rmse ? 'worse' : 'better'}>
                      {precise(after.rmse)}
                    </strong>
                  </div>
                );
              })}
            </div>
            {!improvement && (
              <Alert>
                {t(
                  'No improvement on the fitting interval.',
                  'На интервале подбора улучшения нет.',
                  'Іздеу аралығында нәтиже жақсармады.',
                )}
              </Alert>
            )}
            {result.atBoundary && (
              <Alert>
                {t(
                  'Best result at a search boundary. Check the range.',
                  'Лучшее значение на границе поиска. Проверь диапазон.',
                  'Мән шекарада. Аралықты тексеріңіз.',
                )}
              </Alert>
            )}
            {result.after.check.rmse > result.before.check.rmse && (
              <Alert>
                {t(
                  'Error increased on the reserved points.',
                  'На отложенных точках ошибка выросла.',
                  'Бөлек нүктелердегі қате өсті.',
                )}
              </Alert>
            )}
          </section>
        )}
      </form>
      <footer>
        <button
          className="btn"
          disabled={!result}
          onClick={() =>
            result && download(doc.name + '-fit.csv', '\uFEFF' + calibrationCsv(result, observations))
          }
        >
          <Download />
          CSV
        </button>
        <button className="btn" onClick={close}>
          {t('Cancel', 'Отмена', 'Бас тарту')}
        </button>
        <button
          className="btn primary"
          disabled={!improvement}
          onClick={() => result && apply(result.proposed)}
        >
          <Check />
          {t('Apply to draft', 'В черновик', 'Жобаға енгізу')}
        </button>
      </footer>
    </Dialog>
  );
}
