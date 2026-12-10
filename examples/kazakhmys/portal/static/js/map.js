/**
 * Kazakhmys site map, v2 (V2_EXPERIENCE_CONTRACT.md §8).
 *
 * The five concentrating plants from `data/sites.json` over a pitched MapLibre view of
 * Kazakhstan (Esri shaded relief / imagery through a worker protocol), with an offline paper
 * map that implements the same controller. Shatyrkul is the copper hero beacon with an
 * anchored "enter the plant" card; regional plants are dark-slate survey diamonds that open a
 * compact card; the Shatyrkul-Zhaisan cluster mines and their haul arcs appear only when the
 * camera is inside the Shu cluster (zoom >= 6.8).
 *
 * One overlay renders every marker, card, haul arc and the legend for both renderers, from a
 * single `project([lon, lat]) -> {x, y}` function. The same layout feeds the camera solver,
 * so framing always accounts for the labels and cards and for the live `[data-occluder]`
 * rects (header, basemap toggle, legend, dock, tour showcase dock, drawer).
 *
 * Renderer choice: MapLibre whenever WebGL exists. The offline sheet is used for
 * `?offline=1`, no WebGL, a throwing MapLibre constructor, or a GL context lost before the
 * first frame. Slow raster tiles never demote the map: the paper grid and the national outline
 * are local layers, and `waitUntilReady()` simply resolves with `tilesLoaded: false`.
 */

import { EASE, DUR, cubicBezier, prefersReducedMotion } from './motion.js';

const HERO_ID = 'shatyrkul-of';
const KZ_BOUNDS = [[46.4, 40.4], [87.5, 55.6]];
const OUTLINE_URL = '/data/kazakhstan-outline.geojson';
// West, east, north and south extremes of the border in that file (used before it arrives).
const KZ_EXTREMES = [[46.61, 48.57], [87.32, 49.09], [68.98, 55.39], [68.5, 40.61]];
const READY_TIMEOUT_MS = 7000;
const TILE_GRACE_MS = 9000;
const CLUSTER_TIER_ZOOM = 6.8;
const CLUSTER_ZOOM_RANGE = [7.4, 9.4];
const CLUSTER_ZOOM_RANGE_COMPACT = [7.2, 9.4]; // <= 600 px wide: the contract floor (mines show from 6.8)
const OVERVIEW_CAM = { pitch: 18, bearing: -4 };
const CLUSTER_CAM = { pitch: 56, bearing: -16 };
const MAX_ZOOM = 13;
// The overview shows the whole country when that costs at most this many zoom levels against
// framing the plants alone, and the plants stay far enough apart to read (desktop, tablet).
const COUNTRY_ZOOM_SLACK = 1.5;
const COUNTRY_MIN_ZOOM = 3.9;
const MIN_ZOOM = 2.2;
// Accelerating dive: slow lift-off, fastest at the hand-off peak.
const DIVE_EASE = cubicBezier(0.55, 0, 0.9, 0.5);

const TILE_URLS = {
  relief: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}',
  satellite: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
};
const ATTRIBUTION = '© <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>';
const BASEMAPS = ['relief', 'satellite'];

// Overlay geometry (px)
const HERO_RING = 20; // outer radius of the hero double ring
const CARD_GAP = 30; // hero point -> top of the hero card
const MINE_MIN_DIST = 64; // a mine glyph never sits closer than this to the hero point (clear of the double ring)
const LOCAL_GAP = 10; // hero card -> local-processing caption
const FRAME_GAP = 20;

// ---- tokens --------------------------------------------------------------------------

function token(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

function palette() {
  return {
    paper: token('--paper', '#f6f4ee'),
    paperRaised: token('--paper-raised', '#fbfaf6'),
    paperSunk: token('--paper-sunk', '#ece8df'),
    rule: token('--rule', '#d8d2c5'),
    ruleStrong: token('--rule-strong', '#b9b09f'),
    ruleFaint: token('--rule-faint', '#e6e1d6'),
    ink2: token('--ink-2', '#3a4650'),
  };
}

const reducedMotion = () => {
  try {
    return prefersReducedMotion();
  } catch {
    return false;
  }
};

// ---- module CSS (shared tokens with literal fallbacks; styles.css may override) ------------

const STYLE_ID = 'km-map-module-style';
const MODULE_CSS = `
#km-map-canvas{position:absolute;inset:0;overflow:hidden;background:var(--stage-bg,#e3ded3)}
#km-map-canvas .maplibregl-canvas{outline:none}
#km-map-canvas .km-map-gl{position:absolute;inset:0}
#km-map-canvas .km-map-offline{position:absolute;inset:0;width:100%;height:100%;display:block}
#km-map-canvas .km-map-lines{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:1}
#km-map-canvas .km-map-marks{position:absolute;inset:0;pointer-events:none;z-index:2}
.km-map-anchor{position:absolute;left:0;top:0;width:0;height:0;overflow:visible;will-change:transform}
.km-map-anchor[data-culled="true"]{visibility:hidden}
.km-map-anchor[data-culled="true"] *{pointer-events:none}

/* Regional plants: dark-slate survey diamonds with a name on a paper slip */
#km-map .km-site{position:absolute;left:0;top:0;display:flex;align-items:center;gap:8px;margin:0;padding:6px 4px;border:0;
  background:none;cursor:pointer;color:var(--ink-2,#3a4650);font:500 12px/1.25 var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);
  white-space:nowrap;pointer-events:auto;transform:translate(-13px,-50%);-webkit-tap-highlight-color:transparent;border-radius:var(--radius-2,3px)}
#km-map .km-site[data-side="left"]{flex-direction:row-reverse;transform:translate(calc(-100% + 13px),-50%)}
#km-map .km-site-glyph{position:relative;flex:none;width:18px;height:18px;display:grid;place-items:center}
#km-map .km-site[data-role="beacon"] .km-site-glyph::before{content:"";width:9px;height:9px;transform:rotate(45deg);border-radius:1px;
  background:var(--ink-2,#3a4650);box-shadow:0 0 0 2px var(--paper-raised,#fbfaf6),0 1px 3px 1px rgba(24,34,43,.28);
  transition:transform var(--dur,160ms) var(--ease-soft,cubic-bezier(.22,1,.36,1)),background-color var(--dur,160ms) ease,box-shadow var(--dur,160ms) ease}
#km-map .km-site-label{display:block;padding:2px 6px;border-radius:var(--radius-1,2px);background:rgba(251,250,246,.88);
  color:var(--ink-2,#3a4650);font-weight:500;font-size:12px;line-height:16px;transition:color var(--dur,160ms) ease,background-color var(--dur,160ms) ease}
#km-map .km-site[data-role="beacon"]:hover .km-site-glyph::before,
#km-map .km-site[data-role="beacon"][aria-expanded="true"] .km-site-glyph::before{transform:rotate(45deg) scale(1.18);background:var(--ink,#18222b)}
#km-map .km-site[data-role="beacon"][aria-expanded="true"] .km-site-glyph::before{box-shadow:0 0 0 2px var(--paper-raised,#fbfaf6),0 0 0 3.5px var(--ink,#18222b),0 1px 3px 1px rgba(24,34,43,.28)}
#km-map .km-site[data-role="beacon"]:hover .km-site-label,
#km-map .km-site[data-role="beacon"][aria-expanded="true"] .km-site-label{color:var(--ink,#18222b);background:var(--paper-raised,#fbfaf6)}
#km-map .km-site:focus-visible{outline:2px solid var(--ink,#18222b);outline-offset:1px}

/* Shatyrkul: copper hero beacon with a crisp double ring */
#km-map .km-site[data-role="hero"]{width:44px;height:44px;padding:0;justify-content:center;transform:translate(-50%,-50%);border-radius:50%}
#km-map .km-site[data-role="hero"] .km-site-glyph{width:14px;height:14px;border-radius:50%;background:var(--copper,#c84b31);
  box-shadow:0 0 0 2px var(--paper-raised,#fbfaf6),0 1px 3px 1px rgba(24,34,43,.32);transition:transform var(--dur,160ms) var(--ease-soft,cubic-bezier(.22,1,.36,1))}
#km-map .km-site[data-role="hero"] .km-site-glyph::before,
#km-map .km-site[data-role="hero"] .km-site-glyph::after{content:"";position:absolute;border-radius:50%;pointer-events:none}
#km-map .km-site[data-role="hero"] .km-site-glyph::before{inset:-8px;border:1.5px solid var(--copper,#c84b31)}
#km-map .km-site[data-role="hero"] .km-site-glyph::after{inset:-13px;border:1px solid rgba(200,75,49,.5)}
#km-map .km-site[data-role="hero"]:hover .km-site-glyph{transform:scale(1.1)}
#km-map .km-site[data-role="hero"]:focus-visible{outline:2px solid var(--ink,#18222b);outline-offset:2px}
#km-map .km-site[data-role="hero"][data-arrive="true"] .km-site-glyph::after{animation:km-hero-arrive 1100ms var(--ease-out,cubic-bezier(.16,1,.3,1)) 1}
@keyframes km-hero-arrive{0%{transform:scale(.55);opacity:0;border-color:var(--copper,#c84b31)}30%{opacity:1}100%{transform:scale(1);opacity:1}}

/* Hero card: name, live state, the one invitation */
#km-map .km-site-card{position:absolute;left:0;top:0;z-index:4;box-sizing:border-box;margin:0;color:var(--ink,#18222b);
  background:var(--paper-raised,#fbfaf6);border-radius:var(--radius-3,4px);pointer-events:auto;text-align:left;
  font:400 13px/1.4 var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);
  box-shadow:0 1px 2px rgba(24,34,43,.12),0 10px 28px -8px rgba(24,34,43,.3);
  transition:opacity var(--dur-base,240ms) var(--ease-out,cubic-bezier(.16,1,.3,1))}
#km-map .km-site-card--hero{width:max-content;min-width:200px;max-width:240px;padding:11px 12px 12px;transform:translate(-50%,0)}
#km-map .km-site-card--hero::before{content:"";position:absolute;left:50%;bottom:100%;width:1.5px;height:${CARD_GAP - HERO_RING - 1}px;
  margin-left:-.75px;background:var(--copper,#c84b31)}
#km-map .km-card-title{margin:0;font-size:15px;font-weight:600;line-height:1.25;letter-spacing:-.005em;color:var(--ink,#18222b)}
#km-map .km-card-live{display:flex;align-items:center;gap:6px;margin:3px 0 0;font-size:12px;font-weight:500;line-height:16px;color:var(--teal-ink,#17665c)}
#km-map .km-card-live::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--teal,#1f7a6e)}
#km-map .km-card-cta{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:34px;margin:10px 0 0;
  padding:0 10px 0 12px;border:0;border-radius:var(--radius-2,3px);background:var(--copper,#c84b31);color:#fff;cursor:pointer;
  font:500 13px/1.2 var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);transition:background-color var(--dur,160ms) var(--ease-soft,cubic-bezier(.22,1,.36,1))}
#km-map .km-card-cta:hover{background:var(--copper-ink,#a63a22)}
#km-map .km-card-cta:focus-visible{outline:2px solid var(--ink,#18222b);outline-offset:2px}
#km-map .km-card-cta svg,#km-map .km-card-link svg{flex:none;width:16px;height:16px;transition:transform var(--dur,160ms) var(--ease-soft,cubic-bezier(.22,1,.36,1))}
#km-map .km-card-cta:hover svg,#km-map .km-card-link:hover svg{transform:translateX(2px)}
#km-map[data-tour="on"] .km-card-cta,#km-map[data-tour="on"] .km-card-link{display:none}
#km-map .km-site-card--hero[data-attention="true"]{animation:km-card-attention 1200ms var(--ease-out,cubic-bezier(.16,1,.3,1)) 1}
@keyframes km-card-attention{0%{box-shadow:0 0 0 0 rgba(200,75,49,.55),0 10px 28px -8px rgba(24,34,43,.3)}100%{box-shadow:0 0 0 10px rgba(200,75,49,0),0 10px 28px -8px rgba(24,34,43,.3)}}
#km-map[data-diving="true"] .km-site-card,#km-map[data-diving="true"] .km-site[data-role="beacon"],
#km-map[data-diving="true"] .km-mine,#km-map[data-diving="true"] .km-map-local{opacity:0;transition:opacity 160ms linear}

/* Regional card */
#km-map .km-site-card--regional{width:264px;max-width:calc(100vw - 24px);padding:12px 14px 12px}
#km-map .km-site-card--regional[hidden]{display:none}
#km-map .km-site-card--regional .km-card-title{padding-right:28px}
#km-map .km-card-region{margin:2px 0 0;font-size:12px;line-height:16px;color:var(--ink-3,#55606a)}
#km-map .km-card-status{margin:10px 0 0;padding-top:9px;border-top:1px solid var(--rule,#d8d2c5);font-size:13px;line-height:18px;color:var(--ink-2,#3a4650)}
#km-map .km-card-status span{display:block}
#km-map .km-card-status span + span{color:var(--ink-3,#55606a);font-size:12px;line-height:16px;margin-top:2px}
#km-map .km-card-link{display:inline-flex;align-items:center;gap:6px;margin:10px 0 0;padding:6px 0;border:0;background:none;cursor:pointer;
  color:var(--copper-ink,#a63a22);font:500 13px/1.2 var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);border-radius:var(--radius-1,2px)}
#km-map .km-card-link:hover{color:var(--ink,#18222b)}
#km-map .km-card-link:focus-visible{outline:2px solid var(--ink,#18222b);outline-offset:2px}
#km-map .km-card-close{position:absolute;top:6px;right:6px;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;
  border-radius:var(--radius-2,3px);background:none;color:var(--ink-3,#55606a);cursor:pointer}
#km-map .km-card-close:hover{background:var(--paper-sunk,#ece8df);color:var(--ink,#18222b)}
#km-map .km-card-close:focus-visible{outline:2px solid var(--ink,#18222b);outline-offset:0}
#km-map .km-card-close svg{width:16px;height:16px}

/* Cluster mines: ochre mineral diamonds, approximate references */
#km-map .km-mine{position:absolute;left:0;top:0;display:flex;align-items:center;gap:6px;transform:translate(-9px,-50%);white-space:nowrap;
  color:var(--ochre-ink,#7d5420);font:500 12px/16px var(--font-sans,"IBM Plex Sans",system-ui,sans-serif)}
#km-map .km-mine[data-side="left"]{flex-direction:row-reverse;transform:translate(calc(-100% + 9px),-50%)}
#km-map .km-mine[data-side="top"]{flex-direction:column-reverse;gap:4px;transform:translate(-50%,calc(-100% + 9px))}
#km-map .km-mine svg{flex:none;width:18px;height:18px;filter:drop-shadow(0 1px 1px rgba(24,34,43,.25))}
#km-map .km-mine-label{display:block;padding:2px 6px;border-radius:var(--radius-1,2px);background:rgba(251,250,246,.9);color:var(--ink-2,#3a4650)}
#km-map .km-mine-note{color:var(--ink-3,#55606a);font-weight:400}
/* One quiet caption under the hero card: the cluster ore is processed on site (no arrow, no route). */
#km-map .km-map-local{position:absolute;left:0;top:0;box-sizing:border-box;width:max-content;max-width:440px;margin:0;padding:2px 7px 3px;
  border-radius:var(--radius-1,2px);background:rgba(251,250,246,.9);font:500 12px/16px var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);
  color:var(--ink-2,#3a4650);text-align:center;white-space:normal;text-wrap:balance;transform:translateX(-50%)}
/* Cluster layer opacity is scrubbed by zoom in JS (6.8 -> 7.3), so it reveals with the camera. */
.km-map-anchor[data-cluster-layer]{transition:none}
.km-map-anchor[data-cluster-layer][data-shown="false"]{visibility:hidden}

/* Hover tip (regional plants, pointer only) */
#km-map .km-map-tip{position:absolute;left:0;top:0;z-index:5;max-width:240px;padding:6px 9px;border-radius:var(--radius-2,3px);
  background:var(--ink,#18222b);color:var(--paper-raised,#fbfaf6);font:400 12px/16px var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);
  box-shadow:0 6px 16px -6px rgba(24,34,43,.45);pointer-events:none;opacity:0;visibility:hidden;
  transition:opacity var(--dur,160ms) var(--ease-out,cubic-bezier(.16,1,.3,1)),visibility 0s linear var(--dur,160ms)}
#km-map .km-map-tip[data-visible="true"]{opacity:1;visibility:visible;transition-delay:0s}
#km-map .km-map-tip-hint{display:flex;align-items:center;gap:4px;margin-top:2px;color:#d8d2c5}
#km-map .km-map-tip-hint svg{width:12px;height:12px}

/* Legend: a quiet survey-sheet key under the basemap toggle */
#km-map .km-map-legend{position:absolute;top:58px;left:var(--sp-3,12px);z-index:var(--z-map-ui,15);box-sizing:border-box;min-width:0;max-width:min(260px,calc(100% - 24px));
  padding:7px 10px 8px;border:1px solid var(--rule,#d8d2c5);border-radius:var(--radius-2,3px);background:var(--hud-bg,rgba(246,244,238,.92));
  -webkit-backdrop-filter:blur(var(--hud-blur,12px));backdrop-filter:blur(var(--hud-blur,12px));box-shadow:var(--shadow-edge,0 1px 2px rgba(24,34,43,.1));
  font:400 12px/16px var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);color:var(--ink-2,#3a4650)}
#km-map .km-map-legend ul{margin:0;padding:0;list-style:none;display:grid;gap:4px}
#km-map .km-map-legend li{display:flex;align-items:center;gap:8px;min-height:18px}
/* Cluster rows appear with the mines; a plain display swap (no layout transition on a blurred HUD). */
#km-map .km-lg-cluster{display:none}
#km-map[data-zoom-tier="cluster"] .km-lg-cluster{display:block;padding-top:4px}
#km-map .km-lg-sw{position:relative;flex:none;width:18px;height:18px;display:grid;place-items:center}
#km-map .km-lg-sw--hero::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--copper,#c84b31);box-shadow:0 0 0 1.5px var(--paper-raised,#fbfaf6),0 0 0 2.75px var(--copper,#c84b31)}
#km-map .km-lg-sw--regional::before{content:"";width:7px;height:7px;transform:rotate(45deg);border-radius:1px;background:var(--ink-2,#3a4650)}
#km-map .km-lg-sw--mine{color:var(--ochre-ink,#7d5420)}
#km-map .km-lg-sw--mine svg{width:14px;height:14px}
#km-map .km-lg-sw--haul::before{content:"";width:18px;height:0;border-top:1.75px dashed var(--ochre-ink,#7d5420)}
#km-map .km-lg-approx{color:var(--ink-3,#55606a)}
#km-map .km-map-legend-note{margin:6px 0 0;padding-top:6px;border-top:1px solid var(--rule,#d8d2c5);color:var(--ink-3,#55606a);max-width:220px}
#km-map .km-map-legend-note[hidden]{display:none}

#km-map-canvas .maplibregl-ctrl-attrib{font:400 12px/1.4 var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);background:var(--hud-bg,rgba(246,244,238,.92))}
#km-map-canvas .maplibregl-ctrl-bottom-right{bottom:calc(var(--dock-h,56px) + var(--dock-inset,12px) * 2);z-index:3}

@media (max-width: 600px){
  #km-map .km-map-legend{padding:5px 8px 6px;max-width:calc(100% - 24px)}
  #km-map .km-map-legend ul{display:flex;flex-wrap:wrap;gap:2px 12px}
  #km-map[data-zoom-tier="cluster"] .km-lg-cluster{padding-top:2px}
  #km-map[data-tour="on"] .km-map-local{display:none}
  #km-map .km-map-local{max-width:250px}
  #km-map .km-mine-note{display:none}
  #km-map .km-site-card--regional{width:248px}
}
@media (prefers-reduced-motion: reduce){
  #km-map .km-site[data-role="hero"][data-arrive="true"] .km-site-glyph::after,
  #km-map .km-site-card--hero[data-attention="true"]{animation:none}
}
`;

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = MODULE_CSS;
  document.head.appendChild(el);
}

// ---- external raster tiles via worker protocol ---------------------------------------

const EXT_PROTOCOL = 'km-ext';
const extTiles = { ready: null, worker: null, seq: 0, pending: new Map(), ok: 0, failed: 0, listeners: new Set() };

// Network errors, 429 and 5xx are retried twice with a short backoff before the tile is
// reported missing; 4xx and aborts resolve at once.
const EXT_WORKER_SOURCE = `
const controllers = new Map();
const RETRY_MS = [350, 1100];
const wait = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});
async function load(id, url, ctrl) {
  for (let attempt = 0; ; attempt++) {
    let retryable = false;
    try {
      const resp = await fetch(url, { signal: ctrl.signal, mode: 'cors', credentials: 'omit' });
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        return { id, ok: true, buf, cacheControl: resp.headers.get('Cache-Control'), expires: resp.headers.get('Expires') };
      }
      retryable = resp.status === 429 || resp.status >= 500;
    } catch (err) {
      retryable = !ctrl.signal.aborted;
    }
    if (!retryable || attempt >= RETRY_MS.length || ctrl.signal.aborted) return { id, ok: false };
    await wait(RETRY_MS[attempt], ctrl.signal);
    if (ctrl.signal.aborted) return { id, ok: false };
  }
}
self.onmessage = async (ev) => {
  const { id, url, cancel } = ev.data || {};
  if (cancel) { controllers.get(id)?.abort(); controllers.delete(id); return; }
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  const res = await load(id, url, ctrl);
  controllers.delete(id);
  if (res.ok) self.postMessage(res, [res.buf]); else self.postMessage(res);
};
`;

function registerExternalTileProtocol(gl) {
  if (extTiles.ready !== null) return extTiles.ready;
  extTiles.ready = false;
  if (!gl?.addProtocol || typeof Worker === 'undefined' || typeof Blob === 'undefined') return false;
  try {
    const blobUrl = URL.createObjectURL(new Blob([EXT_WORKER_SOURCE], { type: 'text/javascript' }));
    extTiles.worker = new Worker(blobUrl);
  } catch {
    return false;
  }
  extTiles.worker.onmessage = (ev) => {
    const { id, ok, buf, cacheControl, expires } = ev.data || {};
    const entry = extTiles.pending.get(id);
    if (!entry) return;
    extTiles.pending.delete(id);
    if (ok) {
      extTiles.ok += 1;
      entry.resolve({ data: buf, cacheControl: cacheControl || undefined, expires: expires || undefined });
    } else {
      extTiles.failed += 1;
      entry.reject(new Error('External tile unavailable'));
    }
    for (const fn of extTiles.listeners) fn(ok);
  };
  gl.addProtocol(EXT_PROTOCOL, (params, abortController) =>
    new Promise((resolve, reject) => {
      const id = ++extTiles.seq;
      extTiles.pending.set(id, { resolve, reject });
      abortController?.signal?.addEventListener(
        'abort',
        () => {
          if (!extTiles.pending.delete(id)) return;
          extTiles.worker.postMessage({ id, cancel: true });
          reject(new Error('AbortError'));
        },
        { once: true },
      );
      extTiles.worker.postMessage({ id, url: params.url.replace(`${EXT_PROTOCOL}://`, 'https://') });
    }),
  );
  extTiles.ready = true;
  return true;
}

const extUrl = (url) => (extTiles.ready ? url.replace(/^https:\/\//, `${EXT_PROTOCOL}://`) : url);

// ---- shared data ---------------------------------------------------------------------

let outlinePromise = null;
function loadOutline() {
  if (!outlinePromise) {
    outlinePromise = fetch(OUTLINE_URL, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return outlinePromise;
}

function borderRings(outline) {
  const border = outline?.features?.find((f) => f.properties?.role === 'border');
  if (!border) return [];
  const g = border.geometry;
  return g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : [g.coordinates[0]];
}

/** West, east, north and south extreme vertices of the national border (overview context). */
function extremePoints(outline) {
  const pts = borderRings(outline).flat();
  if (!pts.length) return KZ_EXTREMES;
  const by = (fn) => pts.reduce((a, b) => (fn(b, a) ? b : a));
  return [by((b, a) => b[0] < a[0]), by((b, a) => b[0] > a[0]), by((b, a) => b[1] > a[1]), by((b, a) => b[1] < a[1])];
}

function graticule() {
  const features = [];
  for (let lon = 45; lon <= 90; lon += 5) {
    const coords = [];
    for (let lat = 38; lat <= 58; lat += 1) coords.push([lon, lat]);
    features.push({ type: 'Feature', properties: { kind: 'meridian', major: lon % 10 === 0 }, geometry: { type: 'LineString', coordinates: coords } });
  }
  for (let lat = 40; lat <= 57.5; lat += 2.5) {
    const coords = [];
    for (let lon = 44; lon <= 91; lon += 1) coords.push([lon, lat]);
    features.push({ type: 'Feature', properties: { kind: 'parallel', major: lat % 5 === 0 }, geometry: { type: 'LineString', coordinates: coords } });
  }
  return { type: 'FeatureCollection', features };
}

function pick(obj, lang) {
  if (!obj || typeof obj !== 'object') return '';
  return obj[lang] || obj.ru || obj.en || '';
}

function readSites(sites) {
  const feats = (Array.isArray(sites?.features) ? sites.features : [])
    .filter((f) => f?.geometry?.type === 'Point' && (f.properties?.id || f.id))
    .map((f) => {
      const p = f.properties || {};
      const id = p.id || f.id;
      return { id, role: p.role === 'hero' || id === HERO_ID ? 'hero' : 'beacon', coords: f.geometry.coordinates, name: p.name, region: p.region };
    });
  const mines = (Array.isArray(sites?.cluster_mines) ? sites.cluster_mines : [])
    .filter((m) => m?.id && Array.isArray(m.coordinates))
    .map((m) => ({ id: m.id, coords: m.coordinates, approx: m.approx !== false, name: m.name, note: m.note, plant: m.plant || HERO_ID }));
  const hauls = (Array.isArray(sites?.haul_lines) ? sites.haul_lines : mines.map((m) => ({ id: `haul-${m.id}`, from: m.id, to: m.plant })))
    .filter((h) => h?.from && h?.to);
  return { feats, mines, hauls };
}

const svgIcon = (id, cls = '') =>
  `<svg class="${cls}" aria-hidden="true" focusable="false" viewBox="0 0 16 16"><use href="#${id}"/></svg>`;

const MINE_GLYPH =
  '<svg aria-hidden="true" focusable="false" viewBox="0 0 18 18">' +
  '<path d="M9 2.2 15.8 9 9 15.8 2.2 9Z" fill="#fbfaf6" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>' +
  '<path d="M2.2 9h13.6M9 2.2 6.2 9 9 15.8 11.8 9Z" fill="none" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>' +
  '<path d="M9 2.2 6.2 9h5.6Z" fill="currentColor" fill-opacity=".28"/></svg>';

// ---- occluders and the free framing rect ------------------------------------------------

function restingRect(el, style) {
  const r = el.getBoundingClientRect();
  if (!['km-drawer', 'km-showcase-dock'].includes(el.id)) return r;
  const state = el.dataset.state;
  if (state === 'closing' || state === 'closed' || state === 'hidden') return null;
  const tf = style.transform;
  if (!tf || tf === 'none' || typeof DOMMatrixReadOnly !== 'function') return r;
  try {
    const m = new DOMMatrixReadOnly(tf);
    return new DOMRect(r.left - m.m41, r.top - m.m42, r.width, r.height);
  } catch {
    return r;
  }
}

/** Visible `[data-occluder]` rects in viewport px. Behind the curtain `visibility` is ignored. */
function occluderRects() {
  const lifted = document.body?.dataset.curtainLifted === 'true';
  const out = [];
  for (const el of document.querySelectorAll('[data-occluder]')) {
    if (el.hidden || el.closest('[hidden]') || el.closest('[data-active="false"]') || el.inert || el.closest('[inert]')) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || Number(style.opacity) === 0) continue;
    if (lifted && style.visibility === 'hidden') continue;
    const r = restingRect(el, style);
    if (r && r.width > 0 && r.height > 0) out.push({ el, r });
  }
  return out;
}

/**
 * Container-relative free rect for framing: bands (header, docks) and side panels (drawer)
 * shrink it; small corner boxes (basemap toggle, legend) are returned separately so the solver
 * can decide whether to clear them sideways or downwards.
 */
function framingRegion(container, { tourMode = false } = {}) {
  const box = container.getBoundingClientRect();
  const w = box.width || container.clientWidth || 1200;
  const h = box.height || container.clientHeight || 800;
  const free = { l: FRAME_GAP, t: FRAME_GAP, r: w - FRAME_GAP, b: h - FRAME_GAP };
  const corners = [];
  let showcase = false;
  for (const { el, r } of occluderRects()) {
    const l = Math.max(0, r.left - box.left);
    const t = Math.max(0, r.top - box.top);
    const rr = Math.min(w, r.right - box.left);
    const bb = Math.min(h, r.bottom - box.top);
    if (rr <= l || bb <= t) continue;
    if (el.id === 'km-showcase-dock') showcase = true;
    let spansX = l < w / 2 && rr > w / 2;
    let spansY = t < h / 2 && bb > h / 2;
    // A box over the centre (mobile bottom sheet, wide drawer): a band if it is wide, else a side.
    if (spansX && spansY) {
      if (rr - l >= w * 0.6) spansY = false;
      else spansX = false;
    }
    if (spansX && !spansY) {
      if ((t + bb) / 2 < h / 2) free.t = Math.max(free.t, bb + FRAME_GAP);
      else free.b = Math.min(free.b, t - FRAME_GAP);
    } else if (spansY && !spansX) {
      if ((l + rr) / 2 < w / 2) free.l = Math.max(free.l, rr + FRAME_GAP);
      else free.r = Math.min(free.r, l - FRAME_GAP);
    } else if (!spansX && !spansY) {
      corners.push({ l, t, r: rr, b: bb });
    }
  }
  // The tour drives the map before its showcase dock has measured: reserve its band.
  if (tourMode && !showcase) free.b = Math.min(free.b, h - Math.min(w <= 600 ? h * 0.5 : 300, h * 0.45));
  // Keep a usable minimum.
  if (free.r - free.l < 160) {
    const mid = (free.l + free.r) / 2;
    free.l = Math.max(0, mid - 80);
    free.r = Math.min(w, mid + 80);
  }
  if (free.b - free.t < 140) free.t = Math.max(0, free.b - 140);
  return { w, h, free, corners };
}

/** Candidate free rects: each top-left/top-right corner box cleared sideways or downwards. */
function freeCandidates(region) {
  const { free, corners, w, h } = region;
  if (!corners.length) return [free];
  const left = corners.filter((c) => (c.l + c.r) / 2 < w / 2 && (c.t + c.b) / 2 < h / 2);
  const right = corners.filter((c) => (c.l + c.r) / 2 >= w / 2 && (c.t + c.b) / 2 < h / 2);
  const union = (list) => list.reduce((a, c) => ({ l: Math.min(a.l, c.l), t: Math.min(a.t, c.t), r: Math.max(a.r, c.r), b: Math.max(a.b, c.b) }),
    { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity });
  let out = [{ ...free }];
  for (const [list, side] of [[left, 'l'], [right, 'r']]) {
    if (!list.length) continue;
    const u = union(list);
    const next = [];
    for (const f of out) {
      const down = { ...f, t: Math.max(f.t, u.b + FRAME_GAP) };
      const sideways = side === 'l' ? { ...f, l: Math.max(f.l, u.r + FRAME_GAP) } : { ...f, r: Math.min(f.r, u.l - FRAME_GAP) };
      if (down.b - down.t >= 140) next.push(down);
      if (sideways.r - sideways.l >= 160) next.push(sideways);
    }
    if (next.length) out = next;
  }
  return out;
}

// ---- camera solver (renderer-agnostic) ---------------------------------------------------

/**
 * Find center/zoom so that every item's footprint (point + label/card) sits inside `free`.
 * `adapter.projector(cam)` -> (lngLat) -> {x, y}; `adapter.shift(cam, dx, dy)` moves the
 * camera so screen content moves by (-dx, -dy); `adapter.zoomOf/withZoom` read/write zoom.
 */
function solveCamera(adapter, cam0, footprints, free, [zMin, zMax]) {
  let cam = cam0;
  const measure = () => {
    const proj = adapter.projector(cam);
    const pts = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    const ext = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (const fp of footprints(proj)) {
      pts.l = Math.min(pts.l, fp.x);
      pts.r = Math.max(pts.r, fp.x);
      pts.t = Math.min(pts.t, fp.y);
      pts.b = Math.max(pts.b, fp.y);
      ext.l = Math.min(ext.l, fp.rect.l);
      ext.r = Math.max(ext.r, fp.rect.r);
      ext.t = Math.min(ext.t, fp.rect.t);
      ext.b = Math.max(ext.b, fp.rect.b);
    }
    return { pts, ext };
  };
  const fw = free.r - free.l;
  const fh = free.b - free.t;
  for (let i = 0; i < 10; i += 1) {
    let { pts, ext } = measure();
    if (!Number.isFinite(ext.l)) return cam;
    const sw = pts.r - pts.l;
    const sh = pts.b - pts.t;
    const ow = ext.r - ext.l - sw;
    const oh = ext.b - ext.t - sh;
    let dz = Infinity;
    if (sw > 2) dz = Math.min(dz, Math.log2(Math.max(24, fw - ow) / sw));
    if (sh > 2) dz = Math.min(dz, Math.log2(Math.max(24, fh - oh) / sh));
    if (!Number.isFinite(dz)) dz = 0;
    const z0 = adapter.zoomOf(cam);
    const z1 = Math.min(zMax, Math.max(zMin, z0 + Math.max(-3, Math.min(3, dz))));
    cam = adapter.withZoom(cam, z1);
    ({ ext } = measure());
    const dx = (ext.l + ext.r) / 2 - (free.l + free.r) / 2;
    const dy = (ext.t + ext.b) / 2 - (free.t + free.b) / 2;
    cam = adapter.shift(cam, dx, dy);
    if (Math.abs(z1 - z0) < 0.005 && Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) break;
  }
  return cam;
}

// ---- overlay: markers, cards, mines, hauls, legend, tip ---------------------------------

function createOverlay({ container, section, data, t, state, onEnterPlant, onFlyHero }) {
  const { feats, mines, hauls } = data;
  const heroFeat = feats.find((f) => f.role === 'hero') || null;
  const byId = new Map(feats.map((f) => [f.id, f]));
  const mineById = new Map(mines.map((m) => [m.id, m]));

  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  lines.setAttribute('class', 'km-map-lines');
  lines.setAttribute('aria-hidden', 'true');
  const marks = document.createElement('div');
  marks.className = 'km-map-marks';
  container.append(lines, marks);

  // Sites
  const siteEls = new Map();
  for (const f of feats) {
    const anchor = document.createElement('div');
    anchor.className = 'km-map-anchor';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'km-site';
    btn.dataset.siteId = f.id;
    btn.dataset.role = f.role;
    btn.dataset.side = 'right';
    if (f.role === 'hero') {
      btn.innerHTML = '<span class="km-site-glyph" aria-hidden="true"></span>';
    } else {
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.innerHTML = '<span class="km-site-glyph" aria-hidden="true"></span><span class="km-site-label"></span>';
    }
    anchor.appendChild(btn);
    marks.appendChild(anchor);
    siteEls.set(f.id, { f, anchor, btn, label: btn.querySelector('.km-site-label'), size: { w: 0, h: 0 }, side: 'right' });
  }

  // Hero card (no data-site-id: `#km-map [data-site-id]` stays exactly the 5 markers)
  const heroAnchor = document.createElement('div');
  heroAnchor.className = 'km-map-anchor';
  const heroCard = document.createElement('div');
  heroCard.className = 'km-site-card km-site-card--hero';
  heroCard.innerHTML =
    '<p class="km-card-title"></p><p class="km-card-live"></p>' +
    `<button type="button" class="km-card-cta" data-enter-plant><span></span>${svgIcon('km-i-arrow')}</button>`;
  heroAnchor.appendChild(heroCard);
  if (heroFeat) marks.appendChild(heroAnchor);
  const heroCta = heroCard.querySelector('[data-enter-plant]');

  // Regional card (data-site-id only while open)
  const cardAnchor = document.createElement('div');
  cardAnchor.className = 'km-map-anchor';
  const card = document.createElement('div');
  card.className = 'km-site-card km-site-card--regional';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'false');
  card.hidden = true;
  card.innerHTML =
    `<button type="button" class="km-card-close">${svgIcon('km-i-close')}</button>` +
    '<p class="km-card-title" id="km-site-card-title"></p><p class="km-card-region"></p>' +
    '<p class="km-card-status"><span></span><span></span></p>' +
    `<button type="button" class="km-card-link" data-fly-hero><span></span>${svgIcon('km-i-arrow')}</button>`;
  card.setAttribute('aria-labelledby', 'km-site-card-title');
  cardAnchor.appendChild(card);
  marks.appendChild(cardAnchor);

  // Mines
  const mineEls = new Map();
  for (const m of mines) {
    const anchor = document.createElement('div');
    anchor.className = 'km-map-anchor';
    const el = document.createElement('div');
    el.className = 'km-mine';
    anchor.dataset.clusterLayer = '';
    el.dataset.mineId = m.id;
    el.dataset.approx = m.approx ? 'true' : 'false';
    el.innerHTML = `${MINE_GLYPH}<span class="km-mine-label"><span class="km-mine-name"></span><span class="km-mine-note"></span></span>`;
    anchor.appendChild(el);
    marks.appendChild(anchor);
    mineEls.set(m.id, { m, anchor, el, size: { w: 0, h: 0 } });
  }

  // Direction note toward Balkhash
  let dirEl = null;
  let dirAnchor = null;
  if (heroFeat && mines.length) {
    dirAnchor = document.createElement('div');
    dirAnchor.className = 'km-map-anchor';
    dirAnchor.dataset.clusterLayer = '';
    dirEl = document.createElement('p');
    dirEl.className = 'km-map-local';
    dirAnchor.appendChild(dirEl);
    marks.appendChild(dirAnchor);
  }

  // Tip
  const tip = document.createElement('div');
  tip.className = 'km-map-tip';
  tip.setAttribute('role', 'tooltip');
  tip.dataset.visible = 'false';
  tip.innerHTML = `<span class="km-map-tip-text"></span><span class="km-map-tip-hint"><span></span>${svgIcon('km-i-chev')}</span>`;
  marks.appendChild(tip);

  // Legend
  const legend = document.createElement('div');
  legend.className = 'km-map-legend';
  legend.setAttribute('data-occluder', '');
  legend.setAttribute('role', 'group');
  legend.innerHTML =
    '<ul><li data-key="hero"><span class="km-lg-sw km-lg-sw--hero" aria-hidden="true"></span><span data-lg="hero"></span></li>' +
    '<li data-key="regional"><span class="km-lg-sw km-lg-sw--regional" aria-hidden="true"></span><span data-lg="regional"></span></li></ul>' +
    (mines.length
      ? '<div class="km-lg-cluster"><ul>' +
        `<li data-key="mines"><span class="km-lg-sw km-lg-sw--mine" aria-hidden="true">${MINE_GLYPH}</span><span><span data-lg="mines"></span><span class="km-lg-approx" data-lg="approx"></span></span></li>` +
        '<li data-key="haul"><span class="km-lg-sw km-lg-sw--haul" aria-hidden="true"></span><span data-lg="haul"></span></li></ul></div>'
      : '') +
    '<p class="km-map-legend-note" hidden></p>';
  section.appendChild(legend);
  const legendNote = legend.querySelector('.km-map-legend-note');

  let lastProject = null;
  let lastZoom = 0;
  let openId = null;
  let tipTimer = 0;
  let tipFor = null;
  let occCache = null;

  // ---- text -----------------------------------------------------------------------------

  const setText = () => {
    const lang = state.lang;
    for (const s of siteEls.values()) {
      const name = pick(s.f.name, lang);
      const region = pick(s.f.region, lang);
      if (s.f.role === 'hero') {
        s.btn.setAttribute('aria-label', t('map.hero.aria', { name }));
      } else {
        s.label.textContent = name;
        s.btn.setAttribute('aria-label', t('map.regional.aria', { name, region }));
      }
    }
    if (heroFeat) {
      heroCard.querySelector('.km-card-title').textContent = pick(heroFeat.name, lang);
      heroCard.querySelector('.km-card-live').textContent = t('map.hero.live');
      heroCta.querySelector('span').textContent = t('map.hero.cta');
    }
    card.querySelector('.km-card-close').setAttribute('aria-label', t('map.card.close'));
    card.querySelector('.km-card-close').setAttribute('title', t('map.card.close'));
    const [st1, st2] = String(t('map.card.status')).split(' · ');
    const stEls = card.querySelectorAll('.km-card-status span');
    stEls[0].textContent = st1 || '';
    stEls[1].textContent = st2 ? st2.charAt(0).toLocaleUpperCase(lang) + st2.slice(1) : '';
    card.querySelector('[data-fly-hero] span').textContent = t('map.card.fly_hero');
    if (openId) fillCard(openId);
    for (const me of mineEls.values()) {
      me.el.querySelector('.km-mine-name').textContent = pick(me.m.name, lang);
      me.el.querySelector('.km-mine-note').textContent = me.m.approx ? `\u00a0· ${t('map.mine.approx')}` : '';
      me.el.setAttribute('title', pick(me.m.note, lang));
    }
    if (dirEl) dirEl.textContent = t('map.cluster.local');
    legend.setAttribute('aria-label', t('map.legend.aria'));
    const lg = (k, v) => {
      const n = legend.querySelector(`[data-lg="${k}"]`);
      if (n) n.textContent = v;
    };
    lg('hero', t('map.legend.hero'));
    lg('regional', t('map.legend.regional'));
    lg('mines', t('map.legend.mines'));
    lg('approx', `\u00a0· ${t('map.mine.approx')}`);
    lg('haul', t('map.legend.haul'));
    if (state.offlineNote) legendNote.textContent = t('map.offline');
    tip.querySelector('.km-map-tip-hint > span').textContent = t('map.tip.hint');
  };

  const measure = () => {
    for (const s of siteEls.values()) {
      if (s.label) s.size = { w: s.label.offsetWidth || 0, h: s.label.offsetHeight || 0 };
    }
    for (const me of mineEls.values()) {
      const lab = me.el.querySelector('.km-mine-label');
      me.size = { w: lab?.offsetWidth || 0, h: lab?.offsetHeight || 0 };
    }
    state.heroCardSize = { w: heroCard.offsetWidth || 220, h: heroCard.offsetHeight || 100 };
    state.dirSize = dirEl ? { w: dirEl.offsetWidth || 180, h: dirEl.offsetHeight || 40 } : { w: 0, h: 0 };
  };

  const placeLegend = () => {
    const base = section.querySelector('#km-map-basemap');
    if (!base) return;
    const s = section.getBoundingClientRect();
    const b = base.getBoundingClientRect();
    if (!b.height) return;
    legend.style.top = `${Math.round(b.bottom - s.top + 8)}px`;
    legend.style.left = `${Math.round(b.left - s.left)}px`;
  };

  // ---- layout (shared with the camera solver) -----------------------------------------------

  /**
   * Screen layout for a projection. `include`: 'all' (render), 'overview' (5 plants and the
   * hero card) or 'cluster' (hero, mines, direction note). Returns positioned items with
   * footprint rects in container px.
   */
  const layout = (project, { include = 'all', free = null } = {}) => {
    const items = [];
    const right = free ? free.r : (container.clientWidth || 1200) - 12;
    const leftEdge = free ? free.l : 12;
    const heroPt = heroFeat ? project(heroFeat.coords) : null;
    const wantPlants = include === 'all' || include === 'overview';
    const wantCluster = include === 'all' || include === 'cluster';
    for (const s of siteEls.values()) {
      if (s.f.role !== 'hero' && !wantPlants) continue;
      const p = s.f.role === 'hero' ? heroPt : project(s.f.coords);
      if (s.f.role === 'hero') {
        const cw = state.heroCardSize?.w || 220;
        const ch = state.heroCardSize?.h || 100;
        const withCard = true;
        const rect = {
          l: p.x - Math.max(HERO_RING + 2, withCard ? cw / 2 : 0),
          r: p.x + Math.max(HERO_RING + 2, withCard ? cw / 2 : 0),
          t: p.y - HERO_RING - 2,
          b: withCard ? p.y + CARD_GAP + ch : p.y + HERO_RING + 2,
        };
        items.push({ kind: 'site', id: s.f.id, x: p.x, y: p.y, side: 'center', rect });
      } else {
        const lw = s.size.w || 120;
        const half = Math.max(13, (s.size.h || 20) / 2 + 2);
        const fitsRight = p.x + 13 + 8 + lw <= right;
        const fitsLeft = p.x - 13 - 8 - lw >= leftEdge;
        const side = fitsRight || !fitsLeft ? 'right' : 'left';
        const rect = side === 'right' ? { l: p.x - 13, r: p.x + 13 + 8 + lw, t: p.y - half, b: p.y + half } : { l: p.x - 13 - 8 - lw, r: p.x + 13, t: p.y - half, b: p.y + half };
        items.push({ kind: 'site', id: s.f.id, x: p.x, y: p.y, side, rect });
      }
    }
    if (wantCluster && heroPt) {
      for (const me of mineEls.values()) {
        const p0 = project(me.m.coords);
        let x = p0.x;
        let y = p0.y;
        const dx = x - heroPt.x;
        const dy = y - heroPt.y;
        const d = Math.hypot(dx, dy);
        let displaced = false;
        if (d < MINE_MIN_DIST) {
          const ux = d > 0.5 ? dx / d : Math.SQRT1_2;
          const uy = d > 0.5 ? dy / d : -Math.SQRT1_2;
          x = heroPt.x + ux * MINE_MIN_DIST;
          y = heroPt.y + uy * MINE_MIN_DIST;
          displaced = true;
        }
        const lw = me.size.w || 150;
        const half = Math.max(10, (me.size.h || 20) / 2);
        // The label reads away from the plant, so the haul arc leaves the glyph unobstructed;
        // when that side has no room it sits above the glyph.
        let side = x < heroPt.x - 4 ? 'left' : 'right';
        if (side === 'left' && x - 15 - lw < leftEdge) side = 'top';
        if (side === 'right' && x + 15 + lw > right) side = 'top';
        const lh = me.size.h || 20;
        const rect = side === 'right'
          ? { l: x - 10, r: x + 9 + 6 + lw, t: y - half, b: y + half }
          : side === 'left'
            ? { l: x - 9 - 6 - lw, r: x + 10, t: y - half, b: y + half }
            : { l: x - lw / 2, r: x + lw / 2, t: y - 9 - 4 - lh, b: y + 10 };
        items.push({ kind: 'mine', id: me.m.id, x, y, x0: p0.x, y0: p0.y, displaced, side, rect });
      }
      // Compact screens in the tour: the showcase dock already tells the local-processing story.
      const compactTour = state.tourMode && (container.clientWidth || 1200) <= 600;
      if (dirEl && !compactTour) {
        const w = state.dirSize?.w || 280;
        const h = state.dirSize?.h || 24;
        const top = heroPt.y + CARD_GAP + (state.heroCardSize?.h || 100) + LOCAL_GAP;
        items.push({ kind: 'dir', id: 'local', x: heroPt.x, y: top, rect: { l: heroPt.x - w / 2, r: heroPt.x + w / 2, t: top, b: top + h } });
      }
    }
    return items;
  };

  // ---- render ---------------------------------------------------------------------------

  const occluders = () => {
    if (!occCache) {
      const box = container.getBoundingClientRect();
      occCache = occluderRects()
        .filter(({ el }) => el !== legend && !el.closest?.('#km-map-basemap'))
        .map(({ r }) => ({ l: r.left - box.left, t: r.top - box.top, r: r.right - box.left, b: r.bottom - box.top }));
    }
    return occCache;
  };
  const hitsOccluder = (x, y, pad = 6) => occluders().some((r) => x >= r.l - pad && x <= r.r + pad && y >= r.t - pad && y <= r.b + pad);

  const render = (project, zoom = lastZoom) => {
    if (!project) return;
    lastProject = project;
    lastZoom = zoom;
    const alpha = Math.max(0, Math.min(1, (zoom - CLUSTER_TIER_ZOOM) / 0.5));
    const shown = alpha > 0.01 ? 'true' : 'false';
    const fade = (el) => {
      const o = alpha >= 1 ? '' : alpha.toFixed(3);
      if (el.style.opacity !== o) el.style.opacity = o;
      if (el.dataset.shown !== shown) el.dataset.shown = shown;
    };
    for (const me of mineEls.values()) fade(me.anchor);
    if (dirAnchor) fade(dirAnchor);
    const w = container.clientWidth || 1200;
    const h = container.clientHeight || 800;
    const items = layout(project, { include: 'all' });
    let svg = '';
    const heroItem = items.find((i) => i.kind === 'site' && i.id === heroFeat?.id);
    for (const it of items) {
      if (it.kind === 'site') {
        const s = siteEls.get(it.id);
        s.anchor.style.transform = `translate3d(${Math.round(it.x)}px, ${Math.round(it.y)}px, 0)`;
        if (s.btn.dataset.side !== it.side && it.side !== 'center') s.btn.dataset.side = it.side;
        const off = it.x < -40 || it.y < -40 || it.x > w + 40 || it.y > h + 40;
        const culled = off || hitsOccluder(it.x, it.y, it.side === 'center' ? 6 : 16) ? 'true' : 'false';
        if (s.anchor.dataset.culled !== culled) s.anchor.dataset.culled = culled;
        if (s.f.role === 'hero') {
          heroAnchor.style.transform = `translate3d(${Math.round(it.x)}px, ${Math.round(it.y + CARD_GAP)}px, 0)`;
          if (heroAnchor.dataset.culled !== culled) heroAnchor.dataset.culled = culled;
        }
        if (openId === it.id) placeCard(it, w, h);
      } else if (it.kind === 'mine') {
        const me = mineEls.get(it.id);
        me.anchor.style.transform = `translate3d(${Math.round(it.x)}px, ${Math.round(it.y)}px, 0)`;
        if (me.el.dataset.side !== it.side) me.el.dataset.side = it.side;
        const culled = hitsOccluder(it.x, it.y) ? 'true' : 'false';
        if (me.anchor.dataset.culled !== culled) me.anchor.dataset.culled = culled;
        if (it.displaced) {
          svg += `<g class="km-haul"><line x1="${it.x0.toFixed(1)}" y1="${it.y0.toFixed(1)}" x2="${it.x.toFixed(1)}" y2="${it.y.toFixed(1)}" stroke="#7d5420" stroke-width="1" stroke-opacity=".7"/></g>`;
        }
      } else if (it.kind === 'dir') {
        dirAnchor.style.transform = `translate3d(${Math.round(it.x)}px, ${Math.round(it.y)}px, 0)`;
        const culled = hitsOccluder(it.x, it.y + 8, 2) ? 'true' : 'false';
        if (dirAnchor.dataset.culled !== culled) dirAnchor.dataset.culled = culled;
      }
    }
    // Haul arcs: mine glyph -> hero ring, bowed to the side away from the hero card.
    if (heroItem) {
      for (const hl of hauls) {
        const from = items.find((i) => i.kind === 'mine' && i.id === hl.from);
        if (!from || hl.to !== heroItem.id) continue;
        const dx = heroItem.x - from.x;
        const dy = heroItem.y - from.y;
        const d = Math.hypot(dx, dy);
        if (d < HERO_RING + 14) continue;
        const ux = dx / d;
        const uy = dy / d;
        const sx = from.x + ux * 11;
        const sy = from.y + uy * 11;
        const ex = heroItem.x - ux * (HERO_RING + 3);
        const ey = heroItem.y - uy * (HERO_RING + 3);
        // Normal pointing "up" on screen so the arc clears the card below the hero.
        let nx = -uy;
        let ny = ux;
        if (ny > 0) {
          nx = -nx;
          ny = -ny;
        }
        const bow = Math.min(60, d * 0.16);
        const cx = (sx + ex) / 2 + nx * bow;
        const cy = (sy + ey) / 2 + ny * bow;
        const path = `M${sx.toFixed(1)},${sy.toFixed(1)}Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
        // Small arrowhead at the plant end, along the curve tangent.
        let tx = ex - cx;
        let ty = ey - cy;
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl;
        ty /= tl;
        const head = `M${(ex - tx * 6 - ty * 3.5).toFixed(1)},${(ey - ty * 6 + tx * 3.5).toFixed(1)}L${ex.toFixed(1)},${ey.toFixed(1)}L${(ex - tx * 6 + ty * 3.5).toFixed(1)},${(ey - ty * 6 - tx * 3.5).toFixed(1)}`;
        svg +=
          `<g class="km-haul" data-haul="${hl.id || hl.from}" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
          `<path d="${path}" stroke="#fbfaf6" stroke-width="4" stroke-opacity=".75"/>` +
          `<path d="${path}" stroke="#7d5420" stroke-width="1.75" stroke-dasharray="5 4"/>` +
          `<path d="${head}" stroke="#7d5420" stroke-width="1.5"/></g>`;
      }
    }
    lines.setAttribute('viewBox', `0 0 ${w} ${h}`);
    lines.innerHTML = alpha > 0.01 ? `<g opacity="${alpha.toFixed(3)}">${svg}</g>` : '';
    if (tipFor) placeTip(tipFor);
  };

  // ---- regional card --------------------------------------------------------------------------

  const placeCard = (it, w, h) => {
    const cw = card.offsetWidth || 264;
    const ch = card.offsetHeight || 160;
    const region = framingRegion(container, { tourMode: state.tourMode });
    const top = Math.max(region.free.t - FRAME_GAP + 8, 12);
    const bottom = Math.min(region.free.b + FRAME_GAP - 8, h - 12);
    let x = it.x + 18;
    if (x + cw > w - 12) x = it.x - 18 - cw;
    x = Math.max(12, Math.min(w - 12 - cw, x));
    let y = it.y - 28;
    y = Math.max(top, Math.min(bottom - ch, y));
    cardAnchor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  };

  const fillCard = (id) => {
    const f = byId.get(id);
    if (!f) return;
    card.querySelector('.km-card-title').textContent = pick(f.name, state.lang);
    card.querySelector('.km-card-region').textContent = pick(f.region, state.lang);
  };

  const showCard = (id, { focus = false } = {}) => {
    hideTip();
    const prev = openId;
    if (prev && siteEls.get(prev)) siteEls.get(prev).btn.setAttribute('aria-expanded', 'false');
    const f = id ? byId.get(id) : null;
    if (!f || f.role === 'hero') {
      openId = null;
      card.hidden = true;
      card.removeAttribute('data-site-id');
      return;
    }
    openId = id;
    fillCard(id);
    card.dataset.siteId = id;
    card.hidden = false;
    siteEls.get(id).btn.setAttribute('aria-expanded', 'true');
    if (lastProject) render(lastProject);
    if (focus) card.querySelector(state.tourMode ? '.km-card-close' : '[data-fly-hero]')?.focus({ preventScroll: true });
  };

  // ---- tip --------------------------------------------------------------------------------------

  const placeTip = (id) => {
    const s = siteEls.get(id);
    if (!s || !lastProject) return;
    const p = lastProject(s.f.coords);
    const w = container.clientWidth || 1200;
    const tw = tip.offsetWidth || 180;
    const th = tip.offsetHeight || 40;
    let x = p.x - tw / 2;
    x = Math.max(12, Math.min(w - 12 - tw, x));
    let y = p.y - 18 - th;
    if (y < 12) y = p.y + 18;
    tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  };

  function hideTip() {
    clearTimeout(tipTimer);
    tipFor = null;
    if (tip.dataset.visible !== 'false') tip.dataset.visible = 'false';
  }

  const showTip = (id) => {
    if (state.tourMode || openId === id || state.moving) return;
    const s = siteEls.get(id);
    if (!s) return;
    tip.querySelector('.km-map-tip-text').textContent = pick(s.f.region, state.lang);
    tipFor = id;
    placeTip(id);
    tip.dataset.visible = 'true';
  };

  // ---- events ---------------------------------------------------------------------------------

  for (const s of siteEls.values()) {
    s.btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      hideTip();
      if (s.f.role === 'hero') {
        onEnterPlant?.(s.f.id);
        return;
      }
      showCard(openId === s.f.id ? null : s.f.id, { focus: ev.detail === 0 });
    });
    if (s.f.role !== 'hero') {
      s.btn.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType !== 'mouse') return;
        clearTimeout(tipTimer);
        tipTimer = setTimeout(() => showTip(s.f.id), 90);
      });
      s.btn.addEventListener('pointerleave', () => hideTip());
    }
  }
  heroCta.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (heroFeat) onEnterPlant?.(heroFeat.id);
  });
  card.querySelector('.km-card-close').addEventListener('click', (ev) => {
    ev.stopPropagation();
    const id = openId;
    showCard(null);
    if (id) siteEls.get(id)?.btn.focus({ preventScroll: true });
  });
  card.querySelector('[data-fly-hero]').addEventListener('click', (ev) => {
    ev.stopPropagation();
    showCard(null);
    onFlyHero?.();
  });
  card.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  heroCard.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  const onKey = (ev) => {
    if (ev.key !== 'Escape' || !openId) return;
    const id = openId;
    showCard(null);
    siteEls.get(id)?.btn.focus({ preventScroll: true });
    ev.stopPropagation();
  };
  container.addEventListener('keydown', onKey);

  setText();
  measure();
  placeLegend();
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      measure();
      placeLegend();
      if (lastProject) render(lastProject);
    }, () => null);
  }

  return {
    heroFeat,
    layout,
    render,
    measure,
    placeLegend,
    showCard,
    hideTip,
    get openId() {
      return openId;
    },
    invalidateOccluders() {
      occCache = null;
    },
    setLang() {
      setText();
      measure();
      placeLegend();
      if (lastProject) render(lastProject);
    },
    setTier(tier) {
      if (section.dataset.zoomTier !== tier) section.dataset.zoomTier = tier;
    },
    setTourMode(active) {
      section.dataset.tour = active ? 'on' : 'off';
      showCard(null);
      hideTip();
      measure();
      if (lastProject) render(lastProject);
    },
    setOfflineNote(on) {
      state.offlineNote = Boolean(on);
      legendNote.hidden = !on;
      legendNote.textContent = on ? t('map.offline') : '';
    },
    setDiving(on) {
      if (on) section.dataset.diving = 'true';
      else delete section.dataset.diving;
    },
    arrive() {
      const hero = heroFeat ? siteEls.get(heroFeat.id)?.btn : null;
      if (!hero || reducedMotion()) return;
      hero.dataset.arrive = 'false';
      void hero.offsetWidth;
      hero.dataset.arrive = 'true';
    },
    attention() {
      if (reducedMotion()) return;
      heroCard.dataset.attention = 'false';
      void heroCard.offsetWidth;
      heroCard.dataset.attention = 'true';
    },
    focusHeroCta() {
      if (!state.tourMode) heroCta.focus({ preventScroll: true });
    },
    heroPoint() {
      if (!heroFeat || !lastProject) return null;
      return lastProject(heroFeat.coords);
    },
    sitesMounted: () => siteEls.size > 0,
    dispose() {
      clearTimeout(tipTimer);
      container.removeEventListener('keydown', onKey);
      lines.remove();
      marks.remove();
      legend.remove();
      delete section.dataset.zoomTier;
      delete section.dataset.diving;
      delete section.dataset.tour;
    },
  };
}

// ---- MapLibre renderer --------------------------------------------------------------------

// Relief stays on as an underlay beneath satellite, so a slow or missing satellite tile shows
// shaded relief instead of a paper-coloured hole.
const basemapVisible = (id, basemap) => (id === basemap || id === 'relief' ? 'visible' : 'none');

function buildStyle(outline, pal, basemap) {
  const vis = (id) => basemapVisible(id, basemap);
  const sources = {
    grid: { type: 'geojson', data: graticule() },
    relief: { type: 'raster', tiles: [extUrl(TILE_URLS.relief)], tileSize: 256, maxzoom: 13, attribution: ATTRIBUTION },
    satellite: { type: 'raster', tiles: [extUrl(TILE_URLS.satellite)], tileSize: 256, maxzoom: 17, attribution: ATTRIBUTION },
  };
  const layers = [
    { id: 'paper', type: 'background', paint: { 'background-color': pal.paper } },
    {
      id: 'grid', type: 'line', source: 'grid',
      paint: { 'line-color': pal.rule, 'line-width': ['case', ['get', 'major'], 0.9, 0.5], 'line-opacity': 0.9 },
    },
    {
      id: 'relief', type: 'raster', source: 'relief', layout: { visibility: vis('relief') },
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.62, 9, 0.86], 'raster-saturation': -0.55, 'raster-contrast': ['interpolate', ['linear'], ['zoom'], 5, -0.05, 9, 0.1], 'raster-brightness-min': 0.22, 'raster-fade-duration': 0 },
    },
    {
      id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: vis('satellite') },
      paint: { 'raster-saturation': -0.2, 'raster-contrast': 0.04, 'raster-brightness-max': 0.94, 'raster-fade-duration': 0 },
    },
  ];
  if (outline) {
    sources.kz = { type: 'geojson', data: outline };
    layers.push(...outlineLayers(pal, basemap));
  }
  return { version: 8, sources, layers };
}

// The national outline is a light-weight generalised polygon: right at national scale, too coarse for
// the Shu cluster close-up, so it fades out as the camera dives below zoom ~6.4 (the relief carries
// the geography there).
const OUTLINE_FADE = (value) => ['interpolate', ['linear'], ['zoom'], 6.2, value, 7.2, 0];
const maskOpacity = (basemap) => OUTLINE_FADE(basemap === 'satellite' ? 0.45 : 0.62);

function outlineLayers(pal, basemap) {
  return [
    {
      id: 'kz-mask', type: 'fill', source: 'kz', filter: ['==', ['get', 'role'], 'mask'],
      paint: { 'fill-color': pal.paper, 'fill-opacity': maskOpacity(basemap) },
    },
    {
      id: 'kz-border-halo', type: 'line', source: 'kz', filter: ['==', ['get', 'role'], 'border'],
      paint: { 'line-color': pal.paperRaised, 'line-width': 4, 'line-opacity': OUTLINE_FADE(0.8) },
    },
    {
      id: 'kz-border', type: 'line', source: 'kz', filter: ['==', ['get', 'role'], 'border'],
      paint: { 'line-color': pal.ink2, 'line-width': 1.3, 'line-opacity': OUTLINE_FADE(1) },
    },
  ];
}

const ZERO_PAD = { top: 0, bottom: 0, left: 0, right: 0 };

async function createMapLibre(opts, state, hooks) {
  const { container, section, data, t, onEnterPlant } = opts;
  const gl = window.maplibregl;
  if (!gl || typeof gl.Map !== 'function') throw new Error('maplibre unavailable');
  // No separate WebGL probe: under software GL each extra context costs ~1 s. MapLibre's own
  // constructor throws "Failed to initialize WebGL" when there is none, which selects the sheet.
  registerExternalTileProtocol(gl);
  // The national outline is a same-origin file, but a busy server can hold it for seconds:
  // the map never waits for it. Its layers join the style when it arrives.
  let extremes = KZ_EXTREMES;
  const pal = palette();
  const host = document.createElement('div');
  host.className = 'km-map-gl';
  container.appendChild(host);

  let map;
  try {
    map = new gl.Map({
      container: host,
      style: buildStyle(null, pal, state.basemap),
      bounds: [[66, 42.5], [77, 51]],
      pitch: OVERVIEW_CAM.pitch,
      bearing: OVERVIEW_CAM.bearing,
      maxPitch: 60,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      attributionControl: { compact: true },
      dragRotate: true,
      pitchWithRotate: true,
      fadeDuration: 0,
      renderWorldCopies: false,
      cooperativeGestures: false,
    });
  } catch (err) {
    host.remove();
    throw err;
  }
  map.on('error', () => {}); // tile / network errors are expected offline; never log

  const status = { loaded: false, idle: false, styled: false, lost: false, removed: false };
  let outlineData = null;
  const addOutline = () => {
    if (status.removed || !outlineData || !status.styled || map.getSource('kz')) return;
    try {
      map.addSource('kz', { type: 'geojson', data: outlineData });
      for (const layer of outlineLayers(pal, state.basemap)) map.addLayer(layer);
    } catch {
      /* style not ready yet: retried on the next styledata */
    }
  };
  map.on('styledata', () => {
    status.styled = true;
    addOutline();
  });
  loadOutline().then((outline) => {
    if (!outline || status.removed) return;
    outlineData = outline;
    extremes = extremePoints(outline);
    addOutline();
  });
  map.once('load', () => {
    status.loaded = true;
  });
  map.on('webglcontextlost', () => {
    status.lost = true;
    if (!status.loaded) hooks.onFatal?.('webglcontextlost');
  });

  // Tile health: paper grid stays visible; rasters are reported unavailable if none arrive.
  container.dataset.tiles = 'pending';
  const tileListener = (ok) => {
    if (ok && container.dataset.tiles !== 'ok') container.dataset.tiles = 'ok';
  };
  extTiles.listeners.add(tileListener);
  if (extTiles.ok > 0) container.dataset.tiles = 'ok';
  if (!extTiles.ready) {
    map.on('sourcedata', (e) => {
      if (BASEMAPS.includes(e.sourceId) && e.isSourceLoaded) container.dataset.tiles = 'ok';
    });
  }
  const tileTimer = setTimeout(() => {
    if (container.dataset.tiles !== 'ok') container.dataset.tiles = 'unavailable';
  }, TILE_GRACE_MS);

  const flyHero = () => controller.flyToCluster({ animate: true }).then(() => {
    overlay.attention();
    overlay.focusHeroCta();
  });
  const overlay = createOverlay({ container, section, data, t, state, onEnterPlant, onFlyHero: flyHero });
  const project = (ll) => map.project(ll);
  const tierOf = (z) => (z >= CLUSTER_TIER_ZOOM ? 'cluster' : 'national');
  const sync = () => {
    const z = map.getZoom();
    overlay.setTier(tierOf(z));
    overlay.render(project, z);
  };
  map.on('move', sync);
  map.on('movestart', (e) => {
    if (e?.originalEvent) hooks.onUserMove?.();
    state.moving = true;
    overlay.hideTip();
    overlay.invalidateOccluders();
  });
  map.on('zoomstart', () => overlay.hideTip());
  map.on('moveend', () => {
    state.moving = false;
    overlay.invalidateOccluders();
    sync();
  });
  map.on('click', () => overlay.showCard(null));
  map.on('dragstart', () => overlay.showCard(null));

  // ---- camera solver adapter ---------------------------------------------------------------
  const cloneTr = (cam) => {
    const tr = map.transform.clone();
    tr.padding = ZERO_PAD;
    tr.pitch = cam.pitch;
    tr.bearing = cam.bearing;
    tr.zoom = cam.zoom;
    tr.center = new gl.LngLat(cam.center[0], cam.center[1]);
    return tr;
  };
  const adapter = {
    projector(cam) {
      const tr = cloneTr(cam);
      return (ll) => {
        const p = tr.locationPoint(new gl.LngLat(ll[0], ll[1]));
        return { x: p.x, y: p.y };
      };
    },
    shift(cam, dx, dy) {
      const tr = cloneTr(cam);
      const ll = tr.pointLocation(new gl.Point(tr.width / 2 + dx, tr.height / 2 + dy));
      return { ...cam, center: [ll.lng, ll.lat] };
    },
    zoomOf: (cam) => cam.zoom,
    withZoom: (cam, zoom) => ({ ...cam, zoom }),
  };

  const solve = (include, base, zRange, extraPoints = []) => {
    const region = framingRegion(container, { tourMode: state.tourMode });
    const pts = include === 'cluster'
      ? [overlay.heroFeat?.coords, ...data.mines.map((m) => m.coords)].filter(Boolean)
      : data.feats.map((f) => f.coords);
    const lon = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const cam0 = { center: [lon, lat], zoom: include === 'cluster' ? 8.6 : 4.6, pitch: base.pitch, bearing: base.bearing };
    const footprints = (proj) => {
      const items = overlay.layout(proj, { include, free: region.free });
      for (const ll of extraPoints) {
        const p = proj(ll);
        items.push({ x: p.x, y: p.y, rect: { l: p.x, r: p.x, t: p.y, b: p.y } });
      }
      return items;
    };
    let best = null;
    for (const free of freeCandidates(region)) {
      let cam;
      try {
        cam = solveCamera(adapter, cam0, footprints, free, zRange);
      } catch {
        cam = null;
      }
      if (cam && (!best || cam.zoom > best.zoom)) best = cam;
    }
    return best || cam0;
  };

  const overviewCamera = () => {
    const plants = solve('overview', OVERVIEW_CAM, [MIN_ZOOM, 6.2]);
    // Show the whole country when that costs little; otherwise frame the plants.
    const country = solve('overview', OVERVIEW_CAM, [MIN_ZOOM, 6.2], extremes);
    return country.zoom >= plants.zoom - COUNTRY_ZOOM_SLACK && country.zoom >= COUNTRY_MIN_ZOOM ? country : plants;
  };
  const clusterCamera = () => solve('cluster', CLUSTER_CAM, (container.clientWidth || 1200) <= 600 ? CLUSTER_ZOOM_RANGE_COMPACT : CLUSTER_ZOOM_RANGE);

  let pendingMove = null;
  const move = (cam, { animate = true, duration = 1600, kind = 'fly', easing = EASE.cinematic } = {}) =>
    new Promise((resolve) => {
      if (pendingMove) pendingMove();
      overlay.hideTip();
      const target = { center: cam.center, zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, padding: ZERO_PAD };
      if (!animate || reducedMotion() || duration <= 0) {
        pendingMove = null;
        map.jumpTo(target);
        sync();
        resolve();
        return;
      }
      let timer = 0;
      const done = () => {
        if (pendingMove !== done) return;
        pendingMove = null;
        clearTimeout(timer);
        map.off('moveend', onEnd);
        resolve();
      };
      const onEnd = () => done();
      pendingMove = done;
      timer = setTimeout(done, duration + 1200);
      map.on('moveend', onEnd);
      if (kind === 'ease') map.easeTo({ ...target, duration, easing, essential: true });
      else map.flyTo({ ...target, duration, easing, curve: 1.42, essential: true });
    });

  map.jumpTo({ ...overviewCamera(), padding: ZERO_PAD });
  sync();

  const controller = {
    kind: 'maplibre',
    map,
    isAlive: () => status.styled || status.loaded,
    setBasemap(name) {
      if (!BASEMAPS.includes(name)) return;
      state.basemap = name;
      for (const id of BASEMAPS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', basemapVisible(id, name));
      }
      if (map.getLayer('kz-mask')) map.setPaintProperty('kz-mask', 'fill-opacity', maskOpacity(name));
    },
    waitUntilReady({ timeout = READY_TIMEOUT_MS } = {}) {
      return new Promise((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          map.off('idle', onIdle);
          map.off('load', onLoad);
          let tilesLoaded = false;
          try {
            tilesLoaded = status.loaded && map.areTilesLoaded() && container.dataset.tiles === 'ok';
          } catch {
            tilesLoaded = false;
          }
          resolve({ mode: 'maplibre', tilesLoaded, sitesMounted: overlay.sitesMounted() });
        };
        const onIdle = () => {
          if (status.loaded) finish();
        };
        const onLoad = () => {
          try {
            if (map.areTilesLoaded()) finish();
          } catch {
            /* wait for idle */
          }
        };
        const timer = setTimeout(finish, Math.max(0, timeout));
        map.on('idle', onIdle);
        map.on('load', onLoad);
        try {
          if (status.loaded && map.areTilesLoaded() && !map.isMoving()) finish();
        } catch {
          /* wait for events */
        }
      });
    },
    whenIdle({ timeout = 15000 } = {}) {
      return new Promise((resolve) => {
        let finished = false;
        const finish = (idle) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          map.off('idle', onIdle);
          let tilesLoaded = false;
          try {
            tilesLoaded = map.areTilesLoaded();
          } catch {
            tilesLoaded = false;
          }
          resolve({ idle, tilesLoaded });
        };
        const onIdle = () => finish(true);
        const timer = setTimeout(() => finish(false), timeout);
        map.on('idle', onIdle);
        try {
          if (map.loaded() && map.areTilesLoaded() && !map.isMoving()) finish(true);
          else map.triggerRepaint();
        } catch {
          /* wait for the idle event */
        }
      });
    },
    flyToOverview({ animate = true, durationMs = DUR.overview } = {}) {
      overlay.setDiving(false);
      overlay.showCard(null);
      overlay.invalidateOccluders();
      return move(overviewCamera(), { animate, duration: durationMs });
    },
    flyToCluster({ animate = true, durationMs = DUR.cluster } = {}) {
      overlay.setDiving(false);
      overlay.showCard(null);
      overlay.invalidateOccluders();
      return move(clusterCamera(), { animate, duration: durationMs }).then(() => {
        if (animate) overlay.arrive();
      });
    },
    flyDiveIntoPlant({ durationMs = DUR.dive, onProgress } = {}) {
      const hero = overlay.heroFeat;
      overlay.showCard(null);
      overlay.hideTip();
      if (!hero) {
        onProgress?.(1);
        return Promise.resolve();
      }
      overlay.setDiving(true);
      const z0 = map.getZoom();
      const target = {
        center: hero.coords,
        zoom: Math.min(MAX_ZOOM - 0.2, Math.max(z0 + 2.6, 11.4)),
        pitch: 60,
        bearing: map.getBearing() - 10,
        padding: ZERO_PAD,
      };
      if (reducedMotion() || durationMs <= 0) {
        map.jumpTo(target);
        sync();
        onProgress?.(1);
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        if (pendingMove) pendingMove();
        pendingMove = null;
        const t0 = performance.now();
        let raf = 0;
        let ended = false;
        const end = () => {
          if (ended) return;
          ended = true;
          cancelAnimationFrame(raf);
          onProgress?.(1);
          resolve();
        };
        const tick = (now) => {
          const p = Math.min(1, (now - t0) / durationMs);
          if (p < 1) {
            onProgress?.(p);
            raf = requestAnimationFrame(tick);
          } else end();
        };
        map.easeTo({ ...target, duration: durationMs, easing: DIVE_EASE, essential: true });
        raf = requestAnimationFrame(tick);
        setTimeout(end, durationMs + 600);
      });
    },
    getHeroScreenPoint() {
      const p = overlay.heroPoint();
      if (!p) return null;
      const box = container.getBoundingClientRect();
      return { x: box.left + p.x, y: box.top + p.y };
    },
    showRegionalCard(siteId) {
      overlay.showCard(siteId || null);
    },
    frameSites(o) {
      return controller.flyToOverview(o);
    },
    focusSite(siteId, { animate = true } = {}) {
      if (siteId === HERO_ID) return controller.flyToCluster({ animate });
      const f = data.feats.find((x) => x.id === siteId);
      if (!f) return Promise.resolve();
      return move({ center: f.coords, zoom: Math.max(map.getZoom(), 5.4), pitch: OVERVIEW_CAM.pitch, bearing: OVERVIEW_CAM.bearing },
        { animate, duration: DUR.camera, kind: 'ease' }).then(() => overlay.showCard(siteId));
    },
    setTourMode(active) {
      state.tourMode = Boolean(active);
      overlay.setTourMode(state.tourMode);
    },
    setLang(lang) {
      state.lang = lang;
      overlay.setLang();
    },
    resize() {
      map.resize();
      overlay.invalidateOccluders();
      overlay.measure();
      overlay.placeLegend();
      sync();
    },
    dispose() {
      clearTimeout(tileTimer);
      status.removed = true;
      extTiles.listeners.delete(tileListener);
      overlay.dispose();
      try {
        map.remove();
      } catch {
        /* ignore */
      }
      host.remove();
    },
  };
  return controller;
}

// ---- offline paper renderer ---------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
const OFF_K = Math.cos((47.5 * Math.PI) / 180);
const offX = (lon) => (lon - 46) * OFF_K;
const offY = (lat) => 56 - lat;
// Camera scale `s` = px per base unit (1 degree of latitude); zoom mirrors web-mercator zoom
// at the sheet's mid-latitude, so tiers and zoom ranges match the MapLibre renderer.
const zoomFromScale = (s) => Math.log2((s * OFF_K * 360) / 512);
const scaleFromZoom = (z) => (512 * 2 ** z) / 360 / OFF_K;

async function createOffline(opts, state) {
  const { container, section, data, t, onEnterPlant } = opts;
  let extremes = KZ_EXTREMES;
  const pal = palette();
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'km-map-offline');
  svg.setAttribute('aria-hidden', 'true');
  container.appendChild(svg);
  container.dataset.tiles = 'offline';

  // Static sheet in base coordinates; the camera is one group transform.
  const path = (ring) => ring.map((pt, i) => `${i ? 'L' : 'M'}${offX(pt[0]).toFixed(3)},${offY(pt[1]).toFixed(3)}`).join('') + 'Z';
  let grid = '';
  for (const g of graticule().features) {
    const dd = g.geometry.coordinates.map((pt, i) => `${i ? 'L' : 'M'}${offX(pt[0]).toFixed(3)},${offY(pt[1]).toFixed(3)}`).join('');
    grid += `<path d="${dd}" fill="none" stroke="${pal.rule}" stroke-width="${g.properties.major ? 0.9 : 0.5}" vector-effect="non-scaling-stroke"/>`;
  }
  let inner = '';
  for (let lon = 46; lon <= 88; lon += 1) {
    inner += `<line x1="${offX(lon).toFixed(3)}" y1="${offY(40)}" x2="${offX(lon).toFixed(3)}" y2="${offY(56)}"/>`;
  }
  for (let lat = 40; lat <= 56; lat += 1) {
    inner += `<line x1="${offX(46).toFixed(3)}" y1="${offY(lat)}" x2="${offX(88).toFixed(3)}" y2="${offY(lat)}"/>`;
  }
  const sheet = (outline) => {
    const d = borderRings(outline).map(path).join('');
    return `<rect class="km-off-bg" x="0" y="0" width="100%" height="100%" fill="${pal.paperSunk}"/>` +
    '<g class="km-off-cam">' +
    grid +
    (d
      ? `<path d="${d}" fill="${pal.paperRaised}" fill-opacity="0.92" stroke="${pal.paperRaised}" stroke-width="5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` +
        `<clipPath id="km-kz-clip"><path d="${d}"/></clipPath>` +
        `<g clip-path="url(#km-kz-clip)" stroke="${pal.ruleFaint}" stroke-width="0.6" vector-effect="non-scaling-stroke">${inner.replace(/\/>/g, ' vector-effect="non-scaling-stroke"/>')}</g>` +
        `<path d="${d}" fill="none" stroke="${pal.ink2}" stroke-width="1.3" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`
      : '') +
    '</g>';
  };
  svg.innerHTML = sheet(null);
  let camG = svg.querySelector('.km-off-cam');
  let disposed = false;
  loadOutline().then((outline) => {
    if (!outline || disposed) return;
    extremes = extremePoints(outline);
    svg.innerHTML = sheet(outline);
    camG = svg.querySelector('.km-off-cam');
    apply();
  });

  const flyHero = () => controller.flyToCluster({ animate: true }).then(() => {
    overlay.attention();
    overlay.focusHeroCta();
  });
  const overlay = createOverlay({ container, section, data, t, state, onEnterPlant, onFlyHero: flyHero });
  overlay.setOfflineNote(true);

  const size = () => ({ w: container.clientWidth || 1200, h: container.clientHeight || 800 });
  let cam = { cx: offX(70), cy: offY(47), s: scaleFromZoom(4.5) };
  const projectWith = (c) => {
    const { w, h } = size();
    return (ll) => ({ x: (offX(ll[0]) - c.cx) * c.s + w / 2, y: (offY(ll[1]) - c.cy) * c.s + h / 2 });
  };
  const apply = () => {
    const { w, h } = size();
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    camG.setAttribute('transform', `matrix(${cam.s} 0 0 ${cam.s} ${w / 2 - cam.cx * cam.s} ${h / 2 - cam.cy * cam.s})`);
    const z = zoomFromScale(cam.s);
    overlay.setTier(z >= CLUSTER_TIER_ZOOM ? 'cluster' : 'national');
    overlay.render(projectWith(cam), z);
  };
  const adapter = {
    projector: (c) => projectWith(c),
    shift: (c, dx, dy) => ({ ...c, cx: c.cx + dx / c.s, cy: c.cy + dy / c.s }),
    zoomOf: (c) => zoomFromScale(c.s),
    withZoom: (c, z) => ({ ...c, s: scaleFromZoom(z) }),
  };

  const solve = (include, zRange, extraPoints = []) => {
    const region = framingRegion(container, { tourMode: state.tourMode });
    const pts = include === 'cluster'
      ? [overlay.heroFeat?.coords, ...data.mines.map((m) => m.coords)].filter(Boolean)
      : data.feats.map((f) => f.coords);
    const lon = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const c0 = { cx: offX(lon), cy: offY(lat), s: scaleFromZoom(include === 'cluster' ? 8.6 : 4.6) };
    const footprints = (proj) => {
      const items = overlay.layout(proj, { include, free: region.free });
      for (const ll of extraPoints) {
        const p = proj(ll);
        items.push({ x: p.x, y: p.y, rect: { l: p.x, r: p.x, t: p.y, b: p.y } });
      }
      return items;
    };
    let best = null;
    for (const free of freeCandidates(region)) {
      const c = solveCamera(adapter, c0, footprints, free, zRange);
      if (!best || c.s > best.s) best = c;
    }
    return best || c0;
  };
  const overviewCam = () => {
    const plants = solve('overview', [MIN_ZOOM, 6.2]);
    const country = solve('overview', [MIN_ZOOM, 6.2], extremes);
    const zc = adapter.zoomOf(country);
    return zc >= adapter.zoomOf(plants) - COUNTRY_ZOOM_SLACK && zc >= COUNTRY_MIN_ZOOM ? country : plants;
  };
  const clusterCam = () => solve('cluster', (container.clientWidth || 1200) <= 600 ? CLUSTER_ZOOM_RANGE_COMPACT : CLUSTER_ZOOM_RANGE);

  let anim = null;
  const tweenTo = (target, { animate = true, duration = 1600, ease = EASE.cinematic, onProgress } = {}) => {
    anim?.cancel?.();
    overlay.hideTip();
    if (!animate || reducedMotion() || duration <= 0) {
      cam = target;
      apply();
      onProgress?.(1);
      return Promise.resolve();
    }
    const from = { ...cam };
    return new Promise((resolve) => {
      const t0 = performance.now();
      let raf = 0;
      let cancelled = false;
      anim = {
        cancel() {
          cancelled = true;
          cancelAnimationFrame(raf);
          resolve();
        },
      };
      const step = (now) => {
        if (cancelled) return;
        const p = Math.min(1, (now - t0) / duration);
        const e = ease(p);
        cam = {
          cx: from.cx + (target.cx - from.cx) * e,
          cy: from.cy + (target.cy - from.cy) * e,
          s: from.s * (target.s / from.s) ** e,
        };
        apply();
        onProgress?.(p);
        if (p < 1) raf = requestAnimationFrame(step);
        else {
          anim = null;
          resolve();
        }
      };
      raf = requestAnimationFrame(step);
    });
  };

  svg.addEventListener('click', () => overlay.showCard(null));
  cam = overviewCam();
  apply();

  const controller = {
    kind: 'offline',
    setBasemap(name) {
      if (BASEMAPS.includes(name)) state.basemap = name;
    },
    waitUntilReady() {
      return Promise.resolve({ mode: 'offline', tilesLoaded: false, sitesMounted: overlay.sitesMounted() });
    },
    whenIdle() {
      return Promise.resolve({ idle: true, tilesLoaded: false });
    },
    flyToOverview({ animate = true, durationMs = DUR.overview } = {}) {
      overlay.setDiving(false);
      overlay.showCard(null);
      overlay.invalidateOccluders();
      return tweenTo(overviewCam(), { animate, duration: durationMs });
    },
    flyToCluster({ animate = true, durationMs = DUR.cluster } = {}) {
      overlay.setDiving(false);
      overlay.showCard(null);
      overlay.invalidateOccluders();
      return tweenTo(clusterCam(), { animate, duration: durationMs }).then(() => {
        if (animate) overlay.arrive();
      });
    },
    flyDiveIntoPlant({ durationMs = DUR.dive, onProgress } = {}) {
      const hero = overlay.heroFeat;
      overlay.showCard(null);
      if (!hero) {
        onProgress?.(1);
        return Promise.resolve();
      }
      overlay.setDiving(true);
      const target = { cx: offX(hero.coords[0]), cy: offY(hero.coords[1]), s: Math.max(cam.s * 6, scaleFromZoom(11)) };
      return tweenTo(target, { animate: true, duration: durationMs, ease: DIVE_EASE, onProgress });
    },
    getHeroScreenPoint() {
      const p = overlay.heroPoint();
      if (!p) return null;
      const box = container.getBoundingClientRect();
      return { x: box.left + p.x, y: box.top + p.y };
    },
    showRegionalCard(siteId) {
      overlay.showCard(siteId || null);
    },
    frameSites(o) {
      return controller.flyToOverview(o);
    },
    focusSite(siteId, { animate = true } = {}) {
      if (siteId === HERO_ID) return controller.flyToCluster({ animate });
      overlay.showCard(siteId);
      return Promise.resolve();
    },
    setTourMode(active) {
      state.tourMode = Boolean(active);
      overlay.setTourMode(state.tourMode);
    },
    setLang(lang) {
      state.lang = lang;
      overlay.setLang();
      apply();
    },
    resize() {
      overlay.invalidateOccluders();
      overlay.measure();
      overlay.placeLegend();
      apply();
    },
    dispose() {
      disposed = true;
      anim?.cancel?.();
      overlay.dispose();
      svg.remove();
    },
  };
  return controller;
}

// ---- public API -----------------------------------------------------------------------------

/**
 * Create the site map. Resolves as soon as the renderer and the five plant markers exist
 * (MapLibre tiles keep loading; `waitUntilReady()` reports them). Never rejects.
 * @returns {Promise<object>} map controller (V2_EXPERIENCE_CONTRACT.md §8)
 */
export async function createMap({ container, sites, t = (k) => k, lang = 'ru', onEnterPlant, offline = false } = {}) {
  const createdAt = performance.now();
  ensureStyle();
  const section = container.closest('#km-map') || container.parentElement || container;
  // The tour may start before a slow map exists (its setTourMode call was a no-op): adopt it.
  const tourOn = document.body?.dataset.tour === 'on';
  const state = { lang, basemap: 'relief', tourMode: tourOn, moving: false, offlineNote: false };
  const data = readSites(sites);
  const opts = { container, section, data, t, onEnterPlant };
  container.dataset.basemap = state.basemap;
  document.documentElement.dataset.basemap = state.basemap;
  section.dataset.zoomTier = 'national';
  section.dataset.tour = tourOn ? 'on' : 'off';

  const mountedCbs = new Set();
  // Last framing command, so a showcase dock that grows after the camera was aimed (scene copy
  // swapped in mid-flight) re-aims the same framing instead of hiding the plants behind it.
  let framed = null;
  const dockTop = () => {
    const el = document.getElementById('km-showcase-dock');
    if (!el || el.hidden) return -1;
    const r = restingRect(el, getComputedStyle(el));
    return r ? Math.round(r.top) : -1;
  };
  const frame = (kind, o = {}) => {
    const animate = o.animate !== false && !reducedMotion();
    const dur = animate ? (Number.isFinite(o.durationMs) ? o.durationMs : kind === 'cluster' ? DUR.cluster : DUR.overview) : 0;
    framed = { kind, at: performance.now(), dur, dock: dockTop() };
    return kind === 'cluster' ? impl.flyToCluster(o) : impl.flyToOverview(o);
  };
  let reframeTimer = 0;
  const reframe = () => {
    clearTimeout(reframeTimer);
    reframeTimer = setTimeout(() => {
      if (!framed || section.dataset.active === 'false' || document.body?.dataset.view === 'plant') return;
      const top = dockTop();
      if (Math.abs(top - framed.dock) < 12) return;
      const remaining = framed.at + framed.dur - performance.now();
      const durationMs = reducedMotion() ? 0 : remaining > 0 ? Math.max(520, remaining) : DUR.panel + 200;
      const { kind } = framed;
      framed = { kind, at: performance.now(), dur: durationMs, dock: top };
      void (kind === 'cluster' ? impl.flyToCluster({ animate: durationMs > 0, durationMs }) : impl.flyToOverview({ animate: durationMs > 0, durationMs }));
    }, 90);
  };
  let impl = null;
  let swapping = null;

  const toOffline = async () => {
    if (impl?.kind === 'offline') return impl;
    if (swapping) return swapping;
    swapping = (async () => {
      try {
        impl?.dispose();
      } catch {
        /* ignore */
      }
      impl = await createOffline(opts, state);
      container.dataset.kind = impl.kind;
      if (state.tourMode) impl.setTourMode(true);
      for (const cb of mountedCbs) cb();
      return impl;
    })();
    return swapping;
  };

  if (!offline) {
    try {
      impl = await createMapLibre(opts, state, {
        onFatal: () => {
          void toOffline();
        },
        onUserMove: () => {
          framed = null;
        },
      });
    } catch {
      impl = null;
    }
  }
  if (!impl) impl = await createOffline(opts, state);
  container.dataset.kind = impl.kind;

  const controller = {
    get kind() {
      return impl.kind;
    },
    setBasemap(name) {
      if (!BASEMAPS.includes(name)) return;
      impl.setBasemap(name);
      state.basemap = name;
      container.dataset.basemap = name;
      document.documentElement.dataset.basemap = name;
    },
    getBasemap: () => state.basemap,
    /** Test hook: the live MapLibre map (null on the offline sheet). */
    get gl() {
      return impl.map || null;
    },
    /**
     * Resolves when the map can be shown: MapLibre `load` + first viewport tiles idle, or the
     * offline sheet drawn; after `timeout` ms it resolves anyway. Never rejects.
     */
    async waitUntilReady({ timeout } = {}) {
      // Default deadline counts from createMap(), so the atlas stage never waits more than ~7 s.
      const t0 = performance.now();
      if (!Number.isFinite(timeout)) timeout = Math.max(0, READY_TIMEOUT_MS - (t0 - createdAt));
      const first = impl;
      let res;
      try {
        res = await first.waitUntilReady({ timeout });
      } catch {
        res = null;
      }
      // A GL context that never produced a style by the deadline is a failed load.
      if (first.kind === 'maplibre' && first.isAlive && !first.isAlive()) {
        await toOffline();
      }
      if (swapping) await swapping;
      if (impl !== first) {
        const rest = Math.max(0, timeout - (performance.now() - t0));
        res = await impl.waitUntilReady({ timeout: rest });
      }
      return res || { mode: impl.kind, tilesLoaded: false, sitesMounted: true };
    },
    onSitesMounted(cb) {
      if (typeof cb !== 'function') return () => {};
      mountedCbs.add(cb);
      if (container.querySelector('[data-site-id]')) queueMicrotask(cb);
      return () => mountedCbs.delete(cb);
    },
    get sitesMounted() {
      return Boolean(container.querySelector('button.km-site[data-site-id]'));
    },
    whenIdle: (o) => impl.whenIdle(o),
    flyToOverview: (o) => frame('overview', o),
    flyToCluster: (o) => frame('cluster', o),
    flyDiveIntoPlant: (o) => {
      framed = null;
      return impl.flyDiveIntoPlant(o);
    },
    getHeroScreenPoint: () => impl.getHeroScreenPoint(),
    showRegionalCard: (id) => impl.showRegionalCard(id),
    setTourMode: (active) => impl.setTourMode(active),
    focusSite: (id, o) => impl.focusSite(id, o),
    frameSites: (o) => impl.frameSites(o),
    setLang: (l) => impl.setLang(l),
    resize: () => impl.resize(),
    dispose() {
      tourObserver?.disconnect();
      dockObserver?.disconnect();
      dockResize?.disconnect();
      clearTimeout(reframeTimer);
      impl.dispose();
      delete container.dataset.kind;
    },
  };
  // Safety net: the tour can start while createMap() is still awaiting (app.js's setTourMode
  // call then hits a null KM.map). Follow body[data-tour] whenever it disagrees.
  const syncTour = () => {
    const on = document.body?.dataset.tour === 'on';
    if (on !== state.tourMode) impl.setTourMode(on);
  };
  let tourObserver = null;
  let dockObserver = null;
  let dockResize = null;
  if (typeof MutationObserver === 'function' && document.body) {
    tourObserver = new MutationObserver(syncTour);
    tourObserver.observe(document.body, { attributes: true, attributeFilter: ['data-tour'] });
    const dock = document.getElementById('km-showcase-dock');
    if (dock) {
      dockObserver = new MutationObserver(reframe);
      dockObserver.observe(dock, { attributes: true, attributeFilter: ['hidden', 'data-state', 'data-scene'] });
      if (typeof ResizeObserver === 'function') {
        dockResize = new ResizeObserver(reframe);
        dockResize.observe(dock);
      }
    }
  }
  syncTour();
  return controller;
}

export default createMap;
