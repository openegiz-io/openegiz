import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import Papa from 'papaparse';
import { MINUTE } from '../domain/examples';
import { download } from '../store';
import { useWords } from '../ui/language';
import { IconButton } from '../ui/common';
import type { Blueprint } from './model';

type Props = {
  doc: Blueprint;
  series: Map<string, number[]>;
  index: number;
  seek: (i: number) => void;
  close: () => void;
  initial?: string;
};
export function Series({ doc, series, index, seek, close, initial }: Props) {
  const { t, precise } = useWords();
  const outputs = doc.blocks.filter((b) => series.has(b.id));
  const [id, set] = useState(initial && series.has(initial) ? initial : outputs.at(-1)!.id);
  useEffect(() => {
    if (initial && series.has(initial)) set(initial);
  }, [initial, series]);
  const choice = outputs.find((b) => b.id === id)!;
  const values = series.get(id)!;
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const x = (i: number) => (doc.count === 1 ? 300 : 4 + (592 * i) / (doc.count - 1));
  const y = (n: number) => (hi === lo ? 40 : 72 - (64 * (n - lo)) / (hi - lo));
  const points = values.map((n, i) => x(i) + ',' + y(n)).join(' ');
  function csv() {
    const text = Papa.unparse(
      {
        fields: [
          'n',
          'start_utc',
          't_min',
          'step_min',
          ...outputs.map((o) => o.symbol + (o.unit ? ' [' + o.unit + ']' : '')),
        ],
        data: values.map((_, i) => [
          i + 1,
          new Date(doc.start + Math.round(i * doc.cadence * MINUTE)).toISOString(),
          i * doc.cadence,
          doc.cadence,
          ...outputs.map((o) => series.get(o.id)![i]),
        ]),
      },
      { escapeFormulae: true },
    );
    download(doc.name + '-signals.csv', '\uFEFF' + text);
  }
  return (
    <section className="tb-series">
      <div className="row">
        <select
          aria-label={t('Signal history', 'История сигнала', 'Сигнал тарихы')}
          className="control"
          value={id}
          onChange={(e) => set(e.target.value)}
        >
          {outputs.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} · {b.symbol}
            </option>
          ))}
        </select>
        <strong>
          {precise(values[index])} {choice.unit}
        </strong>
        <IconButton
          className="toolbar-end"
          label={t('Download signal CSV', 'Скачать сигналы CSV', 'Сигналды жүктеу CSV')}
          onClick={csv}
        >
          <Download />
        </IconButton>
        <IconButton label={t('Hide results', 'Скрыть результаты', 'Нәтижені жасыру')} onClick={close}>
          <X />
        </IconButton>
      </div>
      <div className="tb-plot">
        <div>
          <span>{precise(hi)}</span>
          <span>{precise(lo)}</span>
        </div>
        <div className="tb-plot-line">
          <svg viewBox="0 0 600 80" preserveAspectRatio="none" role="img" aria-label={choice.name}>
            {[8, 40, 72].map((p) => (
              <line key={p} x1="0" x2="600" y1={p} y2={p} stroke="#d9dfea" strokeDasharray="3 3" />
            ))}
            <polyline
              points={points}
              fill="none"
              stroke="#7059bf"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
            <line x1={x(index)} x2={x(index)} y1={0} y2={80} stroke="#7059bf" />
            <circle cx={x(index)} cy={y(values[index])} r="4" fill="#7059bf" />
          </svg>
          <input
            type="range"
            min={1}
            max={doc.count}
            value={index + 1}
            onChange={(e) => seek(+e.target.value - 1)}
            aria-label={t('Sample number', 'Номер шага', 'Қадам нөмірі')}
          />
        </div>
      </div>
      <div className="row">
        <span>
          {t('Sample', 'Шаг', 'Қадам')} {index + 1} / {doc.count}
        </span>
        <span>
          {precise(index * doc.cadence)}–{precise((index + 1) * doc.cadence)} {t('min', 'мин', 'мин')}
        </span>
      </div>
    </section>
  );
}
