import { listProjects, readProject, saveProject } from './store';
import { initialLanguage, words, type Language } from './ui/language';
import { exampleProject, parseProject, type Project, type Workspace } from './domain/project';
export type State = { catalog: Workspace[]; initial: Project; temporary: boolean; lang: Language };
const ACTIVE = 'openegiz.studio.current';
export function remember(id: string) {
  try {
    localStorage.setItem(ACTIVE, id);
  } catch {
    /* IndexedDB may still work. */
  }
}

export async function loadWorkspace(): Promise<State> {
  const lang = initialLanguage();
  const create = () => exampleProject('bakery', words(lang).exampleName('bakery'));
  try {
    const catalog = await listProjects();
    if (catalog.length) {
      let active: string | null = null;
      try {
        active = localStorage.getItem(ACTIVE);
      } catch {
        /* Prefer latest. */
      }
      const item = catalog.find((p) => p.id === active) ?? catalog[0];
      const stored = await readProject(item.id);
      if (stored) return { catalog, initial: parseProject(JSON.stringify(stored)), temporary: false, lang };
    }
    const initial = create();
    await saveProject(initial);
    remember(initial.id);
    return { catalog: [initial], initial, temporary: false, lang };
  } catch {
    const initial = create();
    return { catalog: [initial], initial, temporary: true, lang };
  }
}
