import { useState } from 'react';
import { GitFork } from 'lucide-react';
import { StudioError } from '../domain/log';
import { Alert, Dialog } from '../ui/common';
import { useWords } from '../ui/language';
import type { Evaluation } from './engine';
import { extrema, intervals, thresholdSchema, type Threshold } from './intervals';
import { timeScale, type Block, type Blueprint } from './model';
import { timeUnit } from './terms';

export function ThresholdDialog({
  doc,
  result,
  block,
  close,
  process,
  busy,
}: {
  doc: Blueprint;
  result: Evaluation;
  block: Block;
  close: () => void;
  process: (rule: Threshold) => Promise<void>;
  busy: boolean;
}) {
  const { t, precise } = useWords();
  const { min: low, max: high } = extrema(result, block.id);
  const [value, set] = useState(String(Number((low / 2 + high / 2).toPrecision(5))));
  const [above, upper] = useState(t('At or above limit', 'На пороге или выше', 'Шекте немесе жоғары'));
  const [below, lower] = useState(t('Below limit', 'Ниже порога', 'Шектен төмен'));
  const parsed = thresholdSchema.safeParse({
    state: block.id,
    limit: value.trim() ? Number(value) : NaN,
    above,
    below,
  });
  const clock = doc.clock!;
  const unit = timeUnit(t, clock.unit);
  const scale = timeScale[clock.unit];
  let events,
    tooMany = false;
  try {
    if (parsed.success) events = intervals(doc, result, parsed.data);
  } catch (e) {
    tooMany = e instanceof StudioError && e.code === 'size';
  }
  const duration = events?.reduce(
    (total, e) => (e.activity === above.trim() ? total + (e.end! - e.start) / scale : total),
    0,
  );
  const stamp = (ms: number) => precise((ms - doc.start) / scale);
  return (
    <Dialog title={t('State intervals', 'Интервалы состояния', 'Күй аралықтары')} close={close}>
      <div className="dialog-content phys-threshold">
        <h3>
          {block.name} · {precise(low)} … {precise(high)} {block.unit}
        </h3>
        <p>
          {t(
            'Generate one simulated case with consecutive intervals. Crossings use solver steps. Reduce the maximum step to detect faster transitions.',
            'Создай один расчётный процесс с последовательными интервалами. Переходы определяются по шагам расчёта. Для коротких переходов уменьши максимальный шаг.',
            'Тізбекті аралықтары бар бір модельдік процесс жасаңыз. Өту уақыты есептеу қадамдары бойынша анықталады. Қысқа өзгерістер үшін қадамды азайтыңыз.',
          )}
        </p>
        <label className="field">
          {t('Threshold', 'Порог', 'Шек')} · {block.unit}
          <input type="number" required step="any" value={value} onChange={(e) => set(e.target.value)} />
        </label>
        {high > low && (
          <input
            type="range"
            aria-label={t('Adjust threshold', 'Изменить порог', 'Шекті өзгерту')}
            min={low}
            max={high}
            step="any"
            value={Number(value)}
            onChange={(e) => set(String(Number(e.target.value).toPrecision(6)))}
          />
        )}
        <div className="tb-pair">
          <label className="field">
            {t('Below', 'Ниже', 'Төмен')} &lt;
            <input value={below} maxLength={120} required onChange={(e) => lower(e.target.value)} />
          </label>
          <label className="field">
            {t('At or above', 'На пороге и выше', 'Шекте немесе жоғары')} ≥
            <input value={above} maxLength={120} required onChange={(e) => upper(e.target.value)} />
          </label>
        </div>
        {events && duration !== undefined ? (
          <section>
            <div className="row">
              <strong>
                {t('Intervals', 'Интервалы', 'Аралықтар')} · {events.length}
              </strong>
              <span className="toolbar-end">
                ≥ {value} · {precise(duration)} {unit}
              </span>
            </div>
            <div className="phys-bands">
              {events.map((e) => (
                <i
                  key={e.start}
                  className={e.activity === above.trim() ? 'high' : ''}
                  style={{ flex: e.end! - e.start }}
                  title={e.activity}
                />
              ))}
            </div>
            <div className="phys-list">
              {events.slice(0, 50).map((e) => (
                <div key={e.start}>
                  <span>{e.activity}</span>
                  <b>
                    {stamp(e.start)} – {stamp(e.end!)} {unit}
                  </b>
                </div>
              ))}
              {events.length > 50 && <small>+ {events.length - 50}</small>}
            </div>
          </section>
        ) : (
          <Alert>
            {tooMany
              ? t(
                  'More than 25,000 intervals. Shorten the simulation.',
                  'Более 25 000 интервалов. Сократи время расчёта.',
                  '25 000 аралықтан көп. Уақытты қысқартыңыз.',
                )
              : t(
                  'Enter a number and two different names. The run must span at least 1 ms.',
                  'Задай число и два разных названия. Время расчёта должно быть не меньше 1 мс.',
                  'Сан және екі түрлі атау енгізіңіз. Уақыт кемінде 1 мс болсын.',
                )}
          </Alert>
        )}
      </div>
      <footer>
        <button className="btn" onClick={close}>
          {t('Cancel', 'Отмена', 'Бас тарту')}
        </button>
        <button
          className="btn primary"
          disabled={busy || !events}
          onClick={() => {
            if (parsed.success) void process(parsed.data);
          }}
        >
          <GitFork />
          Process Mining
        </button>
      </footer>
    </Dialog>
  );
}
