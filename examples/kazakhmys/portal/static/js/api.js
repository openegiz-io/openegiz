/**
 * Same-origin REST + SSE client for the Shatyrkul portal (STAGE2B_CONTRACT.md §3–§5.1).
 *
 * Every mutating call sends `actor: "portal-operator"`. Failures throw `ApiError`
 * `{status, message, body}`; network failures use status 0. No console output.
 */

export const ACTOR = 'portal-operator';

export class ApiError extends Error {
  constructor(status, message, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function request(method, path, body) {
  const init = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    throw new ApiError(0, err && err.message ? err.message : 'Network error', null);
  }
  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text.slice(0, 200) };
    }
  }
  if (!res.ok) {
    const msg = (data && data.error) || `HTTP ${res.status}`;
    throw new ApiError(res.status, msg, data);
  }
  return data;
}

const get = (path) => request('GET', path);
const post = (path, body = {}) => request('POST', path, { actor: ACTOR, ...body });

function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const withReason = (body, reason) => (reason ? { ...body, reason } : body);
const enc = encodeURIComponent;

// ---- reads -------------------------------------------------------------------

export const getHealth = () => get('/health');
export const getMeta = () => get('/api/meta');
export const getState = () => get('/api/state');
export const getHistory = (windowS = 600) => get(`/api/history${qs({ window_s: windowS })}`);
export const getSites = () => get('/api/sites');
export const getTwin = (thingId) => get(`/api/twins/${enc(thingId)}`);
export const getProposals = ({ status = 'pending', thingId } = {}) =>
  get(`/api/proposals${qs({ status, thing_id: thingId })}`);
export const getCommands = (params = {}) => get(`/api/commands${qs({ limit: 50, ...params })}`);
export const getThread = (threadId = 'current') =>
  get(threadId === 'current' ? '/api/thread/current' : `/api/thread/${enc(threadId)}`);

// ---- writes ------------------------------------------------------------------

export const postMode = (mode, reason) => post('/api/mode', withReason({ mode }, reason));
export const postKillSwitch = (engaged, reason) => post('/api/kill-switch', withReason({ engaged: !!engaged }, reason));
export const postScenario = (scenarioId) => post('/api/scenario', { scenario_id: scenarioId });
export const postSetpoint = (key, value, reason) => post('/api/setpoints', withReason({ key, value }, reason));
export const approveProposal = (id, reason) => post(`/api/proposals/${enc(id)}/approve`, withReason({}, reason));
export const rejectProposal = (id, reason) => post(`/api/proposals/${enc(id)}/reject`, withReason({}, reason));
export const approveCycle = (cycleId) => post(`/api/proposals/cycle/${enc(cycleId)}/approve`);
export const rejectCycle = (cycleId) => post(`/api/proposals/cycle/${enc(cycleId)}/reject`);
export const validateThread = (threadId) => post('/api/digital-thread/validate', { threadId });

// Standalone only (404 in live mode).
export const simReset = () => post('/api/sim/reset');
export const simAdvance = (seconds) => post('/api/sim/advance', { seconds });
export const simPrepare = (payload) => post('/api/sim/prepare', payload);

// ---- stream ------------------------------------------------------------------

/**
 * Open the SSE stream. `onStatus(status, info)` receives `connecting | open | reconnecting`;
 * `info.reconnected` is true when the stream reopened after a drop (the server does not
 * replay, so the caller refetches state, proposals, commands, thread and history).
 * @returns {{close(): void}}
 */
export function openStream(handlers = {}) {
  const { onHello, onSnapshot, onCommand, onProposal, onAssay, onThread, onStatus } = handlers;
  if (typeof EventSource === 'undefined') {
    onStatus?.('reconnecting', { reconnected: false, unsupported: true });
    return { close() {} };
  }
  let closed = false;
  let dropped = false;
  onStatus?.('connecting', { reconnected: false });
  const es = new EventSource('/api/stream', { withCredentials: true });

  const bind = (name, fn) => {
    es.addEventListener(name, (ev) => {
      if (closed || !fn) return;
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      try {
        fn(data);
      } catch {
        // A rendering failure must not kill the stream.
      }
    });
  };
  bind('hello', onHello);
  bind('snapshot', onSnapshot);
  bind('command', onCommand);
  bind('proposal', onProposal);
  bind('assay', onAssay);
  bind('thread', onThread);

  es.onopen = () => {
    if (closed) return;
    onStatus?.('open', { reconnected: dropped });
    dropped = false;
  };
  es.onerror = () => {
    if (closed) return;
    dropped = true;
    onStatus?.('reconnecting', { reconnected: false });
  };
  return {
    close() {
      closed = true;
      es.close();
    },
  };
}

export const api = {
  getHealth, getMeta, getState, getHistory, getSites, getTwin, getProposals, getCommands, getThread,
  postMode, postKillSwitch, postScenario, postSetpoint, approveProposal, rejectProposal,
  approveCycle, rejectCycle, validateThread, simReset, simAdvance, simPrepare, openStream,
};

export default api;
