import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Pause, Play, RotateCcw } from 'lucide-react';
import type { Discovery } from '../domain/mining';
import type { Project } from '../domain/project';
import { useWords } from './language';
import { IconButton } from './common';
import type { Selection } from './Flow';

export function usePlayhead(log: Discovery) {
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState<number | null>(null);
  const [speed, setSpeed] = useState(1);
  const at = position === null ? null : Math.max(log.start, Math.min(log.end, position));
  useEffect(() => {
    setPosition(null);
    setPlaying(false);
  }, [log]);
  useEffect(() => {
    if (!playing || log.span === 0) return;
    const start = performance.now();
    const cursor = position ?? log.start;
    const timer = setInterval(() => {
      const next = Math.round(cursor + ((performance.now() - start) * speed * log.span) / 45000);
      setPosition(Math.min(next, log.end));
      if (next >= log.end) setPlaying(false);
    }, 50);
    return () => clearInterval(timer);
    // While playing, update from a fixed clock anchor instead of integrating frames.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, log, speed]);
  function seek(time: number | null) {
    setPlaying(false);
    setPosition(time);
  }
  function toggle() {
    if (at === log.end) setPosition(log.start);
    setPlaying((state) => !state);
  }
  return { playing, toggle, at, seek, speed, setSpeed };
}

function Tracks({ log, activity }: { log: Discovery; activity: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const node = log.nodes.get(activity)!;
    const hot = activity === log.mostWait?.name;
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth,
        h = el.clientHeight,
        ratio = window.devicePixelRatio || 1;
      el.width = w * ratio;
      el.height = h * ratio;
      const ctx = el.getContext('2d');
      if (!ctx || !w) return;
      ctx.scale(ratio, ratio);
      const lanes = Array(Math.max(1, Math.min(4, node.peak))).fill(-Infinity);
      const height = h / lanes.length;
      for (const { event } of [...node.visits].sort((a, b) => a.event.start - b.event.start)) {
        let lane = lanes.findIndex((end) => end <= event.start);
        if (lane < 0) lane = lanes.indexOf(Math.min(...lanes));
        lanes[lane] = event.end ?? event.start;
        const x = ((event.start - log.start) / Math.max(log.span, 1)) * w;
        const length = event.end === null ? 2 : ((event.end - event.start) / Math.max(log.span, 1)) * w;
        ctx.fillStyle = hot ? '#ec9941' : '#30a69d';
        ctx.beginPath();
        ctx.roundRect(
          Math.min(w - 2, x),
          height * lane + 0.5,
          Math.max(1.5, length - 1.3),
          Math.max(1, height - 1.2),
          1.7,
        );
        ctx.fill();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [log, activity]);
  return <canvas ref={ref} aria-hidden="true" />;
}

type Props = {
  log: Discovery;
  project: Project;
  select: (s: Selection) => void;
  playhead: ReturnType<typeof usePlayhead>;
};
export function Replay({ log, project, select, playhead }: Props) {
  const { t, clock, date, label } = useWords();
  const { at, seek, playing, toggle, speed, setSpeed } = playhead;
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 660);
  const lanes = useMemo(() => [...new Set([...log.variants[0].route, ...log.nodes.keys()])], [log]);
  const play = playing
    ? t('Pause', 'Пауза', 'Кідірту')
    : t('Play log', 'Воспроизвести журнал', 'Журналды ойнату');
  const position = at ?? log.start;
  const cursorPercent = ((position - log.start) / Math.max(1, log.span)) * 100;
  const ticks = Array.from({ length: 7 }, (_, i) => log.start + ((log.end - log.start) * i) / 6);
  return (
    <section className={'replay' + (collapsed ? ' collapsed' : '')}>
      <header className="row">
        <IconButton className="play" label={play} disabled={log.span === 0} onClick={toggle}>
          {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </IconButton>
        <IconButton label={t('Reset playback', 'В начало', 'Басына')} onClick={() => seek(null)}>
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
        <span className="time-readout">
          {clock(position)} <span>/ {clock(log.end)}</span>
        </span>
        <span className="replay-date">{date(position)} · UTC</span>
        <IconButton
          label={
            collapsed
              ? t('Expand timeline', 'Развернуть шкалу', 'Уақыт шкаласын жаю')
              : t('Hide timeline', 'Свернуть шкалу', 'Уақыт шкаласын жию')
          }
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronUp /> : <ChevronDown />}
        </IconButton>
      </header>
      {!collapsed && (
        <>
          <div className="ruler timeline-row">
            <span>{t('Activity', 'Операция', 'Операция')}</span>
            <div className="axis">
              {ticks.map((tick, i) => (
                <span key={i} title={new Date(tick).toISOString()}>
                  {log.span >= 86400000
                    ? date(tick).replace(/\s?\d{4}.*/, '')
                    : log.span < 360000
                      ? new Date(tick).toISOString().slice(11, 19)
                      : clock(tick)}
                </span>
              ))}
            </div>
          </div>
          <div className="tracks">
            <div className="lanes">
              {lanes.map((name) => (
                <div className="timeline-row" key={name}>
                  <button onClick={() => select({ kind: 'node', key: name })} title={label(project, name)}>
                    {label(project, name)}
                  </button>
                  <Tracks log={log} activity={name} />
                </div>
              ))}
              <div className="seek">
                <div className="playhead" style={{ left: cursorPercent + '%' }} />
                <input
                  type="range"
                  aria-label={t('Time in log', 'Время в журнале', 'Журналдағы уақыт')}
                  aria-valuetext={new Date(position).toISOString()}
                  min={0}
                  max={log.span}
                  disabled={!log.span}
                  value={position - log.start}
                  onChange={(e) => seek(log.start + +e.target.value)}
                />
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
