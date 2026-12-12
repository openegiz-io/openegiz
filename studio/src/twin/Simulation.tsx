import { useMemo } from 'react';
import { ChartNoAxesCombined, Pause, Play, RotateCcw, X } from 'lucide-react';
import { IconButton } from '../ui/common';
import { useWords } from '../ui/language';
import { usePlayhead } from '../ui/usePlayhead';
import type { Discovery } from '../domain/mining';
import type { Run } from '../domain/simulation';
import { mean } from '../domain/log';

const stopped = { start: 0, end: 0, span: 0 };
export function useActivity(log?: Discovery) {
  const clock = usePlayhead(log ?? stopped);
  const active = useMemo(() => {
    const result = new Map<string, number>();
    if (log && clock.at !== null)
      for (const event of log.events) {
        if (event.start <= clock.at && event.end !== null && event.end > clock.at)
          result.set(event.activity, (result.get(event.activity) ?? 0) + 1);
      }
    return result;
  }, [clock.at, log]);
  return { clock, active };
}

type Props = {
  run: Run;
  clock: ReturnType<typeof usePlayhead>;
  open: () => void;
  close: () => void;
  busy: boolean;
};
export function Simulation({ run, clock, open, close, busy }: Props) {
  const { t, duration, number } = useWords();
  const { playing, at, toggle, seek, speed, setSpeed } = clock;
  const mostWait = [...run.waits].sort((a, b) => (mean(b[1]) ?? 0) - (mean(a[1]) ?? 0))[0];
  const time = (at ?? run.log.start) - run.log.start;
  return (
    <section className="tb-result">
      <header>
        <div>
          <span>{t('Cases', 'Партии', 'Партиялар')}</span>
          <strong>{number(run.log.cases.length)}</strong>
        </div>
        <div>
          <span>{t('Mean cycle', 'Средний цикл', 'Орташа цикл')}</span>
          <strong>{duration(run.cycle)}</strong>
        </div>
        <div>
          <span>{t('Mean queue', 'Средняя очередь', 'Орташа кезек')}</span>
          <strong>{duration(run.wait)}</strong>
        </div>
        <div className="tb-worst">
          <span>{t('Longest mean queue', 'Дольше всего ждут', 'Ең ұзақ күту')}</span>
          <strong title={mostWait[0]}>
            {run.wait > 0 ? mostWait[0] + ' · ' + duration(mean(mostWait[1])) : '—'}
          </strong>
        </div>
        <button className="btn primary" onClick={open} disabled={busy}>
          <ChartNoAxesCombined />
          Process Mining
        </button>
        <IconButton label={t('Hide results', 'Скрыть результаты', 'Нәтижені жасыру')} onClick={close}>
          <X />
        </IconButton>
      </header>
      <div className="row">
        <IconButton
          label={
            playing
              ? t('Pause', 'Пауза', 'Кідірту')
              : t('Play simulation', 'Проиграть симуляцию', 'Үлгілеуді ойнату')
          }
          onClick={toggle}
          className="play"
        >
          {playing ? <Pause /> : <Play />}
        </IconButton>
        <IconButton
          label={t('Restart playback', 'Вернуть в начало', 'Басына қайту')}
          onClick={() => seek(null)}
        >
          <RotateCcw />
        </IconButton>
        <select
          value={speed}
          onChange={(e) => setSpeed(+e.target.value)}
          aria-label={t('Playback speed', 'Скорость воспроизведения', 'Ойнату жылдамдығы')}
        >
          {[0.25, 0.5, 1, 2, 4, 8].map((k) => (
            <option key={k} value={k}>
              {k}×
            </option>
          ))}
        </select>
        <input
          type="range"
          aria-label={t('Simulation time', 'Время симуляции', 'Үлгілеу уақыты')}
          value={time}
          min={0}
          max={run.span}
          onChange={(e) => seek(run.log.start + +e.target.value)}
        />
        <span className="mono">
          {duration(time)} / {duration(run.span)}
        </span>
      </div>
    </section>
  );
}
