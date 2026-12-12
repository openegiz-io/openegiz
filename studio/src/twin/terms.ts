import type { Translate } from '../ui/language';
import type { Asset } from '../domain/examples';
import type { Finding, IssueCode } from './engine';
import type { Clock, Kind, Relation } from './model';

export function timeUnit(t: Translate, unit: Clock['unit']) {
  return unit === 's' ? t('s', 'с', 'с') : unit === 'h' ? t('h', 'ч', 'сағ') : t('min', 'мин', 'мин');
}

export function captions(t: Translate) {
  const assets: Record<Asset, string> = {
    mixer: t('Mixer', 'Смеситель', 'Араластырғыш'),
    former: t('Former', 'Формовщик', 'Қалыптағыш'),
    oven: t('Oven', 'Печь', 'Пеш'),
    proofer: t('Proofing unit', 'Расстоечный шкаф', 'Тындыру шкафы'),
    packer: t('Packing line', 'Упаковщик', 'Қаптағыш'),
    scale: t('Scale', 'Весы', 'Таразы'),
    loader: t('Loader', 'Погрузчик', 'Тиегіш'),
    truck: t('Haul truck', 'Самосвал', 'Самосвал'),
    crusher: t('Crusher', 'Дробилка', 'Ұсатқыш'),
    fuel: t('Tank', 'Резервуар', 'Резервуар'),
    machine: t('Machine', 'Станок', 'Станок'),
  };
  const kinds: Record<Kind, string> = {
    station: t('Operation', 'Операция', 'Операция'),
    input: t('Parameter', 'Параметр', 'Параметр'),
    formula: t('Formula', 'Формула', 'Формула'),
    state: t('State', 'Состояние', 'Күй'),
    group: t('Assembly', 'Узел', 'Торап'),
    source: t('Inlet', 'Вход', 'Кіріс'),
    sink: t('Outlet', 'Выход', 'Шығыс'),
  };
  const links: Record<Relation, string> = {
    flow: t('Flow', 'Поток', 'Ағын'),
    signal: t('Signal', 'Сигнал', 'Сигнал'),
    part: t('Composition', 'Состав', 'Құрам'),
  };
  return { assets, kinds, links };
}
export function message(t: Translate, f: Finding): string {
  const errors: Record<IssueCode, string> = {
    syntax: t('Invalid expression', 'Проверь запись формулы', 'Өрнекті тексеріңіз'),
    undefined: t(
      'Connect a signal or check the variable',
      'Подключи сигнал или проверь переменную',
      'Сигналды қосыңыз не айнымалыны тексеріңіз',
    ),
    tooComplex: t('Simplify this expression', 'Сократи выражение', 'Өрнекті қысқартыңыз'),
    nonFinite: t(
      'Undefined result. Check division and function arguments.',
      'Результат не определён. Проверь деление и аргументы функций.',
      'Нәтиже анықталмады. Бөлу мен аргументтерді тексеріңіз.',
    ),
    structure: t(
      'Invalid model file or size limit exceeded.',
      'Некорректная модель или превышен лимит размера.',
      'Үлгі жарамсыз не өлшем шегінен асты.',
    ),
    ports: t(
      'Use matching ports and direction.',
      'Соедини порты одного типа по направлению потока.',
      'Бағыты мен түрі сәйкес порттарды қосыңыз.',
    ),
    duplicateLink: t('These ports are already linked.', 'Эти порты уже соединены.', 'Бұл порттар қосылған.'),
    cycle: t(
      'Signal feedback needs a state. Assemblies must have no cycles.',
      'Для обратной связи нужен блок состояния. Циклы в составе запрещены.',
      'Кері байланыс үшін күй қажет. Құрамда цикл болмауы керек.',
    ),
    solverLimit: t(
      'Calculation limit reached. Shorten the run or check the step and equations.',
      'Исчерпан лимит расчёта. Сократи время моделирования или проверь шаг и уравнения.',
      'Есептеу шегіне жетті. Уақытты қысқартыңыз немесе қадам мен теңдеулерді тексеріңіз.',
    ),
    solverStep: t(
      'Step is too small. Check the time scale, inputs and tolerances.',
      'Шаг слишком мал. Проверь масштаб времени, входные данные и допуски.',
      'Қадам тым аз. Уақытты, мәндерді және дәлдікті тексеріңіз.',
    ),
    horizon: t(
      'Extend the duration to include the last case release.',
      'Увеличь длительность моделирования до поступления последней партии.',
      'Соңғы партия келгенге дейін үлгілеу уақытын ұзартыңыз.',
    ),
    timeRange: t(
      'Run ends after the last supported UTC date.',
      'Конец расчёта за пределами допустимых дат UTC.',
      'Аяқталу уақыты UTC шегінен асады.',
    ),
    symbol: t(
      'Use a unique Latin variable (up to 32 characters).',
      'Укажи уникальное имя переменной латиницей до 32 символов.',
      'Латын әріптерімен бірегей атау жазыңыз, 32 таңбаға дейін.',
    ),
    name: t('Name this component.', 'Назови компонент.', 'Компонентті атаңыз.'),
    duplicateName: t(
      'Give each operation a distinct name.',
      'Имена операций должны отличаться.',
      'Операция атаулары әртүрлі болсын.',
    ),
    parent: t(
      'This component already has a parent.',
      'У компонента уже есть родительский узел.',
      'Бұл компоненттің ата-анасы бар.',
    ),
    entry: t(
      'Use one start. Connect the stations or add an inlet to enter a loop.',
      'Нужна одна точка старта. Соедини операции или добавь вход в цикл.',
      'Бір бастау нүктесі қажет. Операцияларды жалғаңыз немесе циклге кіріс қосыңыз.',
    ),
    orphan: t('No path from the start.', 'Нет пути от начала процесса.', 'Бастапқы нүктеден жол жоқ.'),
    source: t(
      'Connect the inlet to an operation.',
      'Соедини вход с операцией.',
      'Кірісті операцияға қосыңыз.',
    ),
    noExit: t('Provide a way out of the loop.', 'Добавь выход из цикла.', 'Циклден шығу жолын қосыңыз.'),
    duration: t(
      'Duration must be between 1 ms and 1,440 minutes.',
      'Время операции должно быть от 1 мс до 1 440 минут.',
      'Уақыт 1 мс пен 1 440 минут аралығында болсын.',
    ),
    weight: t(
      'Weight must be between 0 and 10¹².',
      'Задай вес от 0 до 10¹².',
      'Салмақ 0 мен 10¹² арасында болсын.',
    ),
    blocked: t(
      'No outgoing route has positive weight.',
      'Ни один исходящий маршрут не имеет положительного веса.',
      'Шығыс бағыттарының ешбірінде оң салмақ жоқ.',
    ),
    emptyPath: t(
      'Route the inlet through an operation.',
      'Между входом и выходом нужна операция.',
      'Кіріс пен шығыстың арасына операция қосыңыз.',
    ),
    loop: t(
      'Route exceeded 256 steps. Check the return condition.',
      'Маршрут превысил 256 шагов. Проверь условие возврата.',
      'Бағытта 256 қадамнан көп. Қайтару шартын тексеріңіз.',
    ),
    size: t(
      'Limit of 60 operations, 240 flow links or 25,000 events exceeded.',
      'Превышен лимит 60 операций, 240 переходов или 25 000 событий.',
      '60 операция, 240 өту немесе 25 000 оқиға шегінен асты.',
    ),
  };
  return [
    errors[f.code],
    f.detail,
    f.time === undefined ? null : 't = ' + Number(f.time.toPrecision(7)),
    f.caseNumber ? t('Case', 'Партия', 'Партия') + ' ' + f.caseNumber : null,
  ]
    .filter(Boolean)
    .join(' · ');
}
