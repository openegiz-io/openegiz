import { useState } from 'react';
import { Box, BookmarkPlus, ChevronRight, FolderTree, GripVertical, Plus, Search, X } from 'lucide-react';
import { assets, type Asset } from '../domain/examples';
import { type Blueprint, type Kind, type Block } from './model';
import { dragFormat, Glyph } from './Canvas';
import { useWords } from '../ui/language';
import { IconButton } from '../ui/common';
import { captions } from './terms';

type Props = {
  doc: Blueprint;
  add: (kind: Kind, asset: Asset) => void;
  focus: (id: string) => void;
  selected: string[];
  close: () => void;
  parts: Blueprint[];
  manage: () => void;
  insert: (part: Blueprint) => void;
};
export function Library({ doc, add, focus, selected, close, parts, manage, insert }: Props) {
  const { t } = useWords();
  const labels = captions(t);
  const [tree, setTree] = useState(false);
  const [text, setText] = useState('');
  const query = text.trim().toLocaleLowerCase();
  const matches = (value: string) => value.toLocaleLowerCase().includes(query);
  function tile(kind: Kind, asset: Asset = 'machine') {
    const title = kind === 'station' ? labels.assets[asset] : labels.kinds[kind];
    if (!matches(title)) return null;
    return (
      <button
        className="tb-tile"
        key={kind + asset}
        draggable
        aria-label={t('Add', 'Добавить', 'Қосу') + ' · ' + title}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData(dragFormat, kind + ':' + asset);
        }}
        onClick={() => add(kind, asset)}
      >
        <GripVertical />
        <Glyph kind={kind} asset={asset} />
        <span>{title}</span>
        <Plus />
      </button>
    );
  }
  function row(b: Block, depth: number) {
    return (
      <button
        key={b.id}
        className="tb-tree"
        style={{ paddingLeft: Math.min(5, depth) * 12 + 5 }}
        aria-pressed={selected.includes(b.id)}
        onClick={() => focus(b.id)}
      >
        <Glyph kind={b.kind} asset={b.asset} />
        <span title={b.name}>{b.name || b.id}</span>
        <ChevronRight />
      </button>
    );
  }
  function objectList() {
    const children = new Map<string, string[]>(),
      nested = new Set<string>();
    for (const l of doc.links.filter((l) => l.kind === 'part')) {
      const list = children.get(l.from) ?? [];
      list.push(l.to);
      children.set(l.from, list);
      nested.add(l.to);
    }
    const seen = new Set<string>();
    const items: ReturnType<typeof row>[] = [];
    function walk(b: Block, depth: number) {
      if (seen.has(b.id)) return;
      seen.add(b.id);
      if (matches(b.name)) items.push(row(b, query ? 0 : depth));
      for (const id of children.get(b.id) ?? [])
        walk(
          doc.blocks.find((x) => x.id === id)!,
          depth + 1,
        );
    }
    doc.blocks.filter((b) => !nested.has(b.id)).forEach((b) => walk(b, 0));
    doc.blocks.forEach((b) => walk(b, 0));
    return items;
  }
  const sections: [string, ReturnType<typeof tile>[]][] = [
    [t('Flow', 'Поток', 'Ағын'), [tile('source'), tile('sink')]],
    [t('Model', 'Модель', 'Үлгі'), [tile('input'), tile('formula'), tile('state'), tile('group')]],
    [
      t('Equipment', 'Оборудование', 'Жабдық'),
      ['machine', ...assets.filter((a) => a !== 'machine')].map((a) => tile('station', a as Asset)),
    ],
  ];
  const list = tree
    ? objectList()
    : sections
        .filter(([, items]) => items.some(Boolean))
        .map(([name, items]) => (
          <section key={name}>
            <h4>{name}</h4>
            {items}
          </section>
        ));
  return (
    <aside className="tb-library">
      <header>
        <button
          aria-pressed={!tree}
          onClick={() => {
            setTree(false);
            setText('');
          }}
        >
          <Box />
          {t('Library', 'Библиотека', 'Кітапхана')}
        </button>
        <IconButton
          className="tb-tree-toggle"
          label={t('Object tree', 'Дерево объектов', 'Нысан ағашы')}
          aria-pressed={tree}
          onClick={() => {
            setTree(!tree);
            setText('');
          }}
        >
          <FolderTree />
        </IconButton>
        <IconButton label={t('Hide library', 'Скрыть библиотеку', 'Кітапхананы жасыру')} onClick={close}>
          <X />
        </IconButton>
      </header>
      <label className="tb-search">
        <Search />
        <input
          type="search"
          aria-label={t('Find a component', 'Найти компонент', 'Компонент табу')}
          placeholder={
            tree
              ? t('Find object', 'Поиск объекта', 'Нысанды табу')
              : t('Find component', 'Поиск компонента', 'Компонент іздеу')
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="tb-catalog">
        {!tree && (
          <>
            <button className="tb-parts-link" onClick={manage}>
              <BookmarkPlus />
              {t('My components', 'Мои компоненты', 'Компоненттерім')}
              <span>{parts.length}</span>
            </button>
            {parts
              .filter((p) => matches(p.name))
              .map((part) => (
                <button
                  key={part.name}
                  className="tb-tree tb-saved"
                  onClick={() => insert(part)}
                  title={part.name}
                >
                  <Glyph kind={part.blocks[0].kind} asset={part.blocks[0].asset} />
                  <span>{part.name}</span>
                  <Plus />
                </button>
              ))}
          </>
        )}
        {tree && (
          <h4>
            {t('Objects', 'Объекты', 'Нысандар')} · {doc.blocks.length}
          </h4>
        )}
        {list.length ? list : <small>{t('No components found', 'Нет компонентов', 'Компонент жоқ')}</small>}
      </div>
    </aside>
  );
}
