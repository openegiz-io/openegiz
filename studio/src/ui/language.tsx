import { createContext, useContext } from 'react';
import type { Project } from '../domain/project';
import type { Asset } from '../domain/examples';
import { StudioError, type Issue } from '../domain/log';

export const languages = ['en', 'ru', 'kk'] as const;
export type Language = (typeof languages)[number];
export const LanguageContext = createContext<Language>('en');
type Label = [en: string, ru: string, kk: string];
export type Translate = (...values: Label) => string;
const exampleNames: Record<string, Label> = {
  Mixing: ['Mixing', 'Замес', 'Илеу'],
  Shaping: ['Shaping', 'Формовка', 'Қалыптау'],
  'Weight check': ['Weight check', 'Контроль веса', 'Салмақ бақылау'],
  Proofing: ['Proofing', 'Расстойка', 'Тындыру'],
  Baking: ['Baking', 'Выпечка', 'Пісіру'],
  Packing: ['Packing', 'Упаковка', 'Қаптау'],
  Loading: ['Loading', 'Погрузка', 'Тиеу'],
  Haul: ['Haul', 'Перевозка', 'Тасымалдау'],
  Crushing: ['Crushing', 'Дробление', 'Ұсақтау'],
  Refuelling: ['Refuelling', 'Заправка', 'Жанармай құю'],
  Return: ['Return', 'Возврат', 'Қайту'],
};
const errors: Record<Issue, Label> = {
  empty: [
    'The log is empty. Include a header and events.',
    'В журнале нужны заголовок и события.',
    'Журналға тақырып пен оқиғалар қажет.',
  ],
  size: [
    'Use a file up to 24 MiB with at most 25,000 events per log.',
    'Выбери файл до 24 МиБ и не более 25 000 событий в журнале.',
    '24 МиБ-қа дейінгі файлды таңдаңыз. Бір журналда 25 000 оқиғаға дейін.',
  ],
  invalidRow: [
    'Check the case, activity, date and end time.',
    'Проверь идентификатор, операцию, дату и время окончания.',
    'Идентификаторды, операцияны, күн мен аяқталу уақытын тексеріңіз.',
  ],
  format: [
    'Check CSV quotes and delimiters.',
    'Проверь кавычки и разделитель в CSV.',
    'CSV файлындағы тырнақшалар мен бөлгішті тексеріңіз.',
  ],
  headers: [
    'Choose distinct columns for case, activity and start. Each header must be unique.',
    'Выбери разные столбцы для процесса, операции и начала. Заголовки должны быть уникальными.',
    'Процесс, операция және бастау үшін әртүрлі бағандар таңдаңыз. Тақырыптар бірегей болуы керек.',
  ],
  tooManyActivities: [
    'Use at most 60 distinct activities.',
    'В одном проекте доступно до 60 разных операций.',
    'Жобада 60 түрлі операцияға дейін пайдалануға болады.',
  ],
  tooManyEdges: [
    'Filter the log to 240 distinct transitions or fewer.',
    'Отфильтруй журнал до 240 разных переходов или меньше.',
    'Журналды 240 түрлі өтуден асырмай сүзіңіз.',
  ],
  invalidProject: [
    'Choose a compatible Studio project file.',
    'Выбери совместимый файл проекта Studio.',
    'Үйлесімді Studio жоба файлын таңдаңыз.',
  ],
  traceFormat: [
    'Use a time,value header and up to 2,000 increasing times with numeric values.',
    'Нужен заголовок time,value и до 2 000 строк с возрастающим временем и числовыми значениями.',
    'time,value тақырыбын және уақыт өсу ретімен 2 000 жолға дейін сандық мәндерді енгізіңіз.',
  ],
  differentClock: [
    'The component and drawing use different time units. Check the equations before combining them.',
    'У компонента и схемы разные единицы времени. Согласуй их и проверь уравнения перед вставкой.',
    'Компонент пен сызбаның уақыт бірліктері әртүрлі. Біріктірмес бұрын теңдеулерді тексеріңіз.',
  ],
  invalidModel: [
    'Check the parameters and use unique activity names.',
    'Проверь параметры и уникальность названий операций.',
    'Параметрлер мен операция атауларының бірегейлігін тексеріңіз.',
  ],
  overlap: [
    'Some activities overlap within a case. Replay requires sequential traces.',
    'Внутри процесса есть параллельные операции. Для расчёта нужны последовательные маршруты.',
    'Процесте операциялар қабаттасады. Есептеуге тізбекті бағыттар қажет.',
  ],
  missingDuration: [
    'Some end times are missing. Import start and end times to simulate this log.',
    'Не хватает времени окончания операций. Для симуляции загрузи начало и конец каждой операции.',
    'Кейбір аяқталу уақыты жоқ. Үлгілеу үшін әр операцияның басталуы мен аяқталуын жүктеңіз.',
  ],
  limit: [
    'These parameters exceed the model limits.',
    'Параметры выходят за пределы модели.',
    'Параметрлер үлгі шегінен тыс.',
  ],
  noStates: [
    'The telemetry export needs rows with feature=state and a text value.',
    'В выгрузке телеметрии нужны строки с feature=state и текстовым значением.',
    'Телеметрияда feature=state және мәтіндік мәні бар жолдар қажет.',
  ],
  noCycles: [
    'No complete cycles. Choose a repeated entry state or a longer period.',
    'Нет полных циклов. Выбери повторяющееся состояние входа или более длинный период.',
    'Толық цикл жоқ. Қайталанатын кіріс күйін немесе ұзағырақ кезеңді таңдаңыз.',
  ],
  ambiguousState: [
    'A Twin has conflicting states at the same millisecond.',
    'Два разных состояния одного двойника в одну миллисекунду.',
    'Бір миллисекундта бір егіздің екі түрлі күйі бар.',
  ],
  differentRun: [
    'The saved model does not reproduce this log. Check the file and its engine version.',
    'Сохранённая модель не воспроизводит журнал. Проверь файл и версию движка.',
    'Сақталған үлгі журналды қайталамайды. Файл мен қозғалтқыш нұсқасын тексеріңіз.',
  ],
  conflict: [
    'Another tab changed or removed this project. Your edit was not saved. Keep a local copy and reload.',
    'Проект изменён или удалён в другой вкладке. Правка не сохранилась. Сохрани локальную копию и обнови страницу.',
    'Жоба басқа қойындыда өзгертілді не жойылды. Өңдеу сақталмады. Көшірмені сақтап, бетті жаңартыңыз.',
  ],
  sameLog: [
    'This log duplicates the source or prediction. Choose an independent period.',
    'Журнал повторяет исходные данные или прогноз. Выбери независимый период.',
    'Журнал бастапқы деректерді немесе болжамды қайталайды. Тәуелсіз кезеңді таңдаңыз.',
  ],
};
export function initialLanguage(): Language {
  const preferred = new URLSearchParams(location.search).get('lang');
  if (languages.includes(preferred as Language)) return preferred as Language;
  try {
    const stored =
      localStorage.getItem('openegiz.studio.language') || localStorage.getItem('openegiz.locale');
    if (languages.includes(stored as Language)) return stored as Language;
  } catch {
    /* Private contexts may disable Web Storage. */
  }
  const language = navigator.language.split('-')[0] as Language;
  return languages.includes(language) ? language : 'en';
}

export function words(language: Language) {
  const index = languages.indexOf(language);
  const t: Translate = (...values) => values[index];
  const precision = new Intl.NumberFormat(language, { maximumSignificantDigits: 6 });
  const fmt = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const dateFmt = new Intl.DateTimeFormat(language, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const clockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
  const number = (n: number) => fmt.format(n);
  function duration(value: number | null) {
    if (value === null) return '—';
    const a = Math.abs(value);
    if (a === 0) return '0 ' + t('min', 'мин', 'мин');
    if (a < 1000) return number(value) + ' ' + t('ms', 'мс', 'мс');
    if (a < 60000) return number(value / 1000) + ' ' + t('s', 'с', 'с');
    if (a < 3_600_000) return number(value / 60000) + ' ' + t('min', 'мин', 'мин');
    const mins = Math.round(a / 60000);
    return (
      (value < 0 ? '−' : '') +
      Math.floor(mins / 60) +
      ' ' +
      t('h', 'ч', 'сағ') +
      (mins % 60 ? ' ' + (mins % 60) + ' ' + t('min', 'мин', 'мин') : '')
    );
  }
  function label(project: Project, name: string) {
    if ((project.origin === 'bakery' || project.origin === 'mine') && Object.hasOwn(exampleNames, name))
      return t(...exampleNames[name]);
    return name;
  }
  function error(err: unknown) {
    if (err instanceof StudioError)
      return (err.line ? t('Row ', 'Строка ', 'Жол ') + err.line + '. ' : '') + t(...errors[err.code]);
    return t(
      'Could not complete this action. Export your project and check local storage.',
      'Не удалось завершить действие. Экспортируй проект и проверь хранилище браузера.',
      'Әрекет орындалмады. Жобаны экспорттап, жергілікті қойманы тексеріңіз.',
    );
  }
  function exampleName(kind: 'bakery' | 'mine') {
    return kind === 'bakery'
      ? t('Bakery · Line 01', 'Хлебозавод · Линия 01', 'Наубайхана · 01 желі')
      : t('Open pit · Haul cycle', 'Карьер · Перевозка руды', 'Карьер · Кен тасымалы');
  }
  function title(project: Pick<Project, 'origin' | 'name'>) {
    const origin = project.origin;
    if (
      (origin === 'mine' || origin === 'bakery') &&
      languages.some((l) => locales.get(l)?.exampleName(origin) === project.name)
    )
      return exampleName(origin);
    return project.name;
  }
  function resource(project: Project, key: string) {
    if (project.origin !== 'mine' && project.origin !== 'bakery') return key;
    const [base, suffix] = key.split(' · ');
    return suffix ? label(project, base) + ' · ' + suffix : key;
  }
  return {
    t,
    number,
    precise: precision.format,
    duration,
    title,
    resource,
    clock: (v: number) => clockFmt.format(v),
    date: (v: number) => dateFmt.format(v),
    label,
    error,
    exampleName,
    language,
  };
}
const locales = new Map(languages.map((l) => [l, words(l)]));
export function useWords() {
  return locales.get(useContext(LanguageContext))!;
}
export function assetFor(project: Project, activity: string): Asset {
  if (project.origin === 'telemetry') {
    switch (activity) {
      case 'loading':
        return 'loader';
      case 'hauling':
      case 'returning':
        return 'truck';
      case 'dumping':
        return 'crusher';
      case 'refueling':
        return 'fuel';
    }
  }
  if (project.executed)
    return (
      project.executed.model.blocks.find((b) => b.kind === 'station' && b.name === activity)?.asset ??
      'machine'
    );
  return project.line?.stages.find((s) => s.name === activity)?.asset ?? 'machine';
}
