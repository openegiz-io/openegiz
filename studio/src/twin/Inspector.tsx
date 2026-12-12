import { useEffect, useState, useRef } from 'react';
import {
  ArrowRight,
  ChevronRight,
  CircleAlert,
  Copy,
  Database,
  FunctionSquare,
  Link2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useWords } from '../ui/language';
import { Dialog, IconButton } from '../ui/common';
import { checkBlueprint, type Review, type Finding } from './engine';
import {
  editBlock,
  isScalar,
  linkIssue,
  linkKinds,
  type Block,
  type Blueprint,
  type Link,
  type Relation,
} from './model';
import { captions, message } from './terms';
import { Glyph } from './Canvas';
import { Numeric, Settings, StationFields, Text } from './Fields';

type Actions = {
  doc: Blueprint;
  change: (next: Blueprint) => void;
  focus: (id: string) => void;
  link: () => void;
  report: Review;
};
type Props = Actions & {
  ids: string[];
  close: () => void;
  copy: () => void;
  remove: () => void;
  sync: () => void;
};
function Equation({
  doc,
  id,
  expr,
  apply,
  title,
  unit = '',
  variables,
}: {
  doc: Blueprint;
  id: string;
  expr: string;
  apply: (expr: string) => void;
  title: string;
  unit?: string;
  variables: string[];
}) {
  const { t, precise: number } = useWords();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [text, set] = useState(expr);
  useEffect(() => set(expr), [expr]);
  const block = doc.blocks.find((b) => b.id === id);
  const sample = checkBlueprint(
    block
      ? editBlock(doc, id, { expr: text })
      : { ...doc, links: doc.links.map((l) => (l.id === id ? { ...l, weight: text } : l)) },
  );
  const issue = sample.issues.find((f) => f.id === id);
  const value = sample.values.get(id);
  function commit() {
    const trimmed = text.trim();
    if (trimmed !== expr) apply(trimmed);
    set(trimmed);
  }
  return (
    <div className="tb-equation">
      <label className="field">
        <span>
          <FunctionSquare />
          {title}
        </span>
        <textarea
          ref={editor}
          aria-label={title}
          className="mono"
          rows={2}
          maxLength={256}
          spellCheck={false}
          value={text}
          onChange={(e) => set(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              set(expr);
            }
          }}
        />
      </label>
      {issue ? (
        <small className="tb-error">{message(t, issue)}</small>
      ) : (
        <div className="tb-answer">
          <span>
            {block?.kind === 'formula'
              ? t('First sample', 'Первый шаг', 'Бірінші қадам')
              : block
                ? t('First case', 'Первая партия', 'Бірінші партия')
                : t('Share at first visit', 'Доля при первом визите', 'Алғашқы үлес')}
          </span>
          <strong>
            {value === undefined ? '—' : number(block ? value : value * 100) + ' ' + (block ? unit : '%')}
          </strong>
        </div>
      )}
      <div className="tb-variables">
        {variables.map((key) => (
          <button
            key={key}
            aria-label={t('Insert', 'Вставить', 'Кірістіру') + ' ' + key}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const field = editor.current!;
              const start = field.selectionStart,
                end = field.selectionEnd;
              const next = text.slice(0, start) + key + text.slice(end);
              if (next.length > 256) return;
              set(next);
              field.focus();
              requestAnimationFrame(() => field.setSelectionRange(start + key.length, start + key.length));
            }}
          >
            <code>{key}</code>
          </button>
        ))}
      </div>
      <details>
        <summary>{t('Formula reference', 'Как писать формулы', 'Формула ережесі')}</summary>
        <p>
          {t(
            'n is the case number starting at 1. visit counts visits to this station. base is the nominal time in minutes. Only connected symbols can be used.',
            'n — номер партии от 1. visit — номер посещения этой операции. base — исходное время в минутах. Переменные должны быть подключены.',
            'n — партия нөмірі, 1-ден басталады. visit — келу реті. base — минутпен бастапқы уақыт. Айнымалыларды қосыңыз.',
          )}
        </p>
        {block?.kind === 'formula' && (
          <p>
            {t(
              't is the start of this sample in minutes, step is its length and prev is this formula’s last output.',
              't — начало шага в минутах, step — его длина, prev — предыдущий результат этой формулы.',
              't — қадам басы минутпен, step — ұзақтығы, prev — формуланың алдыңғы нәтижесі.',
            )}
          </p>
        )}
        <code>+ - * / % ^ &lt; &lt;= == != &gt;= &gt;</code>
        <code>min max abs floor ceil round sqrt clamp if</code>
        <code>
          {block?.kind === 'station'
            ? 'base * if(n % 5 == 0, 1.2, 1)'
            : block
              ? 'max(1, n / 10)'
              : 'if(visit < 2, 1, 0)'}
        </code>
      </details>
    </div>
  );
}
function variables(doc: Blueprint, b: Block) {
  const names = ['n'];
  if (b.kind === 'station') names.unshift('base');
  if (b.kind === 'formula') names.push('t', 'step', 'prev');
  if (b.kind === 'station' || b.kind === 'source') names.push('visit');
  return names.concat(
    doc.links
      .filter((e) => e.kind === 'signal' && e.to === b.id)
      .map((e) => doc.blocks.find((x) => x.id === e.from)!.symbol),
  );
}
export function IssueList({
  doc,
  issues,
  focus,
}: {
  doc: Blueprint;
  issues: Finding[];
  focus: (id: string) => void;
}) {
  const { t } = useWords();
  return (
    <div className="tb-errors">
      {issues.map((f, i) => {
        const b = doc.blocks.find((b) => b.id === f.id),
          edge = doc.links.find((l) => l.id === f.id);
        const what =
          b?.name ??
          (edge ? [edge.from, edge.to].map((k) => doc.blocks.find((n) => n.id === k)?.name).join(' → ') : '');
        return (
          <button key={i} disabled={!f.id} onClick={() => f.id && focus(f.id)}>
            <CircleAlert />
            <span>
              {what && <b>{what}</b>}
              {message(t, f)}
            </span>
            {f.id && <ChevronRight />}
          </button>
        );
      })}
    </div>
  );
}

function ObjectPanel({
  b,
  doc,
  report,
  change,
  focus,
  link,
  sync,
}: Actions & { b: Block; sync: () => void }) {
  const { t } = useWords();
  const edit = (patch: Partial<Block>) => change(editBlock(doc, b.id, patch));
  const found = report.issues.filter(
    (f) =>
      f.id === b.id &&
      (f.caseNumber !== undefined ||
        !['syntax', 'undefined', 'nonFinite', 'duration', 'tooComplex'].includes(f.code)),
  );
  const attached = doc.links.filter((e) => e.from === b.id || e.to === b.id);
  const { kinds, links } = captions(t);
  return (
    <>
      <div className="tb-current">
        <Glyph kind={b.kind} asset={b.asset} />
        <div>
          <small>
            {kinds[b.kind]} · {b.id}
          </small>
          <h2 title={b.name}>{b.name || '—'}</h2>
        </div>
      </div>
      {found.length > 0 && <IssueList doc={doc} issues={found} focus={focus} />}
      <Text title={t('Name', 'Название', 'Атауы')} value={b.name} commit={(name) => edit({ name })} />
      {b.kind === 'station' && <StationFields block={b} edit={edit} />}
      {isScalar(b) && (
        <>
          <div className="tb-pair">
            <Text
              title={t('Variable', 'Переменная', 'Айнымалы')}
              value={b.symbol}
              max={32}
              commit={(symbol) => edit({ symbol })}
              code
            />
            <Text
              title={t('Unit', 'Единица', 'Өлшем')}
              value={b.unit}
              max={24}
              hint="kW"
              commit={(unit) => edit({ unit })}
            />
          </div>
          {b.kind === 'formula' && /\bprev\b/.test(b.expr) && (
            <Numeric
              title={t('Initial value of prev', 'Начальное значение prev', 'Бастапқы prev мәні')}
              value={b.value}
              commit={(value) => edit({ value })}
              min={-1e12}
              max={1e12}
              step="any"
            />
          )}
          {b.kind === 'input' && (
            <Numeric
              title={t('Value', 'Значение', 'Мәні')}
              value={b.value}
              commit={(value) => edit({ value })}
              min={-1e12}
              max={1e12}
              step="any"
            />
          )}
        </>
      )}
      {(b.kind === 'station' || b.kind === 'formula') && (
        <Equation
          id={b.id}
          doc={doc}
          expr={b.expr}
          apply={(expr) => edit({ expr })}
          title={
            b.kind === 'station' ? t('Duration formula', 'Формула времени', 'Уақыт формуласы') : kinds.formula
          }
          unit={b.kind === 'station' ? t('min', 'мин', 'мин') : b.unit}
          variables={variables(doc, b)}
        />
      )}
      {b.kind === 'source' && <Settings doc={doc} change={change} />}
      <div className="tb-links">
        <div className="row">
          <h3>
            {t('Connections', 'Связи', 'Байланыстар')} <small>{attached.length}</small>
          </h3>
          <IconButton label={t('Add connection', 'Добавить связь', 'Байланыс қосу')} onClick={link}>
            <Plus />
          </IconButton>
        </div>
        {attached.map((e) => (
          <button key={e.id} onClick={() => focus(e.id)} className={'tb-link-row kind-' + e.kind}>
            <span title={links[e.kind]}>
              <Link2 />
            </span>
            <span>
              {e.from === b.id ? '→' : '←'}{' '}
              {doc.blocks.find((other) => other.id === (e.from === b.id ? e.to : e.from))?.name}
            </span>
            <ChevronRight />
          </button>
        ))}
        {!attached.length && (
          <button className="text-button" onClick={link}>
            {t('Connect a component', 'Соединить с компонентом', 'Компонентпен қосу')}
          </button>
        )}
      </div>
      <details className="tb-meta" open={b.kind === 'input' || !!b.thingId}>
        <summary>
          <Database />
          Eclipse Ditto
        </summary>
        <Text
          title="Twin ID"
          max={180}
          value={b.thingId}
          hint="org.openegiz:oven-01"
          code
          commit={(thingId) => edit({ thingId })}
        />
        {b.kind === 'input' && (
          <>
            <Text
              title={t('Feature ID', 'Идентификатор признака', 'Сипаттама ID')}
              max={100}
              value={b.feature}
              hint="active_power_kw"
              code
              commit={(feature) => edit({ feature })}
            />
            <button className="text-button" onClick={sync}>
              {t('Read current values', 'Считать значения', 'Мәндерді оқу')}
              <ArrowRight />
            </button>
          </>
        )}
      </details>
      <Text
        title={t('Notes', 'Описание', 'Сипаттама')}
        value={b.description}
        multi
        max={500}
        commit={(description) => edit({ description })}
      />
    </>
  );
}
function LinkPanel({ doc, edge, change, focus, link, report }: Actions & { edge: Link }) {
  const { t } = useWords();
  const a = doc.blocks.find((b) => b.id === edge.from)!,
    b = doc.blocks.find((b) => b.id === edge.to)!;
  const used =
    report.plan?.calc.get(b.id)?.variables.has(a.symbol) ||
    report.plan?.out.get(b.id)?.some((e) => report.plan?.calc.get(e.id)?.variables.has(a.symbol));
  return (
    <>
      <div className={'tb-relation kind-' + edge.kind}>
        <Link2 />
        {captions(t).links[edge.kind]}
      </div>
      {[a, b].map((item, i) => (
        <div key={i} className="tb-endpoint">
          <small>{i ? t('To', 'Куда', 'Қайда') : t('From', 'Откуда', 'Қайдан')}</small>
          <button onClick={() => focus(item.id)}>
            <Glyph kind={item.kind} asset={item.asset} />
            <b>{item.name}</b>
            <ChevronRight />
          </button>
        </div>
      ))}
      <button className="btn full" onClick={link}>
        {t('Reconnect', 'Изменить связь', 'Байланысты өзгерту')}
      </button>
      <IssueList doc={doc} issues={report.issues.filter((f) => f.id === edge.id)} focus={focus} />
      {edge.kind === 'flow' ? (
        <>
          <Equation
            title={t('Routing weight', 'Вес маршрута', 'Бағыт салмағы')}
            id={edge.id}
            doc={doc}
            expr={edge.weight}
            apply={(weight) =>
              change({ ...doc, links: doc.links.map((l) => (l.id === edge.id ? { ...l, weight } : l)) })
            }
            variables={variables(doc, a)}
          />
          <small>
            {t(
              'Each case takes one path. Weights are relative. With weights 3 and 1 a route gets 75% or 25% probability. Return paths must have a way out.',
              'Партия идёт по одному пути. Веса 3 и 1 дают вероятности 75% и 25%. Для возврата предусмотрите выход из цикла.',
              'Партия бір бағытпен жүреді. 3 және 1 салмағы 75% және 25% ықтималдық береді. Циклден шығу жолын қосыңыз.',
            )}
          </small>
        </>
      ) : edge.kind === 'signal' ? (
        <div className="tb-signal-hint">
          <p>
            {t(
              'Available in the destination formula',
              'В формуле приёмника доступна переменная',
              'Қабылдаушы формуласындағы айнымалы',
            )}{' '}
            <code>{a.symbol}</code>
          </p>
          {report.plan && !used && (
            <small>
              {t(
                'This signal is connected but unused. Include it in an expression to change the calculation.',
                'Сигнал подключён. Добавь переменную в формулу, чтобы она повлияла на расчёт.',
                'Сигнал қосылған. Есепке әсер етуі үшін айнымалыны формулаға қосыңыз.',
              )}
            </small>
          )}
          <button className="text-button" onClick={() => focus(b.id)}>
            {t('Open destination', 'Открыть приёмник', 'Қабылдаушыны ашу')}
            <ChevronRight />
          </button>
        </div>
      ) : (
        <p>
          {t(
            'Assembly links describe the hierarchy. They do not route cases.',
            'Состав описывает иерархию и не влияет на движение партий.',
            'Құрам иерархияны көрсетеді, партия қозғалысына әсер етпейді.',
          )}
        </p>
      )}
    </>
  );
}
export function Inspector(props: Props) {
  const { ids, doc, close, copy, remove, report, change } = props;
  const { t } = useWords();
  const single = ids.length === 1;
  const b = single ? doc.blocks.find((item) => item.id === ids[0]) : undefined;
  const edge = single ? doc.links.find((item) => item.id === ids[0]) : undefined;
  return (
    <aside className="tb-inspector">
      <header>
        <h3>
          {ids.length === 0
            ? t('Run settings', 'Параметры запуска', 'Іске қосу')
            : t('Properties', 'Свойства', 'Қасиеттер')}
        </h3>
        <IconButton label={t('Hide properties', 'Скрыть свойства', 'Қасиеттерді жасыру')} onClick={close}>
          <X />
        </IconButton>
      </header>
      <div className="tb-property-body" key={ids.join()}>
        {b ? (
          <ObjectPanel {...props} b={b} />
        ) : edge ? (
          <LinkPanel {...props} edge={edge} />
        ) : ids.length > 1 ? (
          <>
            <h2>
              {t('Selected', 'Выбрано', 'Таңдалды')} · {ids.length}
            </h2>
            {doc.blocks
              .filter((b) => ids.includes(b.id))
              .map((item) => (
                <button key={item.id} className="tb-link-row" onClick={() => props.focus(item.id)}>
                  {item.name}
                  <ChevronRight />
                </button>
              ))}
          </>
        ) : (
          <>
            <Settings doc={doc} change={change} />
            <IssueList doc={doc} issues={report.issues} focus={props.focus} />
          </>
        )}
      </div>
      {!!ids.length && (
        <footer>
          <IconButton label={t('Delete selected', 'Удалить выбранное', 'Таңдауды жою')} onClick={remove}>
            <Trash2 />
          </IconButton>
          {!edge && (
            <IconButton label={t('Duplicate', 'Дублировать', 'Көшірмелеу')} onClick={copy}>
              <Copy />
            </IconButton>
          )}
          <button className="btn" onClick={props.link}>
            <Link2 />
            {t('Connect', 'Соединить', 'Қосу')}
          </button>
        </footer>
      )}
    </aside>
  );
}

export function WireDialog({
  doc,
  ids,
  close,
  connect,
}: {
  doc: Blueprint;
  ids: string[];
  close: () => void;
  connect: (a: string, b: string, kind: Relation, replace?: string) => void;
}) {
  const { t } = useWords();
  const { links } = captions(t);
  const current = doc.links.find((e) => e.id === ids[0]);
  const start = doc.blocks.find((b) => b.id === ids[0]) ?? doc.blocks[0];
  const [from, setFrom] = useState(current?.from ?? start?.id ?? '');
  const [kind, setKind] = useState<Relation>(
    current?.kind ?? (start?.kind === 'group' ? 'part' : start && isScalar(start) ? 'signal' : 'flow'),
  );
  const [to, setTo] = useState(current?.to ?? ids[1] ?? '');
  const problem = linkIssue(doc, from, to, kind, current?.id);
  const options = doc.blocks.map((b) => (
    <option key={b.id} value={b.id}>
      {b.name || b.id} · {b.id}
    </option>
  ));
  return (
    <Dialog title={t('Connection', 'Связь', 'Байланыс')} close={close}>
      <div className="dialog-content tb-wire">
        <div className="segmented">
          {linkKinds.map((k) => (
            <button key={k} aria-pressed={k === kind} onClick={() => setKind(k)}>
              {links[k]}
            </button>
          ))}
        </div>
        <label className="field">
          {t('From', 'Откуда', 'Қайдан')}
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            {options}
          </select>
        </label>
        <label className="field">
          {t('To', 'Куда', 'Қайда')}
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">—</option>
            {options}
          </select>
        </label>
        {problem && to && <small className="tb-error">{message(t, { code: problem })}</small>}
      </div>
      <footer>
        <button className="btn" onClick={close}>
          {t('Cancel', 'Отмена', 'Бас тарту')}
        </button>
        <button
          className="btn primary"
          disabled={!!problem}
          onClick={() => {
            connect(from, to, kind, current?.id);
            close();
          }}
        >
          {t('Connect', 'Соединить', 'Қосу')}
        </button>
      </footer>
    </Dialog>
  );
}
