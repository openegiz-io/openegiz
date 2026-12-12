import { useEffect, useState } from 'react';
import { useWords } from '../ui/language';
import type { Block, Blueprint } from './model';
import { captions } from './terms';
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
export function Settings({ doc, change }: { doc: Blueprint; change: (next: Blueprint) => void }) {
  const { t } = useWords();
  const process = doc.blocks.some((b) => b.kind === 'station');
  return (
    <>
      <Text
        title={t('Model name', 'Название модели', 'Үлгі атауы')}
        value={doc.name}
        commit={(name) => change({ ...doc, name: name || doc.name })}
      />
      <div className="tb-pair">
        <Numeric
          title={process ? t('Cases', 'Партий', 'Партия саны') : t('Samples', 'Число шагов', 'Қадам саны')}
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
        {!process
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
