import { useEffect, useRef, useState } from 'react';
import { Check, Download, Play } from 'lucide-react';
import Papa from 'papaparse';
import { Dialog, Alert } from '../ui/common';
import { useWords } from '../ui/language';
import { download } from '../store';
import { factors, inputs, limits, sample, vary, type Measure, type Sample } from './study';
import { message } from './terms';
import type { Blueprint } from './model';
import { MINUTE } from '../domain/examples';

type Props = { doc: Blueprint; selected?: string; apply: (doc: Blueprint) => void; close: () => void };
export function StudyDialog({ doc, selected, apply, close }: Props) {
  const { t, language } = useWords();
  const options = factors(doc);
  const [index, setIndex] = useState(
    Math.max(
      0,
      options.findIndex((f) => f.block === selected),
    ),
  );
  const f = options[index];
  const [range, setRange] = useState(() => limits(f));
  const [data, setData] = useState<Sample[]>([]);
  const [picked, pick] = useState<number | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );
  const labels = {
    capacity: t('Slots', 'Места', 'Орындар'),
    minutes: t('Base time, min', 'Базовое время, мин', 'Базалық уақыт, мин'),
    cadence: t('Spacing, min', 'Интервал, мин', 'Аралық, мин'),
    value: t('Value', 'Значение', 'Мәні'),
  };
  const measures: { key: Measure; title: string; unit: string }[] = [];
  const min = t('min', 'мин', 'мин');
  if (doc.blocks.some((b) => b.kind === 'station'))
    measures.push(
      { key: 'cycle', title: t('Mean cycle', 'Средний цикл', 'Орташа цикл'), unit: min },
      { key: 'wait', title: t('Mean queue', 'Среднее ожидание', 'Орташа күту'), unit: min },
      { key: 'span', title: t('Total time', 'Общее время', 'Жалпы уақыт'), unit: min },
    );
  for (const node of doc.blocks.filter((b) => b.kind === 'formula' || b.kind === 'state')) {
    const title = node.name + ' · ' + node.symbol;
    const unit = node.unit;
    measures.push({
      key: `formula:${node.id}`,
      title: title + (doc.clock ? ' · ' + t('Final', 'Итог', 'Соңғы мән') : ''),
      unit,
    });
    if (doc.clock)
      measures.push(
        { key: `max:${node.id}`, title: title + ' · ' + t('Maximum', 'Максимум', 'Ең үлкен'), unit },
        { key: `min:${node.id}`, title: title + ' · ' + t('Minimum', 'Минимум', 'Ең кіші'), unit },
      );
  }
  const [measure, choose] = useState<Measure>(measures[0].key);
  const unit = measures.find((m) => m.key === measure)!.unit;
  const fmt = new Intl.NumberFormat(language, { maximumSignificantDigits: 6 });
  const metric = (value: number) =>
    measure.includes(':') || Math.abs(value) < 0.01
      ? fmt.format(value)
      : value.toLocaleString(language, { maximumFractionDigits: 2 });
  const inputName = (i: number) => {
    const factor = options[i],
      block = doc.blocks.find((b) => b.id === factor.block);
    return (
      (block ? block.name + ' · ' : '') +
      (block?.kind === 'state' || block?.profile
        ? t('Initial value', 'Начальное значение', 'Бастапқы мән')
        : labels[factor.key]) +
      (factor.key === 'value' && block?.unit ? ' (' + block.unit + ')' : '')
    );
  };
  function clear() {
    setData([]);
    pick(null);
    setProblem('');
  }
  function change(field: 'low' | 'high' | 'steps', value: number) {
    clear();
    setRange({ ...range, [field]: value });
  }
  async function compare() {
    clear();
    setBusy(true);
    try {
      const values = inputs(f, range.low, range.high, range.steps);
      const rows: Sample[] = [];
      for (const input of values) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (!active.current) return;
        const item = sample(doc, f, input, measure);
        if (item.result !== null && !measure.includes(':')) item.result /= MINUTE;
        rows.push(item);
      }
      setData(rows);
    } catch {
      setProblem(
        t(
          'Check range, step count and the model limits.',
          'Проверь границы интервала, число точек и ограничения модели.',
          'Аралықты, нүкте санын және үлгі шегін тексеріңіз.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  const base = data.find((row) => row.input === f.nominal)?.result;
  const numbers = data.flatMap((s) => (s.result === null ? [] : [s.result]));
  const lo = Math.min(0, ...numbers),
    hi = Math.max(0, ...numbers);
  const percent = (v: number) => (100 * (v - lo)) / (hi - lo || 1);
  const selectedValue = data.find((row) => row.input === picked);
  function csv() {
    const table = data.map((row) => [
      inputName(index),
      row.input,
      measure,
      unit,
      row.result,
      row.issue?.code ?? '',
      row.input === f.nominal,
      doc.seed,
      doc.blocks.some((b) => b.kind === 'station') ? doc.count : '',
      doc.clock?.duration ?? '',
      doc.clock?.unit ?? '',
    ]);
    const content = Papa.unparse(
      {
        fields: [
          'parameter',
          'input',
          'metric',
          'unit',
          'result',
          'issue',
          'baseline',
          'seed',
          'cases',
          'duration',
          'time_unit',
        ],
        data: table,
      },
      { escapeFormulae: true },
    );
    download(doc.name + '-study.csv', '\uFEFF' + content);
  }
  return (
    <Dialog title={t('Parameter study', 'Сравнение параметров', 'Параметрді зерттеу')} close={close} wide>
      <form
        className="dialog-content tb-study"
        onSubmit={(e) => {
          e.preventDefault();
          void compare();
        }}
      >
        <p>
          {t(
            'Only one input changes. Each trial starts with the same seed and number of cases or steps. The original value is shown as a reference.',
            'Меняется один параметр. У расчётов одинаковое зерно и число партий или шагов. Исходное значение добавляется для сравнения.',
            'Бір параметр өзгереді. Әр есепте бастапқы мән мен партия саны бірдей. Ағымдағы мән салыстыру үшін қосылады.',
          )}
        </p>
        <fieldset disabled={busy}>
          <div className="tb-pair">
            <label className="field">
              {t('Vary', 'Что меняем', 'Өзгерту')}
              <select
                value={index}
                onChange={(e) => {
                  const i = Number(e.target.value);
                  setIndex(i);
                  setRange(limits(options[i]));
                  clear();
                }}
              >
                {options.map((v, i) => (
                  <option key={v.key + v.block} value={i}>
                    {inputName(i)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t('Measure', 'Что измеряем', 'Өлшеу')}
              <select
                value={measure}
                onChange={(e) => {
                  choose(e.target.value as Measure);
                  clear();
                }}
              >
                {measures.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.title} {m.unit ? '· ' + m.unit : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="tb-range">
            {(['low', 'high', 'steps'] as const).map((key, i) => (
              <label className="field" key={key}>
                {[t('From', 'От', 'Бастап'), t('To', 'До', 'Дейін'), t('Points', 'Точек', 'Нүкте')][i]}
                <input
                  type="number"
                  min={i === 2 ? 2 : f.min}
                  max={i === 2 ? 11 : f.max}
                  step={i === 2 || f.key === 'capacity' ? 1 : 'any'}
                  required
                  value={Number.isFinite(range[key]) ? range[key] : ''}
                  onChange={(e) => change(key, e.target.valueAsNumber)}
                />
              </label>
            ))}
            <button className="btn primary" type="submit">
              <Play />
              {busy ? t('Calculating…', 'Расчёт…', 'Есептеу…') : t('Compare', 'Сравнить', 'Салыстыру')}
            </button>
          </div>
        </fieldset>
        {doc.clock && measure.includes(':') && (
          <small>
            {t(
              'Extrema use reported points. Increase output density to resolve short peaks.',
              'Экстремумы определяются по точкам графика. Увеличь число точек для коротких пиков.',
              'Экстремум график нүктелерінен алынады. Қысқа шыңдар үшін нүкте санын арттырыңыз.',
            )}
          </small>
        )}
        {!doc.clock && measure.startsWith('formula:') && (
          <small>
            {t(
              'Formula output at the final sample.',
              'Значение формулы на последнем шаге.',
              'Соңғы қадамдағы формула мәні.',
            )}
          </small>
        )}
        {problem && <Alert>{problem}</Alert>}
        {data.length > 0 && (
          <section className="tb-samples">
            <div>
              <span>{t('Input', 'Значение', 'Мән')}</span>
              <span></span>
              <span>{unit || '—'}</span>
              <span>Δ</span>
            </div>
            {data.map((row) => {
              const v = row.result;
              const delta =
                v !== null && base !== null && base !== undefined && base !== 0
                  ? ((v - base) / Math.abs(base)) * 100
                  : null;
              return (
                <button
                  type="button"
                  key={row.input}
                  disabled={v === null}
                  onClick={() => pick(row.input)}
                  aria-pressed={row.input === picked}
                  className={f.nominal === row.input ? 'nominal' : ''}
                >
                  <b>
                    {fmt.format(row.input)}
                    {row.input === f.nominal && <small>{t('Base', 'База', 'База')}</small>}
                  </b>
                  {v === null ? (
                    <span className="tb-error">{row.issue ? message(t, row.issue) : '—'}</span>
                  ) : (
                    <>
                      <span className="tb-spark">
                        <i
                          style={{
                            left: percent(Math.min(0, v)) + '%',
                            width: Math.abs(percent(v) - percent(0)) + '%',
                          }}
                        />
                      </span>
                      <b>{metric(v)}</b>
                      <span>
                        {delta === null
                          ? '—'
                          : (delta > 0 ? '+' : '') +
                            delta.toLocaleString(language, { maximumFractionDigits: 1 }) +
                            '%'}
                      </span>
                    </>
                  )}
                </button>
              );
            })}
            <small>
              {t(
                'Select a row to apply that value to the local drawing.',
                'Выбери строку, чтобы перенести значение в локальную схему.',
                'Жергілікті сызбаға мән орнату үшін жолды таңдаңыз.',
              )}
            </small>
          </section>
        )}
      </form>
      <footer>
        <button className="btn" onClick={csv} disabled={!data.length}>
          <Download />
          CSV
        </button>
        <button className="btn" onClick={close}>
          {t('Close', 'Закрыть', 'Жабу')}
        </button>
        <button
          className="btn primary"
          disabled={!selectedValue || picked === f.nominal}
          onClick={() => {
            if (picked !== null) apply(vary(doc, f, picked));
          }}
        >
          <Check />
          {t('Use value', 'Применить', 'Қолдану')}
        </button>
      </footer>
    </Dialog>
  );
}
