import { listProjects, readProject, saveProject } from './store';
import { initialLanguage, words, type Language } from './ui/language';
import {
  designProject,
  exampleProject,
  parseProject,
  workspaceEntry,
  type Project,
  type Workspace,
} from './domain/project';
import { physicalExample } from './twin/physics';
export type State = { catalog: Workspace[]; initial: Project; temporary: boolean; lang: Language };
const ACTIVE = 'openegiz.studio.current';
export function remember(id: string) {
  try {
    localStorage.setItem(ACTIVE, id);
  } catch {
    /* IndexedDB may still work. */
  }
}

export function physicsEntry() {
  return (
    document.documentElement.dataset.view === 'physics' ||
    new URLSearchParams(location.search).get('view') === 'physics' ||
    location.hash === '#physics'
  );
}
export async function loadWorkspace(): Promise<State> {
  const lang = initialLanguage();
  const physics = physicsEntry();
  const create = () => {
    if (!physics) return exampleProject('bakery', words(lang).exampleName('bakery'));
    const model = physicalExample(words(lang).t, 'oven');
    return designProject(model.name, model);
  };
  try {
    const catalog = await listProjects();
    const matching = physics ? catalog.filter((p) => p.continuous) : catalog;
    if (matching.length) {
      let active: string | null = null;
      try {
        active = localStorage.getItem(ACTIVE);
      } catch {
        /* Prefer latest. */
      }
      const item = matching.find((p) => p.id === active) ?? matching[0];
      const stored = await readProject(item.id);
      if (stored) return { catalog, initial: parseProject(JSON.stringify(stored)), temporary: false, lang };
    }
    const initial = create();
    await saveProject(initial);
    remember(initial.id);
    return { catalog: [workspaceEntry(initial), ...catalog], initial, temporary: false, lang };
  } catch {
    const initial = create();
    return { catalog: [workspaceEntry(initial)], initial, temporary: true, lang };
  }
}
