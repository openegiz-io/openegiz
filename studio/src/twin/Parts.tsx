import { useRef, useState } from 'react';
import { ChevronRight, Download, Plus, Save, Trash2, Upload } from 'lucide-react';
import { MAX_FILE, StudioError } from '../domain/log';
import { Alert, Dialog, IconButton } from '../ui/common';
import { useWords } from '../ui/language';
import { parseBlueprint, type Blueprint } from './model';
import { capture } from './factory';
import { exportDrawing } from './BuilderDialogs';

type Props = {
  doc: Blueprint;
  selected: string[];
  parts: Blueprint[];
  save: (parts: Blueprint[]) => Promise<void>;
  close: () => void;
  usePart: (part: Blueprint) => void;
};
export function Parts({ doc, selected, parts, save, close, usePart }: Props) {
  const { t, error } = useWords();
  const file = useRef<HTMLInputElement>(null);
  const chosen = doc.blocks.filter((b) => selected.includes(b.id));
  const initial = chosen.length === 1 ? chosen[0].name : doc.name;
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, warn] = useState('');
  const [toRemove, confirm] = useState('');
  async function store(parts: Blueprint[]) {
    setBusy(true);
    warn('');
    try {
      await save(parts);
      confirm('');
      setName('');
    } catch (e) {
      warn(error(e));
    } finally {
      setBusy(false);
    }
  }
  function add(part: Blueprint) {
    if (!part.blocks.length || !part.name.trim()) {
      warn(error(new StudioError('invalidModel')));
      return;
    }
    if (parts.some((p) => p.name === part.name)) {
      warn(t('This name is already in use.', 'Такое название уже есть.', 'Бұл атау қолданылған.'));
      return;
    }
    void store([part, ...parts]);
  }
  async function load(blob?: File) {
    if (!blob) return;
    try {
      if (blob.size > MAX_FILE) throw new StudioError('size');
      add(parseBlueprint(JSON.parse(await blob.text())));
    } catch {
      warn(error(new StudioError('invalidModel')));
    }
  }
  const full = parts.length >= 20;
  return (
    <Dialog wide title={t('My components', 'Мои компоненты', 'Компоненттерім')} close={close}>
      <div className="dialog-content tb-versions tb-parts">
        <p>
          {t(
            'Save selected blocks, the signals they use and members of selected assemblies. Insert a copy in this project or download a drawing to reuse elsewhere.',
            'Сохраняются выделенные блоки, их входные сигналы и состав выбранных узлов. Вставь копию в этот проект или скачай схему для другого проекта.',
            'Таңдалған блоктар, кіріс сигналдар және тораптардың құрамы сақталады. Көшірмені жобаға енгізіңіз немесе басқа жоба үшін жүктеңіз.',
          )}
        </p>
        {chosen.length > 0 ? (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                add(capture(doc, selected, name.trim()));
              } catch (e) {
                warn(error(e));
              }
            }}
          >
            <input
              aria-label={t('Component name', 'Название компонента', 'Компонент атауы')}
              className="control"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" className="btn primary" disabled={busy || full || !name.trim()}>
              <Save />
              {t('Save selection', 'Сохранить выделенное', 'Таңдауды сақтау')}
            </button>
          </form>
        ) : (
          <p>
            {t(
              'Select blocks on the canvas first, or load a drawing.',
              'Сначала выдели блоки или загрузи готовую схему.',
              'Алдымен блоктарды таңдаңыз немесе сызба жүктеңіз.',
            )}
          </p>
        )}
        {problem && <Alert>{problem}</Alert>}
        <div className="row">
          <button className="btn" onClick={() => file.current?.click()} disabled={busy || full}>
            <Upload />
            {t('Import component', 'Импорт компонента', 'Компонентті жүктеу')}
          </button>
          <small>{parts.length} / 20</small>
          <input
            hidden
            type="file"
            ref={file}
            accept=".json"
            aria-label={t('Component file', 'Файл компонента', 'Компонент файлы')}
            onChange={(e) => {
              void load(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        {parts.map((p) => (
          <div key={p.name} className="row tb-part-line">
            <div>
              <strong>{p.name}</strong>
              <small>
                {t('Blocks', 'Блоки', 'Блоктар')} · {p.blocks.length} <ChevronRight />{' '}
                {t('Links', 'Связи', 'Байланыстар')} · {p.links.length}
              </small>
            </div>
            {toRemove === p.name ? (
              <>
                <button className="btn toolbar-end" onClick={() => confirm('')}>
                  {t('Cancel', 'Отмена', 'Бас тарту')}
                </button>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() => void store(parts.filter((item) => item !== p))}
                >
                  {t('Remove from library', 'Убрать из библиотеки', 'Кітапханадан жою')}
                </button>
              </>
            ) : (
              <>
                <IconButton
                  label={t('Delete', 'Удалить', 'Жою') + ' ' + p.name}
                  className="toolbar-end"
                  onClick={() => confirm(p.name)}
                >
                  <Trash2 />
                </IconButton>
                <IconButton
                  label={t('Download', 'Скачать', 'Жүктеу') + ' ' + p.name}
                  onClick={() => exportDrawing(p)}
                >
                  <Download />
                </IconButton>
                <button className="btn" disabled={busy} onClick={() => usePart(p)}>
                  <Plus />
                  {t('Insert', 'Вставить', 'Кірістіру')}
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
