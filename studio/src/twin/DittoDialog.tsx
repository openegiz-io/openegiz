import { useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, Database, RefreshCw } from 'lucide-react';
import { Alert, Dialog } from '../ui/common';
import { useWords, type Translate } from '../ui/language';
import {
  Ditto,
  DittoError,
  applyReadings,
  numericFeatures,
  type RemoteDrawing,
  type Thing,
  type DittoCode,
} from './ditto';
import { attachThings } from './factory';
import type { Blueprint } from './model';

function explain(t: Translate, problem: unknown) {
  const descriptions: Record<DittoCode, string> = {
    endpoint: t(
      'Use a trusted HTTPS address or local HTTP.',
      'Укажи доверенный адрес HTTPS или локальный HTTP.',
      'Сенімді HTTPS не жергілікті HTTP мекенжайын көрсетіңіз.',
    ),
    identity: t(
      'Use a namespaced ID, e.g. org.openegiz:oven-01.',
      'Укажи ID с пространством имён, например org.openegiz:oven-01.',
      'Атаулар кеңістігін көрсетіңіз, мысалы org.openegiz:oven-01.',
    ),
    credentials: t(
      'Enter credentials for this session.',
      'Введи данные для этой сессии.',
      'Осы сессияның деректерін енгізіңіз.',
    ),
    authorization: t(
      'Check credentials and Ditto Policy.',
      'Проверь доступ и политику Ditto.',
      'Рұқсат пен Ditto саясатын тексеріңіз.',
    ),
    unreachable: t(
      'Check address, certificate and browser cross-origin access.',
      'Проверь адрес, сертификат и доступ из браузера (CORS).',
      'Мекенжайды, сертификатты және CORS рұқсатын тексеріңіз.',
    ),
    notFound: t('Twin not found.', 'Двойник не найден.', 'Егіз табылмады.'),
    conflict: t(
      'The remote version changed. Read it again before saving.',
      'Версия на сервере изменилась. Перед записью считай её заново.',
      'Сервер нұсқасы өзгерді. Қайта оқыңыз.',
    ),
    protected: t(
      'This ID belongs to a different kind of Twin. Choose another model ID.',
      'Этот ID принадлежит другому типу двойника. Выбери другой ID модели.',
      'Бұл басқа егіз түрі. Басқа үлгі ID таңдаңыз.',
    ),
    response: t(
      'Unexpected Ditto response.',
      'Неподдерживаемый ответ Ditto.',
      'Ditto жауабы қолдау таппады.',
    ),
    measurement: t(
      'A bound feature has no numeric properties.value.',
      'У связанного признака нет числового properties.value.',
      'Байланған сипаттамада сандық properties.value жоқ.',
    ),
    unit: t(
      'Units differ. Check the binding.',
      'Единицы измерения различаются. Проверь привязку.',
      'Өлшем бірліктері сәйкес емес. Байланысты тексеріңіз.',
    ),
    unknownVersion: t(
      'No usable version header. Writing is disabled.',
      'Не удалось получить версию. Запись отключена.',
      'Нұсқа алынбады. Жазуға тыйым салынған.',
    ),
    readback: t(
      'Readback differs from the submitted drawing. Read again.',
      'Прочитанная схема отличается от отправленной. Обнови сведения.',
      'Оқылған сызба жіберілгеннен өзгеше. Қайта оқыңыз.',
    ),
    tooLarge: t(
      'Payload exceeds 512 KiB.',
      'Объём данных превышает 512 КиБ.',
      'Дерек көлемі 512 КиБ шегінен асады.',
    ),
  };
  if (problem instanceof DittoError)
    return descriptions[problem.code] + (problem.status ? ' · HTTP ' + problem.status : '');
  return t(
    'Check the imported Twin and the size of the drawing.',
    'Проверь данные двойника и размер схемы.',
    'Егіз деректері мен сызба өлшемін тексеріңіз.',
  );
}
type Mode = 'drawing' | 'read' | 'signals';
type Props = {
  doc: Blueprint;
  initial: Mode;
  close: () => void;
  apply: (model: Blueprint) => void;
  selected?: string;
};
export function DittoDialog({ doc, initial, close, apply, selected }: Props) {
  const { t, number } = useWords();
  const [mode, setMode] = useState(initial);
  const [config, set] = useState({
    url: 'http://127.0.0.1:8080',
    user: 'ditto',
    secret: '',
    auth: 'basic' as 'basic' | 'bearer',
  });
  const [modelId, setId] = useState('org.openegiz.studio:line-01');
  const [twin, setTwin] = useState(selected || 'org.openegiz:oven-01');
  const [policy, setPolicy] = useState('default:basic_policy');
  const [stored, setStored] = useState<RemoteDrawing>();
  const [thing, setThing] = useState<Thing>();
  const [readings, setReadings] = useState<Awaited<ReturnType<Ditto['readInputs']>>>();
  const [warning, warn] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, pending] = useState(false);
  const epoch = useRef(0);
  const bindings = doc.blocks.filter((b) => b.kind === 'input' && b.thingId && b.feature);
  function reset() {
    epoch.current++;
    warn('');
    setStored(undefined);
    setThing(undefined);
    setReadings(undefined);
    setSent(false);
  }
  function configure(patch: Partial<typeof config>) {
    reset();
    set({ ...config, ...patch });
  }
  async function run(action: 'fetch' | 'push') {
    const ticket = ++epoch.current;
    pending(true);
    warn('');
    setSent(false);
    try {
      const client = new Ditto(config);
      if (mode === 'signals') {
        const items = await client.readInputs(doc);
        if (ticket === epoch.current) setReadings(items);
      } else if (mode === 'read') {
        const item = await client.readThing(twin);
        if (ticket === epoch.current) setThing(item);
      } else {
        const latest =
          action === 'push' && stored
            ? await client.publish(stored, doc, policy)
            : await client.inspect(modelId);
        if (ticket === epoch.current) {
          setStored(latest);
          setSent(action === 'push');
        }
      }
    } catch (e) {
      reset();
      warn(explain(t, e));
    } finally {
      pending(false);
    }
  }
  function attach() {
    if (!thing) return;
    try {
      apply(attachThings(doc, [thing]));
    } catch (e) {
      warn(explain(t, e));
    }
  }
  const identical = JSON.stringify(stored?.model) === JSON.stringify(doc);
  return (
    <Dialog title="Eclipse Ditto" wide close={close}>
      <div className="dialog-content tb-sync">
        <div className="segmented">
          {(['drawing', 'read', 'signals'] as const).map((m, i) => (
            <button
              key={m}
              aria-pressed={mode === m}
              disabled={busy}
              onClick={() => {
                reset();
                setMode(m);
              }}
            >
              {
                [
                  t('Model', 'Схема', 'Сызба'),
                  t('Import Twin', 'Импорт двойника', 'Егіз импорты'),
                  t('Read signals', 'Сигналы', 'Сигналдар'),
                ][i]
              }
            </button>
          ))}
        </div>
        <fieldset disabled={busy}>
          <div className="tb-pair">
            <label className="field">
              {t('Ditto URL', 'Адрес Ditto', 'Ditto мекенжайы')}
              <input
                type="url"
                autoComplete="off"
                value={config.url}
                onChange={(e) => configure({ url: e.target.value, secret: '' })}
              />
            </label>
            <label className="field">
              {t('Authentication', 'Авторизация', 'Аутентификация')}
              <select
                value={config.auth}
                onChange={(e) => configure({ auth: e.target.value as 'basic' | 'bearer', secret: '' })}
              >
                <option value="basic">Basic</option>
                <option value="bearer">Bearer</option>
              </select>
            </label>
          </div>
          <div className={config.auth === 'basic' ? 'tb-pair' : ''}>
            {config.auth === 'basic' && (
              <label className="field">
                {t('Username', 'Пользователь', 'Пайдаланушы')}
                <input
                  autoComplete="off"
                  value={config.user}
                  onChange={(e) => configure({ user: e.target.value })}
                />
              </label>
            )}
            <label className="field">
              {config.auth === 'basic' ? t('Password', 'Пароль', 'Құпиясөз') : t('Token', 'Токен', 'Токен')}
              <input
                type="password"
                autoComplete="off"
                maxLength={8192}
                value={config.secret}
                onChange={(e) => configure({ secret: e.target.value })}
              />
            </label>
          </div>
          <small>
            {t(
              'Credentials are kept only while this dialog is open.',
              'Данные доступа используются только пока открыто это окно.',
              'Кіру деректері терезе ашық кезде ғана қолданылады.',
            )}
          </small>
          {mode === 'drawing' && (
            <>
              <label className="field">
                {t('Model Twin ID', 'ID двойника модели', 'Үлгі егізінің ID')}
                <input
                  className="mono"
                  value={modelId}
                  onChange={(e) => {
                    reset();
                    setId(e.target.value);
                  }}
                />
              </label>
              <p>
                {t(
                  'The drawing, parameters and input profiles go to a dedicated model Twin. Comparison measurements remain local. Bound equipment is read-only.',
                  'В отдельный двойник модели отправляются схема, параметры и входные сигналы. Замеры для сравнения остаются локальными. Связанное оборудование доступно только для чтения.',
                  'Сызба, параметрлер мен кіріс сигналдары бөлек үлгі егізіне жіберіледі. Салыстыру өлшемдері жергілікті сақталады. Байланған жабдық тек оқуға қолжетімді.',
                )}
              </p>
            </>
          )}
          {mode === 'read' && (
            <label className="field">
              Twin ID
              <input
                className="mono"
                value={twin}
                onChange={(e) => {
                  reset();
                  setTwin(e.target.value);
                }}
              />
            </label>
          )}
          {mode === 'signals' && (
            <>
              <p>
                {t(
                  'Read a snapshot of numeric features. Confirm the proposed values to update the local model.',
                  'Считать снимок числовых признаков. Изменения попадут в локальную модель после подтверждения.',
                  'Сандық сипаттамаларды оқып, жергілікті үлгіге өзгеріс енгізуді растаңыз.',
                )}
              </p>
              {bindings.length ? (
                <div className="preview-table">
                  <table>
                    <thead>
                      <tr>
                        <th>Twin ID</th>
                        <th>Feature</th>
                        <th>{t('Local', 'Локально', 'Жергілікті')}</th>
                        <th>Ditto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bindings.map((b) => {
                        const value = readings?.find((r) => r.id === b.id);
                        return (
                          <tr key={b.id}>
                            <td>{b.thingId}</td>
                            <td>{b.feature}</td>
                            <td>
                              {number(b.value)} {b.unit}
                            </td>
                            <td>{value ? value.value + ' ' + value.unit : '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <small>
                  {t(
                    'Set Twin ID and Feature ID on a parameter first.',
                    'В свойствах параметра укажи Twin ID и идентификатор признака.',
                    'Алдымен параметрде Twin ID және сипаттама ID енгізіңіз.',
                  )}
                </small>
              )}
            </>
          )}
          {thing && (
            <div className="tb-remote">
              <Database />
              <strong>{thing.thingId}</strong>
              <span>
                {t('Numeric features', 'Числовые признаки', 'Сандық сипаттамалар')} ·{' '}
                {numericFeatures(thing).length}
              </span>
            </div>
          )}
          {stored && (
            <>
              <div className="tb-remote">
                {sent ? <CheckCircle2 /> : <Database />}
                {stored.model ? (
                  <>
                    <strong>{stored.model.name}</strong>
                    <span>
                      {stored.model.blocks.length} {t('components', 'комп.', 'компонент')} · {stored.tag}
                    </span>
                    {identical && <b>{t('In sync', 'Совпадает', 'Сәйкес')}</b>}
                  </>
                ) : (
                  <strong>{t('Available for creation', 'Можно создать модель', 'Үлгі құруға болады')}</strong>
                )}
              </div>
              {stored.model && !stored.tag && <Alert>{explain(t, new DittoError('unknownVersion'))}</Alert>}
              {!stored.model && (
                <label className="field">
                  Policy ID
                  <input className="mono" value={policy} onChange={(e) => setPolicy(e.target.value)} />
                </label>
              )}
            </>
          )}
        </fieldset>
        {warning && <Alert>{warning}</Alert>}
      </div>
      <footer className="tb-sync-actions">
        <button
          className="btn"
          disabled={busy || (mode === 'signals' && !bindings.length)}
          onClick={() => void run('fetch')}
        >
          <RefreshCw />
          {busy ? t('Working…', 'Выполняется…', 'Орындалуда…') : t('Read', 'Считать', 'Оқу')}
        </button>
        {stored?.model && (
          <button className="btn" disabled={busy || identical} onClick={() => apply(stored.model!)}>
            <ArrowDownToLine />
            {t('Use remote', 'Взять с сервера', 'Серверден алу')}
          </button>
        )}
        {stored && (
          <button
            className="btn primary"
            disabled={busy || identical || !!(stored.model && !stored.tag)}
            onClick={() => void run('push')}
          >
            <ArrowUpFromLine />
            {stored.model
              ? t('Update model', 'Обновить модель', 'Үлгіні жаңарту')
              : t('Create model Twin', 'Создать двойник модели', 'Үлгі егізін құру')}
          </button>
        )}
        {thing && (
          <button className="btn primary" disabled={busy} onClick={attach}>
            {t('Add to drawing', 'Добавить на схему', 'Сызбаға қосу')}
          </button>
        )}
        {readings && (
          <button className="btn primary" disabled={busy} onClick={() => apply(applyReadings(doc, readings))}>
            {t('Apply locally', 'Применить локально', 'Жергілікті қолдану')}
          </button>
        )}
      </footer>
    </Dialog>
  );
}
