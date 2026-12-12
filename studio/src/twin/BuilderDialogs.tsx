import { useState } from 'react';
import { Clock3, Download, FilePlus2, GitFork, History, Save } from 'lucide-react';
import type { Project } from '../domain/project';
import { download } from '../store';
import { useWords } from '../ui/language';
import { Dialog, IconButton } from '../ui/common';
import { Settings } from './Fields';
import { type Blueprint } from './model';
import { PhysicalExamples } from './PhysicalExamples';
import type { PhysicalExample } from './physics';

export function ModelDialog({
  doc,
  change,
  close,
}: {
  doc: Blueprint;
  change: (model: Blueprint) => void;
  close: () => void;
}) {
  const { t } = useWords();
  const [next, setNext] = useState(doc);
  return (
    <Dialog title={t('Run settings', 'Параметры запуска', 'Іске қосу')} close={close}>
      <div className="dialog-content tb-config">
        <Settings doc={next} change={setNext} />
        <label className="field">
          {t('Start time', 'Начало', 'Басталуы')} · UTC
          <input
            type="datetime-local"
            min="1900-01-01T00:00"
            max="2199-12-31T23:59"
            value={new Date(next.start).toISOString().slice(0, 16)}
            onChange={(e) => {
              if (e.target.validity.valid && Number.isFinite(e.target.valueAsNumber))
                setNext({ ...next, start: e.target.valueAsNumber });
            }}
          />
        </label>
      </div>
      <footer>
        <button className="btn" onClick={close}>
          {t('Cancel', 'Отмена', 'Бас тарту')}
        </button>
        <button
          className="btn primary"
          onClick={() => {
            change(next);
            close();
          }}
        >
          {t('Apply', 'Применить', 'Қолдану')}
        </button>
      </footer>
    </Dialog>
  );
}
export function exportDrawing(doc: Blueprint) {
  download(doc.name + '.twin.json', JSON.stringify(doc, null, 2), 'application/json');
}
export function Versions({
  doc,
  project,
  restore,
  store,
  close,
}: {
  doc: Blueprint;
  project: Project;
  restore: (model: Blueprint) => void;
  store: (name: string) => Promise<boolean>;
  close: () => void;
}) {
  const { t, clock, date } = useWords();
  const [busy, setBusy] = useState(false);
  const versions = project.versions ?? [];
  const [name, setName] = useState('');
  const suggestion = t('Version', 'Версия', 'Нұсқа') + ' ' + (versions.length + 1);
  async function save() {
    setBusy(true);
    if (await store(name.trim() || suggestion)) close();
    setBusy(false);
  }
  return (
    <Dialog title={t('Model versions', 'Версии модели', 'Үлгі нұсқалары')} close={close} wide>
      <div className="dialog-content tb-versions">
        <p>
          {t(
            'A version keeps the entire drawing, settings and formulas. Restoring replaces the draft and can be undone.',
            'Версия сохраняет схему, параметры и формулы. Восстановление заменит черновик. Это действие можно отменить.',
            'Нұсқа сызбаны, параметрлер мен формулаларды сақтайды. Қалпына келтіру жобаны ауыстырады. Бұл әрекетті қайтаруға болады.',
          )}
        </p>
        <div className="row">
          <input
            className="control"
            aria-label={t('Version name', 'Название версии', 'Нұсқа атауы')}
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            placeholder={suggestion}
          />
          <button className="btn primary" disabled={busy || versions.length >= 20} onClick={save}>
            <Save />
            {t('Save version', 'Сохранить версию', 'Нұсқаны сақтау')}
          </button>
        </div>
        <small>
          {doc.blocks.length} {t('components', 'комп.', 'компонент')} · {t('Versions', 'Версии', 'Нұсқалар')}{' '}
          {versions.length}/20
        </small>
        {project.executed && (
          <div className="row">
            <History />
            <strong>{t('Original simulation', 'Исходный расчёт', 'Бастапқы есеп')}</strong>
            <button className="btn toolbar-end" onClick={() => restore(project.executed!.model)}>
              {t('Restore', 'Восстановить', 'Қалпына келтіру')}
            </button>
          </div>
        )}
        {versions.map((v, i) => (
          <div key={v.at} className="row">
            <Clock3 />
            <div>
              <strong>{v.name}</strong>
              <small>
                {date(v.at)} · {clock(v.at)} UTC
              </small>
            </div>
            <IconButton
              className="toolbar-end"
              label={t('Download', 'Скачать', 'Жүктеу') + ' ' + v.name}
              onClick={() => exportDrawing(v.model)}
            >
              <Download />
            </IconButton>
            <button className="btn" onClick={() => restore(v.model)}>
              {t('Restore', 'Восстановить', 'Қалпына келтіру')} v{versions.length - i}
            </button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function NewModel({
  close,
  blank,
  physical,
  fromLog,
}: {
  close: () => void;
  blank: () => void;
  physical: (kind: PhysicalExample) => void;
  fromLog?: () => void;
}) {
  const { t } = useWords();
  return (
    <Dialog title={t('New drawing', 'Новая схема', 'Жаңа сызба')} close={close}>
      <div className="dialog-content export-options">
        <p>
          {t(
            'Replace this draft. Saved versions, the event log and experiments stay in this project.',
            'Изменится только черновик. Сохранённые версии, журнал и эксперименты останутся в проекте.',
            'Тек жоба нобайы өзгереді. Нұсқалар, журнал және тәжірибелер сақталады.',
          )}
        </p>
        <button onClick={blank}>
          <FilePlus2 />
          <span>
            <strong>{t('Blank canvas', 'Чистый холст', 'Бос кенеп')}</strong>
            <small>
              {t(
                'Build from the component library.',
                'Собрать из компонентов библиотеки.',
                'Кітапханадан құрастыру.',
              )}
            </small>
          </span>
        </button>
        {fromLog && (
          <button onClick={fromLog}>
            <GitFork />
            <span>
              <strong>{t('Discover from log', 'Построить из журнала', 'Журналдан құру')}</strong>
              <small>
                {t(
                  'Use observed paths, transition counts and service times.',
                  'Взять маршруты, частоты переходов и время работы.',
                  'Бағыттарды, жиіліктер мен уақытты алу.',
                )}
              </small>
            </span>
          </button>
        )}
        <PhysicalExamples choose={physical} />
      </div>
    </Dialog>
  );
}
