import { useState, useEffect } from 'react';
import type { Discovery } from '../domain/mining';
export function usePlayhead(log: Pick<Discovery, 'span' | 'start' | 'end'>) {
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
