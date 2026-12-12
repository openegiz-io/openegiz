import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useWords } from '../ui/language';
import type { Point } from './traces';
import { nearestIndex } from './traces';

export type Trace = { values: number[]; unit: string; hold: boolean; name: string };
type Props = {
  times: number[];
  primary: Trace;
  secondary?: Trace;
  baseline?: Trace & { times: number[] };
  observed?: Point[];
  index: number;
  seek: (i: number) => void;
  knots: number[];
  timeUnit: string;
  expanded: boolean;
  zoom: number;
};

function extent(arrays: number[][]) {
  let a = Infinity,
    b = -Infinity;
  for (const values of arrays)
    for (const v of values) {
      a = Math.min(a, v);
      b = Math.max(b, v);
    }
  if (a === b) {
    const pad = Math.abs(a) * 0.1 || 1;
    return { low: a - pad, high: b + pad };
  }
  const rough = (b - a) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * magnitude >= rough)! * magnitude;
  const low = Math.floor(a / step) * step,
    high = Math.ceil(b / step) * step;
  return Number.isFinite(low + high) && low < high ? { low, high } : { low: a, high: b };
}
const main = '#007e76',
  other = '#b15b0c',
  reference = '#7059bf';
export function Scope({
  times,
  primary,
  secondary,
  baseline,
  observed,
  index,
  seek,
  knots,
  timeUnit,
  expanded,
  zoom,
}: Props) {
  const { precise, t, language } = useWords();
  const plot = useRef<HTMLDivElement>(null);
  const uid = useId().replaceAll(':', '');
  const [size, resize] = useState({ width: 600, height: 150 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) resize({ width: Math.round(width), height: Math.round(height) });
    });
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);
  const width = Math.max(220, size.width),
    height = Math.max(86, size.height);
  const compact = width < 525;
  const inset = compact ? 38 : 54;
  const left = inset,
    right = width - (secondary ? inset : 12);
  const top = 13,
    bottom = height - 25;
  const instant = times[index];
  const duration = times.at(-1)!;
  const span = duration / zoom;
  const first = Math.max(0, Math.min(duration - span, instant - span / 2));
  const last = first + span;
  const x = (v: number) => left + ((v - first) / span) * (right - left);
  const shared = !!secondary && secondary.unit === primary.unit && !!primary.unit;
  const leftAxis = useMemo(
    () =>
      extent([
        primary.values,
        ...(shared && secondary ? [secondary.values] : []),
        ...(baseline ? [baseline.values] : []),
        ...(observed ? [observed.map((p) => p.value)] : []),
      ]),
    [primary.values, secondary?.values, shared, baseline?.values, observed],
  );
  const rightAxis = useMemo(
    () => (!secondary || shared ? leftAxis : extent([secondary.values])),
    [secondary?.values, shared, leftAxis],
  );
  function y(v: number, axis = leftAxis) {
    return top + ((axis.high - v) / (axis.high - axis.low)) * (bottom - top);
  }
  function path(trace: Trace, axis = leftAxis, grid = times) {
    return trace.values
      .map((v, i) => {
        const px = x(grid[i]).toFixed(2),
          py = y(v, axis).toFixed(2);
        return i && trace.hold ? 'H' + px + 'V' + py : (i ? 'L' : 'M') + px + ' ' + py;
      })
      .join(' ');
  }
  const line = useMemo(
    () => path(primary),
    [primary.values, primary.hold, times, first, span, leftAxis, height, width, right],
  );
  const line2 = useMemo(
    () => secondary && path(secondary, rightAxis),
    [secondary?.values, secondary?.hold, times, first, span, rightAxis, height, width, right],
  );
  const ref = useMemo(
    () => baseline && path(baseline, leftAxis, baseline.times),
    [baseline?.values, baseline?.hold, baseline?.times, first, span, leftAxis, height, width, right],
  );
  const format = new Intl.NumberFormat(language, { maximumSignificantDigits: compact ? 3 : 4 });
  const tick = (value: number) =>
    Math.abs(value) > 1e5 || (Math.abs(value) > 0 && Math.abs(value) < 0.001)
      ? value.toExponential(1)
      : format.format(value);
  const intervals = expanded && height > 280 ? 6 : height < 128 ? 2 : 4;
  const columns = compact
    ? span % 3 === 0
      ? 3
      : 4
    : width > 960 || (span % 8 === 0 && span % 6 !== 0)
      ? 8
      : span % 5 === 0 && span % 6 !== 0
        ? 5
        : 6;
  function locate(e: React.PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) * width) / box.width;
    seek(nearestIndex(times, Math.max(first, Math.min(last, first + ((px - left) / (right - left)) * span))));
  }
  const badge = precise(instant) + ' ' + timeUnit;
  const bw = badge.length * 6.8 + 17;
  const bx = Math.min(width - bw - 2, Math.max(2, x(instant) - bw / 2));
  return (
    <div className="phys-scope" ref={plot}>
      <svg
        viewBox={'0 0 ' + width + ' ' + height}
        role="img"
        aria-label={t('Time plot', 'График во времени', 'Уақыт графигі') + ' · ' + primary.name}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          locate(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) locate(e);
        }}
      >
        <defs>
          <linearGradient id={uid + '-fill'} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={main} stopOpacity={0.14} />
            <stop offset="100%" stopColor={main} stopOpacity={0.015} />
          </linearGradient>
          <clipPath id={uid + '-clip'}>
            <rect x={left - 1} y={top - 4} width={right - left + 2} height={bottom - top + 8} />
          </clipPath>
        </defs>
        {Array.from({ length: intervals + 1 }, (_, i) => {
          const f = i / intervals,
            py = top + (bottom - top) * f;
          return (
            <g key={i}>
              <line
                x1={left}
                x2={right}
                y1={py}
                y2={py}
                stroke={py === bottom ? '#bbc9d8' : '#dce6ed'}
                strokeDasharray={py === bottom ? undefined : '3 3'}
              />
              <text x={left - 7} y={py + 3.6} textAnchor="end" fill={main}>
                {tick(leftAxis.high * (1 - f) + leftAxis.low * f)}
              </text>
              {secondary && (
                <text x={right + 7} y={py + 3.6} fill={other}>
                  {tick(rightAxis.high * (1 - f) + rightAxis.low * f)}
                </text>
              )}
            </g>
          );
        })}
        {Array.from({ length: columns + 1 }, (_, i) => {
          const v = first + (span * i) / columns,
            px = x(v);
          return (
            <g key={i}>
              <line x1={px} x2={px} y1={top} y2={bottom} stroke="#e6edf3" />
              {(px < bx - 16 || px > bx + bw + 16) && (
                <text
                  x={px}
                  y={height - 7}
                  textAnchor={i === columns && !secondary ? 'end' : 'middle'}
                  fill="#627487"
                >
                  {tick(v)}
                </text>
              )}
            </g>
          );
        })}
        <g clipPath={'url(#' + uid + '-clip)'}>
          <path
            d={line + ' L' + x(duration) + ' ' + bottom + ' L' + x(0) + ' ' + bottom + ' Z'}
            fill={'url(#' + uid + '-fill)'}
          />
          {knots.length <= 16 &&
            knots.map((k) => (
              <line key={k} x1={x(k)} x2={x(k)} y1={top} y2={bottom} stroke="#927abe" strokeDasharray="4 3" />
            ))}
          {line2 && <path d={line2} fill="none" stroke={other} strokeWidth={1.9} strokeLinejoin="round" />}
          <path d={line} fill="none" stroke={main} strokeWidth={2.35} strokeLinejoin="round" />
          {ref && <path d={ref} fill="none" stroke={reference} strokeWidth={2} strokeDasharray="6 4" />}
          {observed?.map((p) => (
            <circle
              key={p.time}
              cx={x(p.time)}
              cy={y(p.value)}
              r={3.4}
              fill="#fff"
              stroke="#1f4972"
              strokeWidth={1.8}
            />
          ))}
          <line x1={x(instant)} x2={x(instant)} y1={top - 4} y2={bottom} stroke="#486179" strokeWidth={1.3} />
        </g>
        <circle
          cx={x(instant)}
          cy={y(primary.values[index])}
          r={4.3}
          fill={main}
          stroke="white"
          strokeWidth={1.5}
        />
        {secondary && (
          <circle
            cx={x(instant)}
            cy={y(secondary.values[index], rightAxis)}
            r={4.3}
            fill={other}
            stroke="white"
            strokeWidth={1.5}
          />
        )}
        <rect x={bx} y={height - 21} width={bw} height={20} rx={5} fill="#17364f" />
        <text x={bx + bw / 2} y={height - 7} textAnchor="middle" fill="#fff">
          {badge}
        </text>
      </svg>
    </div>
  );
}
