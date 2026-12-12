import type { Project, Workspace } from './domain/project';
import { StudioError } from './domain/log';
import { projectJson } from './domain/project';

const PROJECTS = 'projects',
  CATALOG = 'catalog';
function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('openegiz.studio', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(PROJECTS, { keyPath: 'id' });
      request.result.createObjectStore(CATALOG, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transact<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => IDBRequest<T>,
) {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const request = run(tx);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new StudioError('conflict'));
    });
  } finally {
    db.close();
  }
}
export function listProjects() {
  return transact(
    [CATALOG],
    'readonly',
    (tx) => tx.objectStore(CATALOG).getAll() as IDBRequest<Workspace[]>,
  ).then((rows) => rows.sort((a, b) => b.updatedAt - a.updatedAt));
}
export function readProject(id: string) {
  return transact(
    [PROJECTS],
    'readonly',
    (tx) => tx.objectStore(PROJECTS).get(id) as IDBRequest<Project | undefined>,
  );
}
export async function saveProject(project: Project, previous?: number) {
  projectJson(project); // Keep every saved revision within the portable format limits.
  const { id, origin, name, updatedAt } = project;
  await transact([CATALOG, PROJECTS], 'readwrite', (tx) => {
    const catalog = tx.objectStore(CATALOG);
    const get = catalog.get(id);
    get.onsuccess = () => {
      // Never overwrite a revision saved by a different tab.
      if (get.result?.updatedAt !== previous) {
        tx.abort();
        return;
      }
      tx.objectStore(PROJECTS).put(project);
      catalog.put({ id, origin, name, updatedAt });
    };
    return get;
  });
}
export async function removeProject(item: Workspace) {
  await transact([CATALOG, PROJECTS], 'readwrite', (tx) => {
    const catalog = tx.objectStore(CATALOG);
    const get = catalog.get(item.id);
    get.onsuccess = () => {
      if (get.result?.updatedAt !== item.updatedAt) {
        tx.abort();
        return;
      }
      tx.objectStore(PROJECTS).delete(item.id);
      catalog.delete(item.id);
    };
    return get;
  });
}

export function download(name: string, contents: string, format = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([contents], { type: format }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name.replace(/[^\p{L}\d._ -]/gu, '_');
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
