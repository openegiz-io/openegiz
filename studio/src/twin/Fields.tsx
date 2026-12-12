import { useEffect, useState } from 'react';
import { useWords } from '../ui/language';
import { continuous, type Block, type Blueprint, type Clock } from './model';
import { captions, timeUnit } from './terms';
import { assets, type Asset } from '../domain/examples';

type TextProps = {
  title: string;
  value: string;
  commit: (value: string) => void;
  max?: number;
  hint?: string;
  code?: boolean;
  multi?: boolean;
};
export function Text({ title, value, commit, max = 120, hint = '', code = false, multi = false }: TextProps) {
  const [raw, set] = useState(value);
  useEffect(() => set(value), [value]);
  const shared = {
    'aria-label': title,
    value: raw,
    maxLength: max,
    placeholder: hint,
    spellCheck: !code,
    className: code ? 'mono' : '',
    onBlur: () => {
      const v = raw.trim();
      if (v !== value) commit(v);
      set(v);
    },
  };
  return (
    <label className="field">
      {title}
      {multi ? (
        <textarea rows={2} {...shared} onChange={(e) => set(e.target.value)} />
      ) : (
        <input
          {...shared}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              set(value);
            }
          }}
        />
      )}
    </label>
  );
}
export function Numeric({
  title,
  value,
  min,
  max,
  step = 1,
  commit,
}: {
  title: string;
  value: number;
  min: number;
  max: number;
  step?: number | 'any';
  commit: (n: number) => void;
}) {
  const [raw, set] = useState(String(value));
  const [invalid, warn] = useState(false);
  useEffect(() => {
    set(String(value));
    warn(false);
  }, [value]);
  return (
    <label className="field">
      {title}
      <input
        required
        aria-label={title}
        type="number"
        value={raw}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          warn(false);
          set(e.target.value);
        }}
        aria-invalid={invalid}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.stopPropagation();
            set(String(value));
            warn(false);
          }
        }}
        onBlur={(e) => {
          if (!e.currentTarget.checkValidity()) {
            warn(true);
            set(String(value));
            return;
          }
          const n = e.currentTarget.valueAsNumber;
          if (n !== value) commit(n);
          set(String(n));
        }}
      />
      {invalid && (
        <small className="tb-error">
          {min} … {max}
        </small>
      )}
    </label>
  );
}
type SettingsProps = { doc: Blueprint; change: (next: Blueprint) => void };
function SolverSettings({ doc, change }: SettingsProps) {
  const { t, precise } = useWords();
  const clock = doc.clock!;
  const unit = timeUnit(t, clock.unit);
  const edit = (patch: Partial<Clock>) => change(continuous(doc, patch));
  const adaptive = clock.method === 'adaptive';
  return (
    <section className="phys-config">
      <h3>{t('Continuous simulation', 'Непрерывное моделирование', 'Үздіксіз модельдеу')}</h3>
      <div className="tb-pair">
        <label className="field">
          {t('Time unit', 'Единица времени', 'Уақыт бірлігі')}
          <select value={clock.unit} onChange={(e) => edit({ unit: e.target.value as Clock['unit'] })}>
            <option value="s">{t('Seconds', 'Секунды', 'Секунд')}</option>
            <option value="min">{t('Minutes', 'Минуты', 'Минут')}</option>
            <option value="h">{t('Hours', 'Часы', 'Сағат')}</option>
          </select>
        </label>
        <Numeric
          title={t('Duration', 'Длительность', 'Ұзақтығы') + ', ' + unit}
          value={clock.duration}
          min={1e-6}
          max={1e7}
          step="any"
          commit={(duration) => edit({ duration })}
        />
        <label className="field">
          {t('Integrator', 'Метод расчёта', 'Интегратор')}
          <select value={clock.method} onChange={(e) => edit({ method: e.target.value as Clock['method'] })}>
            <option value="adaptive">{t('Adaptive RK4', 'Адаптивный RK4', 'Бейімделетін RK4')}</option>
            <option value="rk4">{t('Fixed RK4', 'Постоянный шаг RK4', 'Тұрақты қадамды RK4')}</option>
          </select>
        </label>
        <Numeric
          title={
            (adaptive
              ? t('Maximum step', 'Макс. шаг', 'Ең үлкен қадам')
              : t('Solver step', 'Шаг расчёта', 'Есептеу қадамы')) +
            ', ' +
            unit
          }
          value={clock.maxStep}
          min={1e-9}
          max={1e7}
          step="any"
          commit={(maxStep) => edit({ maxStep })}
        />
        {adaptive && (
          <>
            <Numeric
              title={t('Relative tolerance', 'Относит. допуск', 'Салыстырмалы дәлдік')}
              value={clock.relative}
              min={1e-11}
              max={0.01}
              step="any"
              commit={(relative) => edit({ relative })}
            />
            <Numeric
              title={t('Absolute tolerance', 'Абс. допуск', 'Абсолюттік дәлдік')}
              value={clock.absolute}
              min={1e-13}
              max={1}
              step="any"
              commit={(absolute) => edit({ absolute })}
            />
          </>
        )}
        <Numeric
          title={t('Output points', 'Точки графика', 'График нүктелері')}
          value={clock.samples}
          min={2}
          max={4001}
          commit={(samples) => edit({ samples })}
        />
        <div className="phys-resolution">
          <small>{t('Output spacing', 'Интервал вывода', 'Шығару аралығы')}</small>
          <strong>
            {precise(clock.duration / (clock.samples - 1))} {unit}
          </strong>
        </div>
      </div>
      <small>
        {t(
          'Output includes t = 0, the end and input changes. Changing the time unit reinterprets numbers. Check all rates and profiles.',
          'В результат войдут начало, конец и все точки входных сигналов. При смене единицы времени числа сохраняются. Проверь скорости и профили.',
          'Нәтиже басын, соңын және кіріс өзгерістерін қамтиды. Уақыт бірлігін өзгерткенде сандар сақталады. Жылдамдық пен профильді тексеріңіз.',
        )}
      </small>
    </section>
  );
}
export function Settings({ doc, change }: SettingsProps) {
  const { t } = useWords();
  const process = doc.blocks.some((b) => b.kind === 'station');
  return (
    <>
      <Text
        title={t('Model name', 'Название модели', 'Үлгі атауы')}
        value={doc.name}
        commit={(name) => change({ ...doc, name: name || doc.name })}
      />
      {!doc.blocks.some((b) => b.kind === 'state' || b.profile) && (
        <label className="field">
          {t('Signal model', 'Расчёт сигналов', 'Сигнал моделі')}
          <select
            value={doc.clock ? 'continuous' : 'sampled'}
            onChange={(e) => {
              if (e.target.value === 'continuous') change(continuous(doc));
              else {
                const { clock, ...sampled } = doc;
                change({ ...sampled, format: 'openegiz.twin/1' });
              }
            }}
          >
            <option value="sampled">{t('Sampled', 'Пошаговый', 'Қадамдық')}</option>
            <option value="continuous">{t('Continuous', 'Непрерывный', 'Үздіксіз')}</option>
          </select>
        </label>
      )}
      {doc.clock && <SolverSettings doc={doc} change={change} />}
      {process && doc.clock && <h3>{t('Case releases', 'Поступление партий', 'Партиялардың келуі')}</h3>}
      {(process || !doc.clock) && (
        <>
          <div className="tb-pair">
            <Numeric
              title={
                process ? t('Cases', 'Партий', 'Партия саны') : t('Samples', 'Число шагов', 'Қадам саны')
              }
              value={doc.count}
              min={1}
              max={500}
              commit={(count) => change({ ...doc, count })}
            />
            <Numeric
              title={t('Spacing, min', 'Интервал, мин', 'Аралық, мин')}
              value={doc.cadence}
              min={0.001}
              max={1440}
              step="any"
              commit={(cadence) => change({ ...doc, cadence })}
            />
            {process && (
              <>
                <Numeric
                  title={t('Variation, ±%', 'Разброс, ±%', 'Ауытқу, ±%')}
                  value={doc.spread}
                  min={0}
                  max={75}
                  commit={(spread) => change({ ...doc, spread })}
                />
                <Numeric
                  title={t('Seed', 'Зерно', 'Бастапқы мән')}
                  value={doc.seed}
                  min={0}
                  max={2147483647}
                  commit={(seed) => change({ ...doc, seed })}
                />
              </>
            )}
          </div>
          <small>
            {doc.clock
              ? t(
                  'Each case reads the physical signals when released. Its values stay fixed through queues and operations.',
                  'Партия получает значения сигналов в момент поступления. В очередях и на операциях она сохраняет эти значения.',
                  'Партия сигналдарды келу сәтінде алады. Кезекте және операция кезінде мәндер сақталады.',
                )
              : !process
                ? t(
                    'The first sample starts at t = 0. Step length is in minutes.',
                    'Первый шаг начинается в момент t = 0. Интервал задаётся в минутах.',
                    'Бірінші қадам t = 0 уақытында басталады. Аралық минутпен берілген.',
                  )
                : t(
                    'Spacing sets the time between case releases. The seed controls routing and service variation.',
                    'Интервал определяет время между поступлениями. Зерно задаёт выбор маршрутов и разброс длительностей.',
                    'Аралық партиялар арасындағы уақытты анықтайды. Бастапқы мән бағыт пен ұзақтық ауытқуын анықтайды.',
                  )}
          </small>
        </>
      )}
    </>
  );
}
export function StationFields({ block, edit }: { block: Block; edit: (p: Partial<Block>) => void }) {
  const { t } = useWords();
  const names = captions(t).assets;
  return (
    <>
      <label className="field">
        {t('Equipment', 'Оборудование', 'Жабдық')}
        <select value={block.asset} onChange={(e) => edit({ asset: e.target.value as Asset })}>
          {assets.map((asset) => (
            <option key={asset} value={asset}>
              {names[asset]}
            </option>
          ))}
        </select>
      </label>
      <div className="tb-pair">
        <Numeric
          title={t('Base, min', 'База, мин', 'Негіз, мин')}
          value={block.minutes}
          min={0}
          max={1440}
          step="any"
          commit={(minutes) => edit({ minutes })}
        />
        <Numeric
          title={t('Slots', 'Места', 'Орындар')}
          value={block.capacity}
          min={1}
          max={256}
          commit={(capacity) => edit({ capacity })}
        />
      </div>
    </>
  );
}
