/**
 * Shell store singleton (STAGE2B_CONTRACT.md §5.1).
 *
 * `store.get()` returns the current state object; `store.set(patch)` shallow-merges and
 * emits `change`; `store.on(event, fn)` returns an unsubscribe function; `store.emit`
 * fans a payload out to listeners. Listener errors are isolated so one failing module
 * never blocks the others (and nothing is logged unless `?debug=1`).
 *
 * Events: meta snapshot history command proposal assay thread stream lang view drawer
 * select tour hover change.
 */

const DEBUG = (() => {
  try {
    return new URLSearchParams(window.location.search).get('debug') === '1';
  } catch {
    return false;
  }
})();

function createStore(initial = {}) {
  let state = { ...initial };
  const listeners = new Map();

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch (err) {
        // eslint-disable-next-line no-console
        if (DEBUG) console.debug('[km:store] listener failed', event, err);
      }
    }
  }

  return {
    get: () => state,
    set(patch) {
      if (!patch || typeof patch !== 'object') return;
      state = { ...state, ...patch };
      emit('change', patch);
    },
    on(event, fn) {
      if (typeof fn !== 'function') return () => {};
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    emit,
  };
}

export const store = createStore({
  meta: null,
  snapshot: null,
  history: null,
  proposals: [],
  commands: [],
  thread: null,
  lang: 'ru',
  view: 'plant',
  drawer: { kind: null, thingId: null },
  selected: null,
  tourActive: false,
  stream: 'connecting',
});

export default store;
