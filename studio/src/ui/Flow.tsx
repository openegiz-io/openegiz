import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Maximize2, Minimize2, Minus, Plus, Scan } from 'lucide-react';
import { mean, type LogEvent } from '../domain/log';
import { layoutGraph, NODE_H, NODE_W, NARROW_W, NARROW_H } from '../domain/layout';
import type { Discovery } from '../domain/mining';
import type { Project } from '../domain/project';
import { assetFor, useWords } from './language';
import { Machine } from './Machine';
import { IconButton } from './common';

export type Selection = { kind: 'node' | 'edge'; key: string; scope?: LogEvent[] };
type Props = {
  project: Project;
  log: Discovery;
  selected: Selection | null;
  select: (selection: Selection) => void;
  at: number | null;
  expanded: boolean;
  toggleExpand: () => void;
};

export function Flow({ project, log, selected, select, at, expanded, toggleExpand }: Props) {
  const { t, number, duration, label } = useWords();

  const container = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ w: 950, h: 450 });
  const narrow = bounds.w < 660;
  const layout = useMemo(() => layoutGraph(log, narrow), [log, narrow]);
  const width = narrow ? NARROW_W : NODE_W,
    height = narrow ? NARROW_H : NODE_H;
  const [metric, setMetric] = useState('frequency');
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const drag = useRef<{ x: number; y: number; pointer: number } | null>(null);
  const id = useId();
  const maxCount = Math.max(1, ...Array.from(log.edges.values(), (e) => e.count));
  const peak = log.mostWait?.name;
  function fit() {
    setView({ zoom: 1, x: 0, y: 0 });
  }
  useEffect(fit, [layout]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setBounds({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const factor = Math.min(1.35, bounds.w / layout.width, Math.max(100, bounds.h - 68) / layout.height);
  const scale = factor * view.zoom;
  const active = useMemo(() => {
    const found = new Map<string, number>();
    if (at !== null)
      for (const event of log.events) {
        if (event.start <= at && at < (event.end ?? event.start + 1))
          found.set(event.activity, (found.get(event.activity) ?? 0) + 1);
      }
    return found;
  }, [log, at]);
  function zoom(multiplier: number, anchorX = 0, anchorY = 0) {
    setView((v) => {
      const z = Math.min(Math.max(5, 1.5 / factor), Math.max(0.5, v.zoom * multiplier));
      return {
        zoom: z,
        x: anchorX + ((v.x - anchorX) * z) / v.zoom,
        y: anchorY + ((v.y - anchorY) * z) / v.zoom,
      };
    });
  }
  function locate(key: string) {
    const point = layout.positions.get(key);
    if (!point || factor === 0) return;
    const target = Math.min(1.15, (bounds.w - 24) / width, (bounds.h - 62) / height);
    if (target > 0)
      setView({
        zoom: target / factor,
        x: (layout.width / 2 - point.x) * target,
        y: (layout.height / 2 - point.y) * target,
      });
    select({ kind: 'node', key });
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as Element).closest('button, select, .edge, .map-controls, .legend'))
      return;
    drag.current = { x: e.clientX - view.x, y: e.clientY - view.y, pointer: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    setPanning(true);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (d?.pointer === e.pointerId) setView({ ...view, x: e.clientX - d.x, y: e.clientY - d.y });
  }
  const activities = [...layout.positions];
  return (
    <div
      ref={container}
      className={'flow' + (panning ? ' moving' : '') + (narrow ? ' narrow' : '')}
      onPointerDown={start}
      onPointerMove={move}
      onLostPointerCapture={() => {
        drag.current = null;
        setPanning(false);
      }}
      onWheel={(e) => {
        if (e.ctrlKey || e.metaKey || e.target instanceof HTMLSelectElement) return;
        const rect = e.currentTarget.getBoundingClientRect();
        zoom(
          e.deltaY > 0 ? 1 / 1.12 : 1.12,
          e.clientX - rect.left - bounds.w / 2,
          e.clientY - rect.top - bounds.h / 2 - 5,
        );
      }}
    >
      <div className="map-controls top-left">
        <select
          aria-label={t('Transition metric', 'Метрика переходов', 'Өту көрсеткіші')}
          value={metric}
          onChange={(e) => setMetric(e.target.value)}
        >
          <option value="frequency">{t('Transition count', 'Частота переходов', 'Өту жиілігі')}</option>
          <option value="delay">{t('Mean gap', 'Средняя пауза', 'Орташа үзіліс')}</option>
          <option value="cases">{t('Share of cases', 'Доля процессов', 'Процестер үлесі')}</option>
        </select>
      </div>
      {(activities.length > 6 || factor < 0.55) && (
        <div className="map-controls locate">
          <select
            aria-label={t('Locate activity', 'Найти операцию', 'Операцияны табу')}
            value=""
            onChange={(e) => locate(e.target.value)}
          >
            <option value="">{t('Locate activity', 'Найти операцию', 'Операцияны табу')}</option>
            {activities.map(([key]) => (
              <option key={key} value={key}>
                {label(project, key)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="map-controls top-right">
        <IconButton label={t('Zoom out', 'Уменьшить', 'Кішірейту')} onClick={() => zoom(1 / 1.2)}>
          <Minus />
        </IconButton>
        <button
          className="zoom-value"
          onClick={fit}
          title={t('Reset view', 'Сбросить вид', 'Көріністі қалпына келтіру')}
        >
          {Math.round(scale * 100)}%
        </button>
        <IconButton label={t('Zoom in', 'Увеличить', 'Үлкейту')} onClick={() => zoom(1.2)}>
          <Plus />
        </IconButton>
        <span className="separator" />
        <IconButton label={t('Fit map', 'Уместить карту', 'Картаға сыйғызу')} onClick={fit}>
          <Scan />
        </IconButton>
        <IconButton
          label={
            expanded
              ? t('Exit focus', 'Свернуть карту', 'Картаны кішірейту')
              : t('Focus on map', 'На весь экран', 'Толық экран')
          }
          onClick={toggleExpand}
        >
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
      </div>
      <div
        className="diagram"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `translate(-50%, -50%) translate(${view.x}px,${view.y}px) scale(${scale})`,
        }}
      >
        <svg className="connections" width={layout.width} height={layout.height}>
          <defs>
            {['primary', 'sub', 'selected'].map((type) => (
              <marker
                key={type}
                id={id + type}
                className={'marker ' + type}
                markerWidth={9}
                markerHeight={10}
                refX={8}
                refY={5}
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d="M0 0L9 5L0 10L2 5Z" />
              </marker>
            ))}
          </defs>
          {layout.links.map(({ key, path, label: point }) => {
            const edge = log.edges.get(key)!;
            const isSelected = selected?.kind === 'edge' && selected.key === key;
            const priority = isSelected ? 'selected' : edge.count / maxCount >= 0.5 ? 'primary' : 'sub';
            const text =
              metric === 'frequency'
                ? number(edge.count)
                : metric === 'cases'
                  ? number((100 * edge.caseIds.size) / log.cases.length) + '%'
                  : duration(mean(edge.gaps));
            const width = Math.max(32, text.length * 8 + 14);
            const choose = () => select({ kind: 'edge', key });
            const title = label(project, edge.from) + ' → ' + label(project, edge.to) + ' · ' + text;
            return (
              <g
                className={'edge ' + priority}
                key={key}
                onClick={choose}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={title}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    choose();
                  }
                }}
              >
                <title>{title}</title>
                <path d={path} fill="none" stroke="transparent" strokeWidth={20} />
                <path
                  className="link"
                  d={path}
                  strokeWidth={1.5 + (3 * edge.count) / maxCount}
                  markerEnd={`url(#${id + priority})`}
                />
                <rect x={point.x - width / 2} y={point.y - 12} width={width} height={24} rx={7} />
                <text x={point.x} y={point.y + 5} textAnchor="middle">
                  {text}
                </text>
              </g>
            );
          })}
        </svg>
        {activities.map(([key, p]) => {
          const node = log.nodes.get(key)!;
          const chosen = selected?.kind === 'node' && selected.key === key;
          const hot = key === peak;
          const count = active.get(key);
          const name = label(project, key);
          return (
            <button
              key={key}
              type="button"
              className={'station' + (hot ? ' bottleneck' : '') + (count ? ' in-progress' : '')}
              aria-pressed={chosen}
              style={{ left: p.x - width / 2, top: p.y - height / 2, width, height }}
              title={name}
              aria-label={name}
              onClick={() => select({ kind: 'node', key })}
            >
              <Machine asset={assetFor(project, key)} />
              {hot && (
                <span
                  className="hot-dot"
                  title={t('Largest cumulative gap', 'Максимальная сумма пауз', 'Ең ұзақ жиынтық үзіліс')}
                >
                  !
                </span>
              )}
              {count !== undefined && <span className="active-count">{count}</span>}
              <span className="station-name">{name}</span>
              <span className="station-value">
                {node.service === null
                  ? t('Events', 'События', 'Оқиғалар') + ' · ' + number(node.visits.length)
                  : duration(node.service)}
              </span>
            </button>
          );
        })}
      </div>
      <div className="legend">
        <span>
          <i className="line-swatch" />
          {t('Frequent', 'Частый переход', 'Жиі өту')}
        </span>
        <span>
          <i className="line-swatch minor" />
          {t('Less frequent', 'Редкий переход', 'Сирек өту')}
        </span>
        {peak && (
          <span>
            <i className="warning-swatch">!</i>
            {t('Largest total gap', 'Наибольшая сумма пауз', 'Ең ұзақ жиынтық үзіліс')}
          </span>
        )}
      </div>
    </div>
  );
}
