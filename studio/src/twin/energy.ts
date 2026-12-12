import { addLink, blank, newBlock, type Blueprint } from './model';
import type { Translate } from '../ui/language';

// Illustrative load profile for the Example Oven. Values are local assumptions
// until the operator imports a measured power reading.
export function energyModel(t: Translate): Blueprint {
  let doc: Blueprint = {
    ...blank(t('Oven · Energy', 'Печь · Энергия', 'Пеш · Энергия')),
    count: 16,
    cadence: 30,
  };
  const input = newBlock(doc, 'input', t('Power', 'Мощность', 'Қуат'), 0, 0);
  doc.blocks.push({
    ...input,
    description: t(
      'Synthetic nominal power. Replace with an explicit snapshot if available.',
      'Учебная мощность. При наличии данных можно взять показание Ditto.',
      'Оқу қуаты. Дерек болса, Ditto мәнін алыңыз.',
    ),
    symbol: 'power',
    unit: 'kW',
    value: 12,
    thingId: 'org.openegiz:oven-01',
    feature: 'active_power_kw',
  });
  const load = newBlock(doc, 'formula', t('Load', 'Нагрузка', 'Жүктеме'), 298, 0);
  doc.blocks.push({ ...load, symbol: 'load', unit: 'kW', expr: 'if(t < 120, power * 0.4, power)' });
  const energy = newBlock(doc, 'formula', t('Energy', 'Энергия', 'Энергия'), 596, 0);
  doc.blocks.push({ ...energy, symbol: 'energy', unit: 'kWh', value: 0, expr: 'prev + load * step / 60' });
  const price = newBlock(doc, 'input', t('Tariff', 'Тариф', 'Тариф'), 298, 246);
  doc.blocks.push({ ...price, symbol: 'tariff', unit: '₸/kWh', value: 25 });
  const cost = newBlock(doc, 'formula', t('Cost', 'Затраты', 'Шығын'), 596, 246);
  doc.blocks.push({ ...cost, symbol: 'cost', unit: '₸', expr: 'energy * tariff' });
  doc = addLink(doc, input.id, load.id, 'signal');
  doc = addLink(doc, load.id, energy.id, 'signal');
  doc = addLink(doc, energy.id, cost.id, 'signal');
  return addLink(doc, price.id, cost.id, 'signal');
}
