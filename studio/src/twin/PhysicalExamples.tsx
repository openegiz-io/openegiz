import { ChevronRight, Flame, GitFork, Waves, Droplets } from 'lucide-react';
import { useWords } from '../ui/language';
import type { PhysicalExample } from './physics';

export function PhysicalExamples({
  choose,
  disabled = false,
}: {
  choose: (kind: PhysicalExample) => void;
  disabled?: boolean;
}) {
  const { t } = useWords();
  const examples = [
    [
      'oven',
      Flame,
      t('Oven · Heating and cooling', 'Печь · Нагрев и остывание', 'Пеш · Қыздыру және суыту'),
      t('Heat balance and energy', 'Баланс тепла и энергия', 'Жылу балансы және энергия'),
    ],
    [
      'tank',
      Droplets,
      t('Tank · Level control', 'Резервуар · Уровень', 'Резервуар · Деңгей'),
      t(
        'PI control with changing demand',
        'ПИ-регулятор при переменном оттоке',
        'Айнымалы шығыстағы ПИ реттегіші',
      ),
    ],
    [
      'oscillator',
      Waves,
      t('Damped oscillator', 'Затухающие колебания', 'Сөнетін тербеліс'),
      t('Position and velocity', 'Смещение и скорость', 'Ығысу және жылдамдық'),
    ],
    [
      'inspection',
      GitFork,
      t('Oven · Quality checks', 'Печь · Контроль качества', 'Пеш · Сапаны бақылау'),
      t('Temperature controls routing', 'Маршрут зависит от температуры', 'Бағыт температураға тәуелді'),
    ],
  ] as const;
  return (
    <section className="phys-examples">
      <h3>{t('Continuous simulation', 'Непрерывное моделирование', 'Үздіксіз модельдеу')}</h3>
      {examples.map(([kind, Icon, title, detail]) => (
        <button key={kind} disabled={disabled} onClick={() => choose(kind)}>
          <Icon />
          <span>
            <strong>{title}</strong>
            <small>{detail}</small>
          </span>
          <ChevronRight />
        </button>
      ))}
    </section>
  );
}
