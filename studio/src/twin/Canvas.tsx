import { memo, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  Background,
  BaseEdge,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  getBezierPath,
  getSmoothStepPath,
  useReactFlow,
  useViewport,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type OnNodesChange,
} from '@xyflow/react';
import {
  AlertTriangle,
  ArrowRightToLine,
  Clock3,
  Component,
  Database,
  Focus,
  FunctionSquare,
  Gauge,
  Activity,
  ChartSpline,
  Grid3X3,
  Hand,
  Layers3,
  LogIn,
  Magnet,
  Minus,
  MousePointer2,
  Plus,
  Scan,
  Waves,
} from 'lucide-react';
import { Machine } from '../ui/Machine';
import { useWords } from '../ui/language';
import { IconButton } from '../ui/common';
import type { Asset } from '../domain/examples';
import { captions } from './terms';
import {
  NODE_W,
  NODE_H,
  connectable,
  isScalar,
  type Link,
  type Block,
  type Blueprint,
  type Kind,
  type Relation,
} from './model';
import type { Evaluation } from './engine';

export const accents: Record<Relation, string> = { flow: '#068b83', signal: '#7059bf', part: '#53718e' };
export const symbols = {
  input: Gauge,
  formula: FunctionSquare,
  state: Activity,
  group: Component,
  source: LogIn,
  sink: ArrowRightToLine,
};
export function Glyph({ kind, asset }: { kind: Kind; asset: Asset }) {
  if (kind === 'station' || (kind === 'state' && asset !== 'machine')) return <Machine asset={asset} />;
  const Icon = symbols[kind];
  return (
    <span className={'tb-symbol tb-' + kind}>
      <Icon />
    </span>
  );
}
type Item = Node<
  {
    used: Set<string>;
    block: Block;
    value?: number;
    error: boolean;
    count?: number;
    busy?: number;
    grouped: boolean;
    tag: number;
  },
  'equipment'
>;
type Wire = Edge<{ link: Link; label: string; error: boolean; stretch: number }, 'wire'>;
const ports: Record<Relation, [Position, Position]> = {
  flow: [Position.Right, Position.Left],
  signal: [Position.Bottom, Position.Top],
  part: [Position.Bottom, Position.Top],
};
// Pick endpoints independently of the solver. Vertical return lanes use
// separate sockets so opposite edges never occupy the same segment.
function sockets(wire: Link, a: Block, b: Block, returnLane: boolean) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  if (wire.kind === 'signal' && (b.kind === 'formula' || b.kind === 'state')) {
    if (Math.abs(dy) < NODE_H) {
      if (dx > NODE_W) return ['signal-out-right', 'signal-in-left'];
      if (dx < -NODE_W)
        return returnLane ? ['signal-out', 'signal-in-bottom'] : ['signal-out-left', 'signal-in-right'];
    }
    if (dy < -NODE_H) return ['signal-out-top', 'signal-in-bottom'];
  }
  if (wire.kind !== 'flow') return [wire.kind + '-out', wire.kind + '-in'];
  if (a === b) return ['flow-out', 'flow-in'];
  if (Math.abs(dx) < NODE_W * 0.75 && Math.abs(dy) > NODE_H)
    return dy > 0 ? ['flow-out-bottom', 'flow-in-top'] : ['flow-out-top', 'flow-in-bottom'];
  if (dx < -NODE_W * 0.75) {
    if (returnLane && Math.abs(dy) < NODE_H) return ['flow-out-top', 'flow-in-top'];
    if (dy > NODE_H) return ['flow-out-down', 'flow-in-right'];
    return ['flow-out-left', 'flow-in-right'];
  }
  if (dx > NODE_W * 0.75 && dy < -NODE_H) return ['flow-out', 'flow-in-lower'];
  return ['flow-out', 'flow-in'];
}
function ComponentNode({ data, selected }: NodeProps<Item>) {
  const { block: b, value, error, count, busy, grouped, tag } = data;
  const { t, precise: number } = useWords();
  const { kinds } = captions(t);
  const scalar = isScalar(b);
  const measure = useUpdateNodeInternals();
  const signature = [b.kind, ...data.used].join(':');
  useEffect(() => {
    measure(b.id);
  }, [signature, b.id, measure]);
  const extras = new Map<string, Position>([
    ['signal-out-right', Position.Right],
    ['signal-in-left', Position.Left],
    ['signal-out-left', Position.Left],
    ['signal-in-right', Position.Right],
    ['signal-out-top', Position.Top],
    ['signal-in-bottom', Position.Bottom],
    ['flow-out-bottom', Position.Bottom],
    ['flow-in-top', Position.Top],
    ['flow-out-top', Position.Top],
    ['flow-in-bottom', Position.Bottom],
    ['flow-out-down', Position.Bottom],
    ['flow-in-lower', Position.Bottom],
    ['flow-out-left', Position.Left],
    ['flow-in-right', Position.Right],
  ]);
  const port = (kind: Relation, source: boolean, at?: Position) => {
    const handle = kind + (source ? '-out' : '-in');
    return (
      <Handle
        id={handle}
        className={'tb-port ' + handle}
        type={source ? 'source' : 'target'}
        title={captions(t).links[kind] + ' · ' + (source ? kinds.sink : kinds.source)}
        position={at ?? ports[kind][source ? 0 : 1]}
      />
    );
  };
  return (
    <div
      className={[
        'tb-node',
        'tb-kind-' + b.kind,
        selected ? 'chosen' : '',
        error ? 'has-error' : '',
        busy ? 'active' : '',
        grouped ? 'grouped' : '',
      ].join(' ')}
      data-block={b.id}
    >
      <div className="tb-node-heading">
        <span className="tb-block-tag">{String(tag).padStart(2, '0')}</span>
        <span>{kinds[b.kind]}</span>
        {error ? (
          <AlertTriangle />
        ) : b.profile ? (
          <ChartSpline />
        ) : b.thingId ? (
          <Database />
        ) : count !== undefined ? (
          <strong>{count}</strong>
        ) : null}
      </div>
      <div className="tb-node-main">
        <Glyph kind={b.kind} asset={b.asset} />
        <div>
          <b title={b.name}>{b.name || '—'}</b>
          {scalar ? (
            <code>{b.kind === 'state' ? 'd' + b.symbol + '/dt' : b.symbol}</code>
          ) : b.kind === 'station' ? (
            <span>
              <Layers3 />
              {t('Slots', 'Места', 'Орындар')} · {b.capacity}
            </span>
          ) : (
            <span>{b.thingId || b.description || kinds[b.kind]}</span>
          )}
        </div>
      </div>
      <div className="tb-node-line">
        {b.kind === 'station' ? (
          <>
            <Clock3 />
            {value !== undefined ? number(value) + ' ' + t('min', 'мин', 'мин') : '—'}
            {b.expr !== 'base' && <FunctionSquare />}
          </>
        ) : scalar ? (
          <>
            <Waves />
            {value !== undefined ? number(value) : '—'} {b.unit}
          </>
        ) : (
          <span>
            {b.kind === 'source'
              ? t('Release', 'Старт', 'Бастау')
              : b.kind === 'sink'
                ? t('Complete', 'Завершение', 'Аяқтау')
                : t('Composition', 'Состав', 'Құрам')}
          </span>
        )}
        {busy !== undefined && (
          <strong>
            {busy} / {b.capacity}
          </strong>
        )}
      </div>
      {(b.kind === 'station' || b.kind === 'sink') &&
        (!data.used.has('flow-in-right') || data.used.has('flow-in')) &&
        port('flow', false)}
      {b.kind === 'station' &&
        data.used.has('flow-in-right') &&
        !data.used.has('flow-out-left') &&
        !data.used.has('flow-out') &&
        !data.used.has('flow-out-down') &&
        port('flow', true, Position.Left)}
      {[...extras].map(([name, position]) =>
        data.used.has(name) ? (
          <Handle
            key={name}
            id={name}
            className={'tb-port ' + name}
            type={name.includes('-out-') ? 'source' : 'target'}
            position={position}
            title={name.startsWith('signal') ? captions(t).links.signal : captions(t).links.flow}
          />
        ) : null,
      )}
      {(b.kind === 'station' || b.kind === 'source') &&
        (data.used.has('flow-out') ||
          (!data.used.has('flow-out-left') &&
            !data.used.has('flow-out-down') &&
            !data.used.has('flow-in-right'))) &&
        port('flow', true)}
      {(b.kind === 'station' || b.kind === 'formula' || b.kind === 'state' || b.kind === 'source') &&
        port('signal', false)}
      {scalar && port('signal', true)}
      {b.kind === 'group' && port('part', true)}
      {port('part', false)}
    </div>
  );
}
function ConnectionEdge(props: EdgeProps<Wire>) {
  const {
    id,
    sourceX: sx,
    sourceY: sy,
    targetX: tx,
    targetY: ty,
    sourcePosition,
    targetPosition,
    markerEnd,
    selected,
    data,
  } = props;
  if (!data) return null;
  const { link, label, error, stretch } = data;
  const color = error ? '#c0462e' : accents[link.kind];
  const common = { sourceX: sx, sourceY: sy, targetX: tx, targetY: ty, sourcePosition, targetPosition };
  let [path, x, y] =
    link.kind === 'flow'
      ? getSmoothStepPath({ ...common, borderRadius: 15, offset: 22 })
      : getBezierPath({ ...common, curvature: 0.35 });
  if (link.kind === 'flow' && link.from === link.to) {
    const top = sy - (NODE_H * stretch) / 2 - 42;
    x = (sx + tx) / 2;
    y = top;
    path = `M ${sx} ${sy} h 12 q 18 0 18 -18 V ${top + 18} q 0 -18 -18 -18 H ${tx - 12} q -18 0 -18 18 V ${ty - 18} q 0 18 18 18 H ${tx}`;
  }
  if (link.kind === 'signal' && sourcePosition === Position.Bottom && targetPosition === Position.Bottom) {
    y = Math.max(sy, ty) + 34;
    x = (sx + tx) / 2;
    path = `M ${sx} ${sy} V ${y - 16} Q ${sx} ${y} ${sx - 16} ${y} H ${tx + 16} Q ${tx} ${y} ${tx} ${y - 16} V ${ty}`;
  }
  if (
    link.kind === 'flow' &&
    sourcePosition === Position.Right &&
    sx > tx &&
    Math.abs(ty - sy) < 45 &&
    link.from !== link.to
  ) {
    const bottom = Math.max(sy, ty) + (NODE_H * stretch) / 2 + 52;
    x = (sx + tx) / 2;
    y = bottom;
    path = `M ${sx} ${sy} h 11 q 16 0 16 16 V ${bottom - 16} q 0 16 -16 16 H ${tx - 11} q -16 0 -16 -16 V ${ty + 16} q 0 -16 16 -16 H ${tx}`;
  }
  if (sourcePosition === Position.Right && targetPosition === Position.Left && Math.abs(sy - ty) < 12)
    y -= 17;
  if (sourcePosition === Position.Left && targetPosition === Position.Right && Math.abs(sy - ty) < 12)
    y -= 17;
  const w = Math.max(36, label.length * (stretch > 1 ? 12 : 8.3) + 18);
  return (
    <>
      {selected && <path d={path} stroke={color} strokeWidth={11} opacity={0.15} fill="none" />}
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={24}
        markerEnd={markerEnd}
        style={{
          stroke: color,
          strokeWidth: selected ? 3 : 2.2,
          strokeDasharray: link.kind === 'signal' ? '7 5' : link.kind === 'part' ? '3 4' : undefined,
        }}
      />
      {label && (
        <g className="tb-wire-label" transform={`translate(${x},${y})`}>
          <rect
            x={-w / 2}
            y={-12}
            width={w}
            height={24}
            rx="7"
            stroke={color}
            strokeOpacity={selected ? 1 : 0.36}
            fill="#fff"
          />
          <text fill={color} y={4.5} textAnchor="middle">
            {label}
          </text>
        </g>
      )}
    </>
  );
}
const nodeTypes = { equipment: memo(ComponentNode) };
const edgeTypes = { wire: memo(ConnectionEdge) };
type Props = {
  doc: Blueprint;
  selected: string[];
  setSelected: Dispatch<SetStateAction<string[]>>;
  report: Pick<Evaluation, 'values' | 'issues'>;
  counts?: Map<string, number>;
  busy?: Map<string, number>;
  onChange: (next: Blueprint) => void;
  onConnect: (from: string, to: string, kind: Relation, replace?: string) => void;
  onDropPart: (kind: Kind, asset: Asset, at: { x: number; y: number }) => void;
  reveal: () => void;
  requestFit: number;
  stretch: number;
};
export const dragFormat = 'application/x-openegiz-component';
export function Canvas({
  doc,
  selected,
  setSelected,
  report,
  counts,
  busy,
  onChange,
  onConnect,
  onDropPart,
  reveal,
  requestFit,
  stretch,
}: Props) {
  const { t, number } = useWords();
  const api = useReactFlow<Item, Wire>();
  const { zoom } = useViewport();
  const wrap = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(new Map<string, { x: number; y: number }>());
  const [snap, setSnap] = useState(true);
  const [pan, setPan] = useState(true);
  const [showMap, toggleMap] = useState(false);
  const [over, setOver] = useState(false);
  const physical = !!doc.clock;
  const hasReturn = doc.links.some(
    (e) =>
      e.kind === 'signal' &&
      doc.links.some((other) => other.kind === 'signal' && other.from === e.to && other.to === e.from),
  );
  const padding = useMemo(
    () => ({
      x: stretch > 1 ? 14 : 28,
      top: stretch > 1 || physical ? 18 : 32,
      bottom: hasReturn ? 113 : stretch > 1 || physical ? 68 : 82,
    }),
    [stretch, physical, hasReturn],
  );
  const fit = () => void api.fitView({ padding, maxZoom: 1.2, duration: 145 });
  useEffect(() => {
    const tick = requestAnimationFrame(() => void api.fitView({ padding, maxZoom: 1.2 }));
    return () => cancelAnimationFrame(tick);
  }, [api, requestFit, padding]);
  useEffect(() => {
    if (!wrap.current) return;
    const observer = new ResizeObserver(([s]) => {
      if (s.contentRect.width > 0 && s.contentRect.height > 0) void api.fitView({ padding, maxZoom: 1.2 });
    });
    observer.observe(wrap.current);
    return () => observer.disconnect();
  }, [api, padding]);
  const bad = useMemo(() => new Set(report.issues.map((i) => i.id)), [report.issues]);
  const endpoints = useMemo(() => {
    const byId = new Map(doc.blocks.map((b) => [b.id, b]));
    const used = new Map(doc.blocks.map((b) => [b.id, new Set<string>()]));
    const handles = new Map<string, string[]>();
    for (const l of doc.links) {
      const pair = sockets(
        l,
        byId.get(l.from)!,
        byId.get(l.to)!,
        doc.links.some((e) => e.kind === l.kind && e.from === l.to && e.to === l.from),
      );
      used.get(l.from)!.add(pair[0]);
      used.get(l.to)!.add(pair[1]);
      handles.set(l.id, pair);
    }
    return { used, handles };
  }, [doc]);
  const nodes = useMemo(
    () =>
      doc.blocks.map<Item>((block, i) => ({
        id: block.id,
        type: 'equipment',
        position: moving.get(block.id) ?? { x: block.x, y: block.y * stretch },
        width: NODE_W,
        height: NODE_H * stretch,
        selected: selected.includes(block.id),
        ariaLabel: block.name,
        ariaRole: 'group',
        data: {
          block,
          used: endpoints.used.get(block.id)!,
          value: report.values.get(block.id),
          error: bad.has(block.id),
          count: counts?.get(block.id),
          busy: block.kind === 'station' ? busy?.get(block.name) : undefined,
          grouped: doc.links.some((l) => l.kind === 'part' && l.to === block.id),
          tag: i + 1,
        },
      })),
    [doc, moving, selected, report, bad, counts, busy, endpoints, stretch],
  );
  const wires = useMemo(
    () =>
      doc.links.map<Wire>((link) => {
        const branch =
          link.kind === 'flow' &&
          doc.links.some((l) => l.kind === 'flow' && l.from === link.from && l.id !== link.id);
        const value = report.values.get(link.id);
        const from = doc.blocks.find((b) => b.id === link.from)!;
        const to = doc.blocks.find((b) => b.id === link.to)!;
        const label =
          link.kind === 'flow'
            ? counts
              ? String(counts.get(link.id) ?? 0)
              : branch && value !== undefined
                ? number(value * 100) + '%'
                : ''
            : link.kind === 'signal'
              ? from.symbol.slice(0, 16)
              : '';
        return {
          id: link.id,
          source: link.from,
          target: link.to,
          sourceHandle: endpoints.handles.get(link.id)![0],
          targetHandle: endpoints.handles.get(link.id)![1],
          type: 'wire',
          selected: selected.includes(link.id),
          ariaLabel: from.name + ' → ' + to.name,
          markerEnd: { type: MarkerType.ArrowClosed, color: accents[link.kind], width: 7, height: 7 },
          data: { link, label, error: bad.has(link.id), stretch },
        };
      }),
    [doc, selected, report, counts, number, bad, endpoints, stretch],
  );
  function selection(changes: { id: string; selected: boolean }[]) {
    if (!changes.length) return;
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of changes)
        if (item.selected) next.add(item.id);
        else next.delete(item.id);
      return [...next];
    });
  }
  const change: OnNodesChange<Item> = (changes) => {
    selection(changes.getByType('select'));
    const positions = changes.getByType('position');
    if (!positions.length) return;
    const next = new Map(moving);
    for (const p of positions) if (p.position) next.set(p.id, p.position);
    if (positions.some((p) => p.dragging)) {
      setMoving(next);
      return;
    }
    setMoving(new Map());
    if (next.size)
      onChange({
        ...doc,
        blocks: doc.blocks.map((b) => {
          const point = next.get(b.id);
          return point ? { ...b, x: point.x, y: Math.round(point.y / stretch) } : b;
        }),
      });
  };
  const valid = (c: Connection | Wire) => {
    const a = doc.blocks.find((b) => b.id === c.source),
      b = doc.blocks.find((b) => b.id === c.target);
    const kind = c.sourceHandle?.split('-')[0] as Relation;
    return !!a && !!b && !!kind && c.targetHandle?.split('-')[0] === kind && connectable(a, b, kind);
  };
  function connect(c: Connection, replace?: string) {
    if (!valid(c)) return;
    onConnect(c.source, c.target, c.sourceHandle!.split('-')[0] as Relation, replace);
  }
  return (
    <div
      ref={wrap}
      className={'tb-canvas' + (over ? ' drop-target' : '') + (stretch > 1 ? ' portrait' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(dragFormat)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Element) || !e.currentTarget.contains(e.relatedTarget))
          setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const item = e.dataTransfer.getData(dragFormat);
        if (!item) return;
        const [kind, asset] = item.split(':');
        const p = api.screenToFlowPosition({ x: e.clientX, y: e.clientY });
        onDropPart(kind as Kind, asset as Asset, { x: p.x - NODE_W / 2, y: p.y / stretch - NODE_H / 2 });
      }}
    >
      <ReactFlow<Item, Wire>
        nodes={nodes}
        edges={wires}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={change}
        onEdgesChange={(c) => selection(c.getByType('select'))}
        onNodeClick={reveal}
        onEdgeClick={reveal}
        onConnect={(c) => connect(c)}
        onReconnect={(edge, c) => connect(c, edge.id)}
        isValidConnection={valid}
        deleteKeyCode={null}
        snapToGrid={snap}
        snapGrid={[12, 12 * stretch]}
        minZoom={0.08}
        maxZoom={2.6}
        panOnDrag={pan ? true : [1, 2]}
        selectionOnDrag={!pan}
        fitView
        fitViewOptions={{ padding, maxZoom: 1.2 }}
        onlyRenderVisibleElements={false}
        nodeExtent={[
          [-99000, -99000],
          [99000, 99000],
        ]}
      >
        <Background color="#b9ccd9" gap={20} size={1.05} />
        {showMap && (
          <MiniMap
            pannable
            zoomable
            position="top-right"
            nodeColor={(node) => (isScalar((node as Item).data.block) ? accents.signal : accents.flow)}
          />
        )}
      </ReactFlow>
      <div className="tb-map-tools tb-strip">
        <IconButton
          label={t('Pan canvas', 'Двигать холст', 'Кенепті жылжыту')}
          aria-pressed={pan}
          onClick={() => setPan(true)}
        >
          <Hand />
        </IconButton>
        <IconButton
          label={t('Box select', 'Выделить область', 'Аумақты таңдау')}
          aria-pressed={!pan}
          onClick={() => setPan(false)}
        >
          <MousePointer2 />
        </IconButton>
        <span className="separator" />
        <IconButton
          label={t('Zoom out', 'Уменьшить', 'Кішірейту')}
          onClick={() => void api.zoomOut({ duration: 120 })}
        >
          <Minus />
        </IconButton>
        <button
          className="tb-zoom"
          title={t('Actual size', 'Масштаб 100%', 'Нақты өлшем')}
          onClick={() => void api.zoomTo(1, { duration: 120 })}
        >
          {Math.round(zoom * 100)}%
        </button>
        <IconButton
          label={t('Zoom in', 'Увеличить', 'Үлкейту')}
          onClick={() => void api.zoomIn({ duration: 120 })}
        >
          <Plus />
        </IconButton>
        <IconButton label={t('Fit drawing', 'Уместить схему', 'Сызбаны сыйғызу')} onClick={fit}>
          <Scan />
        </IconButton>
        <span className="separator" />
        <IconButton
          label={t('Snap to grid', 'Привязка к сетке', 'Торға бекіту')}
          aria-pressed={snap}
          onClick={() => setSnap(!snap)}
        >
          <Magnet />
        </IconButton>
        <IconButton
          label={t('Minimap', 'Мини-карта', 'Шағын карта')}
          aria-pressed={showMap}
          onClick={() => toggleMap(!showMap)}
        >
          <Focus />
        </IconButton>
      </div>
      {!doc.blocks.length && (
        <div className="tb-empty">
          <Grid3X3 />
          <b>{t('Empty canvas', 'Пустой холст', 'Бос кенеп')}</b>
          <span>
            {t(
              'Choose or drag a component from the library.',
              'Выбери или перетащи компонент из библиотеки.',
              'Кітапханадан компонентті таңдаңыз не сүйреңіз.',
            )}
          </span>
        </div>
      )}
    </div>
  );
}
