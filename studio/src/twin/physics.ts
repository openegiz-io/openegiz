import { addLink, blank, continuous, newBlock, type Blueprint, type Block } from './model';
import type { Translate } from '../ui/language';

// All examples are local, synthetic initial-value problems.
export type PhysicalExample = 'oven' | 'oscillator' | 'inspection' | 'tank';
export function physicalExample(t: Translate, kind: PhysicalExample): Blueprint {
  const title =
    kind === 'tank'
      ? t('Tank · Level control', 'Резервуар · Уровень', 'Резервуар · Деңгей')
      : kind === 'oscillator'
        ? t('Damped oscillator', 'Затухающие колебания', 'Сөнетін тербеліс')
        : kind === 'inspection'
          ? t('Oven · Quality checks', 'Печь · Контроль качества', 'Пеш · Сапаны бақылау')
          : t('Oven · Heating and cooling', 'Печь · Нагрев и остывание', 'Пеш · Қыздыру және суыту');
  let doc = continuous(
    blank(title),
    kind === 'tank'
      ? { unit: 'min', duration: 100, maxStep: 0.5, samples: 501 }
      : kind === 'oscillator'
        ? { unit: 's', duration: 16, maxStep: 0.25, samples: 401 }
        : { unit: 'min', duration: 120, maxStep: 3, samples: 241 },
  );
  function block(kind: Block['kind'], name: string, x: number, y: number, fields: Partial<Block>) {
    const node = { ...newBlock(doc, kind, name, x * 302, y * 192), ...fields };
    doc.blocks.push(node);
    return node;
  }
  function wire(a: Block, b: Block, weight?: string) {
    doc = addLink(doc, a.id, b.id, weight === undefined ? 'signal' : 'flow', weight);
  }
  if (kind === 'tank') {
    const level = block('state', t('Level', 'Уровень', 'Деңгей'), 1, 1, {
      asset: 'fuel',
      symbol: 'level',
      unit: 'm',
      value: 1.2,
      expr: '(pump - demand) / 2',
      description: t(
        'Ideal tank with a constant cross-section of 2 m². The PI controller sets the simulated inflow. No dry tank or overflow model.',
        'Идеальный резервуар с сечением 2 м². ПИ-регулятор управляет расчётным притоком. Опустошение и перелив не моделируются.',
        'Қимасы 2 м² идеал резервуар. ПИ реттегіші модельдегі ағынды басқарады. Босау мен артық толу ескерілмейді.',
      ),
    });
    const target = block('input', t('Setpoint', 'Задание', 'Мақсат'), 0, 0, {
      symbol: 'target',
      unit: 'm',
      value: 1.2,
      profile: {
        mode: 'hold',
        points: [
          { time: 10, value: 1.6 },
          { time: 65, value: 1.25 },
        ],
      },
    });
    const demand = block('input', t('Withdrawal', 'Отток', 'Шығыс'), 0, 1, {
      symbol: 'demand',
      unit: 'm³/min',
      value: 0.09,
      profile: { mode: 'hold', points: [{ time: 38, value: 0.14 }] },
    });
    const error = block('formula', t('Level error', 'Ошибка', 'Қате'), 1, 0, {
      symbol: 'err',
      unit: 'm',
      expr: 'target - level',
    });
    const sum = block('state', t('Error integral', 'Интеграл', 'Интеграл'), 2, 0, {
      symbol: 'I',
      unit: 'm·min',
      value: 1,
      expr: 'err',
    });
    const pump = block('formula', t('Pump flow', 'Приток', 'Кіріс'), 2, 1, {
      symbol: 'pump',
      unit: 'm³/min',
      expr: 'clamp(Kp * err + Ki * I, 0, 0.5)',
      description: t(
        'Illustrative PI law with a flow limit. The integral continues to accumulate during saturation.',
        'Учебный ПИ-регулятор с ограничением расхода. При насыщении интеграл продолжает накапливаться.',
        'Шығыны шектелген ПИ реттегіші. Шектеу кезінде де интеграл жинала береді.',
      ),
    });
    const gain = block('input', t('P gain', 'Коэф. П', 'П коэфф.'), 3, 0, {
      symbol: 'Kp',
      unit: 'm²/min',
      value: 0.65,
    });
    const integral = block('input', t('I gain', 'Коэф. И', 'И коэфф.'), 3, 1, {
      symbol: 'Ki',
      unit: 'm²/min²',
      value: 0.09,
    });
    wire(level, error);
    wire(target, error);
    wire(error, sum);
    for (const input of [error, sum, gain, integral]) wire(input, pump);
    wire(demand, level);
    wire(pump, level);
    return doc;
  }
  if (kind === 'oscillator') {
    const position = block('state', t('Position', 'Смещение', 'Ығысу'), 0, 1, {
      symbol: 'x',
      unit: 'm',
      value: 1,
      expr: 'v',
      description: t(
        'Free response from a 1 m displacement.',
        'Свободное движение с начальным смещением 1 м.',
        'Бастапқы ығысуы 1 м еркін қозғалыс.',
      ),
    });
    const speed = block('state', t('Velocity', 'Скорость', 'Жылдамдық'), 1, 1, {
      symbol: 'v',
      unit: 'm/s',
      value: 0,
      expr: '-omega^2 * x - 2 * zeta * omega * v',
    });
    const frequency = block('input', t('Natural frequency', 'Частота', 'Меншікті жиілік'), 0, 0, {
      symbol: 'omega',
      unit: 'rad/s',
      value: 2,
    });
    const damping = block('input', t('Damping ratio', 'Затухание', 'Өшу коэффициенті'), 1, 0, {
      symbol: 'zeta',
      unit: '',
      value: 0.12,
    });
    wire(position, speed);
    wire(speed, position);
    wire(frequency, speed);
    wire(damping, speed);
    return doc;
  }
  const temp = block('state', t('Temperature', 'Температура', 'Температура'), 1, 1, {
    asset: 'oven',
    symbol: 'T',
    unit: '°C',
    value: 20,
    expr: '60 * (power - loss * (T - room)) / C',
    description: t(
      'One uniform temperature. The heater turns off at 45 min. All coefficients are illustrative.',
      'Температура по объёму одинакова. На 45-й минуте нагрев выключается. Все коэффициенты учебные.',
      'Температура көлем бойынша біркелкі. 45 минуттан кейін қыздыру тоқтайды. Барлық коэффициенттер шартты.',
    ),
  });
  const power = block('input', t('Heater', 'Нагреватель', 'Қыздырғыш'), 0, 1, {
    symbol: 'power',
    value: 18,
    unit: 'kW',
    profile: { mode: 'hold', points: [{ time: 45, value: 0 }] },
  });
  const energy = block('state', t('Energy', 'Энергия', 'Энергия'), 0, 0, {
    symbol: 'E',
    unit: 'kWh',
    value: 0,
    expr: 'power / 60',
  });
  const loss = block('input', t('Heat loss', 'Теплопотери', 'Жылу шығыны'), 1, 0, {
    symbol: 'loss',
    unit: 'kW/K',
    value: 0.08,
  });
  const room = block('input', t('Ambient', 'Среда', 'Орта'), 2, 0, { symbol: 'room', unit: '°C', value: 20 });
  const capacity = block('input', t('Heat capacity', 'Теплоёмкость', 'Жылу сыйымдылығы'), 2, 1, {
    symbol: 'C',
    unit: 'kJ/K',
    value: 180,
  });
  for (const input of [power, loss, room, capacity]) wire(input, temp);
  wire(power, energy);

  if (kind === 'inspection') {
    doc.count = 24;
    doc.cadence = 5;
    const inspect = block('station', t('Measure', 'Измерение', 'Өлшеу'), 1, 2, {
      minutes: 0.5,
      asset: 'scale',
      description: t(
        'Virtual inspections every 5 min use the temperature at release.',
        'Виртуальные проверки каждые 5 минут используют температуру в момент поступления.',
        'Әр 5 минуттағы виртуалды тексеру келу сәтіндегі температураны қолданады.',
      ),
    });
    const ready = block('station', t('In range', 'В диапазоне', 'Аралықта'), 2, 2, {
      minutes: 1,
      asset: 'oven',
    });
    const hold = block('station', t('Hold', 'Ожидание', 'Күту'), 0, 2, { minutes: 2, asset: 'machine' });
    const threshold = block('input', t('Lower limit', 'Нижний порог', 'Төменгі шек'), 3, 1, {
      symbol: 'limit',
      unit: '°C',
      value: 140,
    });
    wire(temp, inspect);
    wire(threshold, inspect);
    wire(inspect, ready, 'T >= limit');
    wire(inspect, hold, 'T < limit');
  }
  return doc;
}
