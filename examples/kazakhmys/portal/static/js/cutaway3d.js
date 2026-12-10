/**
 * Shatyrkul concentrator stage: the warm-daylight PBR architectural maquette (contract §5.2, §8).
 *
 * `createStage()` renders the plant with the vendored Three.js r149 global (`window.THREE`):
 * a procedural PMREM studio environment, canvas-painted PBR textures (Shu bedrock strata,
 * board-formed concrete, brushed steel and copper, ore), custom GLSL for the flowing pulp,
 * the iridescent chalcopyrite froth and the thickener overflow, and a critically damped
 * orbit camera with the contract presets. Every one of the 23 canonical node names exists in
 * the procedural scene, so `?model=glb` can hot-swap the Blender export through
 * `glb_loader.js` and bind the same names.
 *
 * Data from `km.state.v1` drives physical state only: ore tone, drum charge, sump level, pump
 * shake and thermal rim, pulp grain, froth height and sheen, thickener clarity, power-bus load
 * band, the three-state Safety Gate and the command beads on the feedback conduit.
 *
 * No text is drawn into the canvas. Six engineering anchors are projected to CSS pixels and laid
 * out as HTML pins in `#km-pins` (contract §8.5), avoiding the stage edges, the shell occluders
 * and each other. Without WebGL the same plant is drawn as a Canvas2D drafting elevation.
 *
 * v2 (V2_EXPERIENCE_CONTRACT.md §6–§7): the wall-clock assembly reveal (plinth rise, equipment
 * settling west -> east, pipes extruding along their runs, flows ramping up), eased camera
 * glides with an idle turntable drift, spotlight / pin focus for the guided tour, the Digital
 * Thread sweep, and the linked mesh <-> pin hover. MONITOR / ADVISORY / AUTO read through the
 * slim datum bar on the plinth lip, the Safety Gate arch, the conduit capsules, pulp and froth.
 */

import { EASE, DUR } from './motion.js';

// ---------------------------------------------------------------------------
// Contract constants
// ---------------------------------------------------------------------------

const NS = 'org.openegiz.shatyrkul';

/** Canonical node name -> bound twin short name (schema.GLB_NODES, same order). */
const NODE_TWIN = Object.freeze({
  Crusher_01: 'crusher-01',
  FeedConveyor_01: 'conveyor-01',
  Mill_01: 'mill-01',
  Mill_01_Drum: 'mill-01',
  Mill_01_Drive: 'mill-drive-01',
  Sump_01: 'sump-01',
  SlurryPump_01: 'pump-01',
  CyclonePack_01: 'cyclone-01',
  ReagentDoser_01: 'doser-01',
  FlotationBank_01: 'flotation-01',
  FlotationFroth_01: 'flotation-01',
  Thickener_01: 'thickener-01',
  Thickener_01_Rake: 'thickener-01',
  Aspiration_01: 'aspiration-01',
  PowerBus_01: 'power-bus',
  SlurryPipe_Feed: 'circuit-comminution',
  SlurryPipe_Underflow: 'circuit-comminution',
  SlurryPipe_Overflow: 'circuit-flotation',
  SlurryPipe_Concentrate: 'concentrate-lot-active',
  SlurryPipe_Tailings: 'tailings-stream',
  WaterPipe_Makeup: 'mill-01',
  AirHeader_Flotation: 'flotation-01',
  FeedbackConduit_01: 'mpc-controller-01',
});

/** The 23 canonical node names in schema order. */
export const STAGE_NODE_NAMES = Object.freeze(Object.keys(NODE_TWIN));
const NODE_SET = new Set(STAGE_NODE_NAMES);

/** Projected callout pins (contract §8.5). */
export const STAGE_PINS = Object.freeze([
  { id: 'ore', node: 'FeedConveyor_01', twin: 'ore-blend-current' },
  { id: 'mill', node: 'Mill_01', twin: 'mill-01' },
  { id: 'pump', node: 'SlurryPump_01', twin: 'pump-01' },
  { id: 'gate', node: 'FeedbackConduit_01', twin: 'mpc-controller-01' },
  { id: 'flotation', node: 'FlotationFroth_01', twin: 'flotation-01' },
  { id: 'power', node: 'PowerBus_01', twin: 'power-bus' },
]);

/** Pin layout priority: 0 = core process machines, 1 = secondary readouts that yield space first. */
const PIN_PRIORITY = Object.freeze({ mill: 0, gate: 0, flotation: 0, pump: 0, ore: 1, power: 1 });

/** Camera presets (contract §8.4). Angles in degrees; `nodes: null` frames all 23 nodes. */
const PRESETS = Object.freeze({
  overview: { nodes: null, az: 35, el: 28, fov: 30 },
  // Aimed a little higher and steeper so the machines, not the plinth strata, fill the frame.
  mill: { nodes: ['Mill_01', 'Mill_01_Drive', 'FeedConveyor_01'], az: 18, el: 27, fov: 30, lift: 0.18 },
  safetyGate: { nodes: ['FeedbackConduit_01'], az: 0, el: 12, fov: 30 },
  flotation: { nodes: ['FlotationBank_01', 'FlotationFroth_01', 'ReagentDoser_01', 'AirHeader_Flotation'], az: 25, el: 32, fov: 30 },
  pump: { nodes: ['SlurryPump_01', 'Sump_01', 'CyclonePack_01'], az: 40, el: 14, fov: 30 },
  // The bus spans the whole plant: only its stretch over the drive-to-pump feeders is framed.
  energy: { nodes: ['SlurryPump_01', 'Sump_01', 'PowerBus_01', 'Mill_01_Drive'], clipX: ['SlurryPump_01', 'Sump_01', 'Mill_01_Drive'], az: 28, el: 17, fov: 30 },
  section: { nodes: null, az: 0, el: 2, fov: 18 },
  reset: { nodes: null, az: 35, el: 28, fov: 30 },
});
export const STAGE_PRESET_NAMES = Object.freeze(Object.keys(PRESETS));

/** Setpoint key -> actuator the feedback conduit drops to (bead target). */
const ACTUATOR_KEYS = Object.freeze([
  'conveyor-01.feed_rate_sp_tph',
  'mill-01.water_sp_m3h',
  'pump-01.speed_sp_rpm',
  'doser-01.collector_sp_gpt',
  'flotation-01.air_sp_m3h',
]);

const GATE_CHECK_IDS = Object.freeze(['allowlist', 'mode', 'kill_switch', 'watchdog', 'guardrails']);

/** Power pin anchor candidates along the bus (fraction of its x-extent, first visible wins). */
const BUS_PIN_FRACTIONS = Object.freeze([0.74, 0.36, 0.16]);

/** Pin order by process position (contract §7 `--pin-i`). */
const PIN_ORDER = Object.freeze({ ore: 0, mill: 1, pump: 2, flotation: 3, gate: 4, power: 5 });

/** Assemblies: focusing the parent node keeps its sub-assemblies lit too (spotlight). */
const ASSEMBLY = Object.freeze({
  Mill_01: ['Mill_01_Drum', 'Mill_01_Drive'],
  Thickener_01: ['Thickener_01_Rake'],
  FlotationBank_01: ['FlotationFroth_01'],
  FlotationFroth_01: ['FlotationBank_01'],
});

/**
 * Assembly reveal timeline (contract §6), in seconds of the 1.9 s choreography. Equipment
 * settles in process order (west -> east), linear runs extrude along their axis afterwards.
 */
const REVEAL = Object.freeze({
  total: 1.9,
  plinth: [0.0, 0.45],
  equip: [0.28, 1.25],
  equipEach: 0.45,
  linear: [0.85, 1.55],
  linearEach: 0.5,
  flow: [1.3, 1.75],
});
const REVEAL_LINEAR = new Set([
  'SlurryPipe_Feed', 'SlurryPipe_Underflow', 'SlurryPipe_Overflow', 'SlurryPipe_Concentrate', 'SlurryPipe_Tailings',
  'WaterPipe_Makeup', 'AirHeader_Flotation', 'PowerBus_01', 'FeedbackConduit_01',
]);

/** 3D material hints (contract §7); read from CSS once, these are the documented values. */
const TOKEN_DEFAULTS = Object.freeze({
  '--stage-bg': '#e3ded3',
  '--paper': '#f6f4ee',
  '--paper-raised': '#fbfaf6',
  '--ink': '#18222b',
  '--ink-2': '#3a4650',
  '--ink-3': '#55606a',
  '--rule': '#d8d2c5',
  '--rule-strong': '#b9b09f',
  '--copper': '#c84b31',
  '--copper-ink': '#a63a22',
  '--teal': '#1f7a6e',
  '--teal-ink': '#17665c',
  '--ochre': '#9a6b2f',
  '--ochre-ink': '#7d5420',
  '--mat-concrete': '#c9c2b4',
  '--mat-concrete-dark': '#a59d8e',
  '--mat-steel': '#8e959b',
  '--mat-steel-dark': '#4a5259',
  '--mat-brass': '#b08d57',
  '--mat-copper-metal': '#b5683f',
  '--mat-glass': '#dfe7e6',
  '--mat-bedrock-ochre': '#a8743a',
  '--mat-bedrock-basalt': '#3f4144',
  '--mat-chalcopyrite': '#c9a43a',
  '--mat-malachite': '#2f7f62',
  '--mat-pulp': '#6f6a5f',
  '--mat-pulp-hard': '#4f4a42',
  '--mat-froth': '#d9cfa8',
  '--mat-froth-copper': '#b77a3c',
  '--mat-gate-monitor': '#55606a',
  '--mat-gate-advisory': '#9a6b2f',
  '--mat-gate-auto': '#1f7a6e',
  '--occluder-margin': '8px',
});

/** Localised unit strings (contract §9). */
const UNITS = Object.freeze({
  'kWh/t': { ru: 'кВт·ч/т', kk: 'кВт·сағ/т', en: 'kWh/t' },
  kW: { ru: 'кВт', kk: 'кВт', en: 'kW' },
  'µm': { ru: 'мкм', kk: 'мкм', en: 'µm' },
  't/h': { ru: 'т/ч', kk: 'т/сағ', en: 't/h' },
  'mm/s': { ru: 'мм/с', kk: 'мм/с', en: 'mm/s' },
  h: { ru: 'ч', kk: 'сағ', en: 'h' },
  '%': { ru: '%', kk: '%', en: '%' },
});

/**
 * Built-in copy for `stage.*` keys (mirrors the portal i18n catalogs), used only when the
 * catalog does not carry a key; `stage.pin.kill` is stage-specific.
 */
const COPY = Object.freeze({
  ru: {
    'stage.aria': 'Трёхмерный разрез Шатыркульской ОФ',
    'stage.loading': 'Загрузка макета…',
    'stage.renderer.canvas2d': 'Чертёжный режим: WebGL недоступен',
    'stage.model.error': 'Модель .glb не загрузилась, показан процедурный макет',
    'stage.select_aria': 'Открыть паспорт: {name}',
    'stage.pin.ore': 'Руда',
    'stage.pin.mill': 'Мельница',
    'stage.pin.pump': 'Насос',
    'stage.pin.gate': 'Шлюз',
    'stage.pin.flotation': 'Флотация',
    'stage.pin.power': 'Мощность',
    'stage.pin.cap': 'лимит',
    'stage.pin.nominal': 'номинал',
    'stage.pin.pending': 'ждут: {n}',
    'stage.pin.rul': 'ресурс',
    'stage.pin.kill': 'СТОП',
    'core.mode.MONITOR.label': 'Наблюдение',
    'core.mode.ADVISORY.label': 'Советник',
    'core.mode.AUTO.label': 'Авто',
  },
  kk: {
    'stage.aria': 'Шатыркөл байыту фабрикасының үш өлшемді тілігі',
    'stage.loading': 'Макет жүктелуде…',
    'stage.renderer.canvas2d': 'Сызба режимі: WebGL қолжетімсіз',
    'stage.model.error': '.glb моделі жүктелмеді, процедуралық макет көрсетілді',
    'stage.select_aria': 'Паспортты ашу: {name}',
    'stage.pin.ore': 'Кен',
    'stage.pin.mill': 'Диірмен',
    'stage.pin.pump': 'Сорғы',
    'stage.pin.gate': 'Шлюз',
    'stage.pin.flotation': 'Флотация',
    'stage.pin.power': 'Қуат',
    'stage.pin.cap': 'шек',
    'stage.pin.nominal': 'номинал',
    'stage.pin.pending': 'күтуде: {n}',
    'stage.pin.rul': 'ресурс',
    'stage.pin.kill': 'ТОҚТА',
    'core.mode.MONITOR.label': 'Бақылау',
    'core.mode.ADVISORY.label': 'Кеңесші',
    'core.mode.AUTO.label': 'Авто',
  },
  en: {
    'stage.aria': '3D cutaway of the Shatyrkul concentrator',
    'stage.loading': 'Loading the plant model…',
    'stage.renderer.canvas2d': 'Drawing mode: WebGL unavailable',
    'stage.model.error': 'The .glb model failed to load; showing the procedural model',
    'stage.select_aria': 'Open passport: {name}',
    'stage.pin.ore': 'Ore',
    'stage.pin.mill': 'Mill',
    'stage.pin.pump': 'Pump',
    'stage.pin.gate': 'Gate',
    'stage.pin.flotation': 'Flotation',
    'stage.pin.power': 'Power',
    'stage.pin.cap': 'cap',
    'stage.pin.nominal': 'nominal',
    'stage.pin.pending': 'pending: {n}',
    'stage.pin.rul': 'life',
    'stage.pin.kill': 'STOP',
    'core.mode.MONITOR.label': 'Monitor',
    'core.mode.ADVISORY.label': 'Advisory',
    'core.mode.AUTO.label': 'Auto',
  },
});

const FOV_DEG = 30;
const EL_MIN = 2;
const EL_MAX = 84;
const SPRING_OMEGA = 7.2; // critically damped camera: ~1 s to settle
const SPRING_MAX_MS = 1200;

// ---------------------------------------------------------------------------
// Numeric helpers, deterministic noise, colour
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, k) {
  return a + (b - a) * k;
}

function smooth01(k) {
  const x = clamp(k, 0, 1);
  return x * x * (3 - 2 * x);
}

function num(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function deg(d) {
  return (d * Math.PI) / 180;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const LATTICE_N = 256;

function makeLattice(seed) {
  const rnd = mulberry32(seed);
  const g = new Float32Array(LATTICE_N * LATTICE_N);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  return g;
}

/** Smooth value noise in [0,1]; wraps every `period` cells so painted textures tile. */
function latticeNoise(g, x, y, period = LATTICE_N) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = g[y0 * LATTICE_N + x0];
  const b = g[y0 * LATTICE_N + x1];
  const c = g[y1 * LATTICE_N + x0];
  const d = g[y1 * LATTICE_N + x1];
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(g, x, y, octaves = 4, period = LATTICE_N) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * latticeNoise(g, x * freq, y * freq, Math.min(LATTICE_N, period * freq));
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function hexToRgb(hex) {
  const h = String(hex || '').trim().replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a, b, k) {
  const w = clamp(k, 0, 1);
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
}

function rgbCss(c, alpha = 1, k = 1) {
  const r = Math.round(clamp(c[0] * k, 0, 255));
  const g = Math.round(clamp(c[1] * k, 0, 255));
  const b = Math.round(clamp(c[2] * k, 0, 255));
  return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

function readTokens() {
  const out = { ...TOKEN_DEFAULTS };
  try {
    const cs = getComputedStyle(document.documentElement);
    for (const key of Object.keys(TOKEN_DEFAULTS)) {
      const v = cs.getPropertyValue(key).trim();
      if (!v) continue;
      if (key === '--occluder-margin' || /^#[0-9a-f]{3,8}$/i.test(v)) out[key] = v;
    }
  } catch {
    // No computed style (detached document): keep the documented token values.
  }
  return out;
}

function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function urlParam(name) {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

const DEBUG = urlParam('debug') === '1';

function debugLog(...args) {
  // Diagnostics are opt-in (`?debug=1`): the portal ships with zero console output.
  if (DEBUG) console.info('[km-stage]', ...args); // eslint-disable-line no-console
}

// ---------------------------------------------------------------------------
// Language, copy and number formatting (self-contained; the shell owns i18n.js)
// ---------------------------------------------------------------------------

function currentLang() {
  const l = (document.documentElement.getAttribute('lang') || document.body?.dataset?.lang || 'ru').slice(0, 2).toLowerCase();
  return l === 'kk' || l === 'en' ? l : 'ru';
}

function makeTranslator(t) {
  return (key) => {
    let out = null;
    if (typeof t === 'function') {
      try {
        out = t(key);
      } catch {
        out = null;
      }
    }
    if (typeof out === 'string' && out && out !== key) return out;
    const lang = currentLang();
    return COPY[lang]?.[key] || COPY.ru[key] || key;
  };
}

/**
 * Same grouping as the shell (i18n.js formatNumber): ru/kk group only 5+ digit integers with a
 * narrow no-break space (`5000`, `12 345`), en groups 4+ digits with a comma (`1,084`); comma
 * decimal in ru/kk, true minus sign (contract §5.1).
 */
function formatNum(value, digits = 0, lang = currentLang()) {
  const v = Number(value);
  if (!Number.isFinite(v)) return '—';
  const fixed = Math.abs(v).toFixed(digits);
  const [int, frac] = fixed.split('.');
  const en = lang === 'en';
  const sep = en ? ',' : '\u202f';
  const dec = en ? '.' : ',';
  const grouped = int.length >= (en ? 4 : 5) ? int.replace(/\B(?=(\d{3})+(?!\d))/g, sep) : int;
  const sign = v < 0 && Number(fixed) !== 0 ? '−' : '';
  return sign + grouped + (frac ? dec + frac : '');
}

function unitLabel(unit, lang = currentLang()) {
  return UNITS[unit]?.[lang] || unit;
}

// ---------------------------------------------------------------------------
// State -> visual goals (pure). Values are 0..1 unless noted; all smoothed per frame.
// ---------------------------------------------------------------------------

function twinOf(snap, name) {
  return snap?.twins?.[`${NS}:${name}`] || {};
}

function kpiLive(snap, key) {
  return snap?.kpis?.[key]?.live;
}

/** Continuous visual goals derived from a km.state.v1 snapshot. */
function deriveVisual(snap) {
  const s = snap || {};
  const mode = String(s.mode || 'MONITOR').toUpperCase();
  const kill = Boolean(s.kill_switch?.engaged);
  const pending = num(s.gate?.pending_proposals, 0);
  const scenario = s.scenario?.id || 'normal';
  const limits = s.limits || {};

  const wi = num(twinOf(s, 'ore-blend-current').bond_wi_kwh_t, 13.5);
  const feed = num(twinOf(s, 'conveyor-01').throughput_tph, num(twinOf(s, 'plant-01').throughput_tph, 150));
  const load = num(twinOf(s, 'mill-01').mill_load_pct, 78);
  const nominalKw = Math.max(1, num(limits.nominal_power_kw, 2400));
  const powerKw = num(limits.power_kw, num(twinOf(s, 'power-bus').power_kw, nominalKw * 0.97));
  const capKw = limits.power_cap_kw === null || limits.power_cap_kw === undefined ? null : num(limits.power_cap_kw, null);
  const driveKw = num(twinOf(s, 'mill-drive-01').power_kw, powerKw * 0.62);
  const sump = num(twinOf(s, 'sump-01').sump_level_pct, 55);
  const pump = twinOf(s, 'pump-01');
  const vib = num(pump.pump_vib_mm_s, 2.1);
  const bearing = num(pump.bearing_temp_c, 52);
  const speed = num(pump.pump_speed_rpm, 860);
  const pumpSp = s.setpoints?.['pump-01.speed_sp_rpm'] || {};
  const p80 = num(
    twinOf(s, 'circuit-comminution').est_p80_um,
    num(twinOf(s, 'cyclone-01').est_p80_um, num(kpiLive(s, 'p80_um'), 120))
  );
  const rec = num(
    twinOf(s, 'flotation-01').est_recovery_pct,
    num(twinOf(s, 'plant-01').est_recovery_pct, num(kpiLive(s, 'recovery_pct'), 89))
  );
  const flot = twinOf(s, 'flotation-01');
  const stability = num(flot.froth_stability_pct, 72);
  const air = num(flot.air_flow_m3h, 340);
  // Calibrated to the simulator's operating band: ~89 % recovery steady, ~84 % when hard ore
  // hits an uncontrolled circuit. Tails grade is already folded into the estimated recovery
  // (two-product formula), so copper loss is read from recovery alone.
  const frothQ = clamp((rec - 84) / (89.2 - 84), 0, 1);
  const loss = 1 - frothQ;
  const reagent = num(twinOf(s, 'doser-01').reagent_gpt, 32);
  const water = num(twinOf(s, 'mill-01').makeup_water_m3h, 62);
  const torque = num(twinOf(s, 'thickener-01').rake_torque_pct, 34);
  const cyclonePa = num(twinOf(s, 'cyclone-01').cyclone_pressure_kpa, 95);

  const span = nominalKw * 1.12;
  return {
    mode,
    kill,
    pending,
    scenario,
    goal: {
      hard: clamp((wi - 13.5) / (16.9 - 13.5), 0, 1),
      feed: clamp(feed / 150, 0.3, 1.3),
      millLoad: clamp((load - 55) / (98 - 55), 0, 1),
      drive: clamp((driveKw / (nominalKw * 0.62) - 0.75) / 0.5, 0, 1),
      sump: clamp(sump / 100, 0.08, 0.96),
      shake: clamp((vib - 2.8) / 6.0, 0, 1),
      rim: smooth01((vib - 3.6) / 1.6),
      heat: clamp((bearing - 56) / 28, 0, 1),
      derated: pumpSp.derated ? 1 : 0,
      derateFrac: clamp(num(pumpSp.effective_max, num(pumpSp.max, 980)) / Math.max(1, num(pumpSp.max, 980)), 0.3, 1),
      pumpSpeed: clamp(speed / 860, 0.4, 1.3),
      coarse: clamp((p80 - 118) / (165 - 118), 0, 1),
      froth: frothQ,
      stability: clamp(stability / 100, 0, 1),
      air: clamp((air - 180) / (520 - 180), 0, 1),
      loss,
      reagent: clamp((reagent - 15) / (65 - 15), 0, 1),
      water: clamp((water - 35) / (95 - 35), 0, 1),
      rake: clamp(torque / 100, 0, 1),
      cyclone: clamp((cyclonePa - 40) / (160 - 40), 0, 1),
      load: clamp(powerKw / span, 0.02, 1),
      // Busbar temperature tracks draw relative to the nominal steady load.
      busHeat: smooth01((powerKw / nominalKw - 1.0) / 0.05),
      capFrac: capKw === null ? 0 : clamp(capKw / span, 0, 1),
      capOn: capKw === null ? 0 : 1,
      overCap: capKw !== null && powerKw > capKw * 1.005 ? 1 : 0,
      nominalFrac: 1 / 1.12,
      monitor: !kill && mode === 'MONITOR' ? 1 : 0,
      advisory: !kill && mode === 'ADVISORY' ? 1 : 0,
      auto: !kill && mode === 'AUTO' ? 1 : 0,
      killed: kill ? 1 : 0,
      hold: !kill && mode === 'ADVISORY' && pending > 0 ? 1 : 0,
      interlock: (s.gate?.active_interlocks || []).length > 0 ? 1 : 0,
      disturbed: scenario === 'normal' ? 0 : 1,
    },
  };
}

/** Datum bar span (world X) for the active disturbance, or null. */
function disturbanceSpan(scenario) {
  switch (scenario) {
    case 'hard_ore_25':
      return [-37, -9];
    case 'power_cap_12':
      return [-40, 40];
    case 'pump_bearing_wear':
      return [-8.5, -0.5];
    default:
      return null;
  }
}

/**
 * Splits a localized template such as `ждут: {n}` around its `{n}` slot into word and figure
 * parts (contract §7: words in Plex Sans, figures in Plex Mono).
 */
function templateParts(template, figure) {
  const out = [];
  const [before, after] = String(template).split('{n}');
  if (before && before.trim()) out.push(['w', before.trim()]);
  out.push(['n', figure]);
  if (after !== undefined && after.trim()) out.push(['w', after.trim()]);
  return out;
}

/** Plain-text reading of value parts (aria-label, hover tooltip). */
function partsText(parts) {
  return parts.map((p) => p[1]).join(' ');
}

/** Localized mode label (contract §9.1) with the built-in copy as the fallback. */
function modeLabel(tr, mode) {
  const key = `core.mode.${mode}.label`;
  const out = tr(key);
  return out && out !== key ? out : mode;
}

/**
 * Pin label, value parts and semantic state for one snapshot. `parts` is a list of
 * `[kind, text]`: `w` word, `n` figure, `u` unit, `sep` separator (contract §7).
 */
function pinContent(id, snap, tr, lang) {
  const s = snap || {};
  const u = (k) => unitLabel(k, lang);
  const f = (v, d = 0) => formatNum(v, d, lang);
  const SEP = ['sep', '·'];
  const out = (label, parts, state) => ({ label, parts, text: partsText(parts), state });
  switch (id) {
    case 'ore': {
      const wi = num(twinOf(s, 'ore-blend-current').bond_wi_kwh_t, null);
      const feed = num(twinOf(s, 'conveyor-01').throughput_tph, null);
      return out(tr('stage.pin.ore'), [['w', 'Wi'], ['n', f(wi, 1)], ['u', u('kWh/t')], SEP, ['n', f(feed, 0)], ['u', u('t/h')]], wi !== null && wi > 15.2 ? 'attention' : 'normal');
    }
    case 'mill': {
      const p80 = num(twinOf(s, 'circuit-comminution').est_p80_um, num(kpiLive(s, 'p80_um'), null));
      const kw = num(twinOf(s, 'mill-drive-01').power_kw, null);
      return out(tr('stage.pin.mill'), [['w', 'P80'], ['n', f(p80, 0)], ['u', u('µm')], SEP, ['n', f(kw, 0)], ['u', u('kW')]], p80 !== null && p80 > 140 ? 'attention' : 'normal');
    }
    case 'pump': {
      const p = twinOf(s, 'pump-01');
      const vib = num(p.pump_vib_mm_s, null);
      const rul = num(p.pump_rul_h, num(s.diagnostics?.pump_bearing?.rul_h, null));
      const derated = Boolean(s.setpoints?.['pump-01.speed_sp_rpm']?.derated);
      return out(
        tr('stage.pin.pump'),
        [['n', f(vib, 1)], ['u', u('mm/s')], SEP, ['w', tr('stage.pin.rul')], ['n', f(rul, 0)], ['u', u('h')]],
        derated || (vib !== null && vib >= 4.5) ? 'attention' : 'normal'
      );
    }
    case 'gate': {
      const mode = String(s.mode || 'MONITOR').toUpperCase();
      const pending = num(s.gate?.pending_proposals, 0);
      const word = ['w', modeLabel(tr, mode)];
      if (s.kill_switch?.engaged) return out(tr('stage.pin.gate'), [word, SEP, ['w', tr('stage.pin.kill')]], 'attention');
      const parts = mode === 'ADVISORY' && pending > 0 ? [word, SEP, ...templateParts(tr('stage.pin.pending'), f(pending, 0))] : [word];
      return out(tr('stage.pin.gate'), parts, mode === 'AUTO' ? 'auto' : mode === 'ADVISORY' ? 'pending' : 'normal');
    }
    case 'flotation': {
      const rec = num(twinOf(s, 'flotation-01').est_recovery_pct, num(kpiLive(s, 'recovery_pct'), null));
      const base = num(s.kpis?.recovery_pct?.baseline, null);
      const dropped = rec !== null && base !== null && s.scenario?.id !== 'normal' && rec < base - 0.3;
      return out(tr('stage.pin.flotation'), [['n', f(rec, 1)], ['u', u('%')]], dropped ? 'attention' : 'normal');
    }
    case 'power': {
      const lim = s.limits || {};
      const kw = num(lim.power_kw, num(twinOf(s, 'power-bus').power_kw, null));
      const cap = lim.power_cap_kw === null || lim.power_cap_kw === undefined ? null : num(lim.power_cap_kw, null);
      const over = cap !== null && kw !== null && kw > cap * 1.005;
      // Live plant power alone; the denominator appears only while a power cap is active.
      const parts = cap !== null ? [['n', f(kw, 0)], ['sep', '/'], ['w', tr('stage.pin.cap')], ['n', f(cap, 0)], ['u', u('kW')]] : [['n', f(kw, 0)], ['u', u('kW')]];
      return out(tr('stage.pin.power'), parts, over ? 'attention' : cap !== null ? 'pending' : 'normal');
    }
    default:
      return out(id, [], 'normal');
  }
}

// ---------------------------------------------------------------------------
// Canvas-painted PBR textures (generated once per page, shared by every stage)
// ---------------------------------------------------------------------------

const CANVAS_CACHE = new Map();

function cachedCanvas(key, build) {
  if (!CANVAS_CACHE.has(key)) CANVAS_CACHE.set(key, build());
  return CANVAS_CACHE.get(key);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Greyscale height canvas -> tangent-space normal map (Sobel, wrapped edges). */
function heightToNormal(src, strength) {
  const w = src.width;
  const h = src.height;
  const data = src.getContext('2d').getImageData(0, 0, w, h).data;
  const H = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) H[i] = data[i * 4] / 255;
  const at = (x, y) => H[((y + h) % h) * w + ((x + w) % w)];
  const out = makeCanvas(w, h);
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      // Canvas rows grow downward while texture v grows upward (flipY): +gy for green.
      let nx = -gx * strength;
      let ny = gy * strength;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * w + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

function dotWrapped(ctx, x, y, r, size) {
  for (const ox of [-size, 0, size]) {
    for (const oy of [-size, 0, size]) {
      const cx = x + ox;
      const cy = y + oy;
      if (cx < -r || cy < -r || cx > size + r || cy > size + r) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/**
 * Shu bedrock section: ochre siltstone and gypsum bands over basalt, with a mineralised
 * chalcopyrite / malachite seam. v spans the plinth height once (top of canvas = top of rock).
 */
function paintStrata(tok) {
  const W = 512;
  const H = 256;
  const g = makeLattice(0x5a1d);
  const rnd = mulberry32(0x77c1);
  const ochre = hexToRgb(tok['--mat-bedrock-ochre']);
  const basalt = hexToRgb(tok['--mat-bedrock-basalt']);
  const chalco = hexToRgb(tok['--mat-chalcopyrite']);
  const mala = hexToRgb(tok['--mat-malachite']);
  // Bands top -> bottom: [kind, thickness fraction].
  const kinds = {
    soil: { c: [140, 114, 88], grain: 0.14, lam: 0 },
    siltstone: { c: mixRgb(ochre, [184, 155, 122], 0.55), grain: 0.08, lam: 0.07 },
    gypsum: { c: [203, 187, 164], grain: 0.06, lam: 0.04 },
    ochre: { c: ochre, grain: 0.1, lam: 0.05 },
    seam: { c: [96, 88, 76], grain: 0.18, lam: 0 },
    basalt: { c: mixRgb(basalt, [96, 92, 86], 0.22), grain: 0.12, lam: 0 },
    basaltDeep: { c: basalt, grain: 0.1, lam: 0 },
  };
  const bands = [
    ['soil', 0.05],
    ['siltstone', 0.13],
    ['gypsum', 0.05],
    ['ochre', 0.12],
    ['siltstone', 0.1],
    ['gypsum', 0.04],
    ['seam', 0.1],
    ['ochre', 0.08],
    ['basalt', 0.18],
    ['basaltDeep', 0.15],
  ];
  const tops = [];
  let acc = 0;
  for (const [kind, th] of bands) {
    tops.push({ y0: acc * H, kind, tone: 0.95 + rnd() * 0.08 });
    acc += th;
  }
  const albedo = makeCanvas(W, H);
  const bump = makeCanvas(W, H);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  const aImg = actx.createImageData(W, H);
  const bImg = bctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const warp =
        Math.sin((x / W) * Math.PI * 2 + 0.7) * 3.2 +
        Math.sin((x / W) * Math.PI * 6 + 1.9) * 1.4 +
        (fbm(g, (x / W) * 8, (y / H) * 4, 3, 8) - 0.5) * 9;
      const yy = clamp(y + warp, 0, H - 1);
      let band = tops[0];
      let next = H;
      for (let k = tops.length - 1; k >= 0; k--) {
        if (yy >= tops[k].y0) {
          band = tops[k];
          next = k + 1 < tops.length ? tops[k + 1].y0 : H + 40;
          break;
        }
      }
      const K = kinds[band.kind];
      const fine = latticeNoise(g, (x / W) * 256, (y / H) * 128, 256);
      const mid = fbm(g, (x / W) * 16 + 5, (y / H) * 8 + 9, 3, 16);
      let shade = band.tone * (1 + (fine - 0.5) * K.grain * 2 + (mid - 0.5) * 0.1);
      if (K.lam > 0) shade *= 1 + Math.sin(yy * 1.7 + (latticeNoise(g, (x / W) * 32, (y / H) * 8, 32) - 0.5) * 4) * K.lam;
      const edge = Math.min(Math.abs(yy - band.y0), Math.abs(next - yy));
      shade *= 0.86 + 0.14 * smooth01(edge / 2.6);
      let c = [K.c[0] * shade, K.c[1] * shade, K.c[2] * shade];
      if (band.kind === 'seam') {
        // Mineralised seam: brassy chalcopyrite veinlets and green malachite blooms.
        const vein = latticeNoise(g, (x / W) * 64 + 11, (yy / H) * 10, 64);
        const bloom = fbm(g, (x / W) * 24 + 3, (y / H) * 12 + 2, 3, 24);
        if (vein > 0.68) c = mixRgb(c, chalco, smooth01((vein - 0.68) / 0.12) * 0.85);
        if (bloom > 0.62) c = mixRgb(c, mala, smooth01((bloom - 0.62) / 0.14) * 0.7);
      }
      const i = (y * W + x) * 4;
      aImg.data[i] = clamp(c[0], 0, 255);
      aImg.data[i + 1] = clamp(c[1], 0, 255);
      aImg.data[i + 2] = clamp(c[2], 0, 255);
      aImg.data[i + 3] = 255;
      const b = clamp(0.55 + (fine - 0.5) * 0.4 + (mid - 0.5) * 0.35 - (1 - smooth01(edge / 2.2)) * 0.3, 0, 1) * 255;
      bImg.data[i] = b;
      bImg.data[i + 1] = b;
      bImg.data[i + 2] = b;
      bImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  // Sparse chalcopyrite flecks through the lower rock, plus a few vertical joints.
  for (let k = 0; k < 900; k++) {
    const x = rnd() * W;
    const y = H * (0.45 + rnd() * 0.55);
    actx.fillStyle = rnd() < 0.35 ? `rgba(${chalco[0]},${chalco[1]},${chalco[2]},0.75)` : 'rgba(236,230,218,0.18)';
    actx.beginPath();
    actx.arc(x, y, 0.5 + rnd() * 0.7, 0, Math.PI * 2);
    actx.fill();
  }
  for (let k = 0; k < 9; k++) {
    let x = rnd() * W;
    let y = H * (0.3 + rnd() * 0.5);
    actx.strokeStyle = 'rgba(30,28,26,0.28)';
    bctx.strokeStyle = 'rgba(0,0,0,0.5)';
    actx.lineWidth = 1;
    bctx.lineWidth = 1.2;
    actx.beginPath();
    bctx.beginPath();
    actx.moveTo(x, y);
    bctx.moveTo(x, y);
    const len = 14 + rnd() * 40;
    for (let s = 0; s < len; s += 4) {
      x += (rnd() - 0.5) * 2;
      y += 4;
      actx.lineTo(x, y);
      bctx.lineTo(x, y);
    }
    actx.stroke();
    bctx.stroke();
  }
  return { albedo, normal: heightToNormal(bump, 1.4) };
}

/** Dry steppe gravel apron around the slab. */
function paintGravel() {
  const S = 256;
  const g = makeLattice(0x6ea1);
  const rnd = mulberry32(0x31f0);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const bImg = bctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const base = fbm(g, (x / S) * 6, (y / S) * 6, 4, 6);
      const grain = latticeNoise(g, (x / S) * 96, (y / S) * 96, 96);
      const v = clamp(0.8 + (base - 0.5) * 0.3 + (grain - 0.5) * 0.22, 0, 1);
      const i = (y * S + x) * 4;
      aImg.data[i] = v * 196;
      aImg.data[i + 1] = v * 170;
      aImg.data[i + 2] = v * 138;
      aImg.data[i + 3] = 255;
      const b = clamp(base * 0.5 + grain * 0.5, 0, 1) * 255;
      bImg.data[i] = b;
      bImg.data[i + 1] = b;
      bImg.data[i + 2] = b;
      bImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  for (let k = 0; k < 1500; k++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 0.6 + rnd() * 1.6;
    const tone = rnd();
    actx.fillStyle = tone < 0.45 ? 'rgba(92,74,58,0.45)' : tone < 0.85 ? 'rgba(226,210,184,0.5)' : 'rgba(62,61,59,0.55)';
    dotWrapped(actx, x, y, r, S);
    bctx.fillStyle = 'rgba(255,255,255,0.55)';
    dotWrapped(bctx, x, y, r, S);
  }
  return { albedo, normal: heightToNormal(bump, 1.8) };
}

/** Board-formed concrete: horizontal board marks, tie holes, mottled cement. */
function paintConcrete() {
  const S = 256;
  const g = makeLattice(0xc0c1);
  const rnd = mulberry32(0xb0a3);
  const boardH = 32;
  const tones = Array.from({ length: S / boardH }, () => 0.955 + rnd() * 0.06);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const bImg = bctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    const board = Math.floor(y / boardH);
    const yIn = y % boardH;
    for (let x = 0; x < S; x++) {
      const mottled = fbm(g, (x / S) * 8, (y / S) * 8, 4, 8);
      const grain = latticeNoise(g, (x / S) * 5 + board * 3, (y / S) * 128, 128);
      let v = tones[board] * (0.95 + (mottled - 0.5) * 0.14) * (0.985 + (grain - 0.5) * 0.05);
      let b = 0.6 + (mottled - 0.5) * 0.25 + (grain - 0.5) * 0.08;
      if (yIn === 0) {
        v *= 0.86;
        b = 0.25;
      } else if (yIn === 1) {
        v *= 1.015;
        b = 0.68;
      }
      const i = (y * S + x) * 4;
      aImg.data[i] = clamp(v * 240, 0, 255);
      aImg.data[i + 1] = clamp(v * 236, 0, 255);
      aImg.data[i + 2] = clamp(v * 228, 0, 255);
      aImg.data[i + 3] = 255;
      const bv = clamp(b, 0, 1) * 255;
      bImg.data[i] = bv;
      bImg.data[i + 1] = bv;
      bImg.data[i + 2] = bv;
      bImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  for (let row = 0; row < S / 64; row++) {
    for (let col = 0; col < 4; col++) {
      const x = 32 + col * 64;
      const y = 16 + row * 64;
      actx.fillStyle = 'rgba(96,90,82,0.45)';
      bctx.fillStyle = 'rgba(0,0,0,0.75)';
      dotWrapped(actx, x, y, 1.6, S);
      dotWrapped(bctx, x, y, 1.6, S);
    }
  }
  return { albedo, normal: heightToNormal(bump, 1.3) };
}

/** Brushed metal albedo (neutral, tinted by material colour) and roughness. */
function paintBrushed() {
  const S = 256;
  const g = makeLattice(0x57ef);
  const albedo = makeCanvas(S, S);
  const rough = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const rctx = rough.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const rImg = rctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const streak = latticeNoise(g, (x / S) * 192, (y / S) * 3, 192) * 0.6 + latticeNoise(g, (x / S) * 96 + 5, (y / S) * 7, 96) * 0.4;
      const blot = fbm(g, (x / S) * 4, (y / S) * 4, 3, 4);
      const a = 0.88 + (streak - 0.5) * 0.12 + (blot - 0.5) * 0.1;
      const r = 0.42 + (streak - 0.5) * 0.24 + (blot - 0.5) * 0.16;
      const i = (y * S + x) * 4;
      const av = clamp(a, 0, 1) * 255;
      aImg.data[i] = av;
      aImg.data[i + 1] = av;
      aImg.data[i + 2] = av;
      aImg.data[i + 3] = 255;
      const rv = clamp(r, 0, 1) * 255;
      rImg.data[i] = rv;
      rImg.data[i + 1] = rv;
      rImg.data[i + 2] = rv;
      rImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);
  return { albedo, rough };
}

/** Copper motor windings seen through the housing cut. */
function paintCoil() {
  const W = 256;
  const H = 64;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#2a1e16';
  ctx.fillRect(0, 0, W, H);
  for (let x = 0; x < W; x += 6) {
    const grad = ctx.createLinearGradient(x, 0, x + 5, 0);
    grad.addColorStop(0, '#6e3d1f');
    grad.addColorStop(0.45, '#e8a876');
    grad.addColorStop(1, '#84482a');
    ctx.fillStyle = grad;
    ctx.fillRect(x, 6, 5, H - 12);
  }
  ctx.fillStyle = '#3a3f44';
  ctx.fillRect(0, 0, W, 5);
  ctx.fillRect(0, H - 5, W, 5);
  return c;
}

/** Angular ore fragments (neutral grey, tinted by hardness) with chalcopyrite glints. */
function paintOre() {
  const S = 256;
  const rnd = mulberry32(0x0e11);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  actx.fillStyle = '#7d786f';
  actx.fillRect(0, 0, S, S);
  bctx.fillStyle = '#202020';
  bctx.fillRect(0, 0, S, S);
  for (let k = 0; k < 520; k++) {
    const cx = rnd() * S;
    const cy = rnd() * S;
    const r = 3 + rnd() * 9;
    const n = 5 + Math.floor(rnd() * 3);
    const tone = 0.7 + rnd() * 0.5;
    const pts = [];
    for (let j = 0; j < n; j++) {
      const a = (j / n) * Math.PI * 2 + rnd() * 0.5;
      const rr = r * (0.65 + rnd() * 0.45);
      pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
    }
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const x0 = cx + ox;
        const y0 = cy + oy;
        if (x0 < -r || y0 < -r || x0 > S + r || y0 > S + r) continue;
        actx.beginPath();
        bctx.beginPath();
        pts.forEach(([px, py], j) => {
          if (j === 0) {
            actx.moveTo(x0 + px, y0 + py);
            bctx.moveTo(x0 + px, y0 + py);
          } else {
            actx.lineTo(x0 + px, y0 + py);
            bctx.lineTo(x0 + px, y0 + py);
          }
        });
        actx.closePath();
        bctx.closePath();
        const v = Math.round(clamp(150 * tone, 60, 235));
        actx.fillStyle = `rgb(${v},${Math.round(v * 0.97)},${Math.round(v * 0.92)})`;
        actx.fill();
        actx.strokeStyle = 'rgba(30,28,25,0.55)';
        actx.lineWidth = 0.8;
        actx.stroke();
        const grad = bctx.createRadialGradient(x0 - r * 0.2, y0 - r * 0.2, 0, x0, y0, r);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(1, '#3a3a3a');
        bctx.fillStyle = grad;
        bctx.fill();
      }
    }
  }
  for (let k = 0; k < 420; k++) {
    actx.fillStyle = rnd() < 0.55 ? 'rgba(214,170,72,0.9)' : 'rgba(40,36,32,0.5)';
    dotWrapped(actx, rnd() * S, rnd() * S, 0.6 + rnd() * 0.9, S);
  }
  return { albedo, normal: heightToNormal(bump, 2.0) };
}

/** Open steel grating (alpha) for platforms and walkways. */
function paintGrating() {
  const S = 64;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#fff';
  for (let x = 0; x < S; x += 8) ctx.fillRect(x, 0, 2, S);
  for (let y = 0; y < S; y += 16) ctx.fillRect(0, y, S, 2);
  return c;
}

/** Soft rectangular contact shadow under the plinth. */
function paintContactShadow() {
  const S = 128;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = Math.max(Math.abs(x / S - 0.5) - 0.32, 0);
      const dy = Math.max(Math.abs(y / S - 0.5) - 0.28, 0);
      const a = 1 - smooth01(Math.hypot(dx, dy) / 0.18);
      const i = (y * S + x) * 4;
      img.data[i] = 34;
      img.data[i + 1] = 28;
      img.data[i + 2] = 22;
      img.data[i + 3] = a * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Mill shell liner: dark bolted steel plates with seams in both directions (inside of the drum). */
function paintLiner() {
  const W = 256;
  const H = 128;
  const g = makeLattice(0x11e5);
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const n = fbm(g, (x / W) * 16, (y / H) * 8, 3, 16);
      const seam = x % 64 < 1 || y % 32 < 1 ? 0.8 : 1;
      const v = clamp((0.5 + (n - 0.5) * 0.12) * seam, 0, 1) * 255;
      const i = (y * W + x) * 4;
      img.data[i] = v;
      img.data[i + 1] = v * 1.01;
      img.data[i + 2] = v * 1.03;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // Bolt heads at the plate corners.
  ctx.fillStyle = 'rgba(150,154,158,0.25)';
  for (let y = 8; y < H; y += 16) {
    for (let x = 12; x < W; x += 32) {
      ctx.beginPath();
      ctx.arc(x, y, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return c;
}

// ---------------------------------------------------------------------------
// Three.js geometry helpers
// ---------------------------------------------------------------------------

/** Rounded box with smooth normals (bevelled architectural forms). */
function roundedBoxGeo(THREE, w, h, d, radius = 0.06, radiusSegments = 2) {
  const segs = radiusSegments * 2 + 1;
  const r = Math.min(w / 2, h / 2, d / 2, radius);
  const base = new THREE.BoxGeometry(1, 1, 1, segs, segs, segs);
  const geo = base.toNonIndexed();
  base.dispose();
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const box = [w / 2 - r, h / 2 - r, d / 2 - r];
  const half = 0.5 / segs;
  const p = [0, 0, 0];
  const n = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    p[0] = pos.getX(i);
    p[1] = pos.getY(i);
    p[2] = pos.getZ(i);
    for (let k = 0; k < 3; k++) n[k] = p[k] - Math.sign(p[k]) * half;
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let k = 0; k < 3; k++) n[k] /= l;
    pos.setXYZ(i, box[0] * Math.sign(p[0]) + n[0] * r, box[1] * Math.sign(p[1]) + n[1] * r, box[2] * Math.sign(p[2]) + n[2] * r);
    nor.setXYZ(i, n[0], n[1], n[2]);
  }
  return geo;
}

/** Box-projected UVs in world metres (k repeats per metre), from position and normal. */
function boxProjectUV(geo, k = 0.5) {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    const az = Math.abs(nor.getZ(i));
    let u;
    let v;
    if (ay >= ax && ay >= az) {
      u = pos.getX(i);
      v = pos.getZ(i);
    } else if (ax >= az) {
      u = pos.getZ(i);
      v = pos.getY(i);
    } else {
      u = pos.getX(i);
      v = pos.getY(i);
    }
    uv[i * 2] = u * k;
    uv[i * 2 + 1] = v * k;
  }
  const Attr = pos.constructor;
  geo.setAttribute('uv', new Attr(uv, 2));
  return geo;
}

function mergeGeometries(THREE, items) {
  let vTotal = 0;
  let iTotal = 0;
  const prepared = [];
  for (const it of items) {
    let g = it.matrix ? it.geo.clone().applyMatrix4(it.matrix) : it.geo.clone();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    if (it.uv === 'world') boxProjectUV(g, it.uvScale ?? 0.5);
    else if (!g.getAttribute('uv')) boxProjectUV(g, 0.5);
    prepared.push(g);
    const count = g.getAttribute('position').count;
    vTotal += count;
    iTotal += g.index ? g.index.count : count;
  }
  const P = new Float32Array(vTotal * 3);
  const Nn = new Float32Array(vTotal * 3);
  const U = new Float32Array(vTotal * 2);
  const I = vTotal > 65535 ? new Uint32Array(iTotal) : new Uint16Array(iTotal);
  let vo = 0;
  let io = 0;
  for (const g of prepared) {
    const pos = g.getAttribute('position');
    const nor = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    for (let k = 0; k < pos.count; k++) {
      const o = (vo + k) * 3;
      P[o] = pos.getX(k);
      P[o + 1] = pos.getY(k);
      P[o + 2] = pos.getZ(k);
      Nn[o] = nor.getX(k);
      Nn[o + 1] = nor.getY(k);
      Nn[o + 2] = nor.getZ(k);
      U[(vo + k) * 2] = uv.getX(k);
      U[(vo + k) * 2 + 1] = uv.getY(k);
    }
    if (g.index) {
      for (let k = 0; k < g.index.count; k++) I[io + k] = g.index.getX(k) + vo;
      io += g.index.count;
    } else {
      for (let k = 0; k < pos.count; k++) I[io + k] = vo + k;
      io += pos.count;
    }
    vo += pos.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(Nn, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  out.setIndex(new THREE.BufferAttribute(I, 1));
  out.computeBoundingSphere();
  out.computeBoundingBox();
  return out;
}

/** Collects static parts per material key inside one node: one draw call per material. */
class PartBin {
  constructor(THREE) {
    this.THREE = THREE;
    this.bins = new Map();
    this.owned = new Set();
  }

  add(key, geo, matrix = null, opts = {}) {
    if (!this.bins.has(key)) this.bins.set(key, []);
    this.bins.get(key).push({ geo, matrix: matrix ? matrix.clone() : null, uv: opts.uv, uvScale: opts.uvScale });
    this.owned.add(geo);
  }

  build(parent, materials, { noShadow = [] } = {}) {
    const meshes = {};
    for (const [key, items] of this.bins) {
      if (!items.length || !materials[key]) continue;
      const mesh = new this.THREE.Mesh(mergeGeometries(this.THREE, items), materials[key]);
      mesh.castShadow = !noShadow.includes(key);
      mesh.receiveShadow = true;
      mesh.name = `${parent.name || 'part'}:${key}`;
      parent.add(mesh);
      meshes[key] = mesh;
    }
    for (const g of this.owned) g.dispose();
    this.owned.clear();
    this.bins.clear();
    return meshes;
  }
}

function mat4(THREE, pos, rot = null, scale = null) {
  const q = new THREE.Quaternion();
  if (rot) q.setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], rot[3] || 'XYZ'));
  return new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    q,
    scale ? new THREE.Vector3(scale[0], scale[1], scale[2]) : new THREE.Vector3(1, 1, 1)
  );
}

/** Matrix placing a +Y-aligned primitive (cylinder) between points a and b. */
function mat4Between(THREE, a, b) {
  const va = new THREE.Vector3(a[0], a[1], a[2]);
  const vb = new THREE.Vector3(b[0], b[1], b[2]);
  const dir = vb.clone().sub(va);
  const len = dir.length() || 1;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  const mid = va.add(vb).multiplyScalar(0.5);
  return { matrix: new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)), length: len };
}

/**
 * Polyline with filleted corners -> dense point list with cumulative arc length.
 * Straight runs keep two points, bends get `segs` points (cheap tubes, exact flow UVs).
 */
function filletPath(points, radius = 0.6, segs = 8) {
  const P = points.map((p) => [p[0], p[1], p[2]]);
  const out = [P[0]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const nrm = (a) => {
    const l = len(a) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1];
    const b = P[i];
    const c = P[i + 1];
    const d0 = nrm(sub(b, a));
    const d1 = nrm(sub(c, b));
    const cos = clamp(d0[0] * d1[0] + d0[1] * d1[1] + d0[2] * d1[2], -1, 1);
    const turn = Math.acos(cos);
    if (turn < 1e-3 || radius <= 0) {
      out.push(b);
      continue;
    }
    const maxT = Math.min(len(sub(b, a)), len(sub(c, b))) * 0.48;
    const tLen = Math.min(radius * Math.tan(turn / 2), maxT);
    const p0 = [b[0] - d0[0] * tLen, b[1] - d0[1] * tLen, b[2] - d0[2] * tLen];
    const p1 = [b[0] + d1[0] * tLen, b[1] + d1[1] * tLen, b[2] + d1[2] * tLen];
    // Quadratic Bezier p0 -> b -> p1 approximates the circular fillet closely enough.
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      const u = 1 - t;
      out.push([
        u * u * p0[0] + 2 * u * t * b[0] + t * t * p1[0],
        u * u * p0[1] + 2 * u * t * b[1] + t * t * p1[1],
        u * u * p0[2] + 2 * u * t * b[2] + t * t * p1[2],
      ]);
    }
  }
  out.push(P[P.length - 1]);
  const cum = [0];
  for (let i = 1; i < out.length; i++) cum.push(cum[i - 1] + len(sub(out[i], out[i - 1])));
  return { pts: out, cum, length: cum[cum.length - 1] };
}

/** Point at arc length `s` along a filleted path (writes into `out`). */
function samplePath(path, s, out) {
  const { pts, cum } = path;
  const t = clamp(s, 0, path.length);
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo] || 1;
  const k = (t - cum[lo]) / span;
  const a = pts[lo];
  const b = pts[hi];
  out[0] = a[0] + (b[0] - a[0]) * k;
  out[1] = a[1] + (b[1] - a[1]) * k;
  out[2] = a[2] + (b[2] - a[2]) * k;
  return out;
}

/** Re-samples a path so no segment exceeds `step` metres (extrusion reveal granularity). */
function densifyPath(path, step = 0.5) {
  const src = path.pts;
  const out = [src[0]];
  for (let i = 1; i < src.length; i++) {
    const a = src[i - 1];
    const b = src[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / step));
    for (let k = 1; k <= n; k++) out.push([lerp(a[0], b[0], k / n), lerp(a[1], b[1], k / n), lerp(a[2], b[2], k / n)]);
  }
  const cum = [0];
  for (let i = 1; i < out.length; i++) cum.push(cum[i - 1] + Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1], out[i][2] - out[i - 1][2]));
  return { pts: out, cum, length: cum[cum.length - 1] };
}

/**
 * Tube swept along a path with parallel-transport frames; u = metres along the run,
 * v = 0..1 around. `radius` may be a function of the normalised position. `dense` re-samples
 * the run so the assembly reveal can extrude it ring by ring (`geometry.userData.kmSweep`).
 */
function sweepTubeGeo(THREE, srcPath, radius, radial = 16, { caps = false, dense = 0 } = {}) {
  const path = dense > 0 ? densifyPath(srcPath, dense) : srcPath;
  const pts = path.pts;
  const n = pts.length;
  const pos = [];
  const nor = [];
  const uvs = [];
  const idx = [];
  const T = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    const t = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    T.push(t);
  }
  let N = new THREE.Vector3();
  const t0 = T[0];
  const ref = Math.abs(t0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  N.crossVectors(t0, ref).normalize();
  const frames = [];
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const axis = new THREE.Vector3().crossVectors(T[i - 1], T[i]);
      const s = axis.length();
      if (s > 1e-6) {
        axis.normalize();
        const ang = Math.acos(clamp(T[i - 1].dot(T[i]), -1, 1));
        N = N.clone().applyAxisAngle(axis, ang);
      }
    }
    const B = new THREE.Vector3().crossVectors(T[i], N).normalize();
    frames.push([N.clone(), B]);
  }
  const rFn = typeof radius === 'function' ? radius : () => radius;
  for (let i = 0; i < n; i++) {
    const [Ni, Bi] = frames[i];
    const r = rFn(path.cum[i] / (path.length || 1));
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const cx = Math.cos(a);
      const sx = Math.sin(a);
      const dx = Ni.x * cx + Bi.x * sx;
      const dy = Ni.y * cx + Bi.y * sx;
      const dz = Ni.z * cx + Bi.z * sx;
      pos.push(pts[i][0] + dx * r, pts[i][1] + dy * r, pts[i][2] + dz * r);
      nor.push(dx, dy, dz);
      uvs.push(path.cum[i], j / radial);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = (i + 1) * (radial + 1) + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  if (caps) {
    for (const end of [0, n - 1]) {
      const c = pts[end];
      const dir = end === 0 ? T[0].clone().negate() : T[n - 1];
      const r = rFn(end === 0 ? 0 : 1);
      const base = pos.length / 3;
      pos.push(c[0], c[1], c[2]);
      nor.push(dir.x, dir.y, dir.z);
      uvs.push(path.cum[end], 0.5);
      const [Ni, Bi] = frames[end];
      for (let j = 0; j <= radial; j++) {
        const a = (j / radial) * Math.PI * 2;
        pos.push(
          c[0] + (Ni.x * Math.cos(a) + Bi.x * Math.sin(a)) * r,
          c[1] + (Ni.y * Math.cos(a) + Bi.y * Math.sin(a)) * r,
          c[2] + (Ni.z * Math.cos(a) + Bi.z * Math.sin(a)) * r
        );
        nor.push(dir.x, dir.y, dir.z);
        uvs.push(path.cum[end], j / radial);
      }
      for (let j = 0; j < radial; j++) {
        if (end === 0) idx.push(base, base + 2 + j, base + 1 + j);
        else idx.push(base, base + 1 + j, base + 2 + j);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  g.userData.kmSweep = { cum: path.cum, per: radial * 6, length: path.length };
  return g;
}

/** Index count revealing a swept tube up to arc length `s` (whole rings only). */
function sweepCount(info, s) {
  const { cum } = info;
  if (s >= info.length) return Infinity;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo * info.per;
}

/** Lathe around +Y from [[r, y], ...] profile points. */
function latheGeo(THREE, profile, segs = 48, phiStart = 0, phiLength = Math.PI * 2) {
  const pts = profile.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
  return new THREE.LatheGeometry(pts, segs, phiStart, phiLength);
}

/** Lathe around +X (drum, motors, volutes): rotate a +Y lathe by -90 deg about Z. */
function latheGeoX(THREE, profile, segs = 48, phiStart = 0, phiLength = Math.PI * 2) {
  const g = latheGeo(THREE, profile, segs, phiStart, phiLength);
  g.applyMatrix4(new THREE.Matrix4().makeRotationZ(-Math.PI / 2));
  return g;
}

function cylX(THREE, r, len, segs = 32, open = false) {
  const g = new THREE.CylinderGeometry(r, r, len, segs, 1, open);
  g.applyMatrix4(new THREE.Matrix4().makeRotationZ(-Math.PI / 2));
  return g;
}

function cylZ(THREE, r, len, segs = 32, open = false) {
  const g = new THREE.CylinderGeometry(r, r, len, segs, 1, open);
  g.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  return g;
}

/** Thin straight member (truss chord / diagonal) between two points. */
function addMember(THREE, bin, key, a, b, t = 0.12) {
  const { matrix, length } = mat4Between(THREE, a, b);
  bin.add(key, new THREE.BoxGeometry(t, length, t), matrix, { uv: 'world', uvScale: 0.6 });
}

function addRod(THREE, bin, key, a, b, r = 0.05, segs = 8) {
  const { matrix, length } = mat4Between(THREE, a, b);
  bin.add(key, new THREE.CylinderGeometry(r, r, length, segs, 1), matrix);
}

// ---------------------------------------------------------------------------
// GLSL (injected into MeshStandardMaterial so lighting, shadows and env stay physical)
// ---------------------------------------------------------------------------

const GLSL_NOISE = /* glsl */ `
float kmHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
vec2 kmHash2(vec2 p) {
  return vec2(kmHash(p), kmHash(p + 17.13));
}
float kmNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(kmHash(i), kmHash(i + vec2(1.0, 0.0)), u.x), mix(kmHash(i + vec2(0.0, 1.0)), kmHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;

/**
 * Spotlight recession for the custom shaders (contract §6 setSpotlight): desaturate and lift
 * toward the warm paper so unfocused equipment steps back without disappearing.
 */
const GLSL_DIM = /* glsl */ `
uniform float uKmDim;
vec3 kmDimCol(vec3 c, float k) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(c, vec3(l) * 0.72 + vec3(0.085, 0.08, 0.07), clamp(k, 0.0, 1.0) * 0.75);
}
`;

/** Adds `uKmDim` to a patched standard shader; applied after the material colour is final. */
function injectDim(shader, uniforms) {
  if (!uniforms.uKmDim) uniforms.uKmDim = { value: 0 };
  shader.uniforms.uKmDim = uniforms.uKmDim;
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${GLSL_DIM}`)
    .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = kmDimCol(diffuseColor.rgb, uKmDim);');
}

/**
 * Grinding media: dark brushed forged steel and cast iron. Per-instance colour comes from
 * `instanceColor`; per-instance roughness / metalness from the `aKmBall` attribute.
 */
function makeBallMaterial(THREE, clip) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.85, envMapIntensity: 1.05, clippingPlanes: clip });
  const uniforms = {};
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aKmBall;\nvarying vec2 vKmBall;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKmBall = aKmBall;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vKmBall;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vKmBall.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vKmBall.y;');
    injectDim(shader, uniforms);
  };
  m.customProgramCacheKey = () => 'km-balls-v2';
  return m;
}

/**
 * Digital Thread crest (contract §6 setDigitalThreadSweep): a faint brass datum line on the
 * slab along the process spine with station studs; a brass-teal crest travels west -> east.
 */
function makeSweepMaterial(THREE, { brass, teal }) {
  return new THREE.ShaderMaterial({
    uniforms: { uPhase: { value: -1 }, uOn: { value: 0 }, uBrass: { value: new THREE.Color().fromArray(brass) }, uTeal: { value: new THREE.Color().fromArray(teal) } },
    vertexShader: /* glsl */ `
attribute float aU;
attribute float aE;
varying float vU;
varying float vE;
void main() {
  vU = aU;
  vE = aE;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: /* glsl */ `
uniform float uPhase;
uniform float uOn;
uniform vec3 uBrass;
uniform vec3 uTeal;
varying float vU;
varying float vE;
void main() {
  float d = vU - uPhase;
  // Crest plus a short fading wake behind it (west of the crest).
  float crest = exp(-d * d / 0.0028) + 0.4 * exp(d / 0.08) * step(d, 0.0) * step(-0.3, d);
  float soft = 1.0 - smoothstep(0.55, 1.0, vE);
  vec3 col = mix(uBrass, uTeal, clamp(crest * 1.2, 0.0, 1.0));
  float a = uOn * soft * (0.38 + 0.62 * clamp(crest, 0.0, 1.0));
  gl_FragColor = vec4(col, a);
  #include <encodings_fragment>
}`,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
}

/** Pipe cores: flowing pulp / water / air along u (metres), grain and copper flecks. */
function makeFlowMaterial(THREE, { fine, coarse, fleck = [0.83, 0.64, 0.27], roughness = 0.38, metalness = 0.0, envMapIntensity = 0.7 }) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness, metalness, envMapIntensity });
  const uniforms = {
    uPhase: { value: 0 },
    uCoarse: { value: 0 },
    uTurb: { value: 0.5 },
    uFleck: { value: 0 },
    uBubble: { value: 0 },
    uGlow: { value: 0 },
    uColFine: { value: new THREE.Color().fromArray(fine) },
    uColCoarse: { value: new THREE.Color().fromArray(coarse) },
    uFleckCol: { value: new THREE.Color().fromArray(fleck) },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vKmUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKmUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vKmUv;
uniform float uPhase;
uniform float uCoarse;
uniform float uTurb;
uniform float uFleck;
uniform float uBubble;
uniform float uGlow;
uniform vec3 uColFine;
uniform vec3 uColCoarse;
uniform vec3 uFleckCol;
${GLSL_NOISE}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float kmRough = roughness;
float kmMetal = metalness;
{
  float s = vKmUv.x - uPhase;
  float a = vKmUv.y;
  vec2 p = vec2(s * 1.15, a * 5.0);
  float warp = kmNoise(p * 0.6 + 3.1) * 2.0 * (0.35 + uTurb);
  float swirl = kmNoise(vec2(p.x + warp, p.y * (1.0 + uTurb)));
  float grain = kmNoise(vec2(s * 21.0, a * 44.0));
  vec3 col = mix(uColFine, uColCoarse, uCoarse);
  col *= 0.84 + 0.28 * smoothstep(0.3, 0.7, swirl) * (0.45 + 0.55 * uCoarse);
  col *= 0.92 + 0.16 * grain * (0.15 + 0.85 * uCoarse);
  vec2 fq = vec2(s * 7.0, a * 22.0);
  float fh = kmHash(floor(fq));
  float fleck = step(1.0 - uFleck * 0.22, fh) * (1.0 - smoothstep(0.18, 0.42, length(fract(fq) - 0.5)));
  col = mix(col, uFleckCol, fleck);
  kmRough = mix(roughness, 0.18, fleck);
  kmMetal = mix(metalness, 0.8, fleck);
  vec2 bq = vec2(s * 3.2, a * 9.0);
  float bh = kmHash(floor(bq) + 7.0);
  float bubble = step(1.0 - uBubble * 0.35, bh) * (1.0 - smoothstep(0.12, 0.34, length(fract(bq) - 0.5)));
  col = mix(col, vec3(0.93, 0.95, 0.96), bubble * 0.8);
  diffuseColor.rgb = col * (1.0 + uGlow);
}`
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kmRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kmMetal;');
    injectDim(shader, uniforms);
  };
  m.customProgramCacheKey = () => 'km-flow-v2';
  return m;
}

/**
 * Metallic chalcopyrite froth. Vertex attribute aFr = (pulp interface y, overflow lip y, s):
 * s in 0..1 is the front strip height, s = 2 marks the top surface. Two Voronoi layers (large
 * bubbles over interstitial fines) give a gold-bronze-malachite specular relief with Plateau
 * borders; a loaded froth stands tall and calm, crowning over the lip. Copper loss reads as
 * a thin, grey, coarse and restless head (`uTurb`: MONITOR stress vs AUTO recovery).
 */
function makeFrothMaterial(THREE, { dull, copper, gold, malachite, flat = false }) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.2, envMapIntensity: 1.2 });
  m.extensions = { derivatives: true };
  const uniforms = {
    uTime: { value: 0 },
    uHeight: { value: 0.8 },
    uLoad: { value: 0.8 },
    uStab: { value: 0.8 },
    uTurb: { value: 0.3 },
    uDull: { value: new THREE.Color().fromArray(dull) },
    uCopper: { value: new THREE.Color().fromArray(copper) },
    uGold: { value: new THREE.Color().fromArray(gold) },
    uMala: { value: new THREE.Color().fromArray(malachite) },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
${flat ? '' : 'attribute vec3 aFr;'}
uniform float uTime;
uniform float uHeight;
uniform float uTurb;
uniform float uStab;
varying vec3 vKmW;
varying float vKmTop;
varying float vKmS;
${GLSL_NOISE}`
      )
      .replace(
        '#include <begin_vertex>',
        flat
          ? `#include <begin_vertex>
vKmTop = 1.0;
vKmS = 1.0;
vKmW = (modelMatrix * vec4(transformed, 1.0)).xyz;`
          : `vec3 transformed = vec3(position);
float kmH = mix(aFr.x + 0.15, aFr.y, uHeight);
if (aFr.z > 1.5) {
  vec2 q = position.xz;
  // Slow heave; a stressed froth (high uTurb) churns faster and deeper.
  float heave = kmNoise(q * 1.1 + vec2(uTime * (0.05 + 0.22 * uTurb), 0.0)) * (0.04 + 0.1 * uTurb)
              + kmNoise(q * 3.4 - vec2(0.0, uTime * (0.07 + 0.32 * uTurb))) * (0.015 + 0.05 * uTurb) * (1.3 - uStab);
  // A loaded head crowns gently over the cell centre line.
  float zn = position.z / 2.0;
  float crown = max(0.0, 1.0 - zn * zn) * 0.2 * uHeight * uHeight;
  transformed.y = kmH + heave + crown;
  vKmTop = 1.0;
  vKmS = 1.0;
} else {
  transformed.y = mix(aFr.x, kmH, aFr.z);
  vKmTop = 0.0;
  vKmS = aFr.z;
}
vKmW = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform float uLoad;
uniform float uStab;
uniform float uTurb;
uniform vec3 uDull;
uniform vec3 uCopper;
uniform vec3 uGold;
uniform vec3 uMala;
varying vec3 vKmW;
varying float vKmTop;
varying float vKmS;
${GLSL_NOISE}
vec4 kmVoronoi(vec2 x, float wob) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float d1 = 8.0;
  float d2 = 8.0;
  float id = 0.0;
  vec2 c1 = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = kmHash2(n + g);
      o = 0.5 + 0.36 * sin(wob + 6.2831 * o);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = kmHash(n + g); c1 = r; }
      else if (d < d2) { d2 = d; }
    }
  }
  return vec4(sqrt(d1), sqrt(d2) - sqrt(d1), id, atan(c1.y, c1.x));
}
vec3 kmFilm(float x) {
  return 0.5 + 0.5 * cos(6.2831 * (x + vec3(0.0, 0.33, 0.67)));
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float kmRough = 0.36;
float kmMetal = 0.1;
vec3 kmDn = vec3(0.0);
{
  vec2 q = vKmTop > 0.5 ? vKmW.xz : vec2(vKmW.x, vKmW.y * 1.4);
  float bubbleScale = mix(2.2, 4.6, uStab);
  vec2 bq = q * bubbleScale;
  float wob = uTime * (0.1 + 0.75 * uTurb);
  vec4 vor = kmVoronoi(bq, wob);
  vec4 fin = kmVoronoi(bq * 2.6 + 11.3, wob * 1.4 + 1.7);
  float px = max(fwidth(bq.x), fwidth(bq.y));
  float detail = 1.0 - smoothstep(0.18, 0.55, px);
  float detail2 = 1.0 - smoothstep(0.07, 0.22, px);
  float cap = 1.0 - smoothstep(0.0, 0.62, vor.x);
  float cap2 = 1.0 - smoothstep(0.0, 0.6, fin.x);
  float border = 1.0 - smoothstep(0.0, 0.06 + px, vor.y);
  float border2 = 1.0 - smoothstep(0.0, 0.07 + px * 2.6, fin.y);
  // Fine bubbles fill the Plateau channels between the large ones.
  float fineW = smoothstep(0.3, 0.7, vor.x) * detail2;
  vec2 toC = vec2(cos(vor.w), sin(vor.w)) * vor.x;
  vec2 toF = vec2(cos(fin.w), sin(fin.w)) * fin.x;
  vec3 V = normalize(cameraPosition - vKmW);
  vec2 slope = toC * 1.25 * detail * (1.0 - fineW * 0.6) + toF * 0.8 * fineW;
  vec3 Nw = vKmTop > 0.5 ? normalize(vec3(-slope.x, 1.0, -slope.y)) : vec3(0.0, 0.0, 1.0);
  float ndv = clamp(dot(Nw, V), 0.0, 1.0);
  float load = clamp(uLoad, 0.0, 1.0);
  vec3 base = mix(uDull, uCopper, smoothstep(0.05, 0.95, load));
  // Mineralised crowns carry a gold sheen; a few bubbles and the films hold malachite.
  base = mix(base, uGold, pow(cap, 2.4) * 0.32 * load);
  base = mix(base, uMala, step(0.95, vor.z) * 0.26 * load);
  vec3 film = kmFilm(vor.z * 0.9 + (1.0 - ndv) * 1.2 + uTime * 0.01);
  float filmW = (0.06 + 0.16 * (1.0 - ndv) + 0.06 * cap) * (0.2 + 0.5 * load) * detail;
  vec3 col = mix(base, base * (0.66 + film * 0.68), filmW);
  // Each bubble reads as a dome: dark Plateau rims, lit crowns, a glint toward the key light.
  float dome = mix(1.0, 0.56 + 0.44 * pow(cap, 0.55), detail);
  col *= dome;
  col *= mix(1.0, mix(0.55, 0.34, load), border * detail);
  col = mix(col, col * mix(0.7, 0.5, load) + uMala * 0.04 * load, border2 * fineW * 0.7);
  float glint = 1.0 - smoothstep(0.02, 0.1, length(toC - vec2(0.17, -0.13)));
  float sheen = 1.0 - smoothstep(0.0, 0.26, length(toC - vec2(0.12, -0.09)));
  float glint2 = 1.0 - smoothstep(0.01, 0.09, length(toF - vec2(0.15, -0.11)));
  vec3 spec = mix(uGold, vec3(1.0, 0.98, 0.93), 0.6);
  float topK = vKmTop > 0.5 ? 1.0 : 0.4;
  col += uGold * sheen * 0.14 * load * detail * topK;
  col += spec * glint * 0.85 * (0.4 + 0.6 * load) * detail * topK;
  col += spec * glint2 * 0.35 * fineW * (0.35 + 0.65 * load);
  float popRate = mix(0.0, 0.05, clamp(uTurb, 0.0, 1.0)) * (1.0 - 0.6 * uStab);
  float pop = step(1.0 - popRate, fract(vor.z * 37.0 + floor(uTime * 0.7 + vor.z * 5.0) * 0.618)) * cap * detail;
  col = mix(col, uDull * 0.45, pop * 0.85);
  if (vKmTop < 0.5) {
    col *= mix(0.55, 1.0, smoothstep(0.0, 0.55, vKmS));
  }
  kmRough = mix(0.5, 0.17, load) + border * 0.14;
  kmMetal = mix(0.05, 0.78, load) * (0.3 + 0.7 * max(cap, cap2 * fineW));
  kmDn = vKmTop > 0.5 ? vec3(-slope.x, 0.0, -slope.y) * 1.05 : vec3(-toC.x, -toC.y, 0.0) * 0.7 * detail;
  diffuseColor.rgb = col;
}`
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kmRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kmMetal;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
normal = normalize(normal + (viewMatrix * vec4(kmDn, 0.0)).xyz);`
      );
    injectDim(shader, uniforms);
  };
  m.customProgramCacheKey = () => (flat ? 'km-froth-flat-v2' : 'km-froth-v2');
  return m;
}

/** Thickener overflow surface: clear water vs turbid copper-loss pulp, rake wake, feedwell rings. */
function makeThickenerSurfaceMaterial(THREE, { clear, turbid, glint }) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0, transparent: true, opacity: 1, envMapIntensity: 1.1 });
  const uniforms = {
    uTime: { value: 0 },
    uLoss: { value: 0 },
    uRake: { value: 0 },
    uCenter: { value: new THREE.Vector2(0, 0) },
    uClear: { value: new THREE.Color().fromArray(clear) },
    uTurbid: { value: new THREE.Color().fromArray(turbid) },
    uGlint: { value: new THREE.Color().fromArray(glint) },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKmW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKmW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKmW;
uniform float uTime;
uniform float uLoss;
uniform float uRake;
uniform vec2 uCenter;
uniform vec3 uClear;
uniform vec3 uTurbid;
uniform vec3 uGlint;
${GLSL_NOISE}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float kmRough = roughness;
float kmMetal = 0.0;
vec3 kmDn = vec3(0.0);
{
  vec2 d = vKmW.xz - uCenter;
  float r = length(d);
  float ang = atan(d.y, d.x);
  float rings = sin(r * 5.5 - uTime * 0.9) * 0.5 + 0.5;
  float wake = exp(-pow(mod(ang - uRake + 3.14159, 6.28318) - 3.14159, 2.0) * 18.0) * smoothstep(1.4, 3.0, r);
  float cloud = kmNoise(d * 0.55 + vec2(uTime * 0.03, 0.0)) * 0.6 + kmNoise(d * 1.7 - uTime * 0.05) * 0.4;
  float turb = clamp(uLoss * (0.75 + 0.5 * cloud) + (1.0 - smoothstep(1.0, 2.6, r)) * 0.25, 0.0, 1.0);
  vec3 col = mix(uClear, uTurbid, turb);
  col *= 0.94 + 0.08 * rings * (1.0 - smoothstep(1.5, 4.5, r));
  col = mix(col, col * 1.12, wake * 0.6);
  vec2 gq = d * 9.0 + vec2(uTime * 0.05, 0.0);
  float gh = kmHash(floor(gq));
  float glint = step(1.0 - uLoss * 0.16, gh) * (1.0 - smoothstep(0.1, 0.36, length(fract(gq) - 0.5)));
  col = mix(col, uGlint, glint);
  kmMetal = glint * 0.9;
  kmRough = mix(roughness, 0.2, glint) + uLoss * 0.12;
  kmDn = vec3(d.x, 0.0, d.y) / max(r, 0.001) * (rings - 0.5) * 0.06 * (1.0 - smoothstep(1.5, 4.5, r)) + vec3(0.0, 0.0, wake * 0.04);
  diffuseColor.rgb = col;
  diffuseColor.a = opacity * mix(0.55, 0.98, smoothstep(0.1, 0.8, uLoss));
}`
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kmRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kmMetal;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
normal = normalize(normal + (viewMatrix * vec4(kmDn, 0.0)).xyz);`
      );
    injectDim(shader, uniforms);
  };
  m.customProgramCacheKey = () => 'km-thick-v2';
  return m;
}

/**
 * Thickener liquor column seen through the acrylic tank wall: clear liquor over a hindered-settling
 * haze and the mud bed. Copper loss (fines carried to tails) clouds the liquor and lifts the bed.
 */
function makeThickenerLiquorMaterial(THREE, { clear, turbid, haze, mud, mudDeep }) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0, envMapIntensity: 0.55, side: THREE.DoubleSide });
  const uniforms = {
    uTime: { value: 0 },
    uLoss: { value: 0 },
    uBedLo: { value: 0.9 },
    uBedHi: { value: 2.7 },
    uClear: { value: new THREE.Color().fromArray(clear) },
    uTurbid: { value: new THREE.Color().fromArray(turbid) },
    uHaze: { value: new THREE.Color().fromArray(haze) },
    uMud: { value: new THREE.Color().fromArray(mud) },
    uMudDeep: { value: new THREE.Color().fromArray(mudDeep) },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKmP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKmP = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKmP;
uniform float uTime;
uniform float uLoss;
uniform float uBedLo;
uniform float uBedHi;
uniform vec3 uClear;
uniform vec3 uTurbid;
uniform vec3 uHaze;
uniform vec3 uMud;
uniform vec3 uMudDeep;
${GLSL_NOISE}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  float y = vKmP.y;
  float a = atan(vKmP.z, vKmP.x);
  float bed = mix(uBedLo, uBedHi, uLoss);
  float wob = (kmNoise(vec2(a * 7.0 + uTime * 0.02, 1.3)) - 0.5) * 0.12;
  vec3 liquor = mix(uClear, uTurbid, smoothstep(0.05, 0.85, uLoss));
  float hz = smoothstep(bed + 0.35 + 0.9 * uLoss, bed, y);
  vec3 col = mix(liquor, uHaze, hz * (0.45 + 0.4 * uLoss));
  float cloud = kmNoise(vec2(a * 3.0 - uTime * 0.015, y * 1.6));
  col *= 0.95 + 0.1 * cloud * (0.3 + uLoss);
  float inBed = smoothstep(bed + 0.03, bed - 0.03, y + wob);
  float depth = clamp((bed - y) / max(0.3, bed - 0.4), 0.0, 1.0);
  float strata = kmNoise(vec2(a * 22.0, y * 16.0));
  vec3 mud = mix(uMud, uMudDeep, depth) * (0.9 + 0.16 * strata);
  col = mix(col, mud, inBed);
  col *= 1.0 - 0.22 * exp(-pow((y + wob - bed) / 0.05, 2.0));
  diffuseColor.rgb = col;
}`
      );
    injectDim(shader, uniforms);
  };
  m.customProgramCacheKey = () => 'km-liquor-v2';
  return m;
}

/** Flotation cell pulp seen through the front glass: dark slurry with rising air bubbles. */
function makeCellPulpMaterial(THREE, { color, glint }) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0, envMapIntensity: 0.6 });
  const uniforms = { uTime: { value: 0 }, uAir: { value: 0.5 }, uLoss: { value: 0 }, uCol: { value: new THREE.Color().fromArray(color) }, uGlint: { value: new THREE.Color().fromArray(glint) } };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKmW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKmW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vKmW;
uniform float uTime;
uniform float uAir;
uniform float uLoss;
uniform vec3 uCol;
uniform vec3 uGlint;
${GLSL_NOISE}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  vec2 q = vec2(vKmW.x * 5.0 + vKmW.z * 3.0, vKmW.y * 3.0 - uTime * (0.5 + uAir));
  float h = kmHash(floor(q));
  float b = step(1.0 - (0.1 + uAir * 0.16), h) * (1.0 - smoothstep(0.05, 0.18, length(fract(q) - 0.5)));
  float swirl = kmNoise(vec2(vKmW.x * 1.3, vKmW.y * 1.8 - uTime * 0.2));
  // Unrecovered chalcopyrite turns the grey slurry a dull brass-ochre.
  vec3 brassy = vec3(0.30, 0.215, 0.085);
  vec3 col = mix(uCol, brassy, smoothstep(0.15, 1.0, uLoss) * 0.8) * (0.88 + 0.2 * swirl);
  col = mix(col, vec3(0.78, 0.79, 0.77), b * 0.3);
  // Unfloated chalcopyrite: brassy glints stay in the pulp while recovery is poor.
  vec2 gq = vec2(vKmW.x * 7.0 + vKmW.z * 2.0, vKmW.y * 7.0 + uTime * 0.15);
  float g = step(1.0 - uLoss * uLoss * 0.32, kmHash(floor(gq) + 3.0)) * (1.0 - smoothstep(0.12, 0.34, length(fract(gq) - 0.5)));
  col = mix(col, uGlint, g * 0.9);
  diffuseColor.rgb = col;
}`
      );
    injectDim(shader, uniforms);
  };
  m.customProgramCacheKey = () => 'km-cellpulp-v2';
  return m;
}

const BG_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

const BG_FRAG = /* glsl */ `
uniform vec3 uCenter;
uniform vec3 uMid;
uniform vec3 uEdge;
uniform float uAspect;
varying vec2 vUv;
void main() {
  vec2 p = vUv - vec2(0.5, 0.6);
  p.x *= uAspect;
  float d = length(p) / (0.5 * max(uAspect, 1.0));
  vec3 c = mix(uCenter, uMid, smoothstep(0.0, 0.8, d));
  c = mix(c, uEdge, smoothstep(0.8, 1.6, d));
  gl_FragColor = vec4(c, 1.0);
  #include <encodings_fragment>
}
`;

// ---------------------------------------------------------------------------
// Procedural maquette layout (metres; +Y up, origin = slab top centre, flow -X -> +X,
// cutaway face toward +Z). Shared by the WebGL builders and the Canvas2D elevation.
// ---------------------------------------------------------------------------

const LAYOUT = Object.freeze({
  slab: { x0: -41.4, x1: 41.4, z0: -14.0, z1: 8.8, t: 0.6 },
  rock: { x0: -42.6, x1: 42.6, z0: -14.8, z1: 9.6, y0: -5.4, y1: -0.6 },
  base: { inset: 0.5, y0: -5.72 },
  // Slim recessed datum bar on the front lower lip of the plinth (mode: slate / ochre / teal).
  datum: { y0: -4.9, y1: -4.74, depth: 0.08 },
  // Overview framing keeps the plinth face down to here in view (the lower lip may bleed).
  frameLipY: -3.25,
  // Rear (-Z) hall skeleton: column line, crane runway and clerestory band.
  hall: { z: -13.55, x0: -40, x1: 40, bays: 6, top: 17.9, runway: 17.2, glass: [13.6, 16.5] },
  // Digital Thread spine on the slab, in front of the machines (crusher -> thickener).
  spine: { z: 7.75, x0: -37.4, x1: 27.4, stations: [-34.1, -25.6, -14.0, -5.2, -2.0, 13.4, 27.0] },
  mill: { x: -14, y: 5.4, R: 3.6, half: 3.2, cut: 1.5, gearX: -16.5 },
  conveyor: { tail: [-30.4, 2.2, 0], head: [-21.6, 7.0, 0] },
  sump: { x0: -8.0, x1: -4.8, z0: -1.7, z1: 1.7, y0: 0.3, y1: 3.9 },
  pump: { x: -5.2, y: 1.35, z: 3.6 },
  cyclone: { x: -2.0, z: -1.0, deck: 7.4, ring: 1.45 },
  conduit: { y: 14.2, z: -5.4, x0: -23.6, x1: 9.6, gap: 0.95 },
  arch: { legX: 6.0, apexY: 16.6 },
  flot: { x0: 6.2, pitch: 2.4, w: 2.25, z0: -2.0, z1: 2.0, base: 0.8, top: 4.2, step: 0.12, n: 6 },
  thick: { x: 32.4, z: 0, R: 8.4, surf: 3.05 },
  bus: { x0: -35.5, x1: 33.5, y0: 9.8, y1: 10.9, z: -10.4 },
});

const CONDUIT_Y = LAYOUT.conduit.y;
const CONDUIT_Z = LAYOUT.conduit.z;

/** Feedback drop lines: conduit -> actuator (bead targets). */
const DROPS = Object.freeze({
  'mill-01.water_sp_m3h': [[-22.8, CONDUIT_Y, CONDUIT_Z], [-22.8, 11.2, CONDUIT_Z], [-22.8, 11.2, -7.0], [-22.8, 10.55, -7.0]],
  'conveyor-01.feed_rate_sp_tph': [[-21.6, CONDUIT_Y, CONDUIT_Z], [-21.6, 9.4, CONDUIT_Z], [-21.6, 9.4, -1.3], [-21.6, 7.85, -1.3]],
  'pump-01.speed_sp_rpm': [[-2.6, CONDUIT_Y, CONDUIT_Z], [-2.6, 12.6, CONDUIT_Z], [-2.6, 12.6, 3.6], [-2.6, 2.58, 3.6]],
  'flotation-01.air_sp_m3h': [[5.8, CONDUIT_Y, CONDUIT_Z], [5.8, 7.4, CONDUIT_Z], [5.8, 7.4, -2.9], [5.8, 6.42, -2.9]],
  'doser-01.collector_sp_gpt': [[8.4, CONDUIT_Y, CONDUIT_Z], [8.4, 4.2, CONDUIT_Z], [8.4, 4.2, -6.25], [8.4, 3.02, -6.25]],
});

/** Process pipe runs (node, kind, radius, polyline). */
const PIPES = Object.freeze([
  { node: 'SlurryPipe_Feed', kind: 'pulp', r: 0.45, pts: [[-5.2, 2.45, 3.6], [-5.2, 6.4, 3.6], [-5.2, 6.4, -1.0], [-2.0, 6.4, -1.0], [-2.0, 7.95, -1.0]] },
  { node: 'SlurryPipe_Underflow', kind: 'pulp', r: 0.4, pts: [[-3.03, 7.72, -2.03], [-4.6, 7.6, -4.2], [-18.9, 7.3, -4.2], [-20.1, 7.3, -1.0], [-20.75, 7.3, -0.55]] },
  { node: 'SlurryPipe_Overflow', kind: 'overflow', r: 0.42, pts: [[-0.55, 11.35, -1.0], [3.6, 11.35, -1.0], [4.8, 10.2, -0.2], [4.8, 5.5, -0.2], [5.6, 4.95, 0.0]] },
  { node: 'SlurryPipe_Concentrate', kind: 'concentrate', r: 0.38, pts: [[21.6, 3.15, -1.8], [22.8, 3.15, -1.8], [22.8, 3.7, -11.4], [24.0, 3.7, -11.4], [24.0, 3.05, -11.4]] },
  { node: 'SlurryPipe_Tailings', kind: 'tailings', r: 0.42, pts: [[20.6, 1.3, 1.25], [22.8, 1.3, 1.25], [22.8, 4.6, 1.25], [31.9, 4.6, 1.25], [31.9, 3.9, 0.8]] },
  { node: 'WaterPipe_Makeup', kind: 'water', r: 0.34, pts: [[-22.8, 0.25, -11.5], [-22.8, 9.8, -11.5], [-22.8, 9.8, 0.6], [-21.75, 9.8, 0.6], [-21.75, 8.0, 0.6]] },
]);

const AIR_HEADER = Object.freeze([[5.0, 0.7, -2.9], [5.0, 5.6, -2.9], [20.9, 5.6, -2.9]]);

function cellX0(i) {
  return LAYOUT.flot.x0 + i * LAYOUT.flot.pitch;
}

function cellTop(i) {
  return LAYOUT.flot.top - i * LAYOUT.flot.step;
}

/** Approximate node AABBs of the procedural layout (Canvas2D elevation, pins, presets). */
function layoutBounds() {
  const C = LAYOUT.conduit;
  const b = (x0, y0, z0, x1, y1, z1) => ({ min: [x0, y0, z0], max: [x1, y1, z1] });
  const out = {
    Crusher_01: b(-37.0, 0, -2.7, -31.0, 9.9, 2.7),
    Aspiration_01: b(-37.95, 0, -12.15, -32.6, 17.3, -2.5),
    FeedConveyor_01: b(-31.0, 0, -1.6, -20.0, 8.2, 1.0),
    Mill_01: b(-22.2, 0, -3.9, -7.25, 9.85, 3.9),
    Mill_01_Drum: b(-19.3, 1.8, -3.82, -7.5, 9.0, 3.82),
    Mill_01_Drive: b(-25.6, 0, -4.05, -16.25, 9.45, 6.95),
    Sump_01: b(-8.1, 0, -1.8, -4.7, 3.9, 1.8),
    SlurryPump_01: b(-6.15, 0, 1.6, -1.0, 2.5, 4.4),
    CyclonePack_01: b(-4.45, 0, -3.45, 0.45, 11.6, 1.45),
    ReagentDoser_01: b(6.3, 0, -8.1, 10.5, 6.36, -0.64),
    FlotationBank_01: b(5.0, 0, -2.7, 21.7, 5.3, 2.7),
    FlotationFroth_01: b(6.2, 3.2, -2.55, 20.45, 4.3, 2.55),
    Thickener_01: b(23.4, 0, -9.0, 41.4, 5.1, 9.0),
    Thickener_01_Rake: b(24.4, 0.2, -8.0, 40.4, 4.1, 8.0),
    PowerBus_01: b(-35.5, 0, -11.0, 33.6, 11.5, -9.6),
    SlurryPipe_Feed: b(-5.6, 2.1, -1.4, -1.6, 8.0, 4.0),
    SlurryPipe_Underflow: b(-21.1, 6.9, -4.6, -2.7, 8.1, -0.2),
    SlurryPipe_Overflow: b(-0.6, 4.6, -1.4, 5.9, 11.7, 0.3),
    SlurryPipe_Concentrate: b(21.3, 2.7, -11.8, 24.3, 4.0, -1.4),
    SlurryPipe_Tailings: b(20.2, 0.9, 0.4, 32.3, 5.0, 1.7),
    WaterPipe_Makeup: b(-23.1, 0, -11.8, -21.4, 10.1, 0.9),
    AirHeader_Flotation: b(3.2, 0, -4.6, 21.2, 6.4, -0.2),
    FeedbackConduit_01: b(C.x0 - 0.45, 0, -7.25, C.x1 + 0.45, 17.75, 3.8),
  };
  return out;
}

// ---------------------------------------------------------------------------
// Procedural builders. `C` = {THREE, M (materials), refs, nodes, plant, stage, lin}
// ---------------------------------------------------------------------------

function nodeGroup(C, name, parent = C.plant) {
  const g = new C.THREE.Group();
  g.name = name;
  parent.add(g);
  C.nodes.set(name, g);
  return g;
}

function addMesh(C, parent, geo, mat, { cast = true, receive = true, name = '' } = {}) {
  const m = new C.THREE.Mesh(geo, mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  if (name) m.name = name;
  parent.add(m);
  return m;
}

/** Square/rectangular frustum (hoppers) via a 4-sided cylinder. */
function frustumGeo(THREE, topW, topD, botW, botD, h, open = true) {
  const g = new THREE.CylinderGeometry(Math.SQRT1_2, Math.SQRT1_2, h, 4, 1, open);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 4));
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const top = pos.getY(i) > 0;
    pos.setX(i, pos.getX(i) * (top ? topW : botW));
    pos.setZ(i, pos.getZ(i) * (top ? topD : botD));
  }
  const flat = g.toNonIndexed();
  g.dispose();
  flat.computeVertexNormals();
  return flat;
}

function buildStage(C) {
  const { THREE, M } = C;
  const L = LAYOUT;
  const root = C.stage;
  const R = L.rock;
  const H = R.y1 - R.y0;
  const rzc = (R.z0 + R.z1) / 2;
  const B = L.base;
  // The plinth rises from the table during the reveal: it scales about the base-plate bottom.
  const g = new THREE.Group();
  g.name = 'KM_Plinth';
  root.add(g);
  C.refs.plinth = g;
  // Bedrock section faces: strata v spans the plinth height once; u repeats every 14 m.
  const face = (w, cx, cz, rotY) => {
    const geo = new THREE.PlaneGeometry(w, H, 1, 1);
    const uv = geo.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / 14), uv.getY(i));
    const m = addMesh(C, g, geo, M.strata, { cast: false });
    m.position.set(cx, (R.y0 + R.y1) / 2, cz);
    m.rotation.y = rotY;
    return m;
  };
  face(R.x1 - R.x0, 0, R.z0, Math.PI);
  // Front face in pieces around the datum channel, strata UVs kept continuous across the cut.
  const D = L.datum;
  const len = R.x1 - R.x0 - 1.6;
  const frontRect = (x0, x1, y0, y1) => {
    const geo = new THREE.PlaneGeometry(x1 - x0, y1 - y0, 1, 1);
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      const x = pos.getX(i) + (x0 + x1) / 2;
      const y = pos.getY(i) + (y0 + y1) / 2;
      uv.setXY(i, (x - R.x0) / 14, (y - R.y0) / H);
    }
    const m = addMesh(C, g, geo, M.strata, { cast: false });
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, R.z1);
    return m;
  };
  frontRect(R.x0, R.x1, D.y1, R.y1);
  frontRect(R.x0, R.x1, R.y0, D.y0);
  frontRect(R.x0, -len / 2, D.y0, D.y1);
  frontRect(len / 2, R.x1, D.y0, D.y1);
  face(R.z1 - R.z0, R.x1, rzc, Math.PI / 2);
  face(R.z1 - R.z0, R.x0, rzc, -Math.PI / 2);
  // Gravel apron around the slab.
  const apron = new THREE.PlaneGeometry(R.x1 - R.x0, R.z1 - R.z0, 1, 1);
  const auv = apron.getAttribute('uv');
  for (let i = 0; i < auv.count; i++) auv.setXY(i, auv.getX(i) * ((R.x1 - R.x0) / 6), auv.getY(i) * ((R.z1 - R.z0) / 6));
  const ap = addMesh(C, g, apron, M.gravel, { cast: false });
  ap.rotation.x = -Math.PI / 2;
  ap.position.set(0, R.y1, rzc);
  // Board-formed foundation slab.
  const S = L.slab;
  const slabGeo = boxProjectUV(roundedBoxGeo(THREE, S.x1 - S.x0, S.t + 0.6, S.z1 - S.z0, 0.08, 2), 0.28);
  const slab = addMesh(C, g, slabGeo, M.concrete, { cast: false });
  slab.position.set((S.x0 + S.x1) / 2, -(S.t + 0.6) / 2, (S.z0 + S.z1) / 2);
  C.refs.slab = slab;
  // Museum base plate (set back under the bedrock: a shadow reveal) and table contact shadow.
  const base = addMesh(C, g, roundedBoxGeo(THREE, R.x1 - R.x0 - B.inset * 2, R.y0 - B.y0, R.z1 - R.z0 - B.inset * 2, 0.04, 1), M.basePlate, { cast: false });
  base.position.set(0, (R.y0 + B.y0) / 2, rzc);
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(R.x1 - R.x0 + 14, R.z1 - R.z0 + 10), M.contact);
  contact.rotation.x = -Math.PI / 2;
  contact.position.set(0.8, B.y0 - 0.01, rzc + 0.6);
  contact.renderOrder = -2;
  root.add(contact);
  // No sun-shadow catcher on the table: the plinth is grounded by the soft contact plane, and the
  // machines' long shadows would fall past the plinth edge as ghost rings on the floor.

  // Datum bar: a slim channel cut 14 cm into the front lower lip, flush with the rock face:
  // dark bronze soffit, sill and returns, a backlit glass inlay in the mode colour at the back,
  // hairline brass arrises at the face and brass scale ticks every 5 m (an architect's datum).
  const dh = D.y1 - D.y0;
  const dy = (D.y0 + D.y1) / 2;
  const zf = R.z1;
  const zb = zf - D.depth;
  const inlay = addMesh(C, g, new THREE.PlaneGeometry(len, dh), M.datum, { cast: false, receive: false });
  inlay.position.set(0, dy, zb);
  const soffit = addMesh(C, g, new THREE.PlaneGeometry(len, D.depth), M.datumRecess, { cast: false });
  soffit.rotation.x = Math.PI / 2;
  soffit.position.set(0, D.y1, zf - D.depth / 2);
  const sill = addMesh(C, g, new THREE.PlaneGeometry(len, D.depth), M.datumRecess, { cast: false });
  sill.rotation.x = -Math.PI / 2;
  sill.position.set(0, D.y0, zf - D.depth / 2);
  for (const sgn of [-1, 1]) {
    const ret = addMesh(C, g, new THREE.PlaneGeometry(D.depth, dh), M.datumRecess, { cast: false });
    ret.rotation.y = -sgn * Math.PI / 2;
    ret.position.set((sgn * len) / 2, dy, zf - D.depth / 2);
  }
  const db = new PartBin(THREE);
  for (const y of [D.y0, D.y1]) db.add('brass', new THREE.BoxGeometry(len + 0.03, 0.025, 0.025), mat4(THREE, [0, y, zf]));
  for (const x of [-len / 2, len / 2]) db.add('brass', new THREE.BoxGeometry(0.025, dh, 0.025), mat4(THREE, [x, dy, zf]));
  for (let x = -40; x <= 40.01; x += 5) {
    const major = Math.abs(x % 20) < 0.01;
    const th = major ? 0.2 : 0.11;
    db.add('brass', new THREE.BoxGeometry(0.04, th, 0.012), mat4(THREE, [x, D.y0 - 0.07 - th / 2, zf + 0.004]));
  }
  db.build(g, M, { noShadow: ['brass'] });

  buildHall(C);
  buildSpine(C);
}

/**
 * Cutaway concentrator bay along the rear (-Z) edge only: slim matte-steel columns, a crane
 * runway girder with a parked trolley and a faint clerestory glazing band. No shadows cast,
 * so the machines never pick up stripes; every preset looks at it from the +Z side.
 */
function buildHall(C) {
  const { THREE, M } = C;
  const Hl = LAYOUT.hall;
  const g = new THREE.Group();
  g.name = 'KM_Hall';
  C.stage.add(g);
  C.refs.hall = g;
  const bin = new PartBin(THREE);
  const z = Hl.z;
  const step = (Hl.x1 - Hl.x0) / Hl.bays;
  for (let i = 0; i <= Hl.bays; i++) {
    const x = Hl.x0 + i * step;
    // Wide-flange column: two flanges and a web.
    for (const dx of [-0.13, 0.13]) bin.add('hallSteel', new THREE.BoxGeometry(0.035, Hl.top, 0.3), mat4(THREE, [x + dx, Hl.top / 2, z]));
    bin.add('hallSteel', new THREE.BoxGeometry(0.26, Hl.top, 0.03), mat4(THREE, [x, Hl.top / 2, z]));
    bin.add('concrete', roundedBoxGeo(THREE, 0.7, 0.22, 0.7, 0.03, 1), mat4(THREE, [x, 0.11, z]), { uv: 'world', uvScale: 0.28 });
    // Runway corbel.
    bin.add('hallSteel', new THREE.BoxGeometry(0.2, 0.3, 0.5), mat4(THREE, [x, Hl.runway - 0.62, z + 0.28]));
  }
  const span = Hl.x1 - Hl.x0 + 0.4;
  const xc = (Hl.x0 + Hl.x1) / 2;
  // One slender crane runway girder (I-beam on corbels) with its rail; nothing else spans.
  bin.add('hallSteel', new THREE.BoxGeometry(span, 0.04, 0.3), mat4(THREE, [xc, Hl.runway, z + 0.28]));
  bin.add('hallSteel', new THREE.BoxGeometry(span, 0.04, 0.3), mat4(THREE, [xc, Hl.runway - 0.46, z + 0.28]));
  bin.add('hallSteel', new THREE.BoxGeometry(span, 0.46, 0.025), mat4(THREE, [xc, Hl.runway - 0.23, z + 0.28]));
  bin.add('steel', new THREE.BoxGeometry(span, 0.05, 0.05), mat4(THREE, [xc, Hl.runway + 0.045, z + 0.28]));
  // Parked crane trolley and hook block near the thickener end.
  const tx = 30.5;
  bin.add('slate', roundedBoxGeo(THREE, 1.5, 0.42, 0.9, 0.04, 1), mat4(THREE, [tx, Hl.runway + 0.3, z + 0.55]));
  bin.add('brass', new THREE.BoxGeometry(0.5, 0.06, 0.06), mat4(THREE, [tx, Hl.runway + 0.53, z + 0.98]));
  addRod(THREE, bin, 'steel', [tx - 0.12, Hl.runway + 0.1, z + 0.7], [tx - 0.12, Hl.runway - 2.6, z + 0.7], 0.018, 5);
  addRod(THREE, bin, 'steel', [tx + 0.12, Hl.runway + 0.1, z + 0.7], [tx + 0.12, Hl.runway - 2.6, z + 0.7], 0.018, 5);
  bin.add('slate', roundedBoxGeo(THREE, 0.42, 0.5, 0.3, 0.04, 1), mat4(THREE, [tx, Hl.runway - 2.85, z + 0.7]));
  const meshes = bin.build(g, M, { noShadow: ['hallSteel', 'concrete', 'steel', 'brass', 'slate'] });
  for (const m of Object.values(meshes)) m.receiveShadow = false;
  // Clerestory glazing: a barely-there glass band with a faint warm sky reflection.
  const glass = addMesh(C, g, new THREE.PlaneGeometry(Hl.x1 - Hl.x0, Hl.glass[1] - Hl.glass[0]), M.hallGlass, { cast: false, receive: false });
  glass.position.set(xc, (Hl.glass[0] + Hl.glass[1]) / 2, z - 0.05);
  glass.renderOrder = 1;
}

/** Digital Thread spine ribbon and station studs (one mesh, `aU` = position along the spine). */
function buildSpine(C) {
  const { THREE, M } = C;
  const Sp = LAYOUT.spine;
  const pos = [];
  const au = [];
  const ae = [];
  const idx = [];
  const y = 0.035;
  const uOf = (x) => (x - Sp.x0) / (Sp.x1 - Sp.x0);
  const half = 0.11;
  const n = 96;
  for (let i = 0; i <= n; i++) {
    const x = lerp(Sp.x0, Sp.x1, i / n);
    for (const s of [-1, 1]) {
      pos.push(x, y, Sp.z + s * half);
      au.push(uOf(x));
      ae.push(0.55);
    }
    if (i < n) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  for (const sx of Sp.stations) {
    const c = pos.length / 3;
    pos.push(sx, y + 0.002, Sp.z);
    au.push(uOf(sx));
    ae.push(0);
    const seg = 20;
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * Math.PI * 2;
      pos.push(sx + Math.cos(a) * 0.3, y + 0.002, Sp.z + Math.sin(a) * 0.3);
      au.push(uOf(sx));
      ae.push(1);
      if (k < seg) idx.push(c, c + 2 + k, c + 1 + k);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aU', new THREE.Float32BufferAttribute(au, 1));
  geo.setAttribute('aE', new THREE.Float32BufferAttribute(ae, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, M.sweep);
  mesh.name = 'KM_ThreadSpine';
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;
  mesh.visible = false;
  C.stage.add(mesh);
  C.refs.spine = mesh;
}

function buildCrusher(C) {
  const { THREE, M } = C;
  const g = nodeGroup(C, 'Crusher_01');
  const bin = new PartBin(THREE);
  const cx = -34.1;
  bin.add('concrete', roundedBoxGeo(THREE, 5.8, 3.0, 5.2, 0.08, 2), mat4(THREE, [cx, 1.5, 0]), { uv: 'world', uvScale: 0.28 });
  for (const z of [-1.3, 1.3]) bin.add('slate', roundedBoxGeo(THREE, 4.2, 3.2, 0.35, 0.06, 2), mat4(THREE, [cx, 4.6, z]));
  bin.add('slate', roundedBoxGeo(THREE, 0.5, 3.2, 2.95, 0.05, 2), mat4(THREE, [cx - 1.9, 4.6, 0]));
  bin.add('manganese', roundedBoxGeo(THREE, 0.45, 2.4, 2.25, 0.04, 1), mat4(THREE, [cx - 1.45, 4.5, 0], [0, 0, -0.14]));
  bin.add('steel', cylZ(THREE, 0.3, 5.1, 20), mat4(THREE, [cx + 1.1, 6.0, 0]));
  // Hopper with an ore heap.
  const hop = frustumGeo(THREE, 5.4, 5.4, 2.8, 2.6, 3.0, true);
  bin.add('slateDouble', hop, mat4(THREE, [cx, 7.9, 0]));
  for (const [x, z, w, d] of [[cx, 2.72, 5.5, 0.12], [cx, -2.72, 5.5, 0.12], [cx + 2.72, 0, 0.12, 5.5], [cx - 2.72, 0, 0.12, 5.5]]) {
    bin.add('steel', new THREE.BoxGeometry(w, 0.14, d), mat4(THREE, [x, 9.42, z]));
  }
  bin.add('oreStatic', new THREE.CylinderGeometry(0.25, 2.55, 1.2, 18, 2), mat4(THREE, [cx, 9.05, 0]), { uv: 'world', uvScale: 0.35 });
  // Discharge chute onto the conveyor tail.
  bin.add('slate', new THREE.BoxGeometry(1.9, 0.12, 1.5), mat4(THREE, [cx + 3.25, 2.95, 0], [0, 0, -0.38]));
  bin.add('slate', new THREE.BoxGeometry(1.9, 0.6, 0.08), mat4(THREE, [cx + 3.25, 3.2, 0.72], [0, 0, -0.38]));
  bin.add('slate', new THREE.BoxGeometry(1.9, 0.6, 0.08), mat4(THREE, [cx + 3.25, 3.2, -0.72], [0, 0, -0.38]));
  bin.build(g, M, { noShadow: ['oreStatic'] });
  // Moving parts: swing jaw and flywheels.
  const fly = [];
  for (const z of [-2.25, 2.25]) {
    const w = new THREE.Group();
    w.position.set(cx + 1.1, 6.0, z);
    g.add(w);
    // Heavy cast flywheel: deep rim, solid web with cast ribs, bossed hub.
    const wb = new PartBin(THREE);
    const rim = latheGeo(THREE, [[1.02, -0.27], [1.4, -0.27], [1.45, -0.2], [1.45, 0.2], [1.4, 0.27], [1.02, 0.27], [1.02, -0.27]], 48);
    rim.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    wb.add('castIron', rim);
    wb.add('castIron', cylZ(THREE, 1.04, 0.14, 40));
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      wb.add('castIron', new THREE.BoxGeometry(0.2, 0.62, 0.3), mat4(THREE, [Math.cos(a) * 0.72, Math.sin(a) * 0.72, 0], [0, 0, a + Math.PI / 2]));
    }
    wb.add('castIron', cylZ(THREE, 0.44, 0.56, 24));
    wb.add('steel', cylZ(THREE, 0.2, 0.62, 16));
    wb.build(w, M);
    fly.push(w);
  }
  C.refs.flywheels = fly;
}

function buildAspiration(C) {
  const { THREE, M } = C;
  const g = nodeGroup(C, 'Aspiration_01');
  const bin = new PartBin(THREE);
  const cx = -34.5;
  const cz = -10.1;
  for (const x of [cx - 1.55, cx + 1.55]) for (const z of [cz - 1.35, cz + 1.35]) bin.add('graphite', new THREE.BoxGeometry(0.26, 3.6, 0.26), mat4(THREE, [x, 1.8, z]));
  bin.add('cladding', frustumGeo(THREE, 3.4, 3.0, 0.7, 0.7, 1.6, false), mat4(THREE, [cx, 2.8, cz]));
  bin.add('cladding', roundedBoxGeo(THREE, 3.4, 5.0, 3.0, 0.06, 2), mat4(THREE, [cx, 6.1, cz]));
  for (let k = -2; k <= 2; k++) bin.add('slate', new THREE.BoxGeometry(0.08, 4.8, 0.1), mat4(THREE, [cx + k * 0.66, 6.1, cz + 1.52]));
  bin.add('slate', roundedBoxGeo(THREE, 3.6, 0.5, 3.2, 0.05, 1), mat4(THREE, [cx, 8.85, cz]));
  bin.add('slate', new THREE.CylinderGeometry(0.22, 0.22, 0.5, 12), mat4(THREE, [cx, 1.75, cz]));
  // Inlet duct from the crusher hood.
  bin.add('steel', cylZ(THREE, 0.36, 6.0, 20), mat4(THREE, [cx, 7.6, -5.65]));
  for (const z of [-2.75, -8.55]) bin.add('brass', cylZ(THREE, 0.44, 0.12, 20), mat4(THREE, [cx, 7.6, z]));
  // Fan and stack.
  const fan = latheGeo(THREE, [[0, -0.32], [0.82, -0.32], [0.95, 0], [0.82, 0.32], [0, 0.32]], 28);
  fan.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  bin.add('slate', fan, mat4(THREE, [cx - 2.4, 1.3, -9.0]));
  bin.add('motorPaint', cylZ(THREE, 0.42, 0.9, 18), mat4(THREE, [cx - 2.4, 1.3, -8.25]));
  addRod(THREE, bin, 'steel', [cx - 2.4, 2.2, -9.0], [cx - 2.9, 2.6, -11.6], 0.3, 16);
  bin.add('steel', new THREE.CylinderGeometry(0.45, 0.52, 16.9, 24), mat4(THREE, [-37.5, 8.85, -11.65]));
  bin.add('brass', new THREE.CylinderGeometry(0.5, 0.5, 0.28, 24), mat4(THREE, [-37.5, 17.15, -11.65]));
  bin.add('concrete', roundedBoxGeo(THREE, 1.4, 0.4, 1.4, 0.05, 1), mat4(THREE, [-37.5, 0.2, -11.65]), { uv: 'world', uvScale: 0.28 });
  bin.build(g, M);
}

function buildConveyor(C) {
  const { THREE, M } = C;
  const g = nodeGroup(C, 'FeedConveyor_01');
  const bin = new PartBin(THREE);
  const T = LAYOUT.conveyor.tail;
  const Hd = LAYOUT.conveyor.head;
  const dx = Hd[0] - T[0];
  const dy = Hd[1] - T[1];
  const len = Math.hypot(dx, dy);
  const ang = Math.atan2(dy, dx);
  const ux = dx / len;
  const uy = dy / len;
  const at = (s, off = 0, z = 0) => [T[0] + ux * s - uy * off, T[1] + uy * s + ux * off, z];
  // Truss stringers, diagonals, legs.
  for (const z of [-0.78, 0.78]) {
    addMember(THREE, bin, 'graphite', at(0, -0.35, z), at(len, -0.35, z), 0.14);
    addMember(THREE, bin, 'graphite', at(0, -1.05, z), at(len, -1.05, z), 0.1);
    for (let s = 0; s < len - 0.2; s += 1.1) {
      addMember(THREE, bin, 'graphite', at(s, -1.05, z), at(s + 1.1, -0.35, z), 0.06);
      addMember(THREE, bin, 'graphite', at(s, -1.05, z), at(s, -0.35, z), 0.06);
    }
  }
  for (const s of [len * 0.18, len * 0.5, len * 0.82]) {
    const top = at(s, -1.05, 0);
    for (const z of [-0.78, 0.78]) addMember(THREE, bin, 'graphite', [top[0], 0, z * 1.25], [top[0], top[1], z], 0.16);
    bin.add('concrete', roundedBoxGeo(THREE, 0.7, 0.3, 2.4, 0.04, 1), mat4(THREE, [top[0], 0.15, 0]), { uv: 'world', uvScale: 0.28 });
  }
  // Belt (carry + return), idler sets, pulleys.
  const beltGeo = new THREE.BoxGeometry(len, 0.06, 1.3);
  bin.add('rubber', beltGeo, mat4(THREE, at(len / 2, -0.06, 0), [0, 0, ang]));
  bin.add('rubber', new THREE.BoxGeometry(len, 0.05, 1.2), mat4(THREE, at(len / 2, -0.9, 0), [0, 0, ang]));
  for (let s = 0.6; s < len - 0.4; s += 0.9) {
    for (const [z, tilt] of [[-0.48, 0.35], [0, 0], [0.48, -0.35]]) {
      const p = at(s, -0.2, z);
      bin.add('steel', cylZ(THREE, 0.07, 0.42, 8), mat4(THREE, p, [tilt, 0, 0]));
    }
  }
  bin.add('steel', cylZ(THREE, 0.36, 1.42, 24), mat4(THREE, at(0, -0.42, 0)));
  bin.add('steel', cylZ(THREE, 0.4, 1.42, 24), mat4(THREE, at(len, -0.42, 0)));
  // Skirts at the loading zone.
  for (const z of [-0.62, 0.62]) bin.add('slate', new THREE.BoxGeometry(2.2, 0.45, 0.06), mat4(THREE, at(1.3, 0.22, z), [0, 0, ang]));
  // Head drive (feed-rate actuator): gearbox + motor beside the head pulley.
  bin.add('slate', roundedBoxGeo(THREE, 0.75, 0.8, 0.6, 0.05, 1), mat4(THREE, [Hd[0], Hd[1] + 0.45, -1.3]));
  bin.add('motorPaint', cylX(THREE, 0.3, 1.0, 18), mat4(THREE, [Hd[0] + 0.85, Hd[1] + 0.45, -1.3]));
  bin.add('brass', cylX(THREE, 0.18, 0.22, 14), mat4(THREE, [Hd[0] + 0.3, Hd[1] + 0.45, -1.3]));
  bin.build(g, M);
  // Ore bed on the belt: trapezoid prism, texture scrolls with feed rate, tone follows Bond Wi.
  const bed = new THREE.BufferGeometry();
  const wB = 0.5;
  const wT = 0.24;
  const h = 0.28;
  const prof = [[-wB, 0], [-wT, h], [wT, h], [wB, 0]];
  const pos = [];
  const nor = [];
  const uv = [];
  const idx = [];
  for (let k = 0; k < prof.length - 1; k++) {
    const [z0, y0] = prof[k];
    const [z1, y1] = prof[k + 1];
    const nz = -(y1 - y0);
    const ny = z1 - z0;
    const nl = Math.hypot(nz, ny) || 1;
    const base = pos.length / 3;
    for (const [s, z, y, v] of [[0, z0, y0, k / 3], [len, z0, y0, k / 3], [0, z1, y1, (k + 1) / 3], [len, z1, y1, (k + 1) / 3]]) {
      const p = at(s, y, z);
      pos.push(p[0], p[1], p[2]);
      nor.push(-uy * (ny / nl), ux * (ny / nl), nz / nl);
      uv.push(s / 1.6, v);
    }
    idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  }
  bed.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  bed.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  bed.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  bed.setIndex(idx);
  const bedMesh = addMesh(C, g, bed, M.oreBelt, { cast: false, name: 'FeedConveyor_01:ore' });
  bedMesh.position.set(0, 0, 0);
  C.refs.oreBed = bedMesh;
  C.refs.oreBedAnchor = { ux, uy, origin: at(0, -0.03, 0) };
}

/** Charge fill fraction from mill load: the kidney sits in the lower part of the drum. */
function chargeLevel(load) {
  return 0.12 + 0.3 * clamp(load, 0, 1);
}

/** Charge prism (circular segment below the bed chord), in drum-local YZ coordinates. */
function chargeShape(level) {
  const R = LAYOUT.mill.R - 0.16;
  // Toe (front-bottom, +Z) and shoulder (back-up, -Z) angles from the bottom of the drum.
  const spread = lerp(1.25, 2.05, clamp(level, 0, 1));
  const tilt = 0.3;
  const toe = -spread * 0.42 + tilt * 0.1;
  const shoulder = spread * 0.58 + tilt;
  const pt = (b) => [-R * Math.sin(b), -R * Math.cos(b)]; // [z, y]
  return { R, toe, shoulder, T: pt(toe), S: pt(shoulder), pt };
}

function chargeGeometry(THREE, level, len) {
  const sh = chargeShape(level);
  const steps = 28;
  const pos = [];
  const nor = [];
  const uv = [];
  const idx = [];
  const half = len / 2;
  const push = (x, z, y, nx, ny, nz, u, v) => {
    pos.push(x, y, z);
    nor.push(nx, ny, nz);
    uv.push(u, v);
  };
  // Bed surface: quad from shoulder to toe across the drum (the shell side stays hidden).
  const S = sh.S;
  const T = sh.T;
  const dz = T[0] - S[0];
  const dy = T[1] - S[1];
  const l = Math.hypot(dz, dy) || 1;
  const n = [0, -dz / l, dy / l]; // perpendicular to the chord (pointing up/out)
  if (n[1] < 0) {
    n[1] = -n[1];
    n[2] = -n[2];
  }
  let b = 0;
  for (const [x, p, u, v] of [[-half, S, 0, 0], [half, S, len / 2, 0], [-half, T, 0, l / 2], [half, T, len / 2, l / 2]]) {
    push(x, p[0], p[1], n[0], n[1], n[2], u, v);
  }
  idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
  b = 4;
  // End caps (segment polygons) at both ends.
  for (const [x, nx] of [[-half, -1], [half, 1]]) {
    const base = pos.length / 3;
    const cz = (S[0] + T[0]) / 2;
    const cy = (S[1] + T[1]) / 2 - 0.4;
    push(x, cz, cy, nx, 0, 0, 0.5, 0.5);
    for (let k = 0; k <= steps; k++) {
      const a = lerp(sh.shoulder, sh.toe, k / steps);
      const p = sh.pt(a);
      push(x, p[0], p[1], nx, 0, 0, p[0] / 2, p[1] / 2);
    }
    for (let k = 0; k < steps; k++) {
      if (nx < 0) idx.push(base, base + 1 + k, base + 2 + k);
      else idx.push(base, base + 2 + k, base + 1 + k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return { geo: g, shape: sh };
}

function buildMill(C) {
  const { THREE, M } = C;
  const L = LAYOUT.mill;
  const mill = nodeGroup(C, 'Mill_01');
  const bin = new PartBin(THREE);
  const xF = L.x - L.half - 1.1 - 1.0; // feed trunnion end
  const xD = L.x + L.half + 1.1 + 1.0; // discharge trunnion end
  // Bearing pedestals and trunnion bearings.
  for (const [px, tx] of [[-19.07, xF + 0.5], [-8.9, xD - 0.5]]) {
    bin.add('concrete', roundedBoxGeo(THREE, 1.45, 4.3, 3.8, 0.06, 2), mat4(THREE, [px, 2.15, 0]), { uv: 'world', uvScale: 0.28 });
    bin.add('slate', roundedBoxGeo(THREE, 0.85, 1.1, 2.7, 0.06, 2), mat4(THREE, [tx, 4.85, 0]));
    const cap = new THREE.CylinderGeometry(1.26, 1.26, 0.85, 28, 1, false, Math.PI, Math.PI);
    cap.applyMatrix4(new THREE.Matrix4().makeRotationZ(-Math.PI / 2));
    bin.add('slate', cap, mat4(THREE, [tx, L.y, 0]));
  }
  // Feed box and spout from the conveyor head into the feed trunnion.
  bin.add('slate', roundedBoxGeo(THREE, 1.4, 1.4, 1.8, 0.05, 2), mat4(THREE, [-21.5, 7.3, 0]));
  addRod(THREE, bin, 'slate', [-21.0, 6.75, 0], [-19.4, L.y, 0], 0.42, 20);
  // Discharge hood behind the trommel.
  bin.add('slate', roundedBoxGeo(THREE, 1.7, 2.6, 0.12, 0.04, 1), mat4(THREE, [-8.1, 5.25, -1.15]));
  bin.add('slate', new THREE.BoxGeometry(1.7, 0.12, 2.3), mat4(THREE, [-8.1, 6.55, 0]));
  // Section poché where the cut plane slices the shell.
  const cutY = Math.sqrt(L.R * L.R - L.cut * L.cut);
  for (const y of [L.y + cutY, L.y - cutY]) bin.add('charcoal', new THREE.BoxGeometry(L.half * 2 + 0.36, 0.2, 0.06), mat4(THREE, [L.x, y, L.cut + 0.02]));
  bin.build(mill, M);

  // Rotating drum (origin on the roll axis, spins about local X).
  const drum = nodeGroup(C, 'Mill_01_Drum', mill);
  drum.position.set(L.x, L.y, 0);
  const db = new PartBin(THREE);
  db.add('drumShell', cylX(THREE, L.R, L.half * 2, 72, true));
  const liner = cylX(THREE, L.R - 0.1, L.half * 2, 72, true);
  db.add('liner', liner);
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const r = L.R - 0.24;
    db.add('linerBar', roundedBoxGeo(THREE, L.half * 2 - 0.1, 0.16, 0.18, 0.03, 1), mat4(THREE, [0, Math.cos(a) * (r + 0.02), Math.sin(a) * (r + 0.02)], [a, 0, 0]));
  }
  for (const x of [-L.half, 0, L.half]) {
    db.add('drumShell', latheGeoX(THREE, [[L.R - 0.02, x - 0.11], [L.R + 0.2, x - 0.11], [L.R + 0.22, x], [L.R + 0.2, x + 0.11], [L.R - 0.02, x + 0.11]], 72));
  }
  for (const s of [-1, 1]) {
    const x0 = s * L.half;
    const x1 = s * (L.half + 1.1);
    const x2 = s * (L.half + 2.1);
    const prof = s < 0 ? [[1.0, x2], [1.0, x1], [L.R, x0]] : [[L.R, x0], [1.0, x1], [1.0, x2]];
    db.add('drumEnd', latheGeoX(THREE, prof, 56));
    db.add('steel', latheGeoX(THREE, [[1.0, x1 + s * 0.15], [1.18, x1 + s * 0.15], [1.18, x1 + s * 0.32], [1.0, x1 + s * 0.32]], 40));
  }
  // Trommel screen on the discharge trunnion.
  db.add('steel', cylX(THREE, 0.78, 1.2, 32, true), mat4(THREE, [L.half + 2.7, 0, 0]));
  for (const dx of [2.15, 2.7, 3.25]) db.add('brass', latheGeoX(THREE, [[0.78, dx - 0.04], [0.86, dx - 0.04], [0.86, dx + 0.04], [0.78, dx + 0.04]].map(([r, x]) => [r, L.half + x - 0.0]), 32));
  db.build(drum, M);
  // Bolt circles and liner bolts (instanced, clipped with the shell).
  const boltGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.1, 6);
  const bolts = [];
  for (const x of [-L.half, 0, L.half]) {
    for (let k = 0; k < 56; k++) {
      const a = (k / 56) * Math.PI * 2;
      for (const side of [-1, 1]) bolts.push({ p: [x + side * 0.13, Math.cos(a) * (L.R + 0.12), Math.sin(a) * (L.R + 0.12)], axis: 'x', a });
    }
  }
  for (let row = 0; row < 6; row++) {
    const x = -L.half + 0.55 + row * ((L.half * 2 - 1.1) / 5);
    if (Math.abs(x) < 0.3) continue;
    for (let k = 0; k < 30; k++) {
      const a = ((k + (row % 2) * 0.5) / 30) * Math.PI * 2;
      bolts.push({ p: [x, Math.cos(a) * (L.R + 0.03), Math.sin(a) * (L.R + 0.03)], axis: 'r', a });
    }
  }
  const boltMesh = new THREE.InstancedMesh(boltGeo, M.boltSteel, bolts.length);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  bolts.forEach((b, i) => {
    if (b.axis === 'x') e.set(0, 0, Math.PI / 2);
    else e.set(b.a, 0, 0);
    q.setFromEuler(e);
    m4.compose(new THREE.Vector3(b.p[0], b.p[1], b.p[2]), q, new THREE.Vector3(1, 1, 1));
    boltMesh.setMatrixAt(i, m4);
  });
  boltMesh.castShadow = false;
  drum.add(boltMesh);
  C.refs.drum = drum;

  // Charge: bed prism, cut cap and tumbling balls (static parent; balls follow the shell).
  const chargeRoot = new THREE.Group();
  chargeRoot.name = 'Mill_01_Charge';
  chargeRoot.position.set(L.x, L.y, 0);
  mill.add(chargeRoot);
  const ch = chargeGeometry(THREE, 0.5, L.half * 2 - 0.2);
  const chargeMesh = addMesh(C, chargeRoot, ch.geo, M.oreCharge, { cast: false });
  // Grinding media: forged steel and cast iron, each ball its own tone, sheen and size.
  const ballGeo = new THREE.IcosahedronGeometry(0.19, 2);
  const N_BALLS = 170;
  const ballAttr = new Float32Array(N_BALLS * 2);
  const balls = new THREE.InstancedMesh(ballGeo, M.balls, N_BALLS);
  balls.castShadow = false;
  balls.receiveShadow = true;
  chargeRoot.add(balls);
  const rnd = mulberry32(0xba11);
  const tones = ['#454a4e', '#50555a', '#3b3f43', '#57514a', '#5f6366', '#4a453f'].map((h) => new THREE.Color(h).convertSRGBToLinear());
  const tone = new THREE.Color();
  const ballParams = Array.from({ length: N_BALLS }, (_, i) => {
    const castIron = rnd() < 0.3;
    tone.copy(tones[Math.floor(rnd() * tones.length)]).multiplyScalar(0.85 + rnd() * 0.3);
    balls.setColorAt(i, tone);
    // Worn forged steel polishes (low roughness); cast iron stays duller and less metallic.
    ballAttr[i * 2] = castIron ? 0.46 + rnd() * 0.18 : 0.2 + rnd() * 0.22;
    ballAttr[i * 2 + 1] = castIron ? 0.62 + rnd() * 0.15 : 0.82 + rnd() * 0.14;
    // c: position on the charge surface (shoulder 0 -> toe 1); h: how far it sits proud of
    // the bed; cat: a few balls cataract from the shoulder in a shallow arc.
    return { x: (rnd() - 0.5) * (L.half * 2 - 0.6), c: rnd(), h: rnd(), speed: 0.12 + rnd() * 0.12, spin: rnd(), size: 0.78 + rnd() * 0.5, cat: rnd() < 0.1 };
  });
  ballGeo.setAttribute('aKmBall', new THREE.InstancedBufferAttribute(ballAttr, 2));
  if (balls.instanceColor) balls.instanceColor.needsUpdate = true;
  C.refs.charge = { root: chargeRoot, mesh: chargeMesh, balls, ballParams, level: 0.5, len: L.half * 2 - 0.2 };

  // Drive: girth gear (spins with the drum), pinion, gearbox, copper wound motor.
  const drive = nodeGroup(C, 'Mill_01_Drive', mill);
  const gear = new THREE.Group();
  gear.position.set(L.gearX, L.y, 0);
  drive.add(gear);
  const gb = new PartBin(THREE);
  gb.add('steel', latheGeoX(THREE, [[L.R - 0.02, -0.26], [3.98, -0.26], [3.98, 0.26], [L.R - 0.02, 0.26]], 72));
  for (let k = 0; k < 84; k++) {
    const a = (k / 84) * Math.PI * 2;
    gb.add('steel', new THREE.BoxGeometry(0.5, 0.16, 0.13), mat4(THREE, [0, Math.cos(a) * 4.05, Math.sin(a) * 4.05], [a, 0, 0]));
  }
  gb.build(gear, M);
  C.refs.gear = gear;
  const pin = new THREE.Group();
  pin.position.set(L.gearX, 2.7, 3.85);
  drive.add(pin);
  const pb = new PartBin(THREE);
  pb.add('steel', cylX(THREE, 0.5, 0.6, 24));
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2;
    pb.add('steel', new THREE.BoxGeometry(0.6, 0.14, 0.12), mat4(THREE, [0, Math.cos(a) * 0.56, Math.sin(a) * 0.56], [a, 0, 0]));
  }
  pb.build(pin, M);
  C.refs.pinion = pin;
  const dv = new PartBin(THREE);
  dv.add('steel', cylX(THREE, 0.16, 3.5, 16), mat4(THREE, [L.gearX - 1.75, 2.7, 3.85]));
  for (const x of [L.gearX - 0.8, L.gearX - 2.4]) {
    dv.add('slate', roundedBoxGeo(THREE, 0.5, 0.75, 0.8, 0.04, 1), mat4(THREE, [x, 2.4, 3.85]));
    dv.add('concrete', roundedBoxGeo(THREE, 0.7, 2.0, 1.0, 0.04, 1), mat4(THREE, [x, 1.0, 3.85]), { uv: 'world', uvScale: 0.28 });
  }
  dv.add('slate', roundedBoxGeo(THREE, 1.4, 2.3, 3.2, 0.08, 2), mat4(THREE, [-20.5, 2.35, 4.8]));
  dv.add('concrete', roundedBoxGeo(THREE, 1.8, 1.2, 3.6, 0.05, 1), mat4(THREE, [-20.5, 0.6, 4.8]), { uv: 'world', uvScale: 0.28 });
  dv.add('brass', cylX(THREE, 0.24, 0.42, 18), mat4(THREE, [-21.4, 1.75, 5.8]));
  dv.add('concrete', roundedBoxGeo(THREE, 4.4, 0.55, 2.6, 0.05, 1), mat4(THREE, [-23.5, 0.275, 5.8]), { uv: 'world', uvScale: 0.28 });
  // Drive motor: closed, matte painted housing with cooling ribs (no exposed windings).
  const mx = -23.5;
  const my = 1.75;
  const mz = 5.8;
  const housing = latheGeoX(THREE, [[1.15, -1.7], [1.15, 1.7]], 48);
  dv.add('steel', cylX(THREE, 0.14, 4.6, 12), mat4(THREE, [mx + 0.4, my, mz]));
  dv.build(drive, M);
  const hb = new PartBin(THREE);
  // Closed painted housing with end bells and full-round cooling ribs.
  hb.add('motorPaint', housing, mat4(THREE, [mx, my, mz]));
  hb.add('motorPaint', latheGeoX(THREE, [[0.2, -2.25], [0.7, -2.2], [1.05, -1.95], [1.2, -1.7]], 48), mat4(THREE, [mx, my, mz]));
  hb.add('motorPaint', latheGeoX(THREE, [[1.2, 1.7], [1.05, 1.95], [0.7, 2.2], [0.2, 2.25]], 48), mat4(THREE, [mx, my, mz]));
  for (let k = 0; k < 18; k++) {
    const a = (k / 18) * Math.PI * 2;
    const dirY = -Math.sin(a);
    const dirZ = Math.cos(a);
    hb.add('motorPaint', new THREE.BoxGeometry(3.3, 0.16, 0.06), mat4(THREE, [mx, my + dirY * 1.2, mz + dirZ * 1.2], [a + Math.PI / 2, 0, 0]));
  }
  hb.add('slate', roundedBoxGeo(THREE, 0.7, 0.5, 0.6, 0.05, 1), mat4(THREE, [mx - 0.6, my + 1.35, mz - 0.6]));
  for (const dz of [-0.2, 0, 0.2]) hb.add('copper', new THREE.BoxGeometry(0.05, 0.1, 0.04), mat4(THREE, [mx - 0.6, my + 1.63, mz - 0.6 + dz]));
  for (const x of [mx - 1.2, mx + 1.2]) hb.add('slate', new THREE.BoxGeometry(0.4, 0.6, 2.0), mat4(THREE, [x, 0.75, mz]));
  hb.build(drive, M);
}

function buildSump(C) {
  const { THREE, M } = C;
  const S = LAYOUT.sump;
  const g = nodeGroup(C, 'Sump_01');
  const bin = new PartBin(THREE);
  const cx = (S.x0 + S.x1) / 2;
  const w = S.x1 - S.x0;
  const d = S.z1 - S.z0;
  const h = S.y1 - S.y0;
  bin.add('concrete', roundedBoxGeo(THREE, w + 0.3, S.y0, d + 0.3, 0.04, 1), mat4(THREE, [cx, S.y0 / 2, 0]), { uv: 'world', uvScale: 0.28 });
  bin.add('slate', new THREE.BoxGeometry(w, h, 0.08), mat4(THREE, [cx, S.y0 + h / 2, S.z0]));
  for (const x of [S.x0, S.x1]) bin.add('slate', new THREE.BoxGeometry(0.08, h, d), mat4(THREE, [x, S.y0 + h / 2, 0]));
  bin.add('slate', new THREE.BoxGeometry(w, 0.08, d), mat4(THREE, [cx, S.y0 + 0.04, 0]));
  // Front glass with a steel frame (the cutaway face).
  bin.add('glass', new THREE.PlaneGeometry(w - 0.1, h - 0.1), mat4(THREE, [cx, S.y0 + h / 2, S.z1]));
  for (const [x, y, ww, hh] of [[cx, S.y1, w + 0.1, 0.12], [cx, S.y0 + 0.06, w + 0.1, 0.12], [S.x0, S.y0 + h / 2, 0.12, h], [S.x1, S.y0 + h / 2, 0.12, h]]) {
    bin.add('steel', new THREE.BoxGeometry(ww, hh, 0.12), mat4(THREE, [x, y, S.z1]));
  }
  for (const [x, z, ww, dd] of [[cx, S.z0, w + 0.12, 0.14], [S.x0, 0, 0.14, d], [S.x1, 0, 0.14, d]]) bin.add('steel', new THREE.BoxGeometry(ww, 0.12, dd), mat4(THREE, [x, S.y1, z]));
  bin.build(g, M, { noShadow: ['glass'] });
  // Slurry body: unit-height box scaled to the live level.
  const body = new THREE.BoxGeometry(w - 0.18, 1, d - 0.16);
  body.translate(0, 0.5, 0);
  const slurry = addMesh(C, g, body, M.sumpPulp, { cast: false });
  slurry.position.set(cx, S.y0 + 0.08, -0.02);
  C.refs.sumpSlurry = { mesh: slurry, y0: S.y0 + 0.08, hMax: h - 0.3 };
}

function buildPump(C) {
  const { THREE, M } = C;
  const P = LAYOUT.pump;
  const g = nodeGroup(C, 'SlurryPump_01');
  const fixed = new PartBin(THREE);
  fixed.add('graphite', roundedBoxGeo(THREE, 5.1, 0.35, 1.5, 0.03, 1), mat4(THREE, [-3.55, 0.175, P.z]));
  fixed.build(g, M);
  const suction = filletPath([[-5.62, P.y, P.z], [-6.1, P.y, P.z], [-6.1, 0.9, P.z], [-6.1, 0.9, 1.72]], 0.35, 8);
  addMesh(C, g, sweepTubeGeo(THREE, suction, 0.25, 18), M.slate);
  const root = new THREE.Group();
  root.name = 'SlurryPump_01:assembly';
  g.add(root);
  const bin = new PartBin(THREE);
  bin.add('slate', latheGeoX(THREE, [[0, -0.38], [0.55, -0.38], [0.88, -0.3], [0.98, 0], [0.88, 0.3], [0.55, 0.38], [0, 0.38]], 40), mat4(THREE, [P.x, P.y, P.z]));
  bin.add('slate', new THREE.CylinderGeometry(0.28, 0.32, 0.5, 20), mat4(THREE, [P.x, P.y + 0.95, P.z]));
  bin.add('brass', new THREE.CylinderGeometry(0.4, 0.4, 0.08, 24), mat4(THREE, [P.x, P.y + 1.16, P.z]));
  bin.add('slate', cylX(THREE, 0.36, 1.05, 24), mat4(THREE, [-4.3, P.y, P.z]));
  bin.add('slate', roundedBoxGeo(THREE, 1.0, 0.7, 0.7, 0.04, 1), mat4(THREE, [-4.3, 0.7, P.z]));
  const guard = new THREE.CylinderGeometry(0.34, 0.34, 0.36, 20, 1, false, Math.PI, Math.PI);
  guard.applyMatrix4(new THREE.Matrix4().makeRotationZ(-Math.PI / 2));
  bin.add('brass', guard, mat4(THREE, [-3.6, P.y, P.z]));
  bin.add('steel', cylX(THREE, 0.1, 0.5, 12), mat4(THREE, [-3.6, P.y, P.z]));
  bin.add('slate', cylX(THREE, 0.7, 2.15, 32), mat4(THREE, [-2.35, P.y, P.z]));
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    bin.add('slate', new THREE.BoxGeometry(2.0, 0.12, 0.05), mat4(THREE, [-2.4, P.y + Math.cos(a) * 0.74, P.z + Math.sin(a) * 0.74], [a, 0, 0]));
  }
  bin.add('steel', latheGeoX(THREE, [[0.7, 0], [0.62, 0.22], [0.2, 0.3], [0, 0.3]], 28), mat4(THREE, [-1.28, P.y, P.z]));
  bin.add('slate', roundedBoxGeo(THREE, 0.62, 0.42, 0.55, 0.04, 1), mat4(THREE, [-2.6, P.y + 0.92, P.z]));
  bin.add('brass', new THREE.CylinderGeometry(0.2, 0.2, 0.06, 18), mat4(THREE, [-2.6, P.y + 1.16, P.z]));
  for (const x of [-3.2, -1.6]) bin.add('slate', new THREE.BoxGeometry(0.3, 0.6, 1.1), mat4(THREE, [x, 0.65, P.z]));
  bin.build(root, M);
  // Thermal rim on the volute (copper when the bearing degrades).
  const rimGeo = new THREE.TorusGeometry(0.97, 0.07, 10, 56);
  rimGeo.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
  const rim = addMesh(C, root, rimGeo, M.pumpRim);
  rim.position.set(P.x, P.y, P.z);
  // Derate ring: arc length = allowed speed share; copper while derated.
  const derate = addMesh(C, root, new THREE.TorusGeometry(0.52, 0.05, 8, 48, Math.PI * 2), M.derate, { cast: false });
  derate.position.set(-3.6, P.y, P.z);
  derate.rotation.y = Math.PI / 2;
  // Vibration rings around the bearing housing (only while vibration exceeds the healthy band).
  const rings = [];
  for (let k = 0; k < 2; k++) {
    const rg = new THREE.TorusGeometry(1, 0.018, 6, 64);
    rg.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
    const ring = new THREE.Mesh(rg, M.vibRing.clone());
    ring.position.set(-4.3, P.y, P.z);
    ring.visible = false;
    ring.renderOrder = 4;
    root.add(ring);
    rings.push(ring);
  }
  C.refs.pump = { root, rim, derate, rings, frac: 1 };
}

function buildCyclones(C) {
  const { THREE, M } = C;
  const Cy = LAYOUT.cyclone;
  const g = nodeGroup(C, 'CyclonePack_01');
  const bin = new PartBin(THREE);
  const xs = [Cy.x - 2.3, Cy.x + 2.3];
  const zs = [Cy.z - 2.3, Cy.z + 2.3];
  for (const x of xs) for (const z of zs) {
    bin.add('graphite', new THREE.BoxGeometry(0.3, Cy.deck, 0.3), mat4(THREE, [x, Cy.deck / 2, z]));
    bin.add('concrete', roundedBoxGeo(THREE, 0.7, 0.25, 0.7, 0.04, 1), mat4(THREE, [x, 0.125, z]), { uv: 'world', uvScale: 0.28 });
  }
  for (const z of zs) {
    addRod(THREE, bin, 'graphite', [xs[0], 0.6, z], [xs[1], Cy.deck - 0.5, z], 0.05);
    addRod(THREE, bin, 'graphite', [xs[1], 0.6, z], [xs[0], Cy.deck - 0.5, z], 0.05);
  }
  for (const x of xs) {
    addRod(THREE, bin, 'graphite', [x, 0.6, zs[0]], [x, Cy.deck - 0.5, zs[1]], 0.05);
    addRod(THREE, bin, 'graphite', [x, 0.6, zs[1]], [x, Cy.deck - 0.5, zs[0]], 0.05);
  }
  bin.add('grating', new THREE.BoxGeometry(4.8, 0.08, 4.8), mat4(THREE, [Cy.x, Cy.deck - 0.04, Cy.z]), { uv: 'world', uvScale: 1.2 });
  for (const [x, z, w, d] of [[Cy.x, zs[0], 4.9, 0.14], [Cy.x, zs[1], 4.9, 0.14], [xs[0], Cy.z, 0.14, 4.9], [xs[1], Cy.z, 0.14, 4.9]]) {
    bin.add('graphite', new THREE.BoxGeometry(w, 0.22, d), mat4(THREE, [x, Cy.deck - 0.11, z]));
    bin.add('steel', new THREE.BoxGeometry(w, 0.05, d * 0.4), mat4(THREE, [x, Cy.deck + 1.05, z]));
  }
  for (const x of xs) for (const z of zs) addRod(THREE, bin, 'steel', [x, Cy.deck, z], [x, Cy.deck + 1.05, z], 0.035, 6);
  // Distributor manifold with gauge ring.
  bin.add('slate', latheGeo(THREE, [[0, 7.9], [0.5, 7.9], [0.5, 10.4], [0.42, 10.65], [0.2, 10.75], [0, 10.76]], 32), mat4(THREE, [Cy.x, 0, Cy.z]));
  const ringGeo = new THREE.TorusGeometry(0.6, 0.05, 8, 40);
  ringGeo.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  bin.add('brass', ringGeo, mat4(THREE, [Cy.x, 10.05, Cy.z]));
  bin.add('brass', cylZ(THREE, 0.22, 0.08, 24), mat4(THREE, [Cy.x, 10.05, Cy.z + 0.66]));
  bin.add('gaugeFace', cylZ(THREE, 0.18, 0.02, 24), mat4(THREE, [Cy.x, 10.05, Cy.z + 0.71]));
  // Four hydrocyclones on a ring, overflow and underflow launders.
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    const x = Cy.x + Math.cos(a) * Cy.ring;
    const z = Cy.z + Math.sin(a) * Cy.ring;
    bin.add('stainless', latheGeo(THREE, [[0.09, 7.85], [0.09, 8.1], [0.36, 9.9], [0.36, 10.7], [0.3, 10.78], [0, 10.8]], 24), mat4(THREE, [x, 0, z]));
    bin.add('brass', new THREE.CylinderGeometry(0.39, 0.39, 0.1, 24), mat4(THREE, [x, 10.7, z]));
    addRod(THREE, bin, 'stainless', [Cy.x + Math.cos(a) * 0.45, 10.45, Cy.z + Math.sin(a) * 0.45], [x - Math.cos(a) * 0.3, 10.45, z - Math.sin(a) * 0.3], 0.12, 12);
    addRod(THREE, bin, 'stainless', [x, 10.78, z], [x, 11.3, z], 0.13, 12);
  }
  const ov = new THREE.TorusGeometry(Cy.ring, 0.2, 10, 48);
  ov.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  bin.add('slate', ov, mat4(THREE, [Cy.x, 11.35, Cy.z]));
  const uf = new THREE.TorusGeometry(Cy.ring, 0.16, 8, 48);
  uf.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  bin.add('slate', uf, mat4(THREE, [Cy.x, 7.72, Cy.z]));
  bin.build(g, M);
  const needle = addMesh(C, g, new THREE.BoxGeometry(0.025, 0.15, 0.015), M.charcoal, { cast: false });
  needle.geometry.translate(0, 0.07, 0);
  needle.position.set(Cy.x, 10.05, Cy.z + 0.73);
  C.refs.gaugeNeedle = needle;
}

function buildPipe(C, spec) {
  const { THREE, M } = C;
  const g = nodeGroup(C, spec.node);
  const path = filletPath(spec.pts, spec.r * 2.2, 10);
  const jacket = addMesh(C, g, sweepTubeGeo(THREE, path, spec.r, 20, { caps: false, dense: 0.45 }), M.acrylic, { cast: false, receive: false });
  jacket.renderOrder = 3;
  const flow = C.flowMats[spec.kind];
  addMesh(C, g, sweepTubeGeo(THREE, path, spec.r * 0.8, 16, { caps: true, dense: 0.45 }), flow, { cast: true });
  const bin = new PartBin(THREE);
  const flangeAt = (s) => {
    const p = samplePath(path, s, [0, 0, 0]);
    const p2 = samplePath(path, Math.min(path.length, s + 0.05), [0, 0, 0]);
    const p1 = samplePath(path, Math.max(0, s - 0.05), [0, 0, 0]);
    const dir = new THREE.Vector3(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(p[0], p[1], p[2]), q, new THREE.Vector3(1, 1, 1));
    bin.add(spec.kind === 'water' ? 'waterPaint' : 'brass', new THREE.CylinderGeometry(spec.r * 1.22, spec.r * 1.22, 0.12, 20), m);
  };
  // Flanges in run order, so the reveal extrudes them with the pipe.
  flangeAt(0.06);
  for (let s = 5; s < path.length - 2; s += 5) flangeAt(s);
  flangeAt(path.length - 0.06);
  if (spec.node === 'WaterPipe_Makeup') {
    // Make-up water control valve (actuator target of the feedback conduit).
    bin.add('waterPaint', new THREE.SphereGeometry(0.42, 18, 12), mat4(THREE, [-22.8, 9.8, -7.0]));
    bin.add('brass', new THREE.CylinderGeometry(0.22, 0.22, 0.55, 16), mat4(THREE, [-22.8, 10.25, -7.0]));
    bin.add('slate', new THREE.BoxGeometry(0.7, 0.18, 0.5), mat4(THREE, [-22.8, 10.0, -7.0]));
    bin.add('concrete', roundedBoxGeo(THREE, 0.9, 0.25, 0.9, 0.04, 1), mat4(THREE, [-22.8, 0.125, -11.5]), { uv: 'world', uvScale: 0.28 });
  }
  if (spec.node === 'SlurryPipe_Concentrate') {
    // Concentrate stock tank at the end of the run (helper geometry, bound to the pipe twin);
    // it rises from the slab in the reveal like the other vessels.
    const tank = new PartBin(THREE);
    tank.add('stainless', latheGeo(THREE, [[0, 0], [1.55, 0], [1.6, 0.1], [1.6, 2.9], [1.5, 3.0], [0, 3.0]], 40), mat4(THREE, [24.0, 0.05, -11.4]));
    tank.add('brass', new THREE.CylinderGeometry(1.64, 1.64, 0.1, 40), mat4(THREE, [24.0, 1.6, -11.4]));
    tank.add('copper', new THREE.CylinderGeometry(0.3, 0.3, 0.55, 18), mat4(THREE, [24.0, 3.3, -11.4]));
    const tg = new THREE.Group();
    tg.name = 'SlurryPipe_Concentrate:tank';
    tg.userData.kmRise = true;
    g.add(tg);
    tank.build(tg, M);
  }
  bin.build(g, M);
  return { group: g, path, kind: spec.kind };
}

function buildFeedback(C) {
  const { THREE, M } = C;
  const K = LAYOUT.conduit;
  const A = LAYOUT.arch;
  const g = nodeGroup(C, 'FeedbackConduit_01');
  const bin = new PartBin(THREE);
  const z = K.z;
  const y = K.y;
  const fluid = [];
  // Main conduit (two runs either side of the gate gap): glass jacket, mode-tinted core. Both
  // runs start at the gate, so the reveal extrudes them outward from the Safety Gate.
  for (const [x0, x1] of [[-K.gap, K.x0], [K.gap, K.x1]]) {
    const path = filletPath([[x0, y, z], [x1, y, z]], 0);
    const j = addMesh(C, g, sweepTubeGeo(THREE, path, 0.62, 24, { dense: 0.5 }), M.acrylic, { cast: false, receive: false });
    j.renderOrder = 3;
    addMesh(C, g, sweepTubeGeo(THREE, path, 0.2, 14, { caps: true, dense: 0.5 }), M.conduitCore, { cast: false });
    fluid.push(addMesh(C, g, sweepTubeGeo(THREE, path, 0.52, 22, { caps: true, dense: 0.5 }), M.conduitFluid, { cast: false, receive: false }));
    const dir = Math.sign(x1 - x0);
    for (let x = x0 + dir * 1.1; dir * (x1 - x) > 0.5; x += dir * 2.2) {
      const band = new THREE.TorusGeometry(0.64, 0.06, 8, 36);
      band.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
      bin.add('brass', band, mat4(THREE, [x, y, z]));
    }
  }
  for (const x of [K.x0, K.x1]) bin.add('brass', latheGeoX(THREE, [[0.66, -0.25], [0.66, 0.25], [0.32, 0.42], [0, 0.45]].map(([r, d]) => [r, d * Math.sign(x)]), 28), mat4(THREE, [x, y, z]));
  for (const s of [-1, 1]) bin.add('brass', latheGeoX(THREE, [[0.5, -0.18], [0.74, -0.18], [0.74, 0.18], [0.5, 0.18]], 36), mat4(THREE, [s * (K.gap + 0.1), y, z]));
  // Support posts with footings.
  for (const x of [K.x0, -14, K.x1]) {
    bin.add('brass', new THREE.CylinderGeometry(0.18, 0.24, y - 0.66, 14), mat4(THREE, [x, (y - 0.66) / 2, z]));
    bin.add('concrete', roundedBoxGeo(THREE, 0.9, 0.3, 0.9, 0.04, 1), mat4(THREE, [x, 0.15, z]), { uv: 'world', uvScale: 0.28 });
    const saddle = new THREE.TorusGeometry(0.66, 0.07, 8, 20, Math.PI);
    saddle.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
    saddle.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI));
    bin.add('brass', saddle, mat4(THREE, [x, y, z]));
  }
  // Drop lines to the five actuators.
  const drops = {};
  for (const [key, pts] of Object.entries(DROPS)) {
    const path = filletPath(pts, 0.55, 8);
    drops[key] = path;
    const j = addMesh(C, g, sweepTubeGeo(THREE, path, 0.32, 16, { dense: 0.45 }), M.acrylic, { cast: false, receive: false });
    j.renderOrder = 3;
    addMesh(C, g, sweepTubeGeo(THREE, path, 0.11, 10, { caps: true, dense: 0.45 }), M.conduitCore, { cast: false });
    fluid.push(addMesh(C, g, sweepTubeGeo(THREE, path, 0.27, 14, { caps: true, dense: 0.45 }), M.conduitFluid, { cast: false, receive: false }));
    const end = pts[pts.length - 1];
    const collar = new THREE.TorusGeometry(0.34, 0.055, 8, 24);
    collar.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    bin.add('brass', collar, mat4(THREE, [end[0], end[1] + 0.06, end[2]]));
    const top = new THREE.TorusGeometry(0.66, 0.07, 8, 28);
    top.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    bin.add('brass', top, mat4(THREE, [pts[0][0], y, z]));
  }
  // Safety Gate arch: tapered brass parabola in the conduit plane, crown housing, vanes.
  const k = A.apexY / (A.legX * A.legX);
  const archPts = [];
  for (let i = 0; i <= 48; i++) {
    const x = lerp(-A.legX, A.legX, i / 48);
    archPts.push([x, A.apexY - k * x * x, z]);
  }
  const archPath = filletPath(archPts, 0);
  const archR = (t) => 0.32 + 0.2 * Math.pow(Math.abs(2 * t - 1), 1.6);
  // The arch is its own mesh so the reveal can extrude it leg -> crown -> leg.
  addMesh(C, g, sweepTubeGeo(THREE, archPath, archR, 22, { dense: 0.35 }), M.brass);
  // Mode inlay on the arch's front face: the gate carries the same datum as the plinth lip
  // (slate MONITOR, ochre ADVISORY, malachite-teal AUTO).
  const inlayPts = archPts.map(([x, yy, zz], i) => [x, yy, zz + archR(i / (archPts.length - 1)) * 0.9]);
  addMesh(C, g, sweepTubeGeo(THREE, filletPath(inlayPts, 0), 0.09, 10, { dense: 0.35 }), M.datum, { cast: false });
  for (const s of [-1, 1]) {
    bin.add('concrete', roundedBoxGeo(THREE, 1.3, 0.4, 1.3, 0.05, 1), mat4(THREE, [s * A.legX, 0.2, z]), { uv: 'world', uvScale: 0.28 });
    const xi = Math.sqrt((A.apexY - y) / k);
    const collar = new THREE.TorusGeometry(0.72, 0.08, 10, 32);
    collar.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
    bin.add('brass', collar, mat4(THREE, [s * xi, y, z]));
  }
  bin.add('brass', roundedBoxGeo(THREE, 2.9, 1.25, 1.5, 0.14, 2), mat4(THREE, [0, 16.0, z]));
  bin.add('charcoal', new THREE.BoxGeometry(2.5, 0.08, 1.35), mat4(THREE, [0, 15.37, z]));
  // Latch gantry behind the gap: two guide rods and a cross head where the latch parks open.
  for (const s of [-1, 1]) addRod(THREE, bin, 'steel', [s * 0.62, y - 0.75, z - 0.62], [s * 0.62, y + 2.05, z - 0.62], 0.045, 8);
  bin.add('slate', roundedBoxGeo(THREE, 1.6, 0.16, 0.34, 0.03, 1), mat4(THREE, [0, y + 2.1, z - 0.55]));
  bin.add('slate', roundedBoxGeo(THREE, 1.6, 0.12, 0.3, 0.03, 1), mat4(THREE, [0, y - 0.8, z - 0.55]));
  bin.build(g, M, { noShadow: [] });
  // Seal collars either side of the gap (brass, malachite-teal once the loop is latched).
  const seals = [];
  for (const s of [-1, 1]) {
    const sg = new THREE.TorusGeometry(0.5, 0.085, 10, 36);
    sg.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
    const sm = addMesh(C, g, sg, M.seal, { cast: false });
    sm.position.set(s * (K.gap - 0.04), y, z);
    seals.push(sm);
  }

  // Latch sleeve (AUTO closes the loop), ADVISORY hold ring, kill-switch barrier.
  const latch = addMesh(C, g, cylX(THREE, 0.4, K.gap * 2 + 0.02, 28), M.latch, { cast: false });
  latch.position.set(0, y, z);
  const holdGeo = new THREE.TorusGeometry(0.86, 0.1, 12, 44);
  holdGeo.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
  const hold = addMesh(C, g, holdGeo, M.hold, { cast: false });
  hold.position.set(0, y, z);
  const barrier = new THREE.Group();
  barrier.position.set(0, y, z);
  g.add(barrier);
  addMesh(C, barrier, cylX(THREE, 0.66, 0.14, 32), M.barrier, { cast: false });
  const bRim = new THREE.TorusGeometry(0.66, 0.05, 8, 40);
  bRim.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2));
  addMesh(C, barrier, bRim, M.copperMark, { cast: false });
  const vanes = [];
  GATE_CHECK_IDS.forEach((id, i) => {
    const x = (i - 2) * 0.55;
    const vg = new THREE.Group();
    vg.position.set(x, 16.6, z);
    vg.rotation.z = -(i - 2) * 0.12;
    g.add(vg);
    const glass = addMesh(C, vg, roundedBoxGeo(THREE, 0.26, 1.1, 0.56, 0.05, 1), M.vaneGlass, { cast: false, receive: false });
    glass.position.y = 0.56;
    glass.renderOrder = 4;
    const core = addMesh(C, vg, roundedBoxGeo(THREE, 0.12, 0.9, 0.28, 0.03, 1), M.vaneCore[i], { cast: false });
    core.position.y = 0.55;
    vanes.push({ id, core });
  });
  // Setpoint capsules (instanced): directional, parked at the hold ring or flowing per mode.
  const beads = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.17, 0.5, 4, 10), M.bead, 160);
  beads.count = 0;
  beads.castShadow = false;
  beads.frustumCulled = false;
  g.add(beads);
  const toActuator = {};
  for (const [key, pts] of Object.entries(DROPS)) {
    const dropX = pts[0][0];
    const start = [[Math.sign(dropX) * 0.2, y, z], [dropX, y, z], ...pts.slice(1)];
    toActuator[key] = filletPath(start, 0.55, 8);
  }
  g.userData.kmApex = [0, 17.75, z];
  for (const f of fluid) f.renderOrder = 2;
  C.refs.gate = { latch, hold, barrier, vanes, beads, seals, paths: toActuator, drops, fluid };
}

function buildDoser(C) {
  const { THREE, M } = C;
  const g = nodeGroup(C, 'ReagentDoser_01');
  const bin = new PartBin(THREE);
  const z = -7.25;
  bin.add('graphite', roundedBoxGeo(THREE, 4.2, 0.3, 2.1, 0.03, 1), mat4(THREE, [8.4, 0.15, -7.05]));
  const stems = [];
  for (const x of [6.9, 8.4, 9.9]) {
    bin.add('stainless', latheGeo(THREE, [[0, 0.3], [0.6, 0.3], [0.62, 0.4], [0.62, 2.55], [0.5, 2.82], [0.22, 2.94], [0, 2.96]], 36), mat4(THREE, [x, 0, z]));
    for (const yy of [1.0, 2.0]) bin.add('brass', new THREE.CylinderGeometry(0.645, 0.645, 0.07, 36), mat4(THREE, [x, yy, z]));
    bin.add('slate', roundedBoxGeo(THREE, 0.5, 0.45, 0.4, 0.04, 1), mat4(THREE, [x, 0.53, -6.45]));
    addRod(THREE, bin, 'brass', [x, 1.0, -6.25], [x, 1.85, -6.25], 0.06);
    bin.add('brass', new THREE.SphereGeometry(0.16, 14, 10), mat4(THREE, [x, 1.92, -6.25]));
    const stem = addMesh(C, g, new THREE.CylinderGeometry(0.035, 0.035, 0.5, 8), M.steel, { cast: false });
    stem.position.set(x, 2.25, -6.25);
    const wheel = new THREE.TorusGeometry(0.14, 0.025, 6, 20);
    wheel.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    const wm = addMesh(C, stem, wheel, M.brass, { cast: false });
    wm.position.y = 0.25;
    stems.push(stem);
  }
  addRod(THREE, bin, 'brass', [6.5, 1.0, -6.25], [10.3, 1.0, -6.25], 0.07);
  // Main actuated collector valve (feedback target).
  bin.add('brass', new THREE.CylinderGeometry(0.19, 0.19, 0.5, 18), mat4(THREE, [8.4, 2.72, -6.25]));
  bin.add('slate', new THREE.BoxGeometry(0.46, 0.12, 0.3), mat4(THREE, [8.4, 2.46, -6.25]));
  const line = filletPath([[8.4, 2.05, -6.25], [8.4, 2.05, -5.85], [6.4, 2.05, -5.85], [6.4, 6.3, -5.85], [6.4, 6.3, -0.7], [5.7, 6.3, -0.7], [5.7, 4.85, -0.7]], 0.3, 6);
  bin.add('brass', sweepTubeGeo(THREE, line, 0.06, 8));
  bin.build(g, M);
  C.refs.doserStems = stems;
}

function buildFlotation(C) {
  const { THREE, M } = C;
  const F = LAYOUT.flot;
  const bank = nodeGroup(C, 'FlotationBank_01');
  const bin = new PartBin(THREE);
  bin.add('concrete', roundedBoxGeo(THREE, 16.7, F.base, 5.4, 0.06, 2), mat4(THREE, [13.35, F.base / 2, 0]), { uv: 'world', uvScale: 0.28 });
  bin.add('slate', roundedBoxGeo(THREE, 0.9, 4.85 - F.base, 1.8, 0.05, 2), mat4(THREE, [5.6, (4.85 + F.base) / 2, 0]));
  bin.add('slate', roundedBoxGeo(THREE, 0.85, 1.55, 5.1, 0.05, 2), mat4(THREE, [21.18, 3.17, 0]));
  const pulpBin = new PartBin(THREE);
  const impellers = [];
  for (let i = 0; i < F.n; i++) {
    const x0 = cellX0(i);
    const x1 = x0 + F.w;
    const xc = (x0 + x1) / 2;
    const top = cellTop(i);
    const h = top - F.base;
    const yc = F.base + h / 2;
    bin.add('slateDouble', new THREE.BoxGeometry(F.w, h, 0.08), mat4(THREE, [xc, yc, F.z0]));
    // Front glass pane per cell and launders along front and back lips.
    bin.add('glass', new THREE.PlaneGeometry(F.w, h - 0.05), mat4(THREE, [xc, yc, F.z1]));
    for (const s of [-1, 1]) {
      const zl = s * (F.z1 + 0.28);
      bin.add('slate', new THREE.BoxGeometry(F.w + 0.15, 0.08, 0.52), mat4(THREE, [xc, top - 0.42, zl]));
      bin.add('slate', new THREE.BoxGeometry(F.w + 0.15, 0.45, 0.06), mat4(THREE, [xc, top - 0.2, s * (F.z1 + 0.55)]));
    }
    // Impeller drive bridge and motor; shaft + rotor spin.
    bin.add('slate', roundedBoxGeo(THREE, 0.62, 0.08, 0.62, 0.02, 1), mat4(THREE, [xc, top + 0.19, 0]));
    bin.add('motorPaint', latheGeo(THREE, [[0, top + 0.23], [0.3, top + 0.23], [0.3, top + 0.85], [0.22, top + 0.95], [0, top + 0.96]], 24), mat4(THREE, [xc, 0, 0]));
    const imp = new THREE.Group();
    imp.position.set(xc, 0, 0);
    bank.add(imp);
    const ib = new PartBin(THREE);
    ib.add('steel', new THREE.CylinderGeometry(0.07, 0.07, top + 0.2 - 1.05, 10), mat4(THREE, [0, (top + 0.2 + 1.05) / 2, 0]));
    ib.add('manganese', latheGeo(THREE, [[0, 0.95], [0.46, 1.0], [0.46, 1.2], [0.12, 1.32], [0, 1.32]], 16));
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      ib.add('manganese', new THREE.BoxGeometry(0.06, 0.32, 0.5), mat4(THREE, [Math.cos(a) * 0.25, 1.15, Math.sin(a) * 0.25], [0, -a, 0]));
    }
    ib.build(imp, M, { noShadow: ['steel', 'manganese'] });
    impellers.push(imp);
    // Pulp body up to the froth interface.
    const interfaceY = top - 1.1;
    pulpBin.add('cellPulp', new THREE.BoxGeometry(F.w - 0.06, interfaceY - (F.base + 0.05), F.z1 - F.z0 - 0.1), mat4(THREE, [xc, (interfaceY + F.base + 0.05) / 2, -0.03]));
  }
  for (let i = 0; i <= F.n; i++) {
    const x = cellX0(i) - 0.075;
    const top = Math.max(cellTop(Math.min(i, F.n - 1)), cellTop(Math.max(0, i - 1)));
    const h = top - F.base;
    bin.add('slateDouble', new THREE.BoxGeometry(0.15, h, F.z1 - F.z0), mat4(THREE, [x, F.base + h / 2, 0]));
    bin.add('steel', new THREE.BoxGeometry(0.16, h, 0.12), mat4(THREE, [x, F.base + h / 2, F.z1 + 0.02]));
  }
  bin.add('steel', new THREE.BoxGeometry(cellX0(F.n) - cellX0(0) + 0.1, 0.1, 0.12), mat4(THREE, [(cellX0(0) + cellX0(F.n)) / 2 - 0.08, F.base + 0.05, F.z1 + 0.02]));
  // Slim longitudinal drive beam over the bank (follows the step-down of the cells).
  addMember(THREE, bin, 'trussSteel', [cellX0(0) - 0.1, cellTop(0) + 0.12, 0], [cellX0(F.n - 1) + F.w + 0.1, cellTop(F.n - 1) + 0.12, 0], 0.12);
  for (const xe of [cellX0(0) - 0.08, cellX0(F.n - 1) + F.w + 0.08]) {
    const tp = xe < 10 ? cellTop(0) : cellTop(F.n - 1);
    for (const zz of [F.z0 + 0.06, F.z1 - 0.06]) addRod(THREE, bin, 'trussSteel', [xe, tp, zz], [xe, tp + 0.12, 0], 0.035, 6);
  }
  bin.build(bank, M, { noShadow: ['glass'] });
  pulpBin.build(bank, M, { noShadow: ['cellPulp'] });
  C.refs.impellers = impellers;

  // Froth (one mesh, six cells + launder froth), custom shader.
  const froth = nodeGroup(C, 'FlotationFroth_01');
  const pos = [];
  const fr = [];
  const idx = [];
  const grid = (nx, nz, fn) => {
    const base = pos.length / 3;
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= nz; j++) {
        const v = fn(i / nx, j / nz);
        pos.push(v[0], v[1], v[2]);
        fr.push(v[3], v[4], v[5]);
      }
    }
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const a = base + i * (nz + 1) + j;
        const b = base + (i + 1) * (nz + 1) + j;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  };
  for (let i = 0; i < F.n; i++) {
    const x0 = cellX0(i) + 0.03;
    const x1 = cellX0(i) + F.w - 0.03;
    const top = cellTop(i);
    const lo = top - 1.1;
    const hi = top + 0.08;
    grid(16, 22, (u, v) => [lerp(x0, x1, u), hi, lerp(F.z0 + 0.05, F.z1 - 0.04, v), lo, hi, 2]);
    grid(16, 3, (u, v) => [lerp(x0, x1, u), hi, F.z1 - 0.03, lo, hi, v]);
    for (const s of [-1, 1]) {
      const zl = s * (F.z1 + 0.28);
      const fl = top - 0.38;
      grid(8, 2, (u, v) => [lerp(cellX0(i) - 0.07, cellX0(i) + F.w + 0.07, u), fl + 0.16, zl + (v - 0.5) * 0.44, fl, fl + 0.16, 2]);
    }
  }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  fg.setAttribute('aFr', new THREE.Float32BufferAttribute(fr, 3));
  const nrm = new Float32Array(pos.length);
  for (let i = 0; i < pos.length / 3; i++) {
    const top = fr[i * 3 + 2] > 1.5;
    nrm[i * 3] = 0;
    nrm[i * 3 + 1] = top ? 1 : 0;
    nrm[i * 3 + 2] = top ? 0 : 1;
  }
  fg.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  const uvs = new Float32Array((pos.length / 3) * 2);
  fg.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  fg.setIndex(idx);
  fg.computeBoundingSphere();
  fg.boundingSphere.radius += 1;
  const frothMesh = addMesh(C, froth, fg, M.froth, { cast: false });
  frothMesh.frustumCulled = false;

  // Air header: riser, header, six drops into the impeller standpipes, control valve, blower.
  const air = nodeGroup(C, 'AirHeader_Flotation');
  const hp = filletPath(AIR_HEADER, 0.6, 8);
  const j = addMesh(C, air, sweepTubeGeo(THREE, hp, 0.28, 18, { dense: 0.45 }), M.acrylic, { cast: false, receive: false });
  j.renderOrder = 3;
  addMesh(C, air, sweepTubeGeo(THREE, hp, 0.18, 12, { caps: true, dense: 0.45 }), C.flowMats.air);
  const ab = new PartBin(THREE);
  for (let i = 0; i < F.n; i++) {
    const xc = cellX0(i) + F.w / 2;
    const top = cellTop(i);
    const dp = filletPath([[xc, 5.6, -2.9], [xc, 5.6, -0.45], [xc, top + 0.3, -0.45]], 0.25, 6);
    addMesh(C, air, sweepTubeGeo(THREE, dp, 0.08, 10, { caps: true }), C.flowMats.air, { cast: false });
    ab.add('ceramic', new THREE.CylinderGeometry(0.13, 0.13, 0.1, 14), mat4(THREE, [xc, top + 0.32, -0.45]));
  }
  ab.add('ceramic', cylX(THREE, 0.36, 0.14, 24), mat4(THREE, [5.8, 5.6, -2.9]));
  ab.add('brass', new THREE.BoxGeometry(0.42, 0.36, 0.42), mat4(THREE, [5.8, 6.05, -2.9]));
  const blower = latheGeo(THREE, [[0, -0.3], [0.75, -0.3], [0.85, 0], [0.75, 0.3], [0, 0.3]], 28);
  blower.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  ab.add('ceramic', blower, mat4(THREE, [3.9, 0.95, -3.7]));
  ab.add('motorPaint', cylZ(THREE, 0.36, 0.8, 18), mat4(THREE, [3.9, 0.95, -4.45]));
  addRod(THREE, ab, 'ceramic', [4.35, 0.95, -3.5], [5.0, 0.75, -2.95], 0.2, 14);
  ab.add('concrete', roundedBoxGeo(THREE, 1.9, 0.12, 1.9, 0.03, 1), mat4(THREE, [4.0, 0.06, -3.9]), { uv: 'world', uvScale: 0.28 });
  ab.build(air, M);
}

function buildThickener(C) {
  const { THREE, M } = C;
  const T = LAYOUT.thick;
  const g = nodeGroup(C, 'Thickener_01');
  g.position.set(T.x, 0, T.z);
  const bin = new PartBin(THREE);
  bin.add('concrete', new THREE.CylinderGeometry(T.R + 0.35, T.R + 0.4, 0.35, 64), mat4(THREE, [0, 0.175, 0]), { uv: 'world', uvScale: 0.28 });
  // Clad plinth ring and rim; between them an acrylic window onto the liquor column.
  bin.add('cladding', latheGeo(THREE, [[T.R - 0.12, 0.4], [T.R - 0.12, 0.8], [T.R, 0.8], [T.R, 0.35]], 72));
  bin.add('cladding', latheGeo(THREE, [[T.R - 0.12, 2.9], [T.R - 0.12, 3.25], [T.R - 0.09, 3.32], [T.R - 0.03, 3.32], [T.R, 3.25], [T.R, 2.9], [T.R - 0.12, 2.9]], 72));
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    bin.add('slate', new THREE.BoxGeometry(0.09, 2.1, 0.09), mat4(THREE, [Math.cos(a) * (T.R - 0.01), 1.85, Math.sin(a) * (T.R - 0.01)]));
  }
  bin.add('mud', latheGeo(THREE, [[0, 0.12], [0.7, 0.12], [T.R - 0.12, 0.45]], 64));
  bin.add('slate', latheGeo(THREE, [[T.R, 2.85], [T.R + 0.6, 2.85], [T.R + 0.6, 3.38], [T.R + 0.55, 3.38], [T.R + 0.55, 2.92], [T.R + 0.02, 2.92]], 72));
  bin.add('steelDouble', new THREE.CylinderGeometry(1.2, 1.2, 1.85, 36, 1, true), mat4(THREE, [0, 2.83, 0]));
  // Bridge with deck grating, handrails, central drive head.
  for (const s of [-1, 1]) {
    bin.add('slate', roundedBoxGeo(THREE, T.R * 2 + 0.6, 0.5, 0.2, 0.03, 1), mat4(THREE, [0, 3.85, s * 0.6]));
    bin.add('steel', new THREE.BoxGeometry(T.R * 2 + 0.6, 0.05, 0.05), mat4(THREE, [0, 5.15, s * 0.68]));
    for (let x = -T.R; x <= T.R + 0.01; x += 1.6) addRod(THREE, bin, 'steel', [x, 4.1, s * 0.68], [x, 5.15, s * 0.68], 0.03, 6);
  }
  bin.add('grating', new THREE.BoxGeometry(T.R * 2 + 0.6, 0.06, 1.1), mat4(THREE, [0, 4.12, 0]), { uv: 'world', uvScale: 1.2 });
  bin.add('slate', latheGeo(THREE, [[0, 4.15], [0.85, 4.15], [0.85, 4.75], [0.6, 5.0], [0, 5.02]], 36));
  bin.add('motorPaint', new THREE.CylinderGeometry(0.24, 0.24, 0.6, 18), mat4(THREE, [0.55, 5.1, 0.45]));
  bin.build(g, M);
  // Liquor column (clear zone, settling haze, mud bed) behind the acrylic window.
  const colGeo = new THREE.CylinderGeometry(T.R - 0.14, T.R - 0.14, T.surf - 0.42, 96, 1, true);
  colGeo.translate(0, (T.surf + 0.42) / 2, 0);
  const liquor = new THREE.Mesh(colGeo, M.thickLiquor);
  liquor.receiveShadow = true;
  g.add(liquor);
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(T.R - 0.03, T.R - 0.03, 2.1, 96, 1, true), M.acrylic);
  glass.position.y = 1.85;
  glass.renderOrder = 3;
  g.add(glass);
  // Overflow surface.
  const surf = new THREE.Mesh(new THREE.CircleGeometry(T.R - 0.12, 96), M.thickSurface);
  surf.rotation.x = -Math.PI / 2;
  surf.position.y = T.surf;
  surf.renderOrder = 2;
  surf.receiveShadow = true;
  g.add(surf);
  const launderWater = new THREE.Mesh(new THREE.RingGeometry(T.R + 0.03, T.R + 0.54, 96), M.thickSurface);
  launderWater.rotation.x = -Math.PI / 2;
  launderWater.position.y = 3.02;
  g.add(launderWater);
  // Rake (rotates about the tank axis).
  const rake = nodeGroup(C, 'Thickener_01_Rake', g);
  const rb = new PartBin(THREE);
  rb.add('steel', new THREE.CylinderGeometry(0.2, 0.2, 3.9, 16), mat4(THREE, [0, 2.2, 0]));
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    addRod(THREE, rb, 'graphite', [Math.cos(a) * 0.55, 0.35, Math.sin(a) * 0.55], [Math.cos(a) * 0.55, 3.0, Math.sin(a) * 0.55], 0.06, 8);
  }
  const floorY = (r) => 0.12 + (0.45 - 0.12) * clamp((r - 0.7) / (T.R - 0.12 - 0.7), 0, 1);
  for (const s of [-1, 1]) {
    const rEnd = T.R - 0.45;
    addMember(THREE, rb, 'graphite', [s * 0.55, floorY(0.6) + 0.28, 0], [s * rEnd, floorY(rEnd) + 0.28, 0], 0.12);
    addMember(THREE, rb, 'graphite', [s * 0.55, floorY(0.6) + 0.95, 0], [s * rEnd * 0.8, floorY(rEnd * 0.8) + 0.6, 0], 0.1);
    for (let r = 0.9; r < rEnd; r += 0.62) {
      rb.add('manganese', new THREE.BoxGeometry(0.06, 0.24, 0.55), mat4(THREE, [s * r, floorY(r) + 0.14, 0], [0, s * 0.55, 0]));
      addMember(THREE, rb, 'graphite', [s * r, floorY(r) + 0.28, 0], [s * Math.min(rEnd, r + 0.62), floorY(r) + 0.62, 0], 0.05);
    }
  }
  // Surface skimmer arm (above the water, makes the rotation legible).
  addMember(THREE, rb, 'graphite', [0.35, 3.3, 0], [T.R - 0.35, 3.3, 0], 0.1);
  addRod(THREE, rb, 'graphite', [0.4, 3.0, 0], [0.4, 3.3, 0], 0.05, 6);
  rb.add('brass', new THREE.BoxGeometry(0.5, 0.22, 0.08), mat4(THREE, [T.R - 0.5, 3.18, 0.0]));
  rb.build(rake, M, { noShadow: ['manganese'] });
  C.refs.rake = rake;
}

function buildPowerBus(C) {
  const { THREE, M } = C;
  const B = LAYOUT.bus;
  const g = nodeGroup(C, 'PowerBus_01');
  const bin = new PartBin(THREE);
  const len = B.x1 - B.x0;
  const xc = (B.x0 + B.x1) / 2;
  const zf = B.z + 0.5;
  const zb = B.z - 0.5;
  for (const y of [B.y0, B.y1]) for (const z of [zf, zb]) bin.add('trussSteel', new THREE.BoxGeometry(len, 0.11, 0.11), mat4(THREE, [xc, y, z]));
  for (let x = B.x0; x <= B.x1 + 0.01; x += 2.3) {
    for (const z of [zf, zb]) bin.add('trussSteel', new THREE.BoxGeometry(0.08, B.y1 - B.y0, 0.08), mat4(THREE, [x, (B.y0 + B.y1) / 2, z]));
    for (const y of [B.y0, B.y1]) bin.add('trussSteel', new THREE.BoxGeometry(0.06, 0.06, 1.0), mat4(THREE, [x, y, B.z]));
    if (x + 2.3 <= B.x1 + 0.01) addMember(THREE, bin, 'trussSteel', [x, B.y0, zb], [x + 2.3, B.y1, zb], 0.05);
  }
  // Brushed-copper bars on ceramic insulators.
  for (const dz of [-0.3, 0, 0.3]) {
    bin.add('busCopper', roundedBoxGeo(THREE, len, 0.22, 0.08, 0.02, 1), mat4(THREE, [xc, B.y1 + 0.38, B.z + dz]), { uv: 'world', uvScale: 0.5 });
    for (let x = B.x0 + 1; x < B.x1; x += 4.6) bin.add('ceramic', new THREE.CylinderGeometry(0.06, 0.08, 0.26, 10), mat4(THREE, [x, B.y1 + 0.2, B.z + dz]));
  }
  // Recessed glass load strip on the front face.
  bin.add('charcoal', new THREE.BoxGeometry(len, 1.06, 0.05), mat4(THREE, [xc, (B.y0 + B.y1) / 2, zf + 0.06]));
  bin.add('glass', new THREE.BoxGeometry(len, 1.1, 0.16), mat4(THREE, [xc, (B.y0 + B.y1) / 2, zf + 0.12]));
  // Drop columns with switchgear.
  for (const x of [-30, -23.5, -4.5, 12.5, 28.5]) {
    bin.add('busCopper', roundedBoxGeo(THREE, 0.26, B.y0 - 2.2, 0.26, 0.03, 1), mat4(THREE, [x, (B.y0 + 2.2) / 2, B.z]), { uv: 'world', uvScale: 0.5 });
    bin.add('slate', roundedBoxGeo(THREE, 1.3, 2.2, 0.8, 0.05, 2), mat4(THREE, [x, 1.1, B.z]));
    bin.add('brass', new THREE.BoxGeometry(0.06, 0.5, 0.06), mat4(THREE, [x + 0.45, 1.3, B.z + 0.43]));
    bin.add('glass', new THREE.PlaneGeometry(0.5, 0.3), mat4(THREE, [x - 0.2, 1.65, B.z + 0.41]));
  }
  bin.build(g, M, { noShadow: ['glass'] });
  const bandGeo = new THREE.BoxGeometry(1, 0.94, 0.08);
  bandGeo.translate(0.5, 0, 0);
  const band = addMesh(C, g, bandGeo, M.busBand, { cast: false });
  band.position.set(B.x0 + 0.1, (B.y0 + B.y1) / 2, zf + 0.12);
  const nominal = addMesh(C, g, new THREE.BoxGeometry(0.06, 1.0, 0.22), M.charcoal, { cast: false });
  nominal.position.set(B.x0 + 0.1 + (len - 0.2) / 1.12, (B.y0 + B.y1) / 2, zf + 0.14);
  const cap = new THREE.Group();
  cap.position.set(B.x0, (B.y0 + B.y1) / 2, zf + 0.16);
  g.add(cap);
  addMesh(C, cap, new THREE.BoxGeometry(0.1, 1.2, 0.3), M.capMark, { cast: false });
  addMesh(C, cap, new THREE.BoxGeometry(1.4, 0.08, 0.3), M.capMark, { cast: false }).position.set(-0.65, 0.56, 0);
  cap.visible = false;
  C.refs.bus = { band, cap, len: len - 0.2, x0: B.x0 + 0.1 };
}

function buildProceduralPlant(C) {
  buildCrusher(C);
  buildAspiration(C);
  buildConveyor(C);
  buildMill(C);
  buildSump(C);
  buildPump(C);
  buildCyclones(C);
  buildFeedback(C);
  buildDoser(C);
  buildFlotation(C);
  buildThickener(C);
  buildPowerBus(C);
  C.refs.pipes = PIPES.map((spec) => buildPipe(C, spec));
}

// ---------------------------------------------------------------------------
// Pin layout (pure): occlusion and bounds helper shared by both renderers
// ---------------------------------------------------------------------------

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function pointInRect(x, y, r) {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

/**
 * Places projected callout tags (contract §8.5). Inputs are in pin-layer CSS pixels.
 * anchors: [{id, x, y, inFront}], sizes: {id: {w, h}}, occluders: [{x, y, w, h}].
 * Returns [{id, hidden, reason, side, x, y, tagX, tagY, w, h}]: a pin hides when its anchor is
 * behind the camera, outside the stage minus `margin`, or inside an occluder (+ margin); a
 * visible tag flips side and shifts vertically to stay inside the stage and clear of the
 * occluders and of the tags already placed; a tag that cannot be placed hides.
 */
/**
 * Lays out the callout pins (contract §8.5). A plain top-to-bottom pass first; if it had to drop a
 * core machine pin (mill, gate, flotation, pump) for lack of room while a secondary readout (ore,
 * plant power) got a place, a second pass places the core pins first. Same arguments and result
 * shape as the single pass.
 */
export function computePinLayout(opts) {
  const first = pinLayoutPass(opts, false);
  const anchors = opts?.anchors || [];
  const tier = (id) => anchors.find((a) => a.id === id)?.priority ?? 0;
  const coreDropped = first.some((p) => p && p.hidden && p.reason === 'crowded' && tier(p.id) === 0);
  const secondaryShown = first.some((p) => p && !p.hidden && tier(p.id) > 0);
  return coreDropped && secondaryShown ? pinLayoutPass(opts, true) : first;
}

function pinLayoutPass({ anchors, sizes, occluders = [], width, height, margin = 8, gap = 8, dot = 10 }, byPriority = false) {
  const placed = [];
  const out = [];
  const grown = occluders.map((r) => ({ x: r.x - margin, y: r.y - margin, w: r.w + margin * 2, h: r.h + margin * 2 }));
  const inner = { x: margin, y: margin, w: width - margin * 2, h: height - margin * 2 };
  const order = anchors
    .map((a, i) => ({ a, i }))
    // Top-to-bottom keeps the leaders tidy. The priority pass (see computePinLayout) lets core
    // machines (priority 0) claim space before secondary readouts (priority 1).
    .sort((p, q) => (byPriority ? (p.a.priority ?? 0) - (q.a.priority ?? 0) : 0) || (p.a.y === q.a.y ? p.i - q.i : p.a.y - q.a.y));
  const results = new Map();
  for (const { a } of order) {
    const size = sizes[a.id] || { w: 120, h: 26 };
    const base = { id: a.id, hidden: true, reason: '', side: 'right', x: a.x, y: a.y, tagX: 0, tagY: 0, w: size.w, h: size.h };
    if (!a.inFront || !Number.isFinite(a.x) || !Number.isFinite(a.y)) {
      results.set(a.id, { ...base, reason: 'behind' });
      continue;
    }
    if (!pointInRect(a.x, a.y, inner)) {
      results.set(a.id, { ...base, reason: 'outside' });
      continue;
    }
    if (grown.some((r) => pointInRect(a.x, a.y, r))) {
      results.set(a.id, { ...base, reason: 'occluded' });
      continue;
    }
    const offset = dot / 2 + gap;
    const sides = a.x > width * 0.62 ? ['left', 'right'] : ['right', 'left'];
    const shifts = [0, -14, 14, -28, 28, -42, 42, -60, 60];
    let best = null;
    for (const side of sides) {
      for (const dy of shifts) {
        const tagX = side === 'right' ? a.x + offset : a.x - offset - size.w;
        const tagY = a.y - size.h / 2 + dy;
        const r = { x: tagX, y: tagY, w: size.w, h: size.h };
        if (r.x < inner.x || r.y < inner.y || r.x + r.w > inner.x + inner.w || r.y + r.h > inner.y + inner.h) continue;
        if (grown.some((o) => rectsOverlap(r, o))) continue;
        if (placed.some((p) => rectsOverlap(r, { x: p.x - 4, y: p.y - 4, w: p.w + 8, h: p.h + 8 }))) continue;
        // The anchor dot itself must stay clear of other tags.
        if (placed.some((p) => pointInRect(a.x, a.y, { x: p.x - 3, y: p.y - 3, w: p.w + 6, h: p.h + 6 }))) continue;
        best = { side, tagX, tagY };
        break;
      }
      if (best) break;
    }
    if (!best) {
      results.set(a.id, { ...base, reason: 'crowded' });
      continue;
    }
    placed.push({ x: best.tagX, y: best.tagY, w: size.w, h: size.h });
    results.set(a.id, { ...base, hidden: false, side: best.side, tagX: best.tagX, tagY: best.tagY });
  }
  for (const a of anchors) out.push(results.get(a.id));
  return out;
}

const PIN_STYLE_ID = 'km-stage-pin-style';

/**
 * Structural fallbacks only (contract §7): `:where()` keeps specificity at zero, so the shell
 * stylesheet owns the look (borders, lift, states, transitions, stagger delay).
 */
const PIN_FALLBACK_CSS = `
:where(#km-pins){position:absolute;inset:0;pointer-events:none;overflow:hidden}
:where(.km-pin){position:absolute;left:0;top:0;margin:0;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;pointer-events:auto;cursor:pointer;font:inherit}
:where(.km-pin-value){display:inline-flex;align-items:baseline;gap:.28em}
:where(.km-pin-chev){display:block;width:12px;height:12px;flex:none}
:where(.km-pin[data-hidden="true"]){opacity:0;visibility:hidden;pointer-events:none}
:where(.km-pin[data-visible="false"]),:where(.km-pin[data-dimmed="true"]){opacity:0;pointer-events:none}
:where(.km-pin-leaders){position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
:where(.km-pin-leaders g[data-visible="false"]),:where(.km-pin-leaders g[data-dimmed="true"]){opacity:0}
`;

function ensurePinStyle() {
  const prev = document.getElementById(PIN_STYLE_ID);
  if (prev && prev.textContent === PIN_FALLBACK_CSS) return;
  prev?.remove();
  const el = document.createElement('style');
  el.id = PIN_STYLE_ID;
  el.textContent = PIN_FALLBACK_CSS;
  // First in <head> so every author stylesheet overrides it.
  document.head.insertBefore(el, document.head.firstChild);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * HTML callout pins in `#km-pins` (contract §7): one `button.km-pin` per anchor, positioned
 * by inline transform; the anchor dot and the hairline leader are drawn by the stage in
 * `svg.km-pin-leaders` so CSS only styles the tag.
 *
 * Attributes: `data-hidden` layout culling, `data-visible` reveal / stagger, `data-dimmed`
 * tour focus, `data-hovered` linked hover, `data-selected` mirrors `aria-pressed`.
 */
class PinOverlay {
  constructor(layer, { tr, onActivate, thingIdFor, onPinHover }) {
    this.layer = layer || null;
    this.tr = tr;
    this.onActivate = onActivate;
    this.onPinHover = onPinHover;
    this.thingIdFor = thingIdFor;
    this.visible = true;
    this.revealed = true;
    this.focus = null;
    this.hoveredId = null;
    this.buttons = new Map();
    this.content = new Map();
    this.sizes = {};
    this.sizeDirty = true;
    this.selected = null;
    this.last = null;
    if (!this.layer) return;
    ensurePinStyle();
    this.layer.querySelectorAll(':scope > .km-pin, :scope > svg.km-pin-leaders').forEach((el) => el.remove());
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('class', 'km-pin-leaders');
    this.svg.setAttribute('aria-hidden', 'true');
    this.svg.setAttribute('focusable', 'false');
    this.layer.appendChild(this.svg);
    this.leaders = new Map();
    for (const pin of STAGE_PINS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'km-pin';
      b.dataset.pin = pin.id;
      b.dataset.thingId = thingIdFor(pin.node, pin.twin);
      b.dataset.node = pin.node;
      b.dataset.side = 'right';
      b.dataset.hidden = 'true';
      b.dataset.state = 'normal';
      b.dataset.visible = 'true';
      b.dataset.dimmed = 'false';
      b.dataset.hovered = 'false';
      b.dataset.selected = 'false';
      b.style.setProperty('--pin-i', String(PIN_ORDER[pin.id] ?? 0));
      b.setAttribute('aria-pressed', 'false');
      const label = document.createElement('span');
      label.className = 'km-pin-label';
      const value = document.createElement('span');
      value.className = 'km-pin-value';
      const chev = document.createElementNS(SVG_NS, 'svg');
      chev.setAttribute('class', 'km-pin-chev');
      chev.setAttribute('aria-hidden', 'true');
      chev.setAttribute('focusable', 'false');
      const use = document.createElementNS(SVG_NS, 'use');
      use.setAttribute('href', '#km-i-chev');
      chev.appendChild(use);
      b.append(label, value, chev);
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onActivate?.(b.dataset.thingId, pin.node);
      });
      const enter = (e) => this.onPinHover?.(pin.id, true, e);
      const leave = (e) => this.onPinHover?.(pin.id, false, e);
      b.addEventListener('pointerenter', enter);
      b.addEventListener('pointerleave', leave);
      b.addEventListener('focus', enter);
      b.addEventListener('blur', leave);
      this.layer.appendChild(b);
      this.buttons.set(pin.id, b);
      const g = document.createElementNS(SVG_NS, 'g');
      g.dataset.pin = pin.id;
      g.dataset.visible = 'true';
      g.dataset.dimmed = 'false';
      g.style.setProperty('--pin-i', String(PIN_ORDER[pin.id] ?? 0));
      const line = document.createElementNS(SVG_NS, 'line');
      const dot = document.createElementNS(SVG_NS, 'circle');
      line.setAttribute('stroke-width', '1');
      line.setAttribute('vector-effect', 'non-scaling-stroke');
      dot.setAttribute('r', '4');
      dot.setAttribute('stroke-width', '1.5');
      g.appendChild(line);
      g.appendChild(dot);
      g.style.display = 'none';
      this.svg.appendChild(g);
      this.leaders.set(pin.id, { g, line, dot });
    }
  }

  /** Value parts -> spans: words, figures, units and separators separated by real spaces. */
  _renderValue(el, parts) {
    el.textContent = '';
    parts.forEach(([kind, text], i) => {
      if (i > 0) el.appendChild(document.createTextNode(' '));
      const span = document.createElement('span');
      span.className = kind === 'sep' ? 'km-pin-sep' : `km-pin-${kind}`;
      if (kind === 'sep') span.setAttribute('aria-hidden', 'true');
      span.textContent = text;
      el.appendChild(span);
    });
  }

  setContent(snapshot) {
    if (!this.layer) return;
    const lang = currentLang();
    for (const pin of STAGE_PINS) {
      const b = this.buttons.get(pin.id);
      const c = pinContent(pin.id, snapshot, this.tr, lang);
      this.content.set(pin.id, c);
      const label = b.querySelector('.km-pin-label');
      const value = b.querySelector('.km-pin-value');
      if (label.textContent !== c.label) {
        label.textContent = c.label;
        this.sizeDirty = true;
      }
      const key = c.parts.map((p) => `${p[0]}:${p[1]}`).join('|');
      if (value.dataset.key !== key) {
        value.dataset.key = key;
        this._renderValue(value, c.parts);
        this.sizeDirty = true;
      }
      if (b.dataset.state !== c.state) {
        b.dataset.state = c.state;
        this.last = null; // the leader colour follows the attention state
      }
      const aria = c.text ? `${this.tr('stage.select_aria').replace('{name}', c.label)} (${c.text})` : this.tr('stage.select_aria').replace('{name}', c.label);
      if (b.getAttribute('aria-label') !== aria) b.setAttribute('aria-label', aria);
    }
  }

  /** Headline reading of a pin as plain text (hover tooltip). */
  valueText(pinId) {
    return this.content.get(pinId)?.text || '';
  }

  pinForThing(thingId, node = null) {
    if (!thingId && !node) return null;
    for (const pin of STAGE_PINS) {
      if ((node && pin.node === node) || (thingId && this.buttons.get(pin.id)?.dataset.thingId === thingId)) return pin.id;
    }
    return null;
  }

  setSelected(thingId) {
    this.selected = thingId;
    for (const b of this.buttons.values()) {
      const on = String(Boolean(thingId) && b.dataset.thingId === thingId);
      b.setAttribute('aria-pressed', on);
      b.dataset.selected = on;
    }
    this.last = null;
  }

  setHovered(pinId) {
    this.hoveredId = pinId || null;
    for (const [id, b] of this.buttons) {
      const on = id === this.hoveredId ? 'true' : 'false';
      if (b.dataset.hovered !== on) b.dataset.hovered = on;
    }
  }

  /** Reveal / stagger state: every pin's `data-visible`. */
  setRevealed(v) {
    this.revealed = Boolean(v);
    if (!this.layer) return;
    const on = this.revealed ? 'true' : 'false';
    for (const [id, b] of this.buttons) {
      b.dataset.visible = on;
      this.leaders.get(id).g.dataset.visible = on;
    }
  }

  /** Tour focus: pins outside `ids` fade out, leave the tab order and the collision layout. */
  setFocus(ids) {
    this.focus = Array.isArray(ids) ? new Set(ids) : null;
    if (!this.layer) return;
    for (const [id, b] of this.buttons) {
      const dim = this.focus && !this.focus.has(id) ? 'true' : 'false';
      b.dataset.dimmed = dim;
      this.leaders.get(id).g.dataset.dimmed = dim;
      if (dim === 'true') b.tabIndex = -1;
    }
    this.last = null;
  }

  setVisible(v) {
    this.visible = Boolean(v);
    if (!this.layer) return;
    if (!this.visible) {
      for (const b of this.buttons.values()) {
        b.dataset.hidden = 'true';
        b.tabIndex = -1;
      }
      for (const l of this.leaders.values()) l.g.style.display = 'none';
    }
    this.last = null;
  }

  _measure() {
    if (!this.sizeDirty) return;
    for (const [id, b] of this.buttons) {
      const w = b.offsetWidth;
      const h = b.offsetHeight;
      if (w > 0 && h > 0) this.sizes[id] = { w: Math.ceil(w), h: Math.ceil(h) };
    }
    if (Object.keys(this.sizes).length === this.buttons.size) this.sizeDirty = false;
  }

  /** anchors in layer px; occluders as DOMRects in viewport px. */
  layout(anchors, occluderRects, margin) {
    if (!this.layer || !this.visible) return null;
    const lr = this.layer.getBoundingClientRect();
    if (lr.width < 4 || lr.height < 4) return null;
    this._measure();
    const occ = [];
    for (const r of occluderRects || []) {
      if (!r || r.width <= 0 || r.height <= 0) continue;
      occ.push({ x: r.left - lr.left, y: r.top - lr.top, w: r.width, h: r.height });
    }
    // Dimmed pins step out of the collision layout so the focused ones sit by their anchors.
    const active = this.focus ? anchors.filter((a) => this.focus.has(a.id)) : anchors;
    const placed = computePinLayout({ anchors: active, sizes: this.sizes, occluders: occ, width: lr.width, height: lr.height, margin });
    const focusKey = this.focus ? [...this.focus].join(',') : '*';
    const key = `${focusKey}#${placed.map((p) => `${p.id}:${p.hidden ? 'h' : `${Math.round(p.tagX)},${Math.round(p.tagY)},${p.side},${Math.round(p.x)},${Math.round(p.y)}`}`).join('|')}`;
    if (key === this.last) return placed;
    this.last = key;
    const cs = getComputedStyle(this.layer);
    const ink = cs.getPropertyValue('--ink').trim() || '#18222b';
    const paper = cs.getPropertyValue('--paper-raised').trim() || '#fbfaf6';
    const copper = cs.getPropertyValue('--copper').trim() || '#c84b31';
    const seen = new Set();
    for (const p of placed) {
      seen.add(p.id);
      const b = this.buttons.get(p.id);
      const l = this.leaders.get(p.id);
      b.dataset.hidden = p.hidden ? 'true' : 'false';
      if (p.hidden) {
        l.g.style.display = 'none';
        b.tabIndex = -1;
        continue;
      }
      b.tabIndex = 0;
      b.dataset.side = p.side;
      b.style.transform = `translate3d(${Math.round(p.tagX)}px, ${Math.round(p.tagY)}px, 0)`;
      const attach = p.side === 'right' ? p.tagX : p.tagX + p.w;
      const ay = clamp(p.y, p.tagY + 4, p.tagY + p.h - 4);
      // Copper is reserved for the attention state; a selected pin keeps the calm ink leader.
      const col = b.dataset.state === 'attention' ? copper : ink;
      l.g.style.display = '';
      l.line.setAttribute('x1', String(Math.round(p.x * 2) / 2));
      l.line.setAttribute('y1', String(Math.round(p.y * 2) / 2));
      l.line.setAttribute('x2', String(Math.round(attach * 2) / 2));
      l.line.setAttribute('y2', String(Math.round(ay * 2) / 2));
      l.line.setAttribute('stroke', col);
      l.dot.setAttribute('cx', String(Math.round(p.x * 2) / 2));
      l.dot.setAttribute('cy', String(Math.round(p.y * 2) / 2));
      l.dot.setAttribute('fill', col);
      l.dot.setAttribute('stroke', paper);
    }
    // Dimmed pins keep their last spot (faded out by CSS); their leaders hide.
    for (const [id, l] of this.leaders) {
      if (seen.has(id)) continue;
      l.g.style.display = 'none';
      this.buttons.get(id).tabIndex = -1;
    }
    return placed;
  }

  invalidate() {
    this.sizeDirty = true;
    this.last = null;
  }

  dispose() {
    for (const b of this.buttons.values()) b.remove();
    this.svg?.remove();
    this.buttons.clear();
  }
}

// ---------------------------------------------------------------------------
// Camera math (pure, matches THREE.PerspectiveCamera with a lens shift)
// ---------------------------------------------------------------------------

function eyeFrom(c) {
  const az = deg(c.az);
  const el = deg(c.el);
  return [c.tx + c.dist * Math.cos(el) * Math.sin(az), c.ty + c.dist * Math.sin(el), c.tz + c.dist * Math.cos(el) * Math.cos(az)];
}

function makeProjector(c, w, h) {
  const eye = eyeFrom(c);
  let fx = c.tx - eye[0];
  let fy = c.ty - eye[1];
  let fz = c.tz - eye[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  let rx = -fz;
  let rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  const ux = -rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy;
  const focal = h / 2 / Math.tan(deg(c.fov) / 2);
  return (x, y, z) => {
    const dx = x - eye[0];
    const dy = y - eye[1];
    const dz = z - eye[2];
    const d = dx * fx + dy * fy + dz * fz;
    if (d < 0.05) return null;
    const px = dx * rx + dz * rz;
    const py = dx * ux + dy * uy + dz * uz;
    return { x: w / 2 + (px * focal) / d + c.sx, y: h / 2 - (py * focal) / d + c.sy, d };
  };
}

function boxCorners(b) {
  const out = [];
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push([x, y, z]);
  return out;
}

function unionBox(boxes) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    if (!b) continue;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], b.min[k]);
      max[k] = Math.max(max[k], b.max[k]);
    }
  }
  if (!Number.isFinite(min[0])) return null;
  return { min, max };
}

/**
 * Fits a preset: target = centre of the node box; distance and lens shift so that `fitPts`
 * fill the safe frame (stage minus dock/header overlap) with the requested padding.
 */
function fitCamera(preset, nodeBox, fitPts, w, h, safe, pad) {
  const target = [(nodeBox.min[0] + nodeBox.max[0]) / 2, (nodeBox.min[1] + nodeBox.max[1]) / 2 + (preset.lift || 0) * (nodeBox.max[1] - nodeBox.min[1]), (nodeBox.min[2] + nodeBox.max[2]) / 2];
  const cam = { az: preset.az, el: preset.el, fov: preset.fov, tx: target[0], ty: target[1], tz: target[2], dist: 50, sx: 0, sy: 0 };
  const frame = { x0: safe.left + pad.x, x1: w - safe.right - pad.x, y0: safe.top + pad.y, y1: h - safe.bottom - pad.y };
  const fw = Math.max(20, frame.x1 - frame.x0);
  const fh = Math.max(20, frame.y1 - frame.y0);
  const measure = (dist) => {
    const proj = makeProjector({ ...cam, dist, sx: 0, sy: 0 }, w, h);
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of fitPts) {
      const s = proj(p[0], p[1], p[2]);
      if (!s) return null;
      x0 = Math.min(x0, s.x);
      x1 = Math.max(x1, s.x);
      y0 = Math.min(y0, s.y);
      y1 = Math.max(y1, s.y);
    }
    return { x0, x1, y0, y1 };
  };
  let lo = 2;
  let hi = 600;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const m = measure(mid);
    if (m && m.x1 - m.x0 <= fw && m.y1 - m.y0 <= fh) hi = mid;
    else lo = mid;
  }
  cam.dist = hi;
  const m = measure(hi);
  if (m) {
    cam.sx = (frame.x0 + frame.x1) / 2 - (m.x0 + m.x1) / 2;
    cam.sy = (frame.y0 + frame.y1) / 2 - (m.y0 + m.y1) / 2;
  }
  return cam;
}

/**
 * Node box a preset frames. `clipX` trims long members (the power bus spans the whole plant)
 * to the x-range of the reference nodes plus a margin.
 */
function presetNodeBox(p, boxes) {
  const list = p.nodes.map((n) => boxes[n]).filter(Boolean);
  if (!p.clipX) return unionBox(list);
  const ref = unionBox(p.clipX.map((n) => boxes[n]));
  if (!ref) return unionBox(list);
  const x0 = ref.min[0] - 4;
  const x1 = ref.max[0] + 4;
  return unionBox(list.map((b) => ({ min: [Math.max(b.min[0], x0), b.min[1], b.min[2]], max: [Math.min(b.max[0], x1), b.max[1], b.max[2]] })));
}

/**
 * Soft contact-shadow decal geometry: a rounded-rectangle (or disc) footprint with concentric
 * rings fading to zero alpha over `halo` metres (vertex RGBA, lies in XZ).
 */
function aoDecalGeo(THREE, w, d, halo, round) {
  const rings = [[0, 1], [0.18, 0.66], [0.42, 0.32], [0.7, 0.1], [1, 0]];
  const outline = (off) => {
    const pts = [];
    if (round) {
      const r = w / 2 + off;
      for (let k = 0; k < 72; k++) {
        const a = (k / 72) * Math.PI * 2;
        pts.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      return pts;
    }
    const r0 = Math.min(w, d) * 0.18;
    const cx = w / 2 - r0;
    const cz = d / 2 - r0;
    for (const [sx, sz, a0] of [[1, 1, 0], [-1, 1, Math.PI / 2], [-1, -1, Math.PI], [1, -1, Math.PI * 1.5]]) {
      for (let k = 0; k <= 8; k++) {
        const a = a0 + (k / 8) * (Math.PI / 2);
        pts.push([sx * cx + Math.cos(a) * (r0 + off), sz * cz + Math.sin(a) * (r0 + off)]);
      }
    }
    return pts;
  };
  const pos = [0, 0, 0];
  const col = [1, 1, 1, 1];
  const idx = [];
  let m = 0;
  rings.forEach(([f, a], ri) => {
    const pts = outline(f * halo);
    m = pts.length;
    for (const [x, z] of pts) {
      pos.push(x, 0, z);
      col.push(1, 1, 1, a);
    }
    const base = 1 + ri * m;
    for (let k = 0; k < m; k++) {
      const k1 = (k + 1) % m;
      if (ri === 0) idx.push(0, base + k1, base + k);
      else {
        const prev = 1 + (ri - 1) * m;
        idx.push(prev + k, prev + k1, base + k1, prev + k, base + k1, base + k);
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

// ---------------------------------------------------------------------------
// Stage base: state, pins, visibility, loop, dataset attributes
// ---------------------------------------------------------------------------

const CAM_KEYS = ['az', 'el', 'dist', 'tx', 'ty', 'tz', 'fov', 'sx', 'sy'];

class StageBase {
  constructor(opts) {
    this.opts = opts;
    this.host = opts.host;
    this.pinLayer = opts.pinLayer || null;
    this.stageEl = opts.host?.closest?.('#km-stage') || opts.host?.parentElement || null;
    this.statusEl = this.stageEl?.querySelector?.('#km-stage-status') || null;
    this.meta = opts.meta || null;
    this.snapshot = opts.snapshot || null;
    this.tr = makeTranslator(opts.t);
    this.reduced = typeof opts.reducedMotion === 'boolean' ? opts.reducedMotion : prefersReducedMotion();
    this.onSelectCb = typeof opts.onSelect === 'function' ? opts.onSelect : null;
    this.onHoverCb = typeof opts.onHover === 'function' ? opts.onHover : null;
    this.onAnchorsCb = typeof opts.onAnchors === 'function' ? opts.onAnchors : null;
    this.getOccluders = typeof opts.getOccluderRects === 'function' ? opts.getOccluderRects : () => [];
    this.tokens = readTokens();
    this.margin = parseFloat(this.tokens['--occluder-margin']) || 8;
    this.state = deriveVisual(this.snapshot);
    this.vis = { ...this.state.goal };
    this.selected = null;
    this.hovered = null;
    this.highlighted = null;
    this.presetName = 'overview';
    this.paused = false;
    this.disposed = false;
    this.inView = true;
    this.docHidden = typeof document !== 'undefined' ? document.hidden : false;
    this.time = 0;
    this.raf = 0;
    this.lastFrame = 0;
    this.lastRender = 0;
    this.needsRender = true;
    this.pinsDirty = true;
    this.ready = false;
    this.size = { w: 0, h: 0 };
    this.maxFps = 60;
    this.cam = null;
    this.camVel = Object.fromEntries(CAM_KEYS.map((k) => [k, 0]));
    this.goal = null;
    this.settle = [];
    this.userMoved = false;
    this.camTween = null;
    this.hoverSubs = new Set();
    this.hoverNodes = null;
    this.hoverInfo = null;
    this.reveal = { state: 'idle', p: 1, frozen: null, start: 0, dur: 0, waiters: [], timer: 0 };
    this.spot = { focus: null, dim: new Map(), anim: new Map() };
    this.sweep = { on: false, k: 0 };
    this.drift = { on: false, amp: 0, t0: 0, off: null };
    this.pins = new PinOverlay(this.pinLayer, {
      tr: this.tr,
      thingIdFor: (node, twin) => this.thingIdFor(node, twin),
      onActivate: (thingId, node) => this._activate(thingId, node),
      onPinHover: (pinId, entering, e) => this._pinHover(pinId, entering, e),
    });
    this.pins.setContent(this.snapshot);
    this._tick = (now) => this._frame(now);
    this._onVisibility = () => {
      this.docHidden = document.hidden;
      if (this.docHidden) this._stopLoop();
      else this.requestRender(true);
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this._langObserver = null;
    try {
      this._langObserver = new MutationObserver(() => {
        this.pins.setContent(this.snapshot);
        this._applyLabels();
        this.requestRender(true);
      });
      this._langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    } catch {
      this._langObserver = null;
    }
  }

  // ----- identity helpers ------------------------------------------------------

  thingIdFor(node, twinShort = null) {
    const fromMeta = this.meta?.glb_nodes?.[node];
    if (fromMeta && !twinShort) return fromMeta;
    const short = twinShort || NODE_TWIN[node];
    return short ? `${NS}:${short}` : null;
  }

  nodesForThing(thingId) {
    if (!thingId) return [];
    return STAGE_NODE_NAMES.filter((n) => this.thingIdFor(n) === thingId);
  }

  setStageAttr(name, value) {
    if (!this.stageEl) return;
    if (value === null || value === undefined) this.stageEl.removeAttribute(name);
    else this.stageEl.setAttribute(name, String(value));
  }

  setStatus(text) {
    if (!this.statusEl) return;
    this.statusEl.textContent = text || '';
  }

  _applyLabels() {}

  // ----- state ----------------------------------------------------------------------

  update(snapshot) {
    if (this.disposed || !snapshot) return;
    const prev = this.snapshot;
    this.snapshot = snapshot;
    this.state = deriveVisual(snapshot);
    if (this.reduced) this.vis = { ...this.state.goal };
    this.pins.setContent(snapshot);
    this._onSnapshot(prev, snapshot);
    this.pinsDirty = true;
    this.requestRender();
  }

  _onSnapshot() {}

  _stepVis(dt) {
    const goal = this.state.goal;
    const k = this.reduced ? 1 : 1 - Math.exp(-dt * 2.6);
    let changed = false;
    for (const key of Object.keys(goal)) {
      const d = goal[key] - this.vis[key];
      if (Math.abs(d) > 1e-3) {
        this.vis[key] += d * k;
        changed = true;
      } else if (d !== 0) {
        this.vis[key] = goal[key];
        changed = true;
      }
    }
    return changed;
  }

  // ----- selection ------------------------------------------------------------------

  _activate(thingId, node) {
    if (!thingId) return;
    this.select(thingId);
    try {
      this.onSelectCb?.(thingId, node);
    } catch (err) {
      debugLog('onSelect handler failed', err);
    }
  }

  _setHovered(thingId) {
    if (thingId === this.hovered) return;
    this.hovered = thingId;
    this.highlight(thingId);
    try {
      this.onHoverCb?.(thingId);
    } catch (err) {
      debugLog('onHover handler failed', err);
    }
  }

  // ----- linked hover (contract §6 onHover / setHovered) -----------------------------------

  onHover(cb) {
    if (typeof cb !== 'function') return () => {};
    this.hoverSubs.add(cb);
    return () => this.hoverSubs.delete(cb);
  }

  _emitHover(info) {
    try {
      this.opts._hoverSink?.({ ...info });
    } catch (err) {
      debugLog('onHover subscriber failed', err);
    }
    for (const cb of [...this.hoverSubs]) {
      try {
        cb({ ...info });
      } catch (err) {
        debugLog('onHover subscriber failed', err);
      }
    }
  }

  /** Localized twin name from the meta catalogue (`meta.twins[].names[lang]`). */
  _twinLabel(thingId, pinId) {
    const lang = currentLang();
    const twins = Array.isArray(this.meta?.twins) ? this.meta.twins : [];
    const tw = twins.find((x) => x?.thing_id === thingId);
    const name = tw?.names?.[lang] || tw?.names?.ru;
    if (name) return name;
    if (pinId) return this.tr(`stage.pin.${pinId}`);
    return thingId ? String(thingId).split(':').pop() : '';
  }

  /**
   * Mesh hover from the picker (at most once per rendered frame): warm rim on the twin's
   * meshes, `#km-stage[data-hovering]`, the linked pin's `data-hovered`, then subscribers.
   */
  _meshHover(node, clientX, clientY) {
    const thingId = node ? this.thingIdFor(node) : null;
    const pinId = thingId ? this.pins.pinForThing(thingId, node) : null;
    const prev = this.hoverInfo;
    if (!thingId && (!prev || prev.source !== 'mesh')) {
      if (this.stageEl?.getAttribute('data-hovering') === 'true') this.setStageAttr('data-hovering', 'false');
      return;
    }
    this.setStageAttr('data-hovering', thingId ? 'true' : 'false');
    this.hoverNodes = null;
    this._setHovered(thingId);
    this.pins.setHovered(pinId);
    if (!thingId) {
      this.hoverInfo = null;
      this._emitHover({ thingId: null, pinId: null, label: '', value: '', clientX, clientY, source: 'mesh' });
      return;
    }
    if (prev && prev.thingId === thingId && prev.clientX === clientX && prev.clientY === clientY) return;
    const info = { thingId, pinId, label: this._twinLabel(thingId, pinId), value: pinId ? this.pins.valueText(pinId) : '', clientX, clientY, source: 'mesh' };
    this.hoverInfo = info;
    this._emitHover(info);
  }

  /** Pin pointerenter / focus lights the machine's rim; leave clears it. */
  _pinHover(pinId, entering, e) {
    if (this.disposed) return;
    const pin = STAGE_PINS.find((p) => p.id === pinId);
    if (!pin) return;
    const thingId = this.thingIdFor(pin.node, pin.twin);
    if (!entering) {
      if (this.hoverInfo?.source !== 'pin' || this.hoverInfo.pinId !== pinId) return;
      this.hoverInfo = null;
      this.hoverNodes = null;
      this.pins.setHovered(null);
      this.highlight(null);
      this._emitHover({ thingId: null, pinId, label: '', value: '', clientX: e?.clientX ?? 0, clientY: e?.clientY ?? 0, source: 'pin' });
      return;
    }
    let x = e?.clientX;
    let y = e?.clientY;
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0 && e?.type === 'focus')) {
      const r = e?.currentTarget?.getBoundingClientRect?.();
      x = r ? r.left + r.width / 2 : 0;
      y = r ? r.top + r.height / 2 : 0;
    }
    this.hoverNodes = [pin.node, ...this.nodesForThing(thingId)];
    this.pins.setHovered(pinId);
    this.highlight(thingId);
    const info = { thingId, pinId, label: this._twinLabel(thingId, pinId), value: this.pins.valueText(pinId), clientX: x, clientY: y, source: 'pin' };
    this.hoverInfo = info;
    this._emitHover(info);
  }

  /** External hover (shell, tooltip): rim on the mesh group and `data-hovered` on its pin. */
  setHovered(thingId) {
    if (this.disposed) return;
    const id = thingId || null;
    this.hoverNodes = null;
    this.pins.setHovered(id ? this.pins.pinForThing(id) : null);
    this.highlight(id);
  }

  /** Node names lit by the current hover (pin hover adds the pin's own node). */
  _hoverNodeSet() {
    const out = new Set(this.nodesForThing(this.highlighted));
    for (const n of this.hoverNodes || []) out.add(n);
    return out;
  }

  select(thingId) {
    this.selected = thingId || null;
    this.pins.setSelected(this.selected);
    this._applySelection();
    this.requestRender(true);
  }

  highlight(thingId) {
    this.highlighted = thingId || null;
    this._applyHighlight();
    this.requestRender();
  }

  _applySelection() {}

  _applyHighlight() {}

  // ----- camera (spring) --------------------------------------------------------------

  getCameraPreset() {
    return this.userMoved ? null : this.presetName;
  }

  _settled() {
    if (!this.goal || !this.cam) return true;
    for (const k of CAM_KEYS) {
      const tol = k === 'az' || k === 'el' || k === 'fov' ? 0.02 : k === 'sx' || k === 'sy' ? 0.3 : 0.004 * Math.max(1, this.goal.dist || 1);
      if (Math.abs(this.goal[k] - this.cam[k]) > tol || Math.abs(this.camVel[k]) > tol * 4) return false;
    }
    return true;
  }

  _stepCamera(dt) {
    if (!this.goal || !this.cam) return false;
    const tw = this.camTween;
    if (tw) {
      // Wall-clock glide (contract §6): cinematic ease, no overshoot, finishes on time even
      // when a software rasteriser drops frames.
      const k = clamp((performance.now() - tw.t0) / tw.dur, 0, 1);
      const e = EASE.cinematic(k);
      for (const key of CAM_KEYS) {
        let d = tw.to[key] - tw.from[key];
        if (key === 'az') d = ((((d + 180) % 360) + 360) % 360) - 180;
        this.cam[key] = tw.from[key] + d * e;
      }
      if (k >= 1) this._finishTween();
      return true;
    }
    if (this._settled()) {
      Object.assign(this.cam, this.goal);
      for (const k of CAM_KEYS) this.camVel[k] = 0;
      this._resolveSettle();
      return false;
    }
    const w = SPRING_OMEGA;
    // Semi-implicit critically damped spring (direct manipulation), sub-stepped so slow frames
    // still settle in ~1 s.
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (const k of CAM_KEYS) {
      let target = this.goal[k];
      if (k === 'az') {
        let d = target - this.cam.az;
        d = ((((d + 180) % 360) + 360) % 360) - 180;
        target = this.cam.az + d;
      }
      for (let i = 0; i < n; i++) {
        const x = this.cam[k] - target;
        const v = this.camVel[k];
        const a = -2 * w * v - w * w * x;
        this.camVel[k] = v + a * h;
        this.cam[k] += this.camVel[k] * h;
      }
    }
    if (Date.now() - (this._tweenStart || 0) > SPRING_MAX_MS && !this.dragging) {
      Object.assign(this.cam, this.goal);
      for (const k of CAM_KEYS) this.camVel[k] = 0;
      this._resolveSettle();
      return false;
    }
    return true;
  }

  _finishTween() {
    const tw = this.camTween;
    if (!tw) return;
    this.camTween = null;
    clearTimeout(tw.timer);
    this.cam = { ...tw.to };
    this.goal = { ...tw.to };
    for (const k of CAM_KEYS) this.camVel[k] = 0;
    this.pinsDirty = true;
    this.requestRender(true);
    this._resolveSettle();
  }

  /** Direct manipulation takes over from a running glide where the camera currently is. */
  _cancelTween() {
    const tw = this.camTween;
    if (!tw) return;
    this.camTween = null;
    clearTimeout(tw.timer);
    this.goal = { ...this.cam };
    for (const k of CAM_KEYS) this.camVel[k] = 0;
    this._resolveSettle();
  }

  _resolveSettle() {
    if (!this.settle.length) return;
    const list = this.settle;
    this.settle = [];
    for (const fn of list) fn();
  }

  _canAnimate() {
    return !this.reduced && !this.paused && !this.docHidden && this.inView && !this.disposed;
  }

  _goTo(cam, animate, durationMs = DUR.camera) {
    if (this.camTween) {
      clearTimeout(this.camTween.timer);
      this.camTween = null;
    }
    this.goal = { ...cam };
    this._tweenStart = Date.now();
    for (const k of CAM_KEYS) this.camVel[k] = 0;
    if (!animate || !this._canAnimate() || !this.cam || durationMs <= 0) {
      this.cam = { ...cam };
      return null;
    }
    const tw = { from: { ...this.cam }, to: { ...cam }, t0: performance.now(), dur: durationMs, timer: 0 };
    // Never leave a caller waiting: finish the glide on the clock if frames stop coming.
    tw.timer = setTimeout(() => {
      if (this.camTween === tw) this._finishTween();
    }, durationMs + 900);
    this.camTween = tw;
    return tw;
  }

  setCameraPreset(name, { animate = true, durationMs } = {}) {
    if (this.disposed || !PRESETS[name]) return Promise.resolve();
    if (name === 'reset') {
      this.select(null);
      this.highlight(null);
    }
    const cam = this._presetCamera(name);
    if (!cam) return Promise.resolve();
    // A newer glide supersedes the previous one: its caller is released right away.
    this._resolveSettle();
    this.presetName = name;
    this.userMoved = false;
    this.setStageAttr('data-camera', name);
    const p = new Promise((resolve) => this.settle.push(resolve));
    const dur = Number.isFinite(durationMs) ? Math.max(0, durationMs) : DUR.camera;
    const tw = this._goTo(cam, animate, dur);
    this.pinsDirty = true;
    this.requestRender(true);
    if (!tw) {
      this.renderFrame();
      this._resolveSettle();
    }
    return p;
  }

  _presetCamera() {
    return null;
  }

  _markUserMoved() {
    this._cancelTween();
    if (!this.userMoved) {
      this.userMoved = true;
      this.setStageAttr('data-camera', '');
    }
    this._tweenStart = Date.now();
  }

  // ----- pins -------------------------------------------------------------------------

  /** Layout visibility (v1); never overrides the reveal stagger (`data-visible`). */
  setPinsVisible(v) {
    this.pinsVisible = Boolean(v);
    this.pins.setVisible(this.pinsVisible);
    if (this.pinsVisible) this.relayoutPins();
  }

  setPinFocus(pinIds) {
    if (this.disposed) return;
    const ids = Array.isArray(pinIds) ? pinIds.filter((id) => STAGE_PINS.some((p) => p.id === id)) : null;
    this.pins.setFocus(ids);
    this.relayoutPins();
  }

  // ----- assembly reveal (contract §6) -------------------------------------------------------

  getRevealState() {
    return this.reveal.state;
  }

  _setRevealState(state) {
    this.reveal.state = state;
    this.setStageAttr('data-reveal', state);
  }

  prepareAssembly() {
    if (this.disposed) return;
    const R = this.reveal;
    clearTimeout(R.timer);
    this._releaseRevealWaiters();
    R.frozen = null;
    R.p = 0;
    this._setRevealState('pending');
    this.pins.setRevealed(false);
    this._applyReveal(0);
    this.requestRender(true);
  }

  playAssemblyReveal({ fast = false } = {}) {
    if (this.disposed) return Promise.resolve();
    const R = this.reveal;
    if (R.state === 'playing' && R.frozen === null) return new Promise((resolve) => R.waiters.push(resolve));
    if (R.state !== 'pending') this.prepareAssembly();
    // `fast` lands inside the 250 ms budget with a margin for the timer and the last frame.
    const dur = this.reduced ? 0 : fast ? DUR.revealFast - 30 : DUR.reveal;
    const done = new Promise((resolve) => R.waiters.push(resolve));
    R.frozen = null;
    R.dur = dur;
    R.start = performance.now();
    // On a software rasteriser one frame outlasts the fast budget: hold, then land on time.
    R.skip = Boolean(fast) && Boolean(this.soft);
    this._setRevealState('playing');
    if (dur <= 0) {
      this._finishReveal();
      return done;
    }
    clearTimeout(R.timer);
    // The reveal runs on the wall clock: frames only pose the in-between, the clock lands it
    // on time even when a software rasteriser drops frames, the stage pauses or the tab hides.
    R.timer = setTimeout(() => {
      if (R.state === 'playing' && R.frozen === null) this._finishReveal();
    }, dur);
    this.lastFrame = 0;
    this.requestRender(true);
    return done;
  }

  /** Test hook: freeze the reveal at fraction `p` and render; `null` settles it. */
  setAssemblyProgress(p) {
    if (this.disposed) return;
    const R = this.reveal;
    if (p === null || p === undefined) {
      if (R.frozen !== null || R.state !== 'done') {
        R.frozen = null;
        this._finishReveal();
      }
      this.renderFrame();
      return;
    }
    clearTimeout(R.timer);
    R.skip = false;
    R.frozen = clamp(Number(p) || 0, 0, 1);
    R.p = R.frozen;
    this._setRevealState('playing');
    this.pins.setRevealed(false);
    this._applyReveal(R.frozen);
    this.renderFrame();
  }

  _revealTick(now) {
    const R = this.reveal;
    if (R.state !== 'playing' || R.frozen !== null) return false;
    const p = R.dur > 0 ? (now - R.start) / R.dur : 1;
    if (p >= 1) {
      this._finishReveal();
      return true;
    }
    R.p = p;
    this._applyReveal(p);
    return true;
  }

  _finishReveal() {
    const R = this.reveal;
    clearTimeout(R.timer);
    R.skip = false;
    R.frozen = null;
    R.p = 1;
    this._applyReveal(1);
    this._setRevealState('done');
    try {
      this.stageEl?.dispatchEvent(new CustomEvent('km:reveal-complete', { bubbles: true }));
    } catch (err) {
      debugLog('reveal-complete dispatch failed', err);
    }
    // Pins stagger in by CSS (`--pin-i` x `--dur-pin-stagger`).
    this.pins.setRevealed(true);
    this.relayoutPins();
    this.requestRender(true);
    this._releaseRevealWaiters();
  }

  _releaseRevealWaiters() {
    const list = this.reveal.waiters;
    this.reveal.waiters = [];
    for (const fn of list) fn();
  }

  /** Subclasses pose every tier for reveal fraction `p` (0 = pre-reveal rest, 1 = settled). */
  _applyReveal() {}

  // ----- spotlight (contract §6) ----------------------------------------------------------------

  _resolveNodeIds(ids) {
    const out = new Set();
    for (const raw of ids || []) {
      const id = String(raw || '').trim();
      if (!id) continue;
      if (NODE_SET.has(id)) out.add(id);
      else for (const n of this.nodesForThing(id.includes(':') ? id : `${NS}:${id}`)) out.add(n);
    }
    for (const n of [...out]) for (const sub of ASSEMBLY[n] || []) out.add(sub);
    return out;
  }

  setSpotlight(ids) {
    if (this.disposed) return;
    const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
    const focus = list.length ? this._resolveNodeIds(list) : null;
    this.spot.focus = focus && focus.size ? focus : null;
    this.setStageAttr('data-spotlight', this.spot.focus ? list.join(',') : null);
    const now = performance.now();
    const dur = this.reduced ? 0 : 400;
    for (const name of STAGE_NODE_NAMES) {
      // +1 recedes (desaturated), -1 is the focused warm lift, 0 is the plain material.
      const to = this.spot.focus ? (this.spot.focus.has(name) ? -1 : 1) : 0;
      const from = this.spot.dim.get(name) || 0;
      if (Math.abs(to - from) < 1e-3) {
        this.spot.anim.delete(name);
        continue;
      }
      if (dur <= 0) {
        this.spot.dim.set(name, to);
        this.spot.anim.delete(name);
      } else this.spot.anim.set(name, { from, to, t0: now, dur });
    }
    this._applySpotlight();
    this.requestRender(true);
  }

  _stepSpot(now) {
    if (!this.spot.anim.size) return false;
    for (const [name, a] of this.spot.anim) {
      const k = clamp((now - a.t0) / a.dur, 0, 1);
      this.spot.dim.set(name, a.from + (a.to - a.from) * EASE.out(k));
      if (k >= 1) this.spot.anim.delete(name);
    }
    this._applySpotlight();
    return true;
  }

  _applySpotlight() {}

  // ----- digital thread sweep and idle drift ------------------------------------------------------

  setDigitalThreadSweep(active) {
    if (this.disposed) return;
    this.sweep.on = Boolean(active) && !this.reduced;
    this.setStageAttr('data-thread-sweep', active ? 'true' : null);
    this.requestRender(true);
  }

  setIdleDrift(enabled) {
    if (this.disposed) return;
    const on = Boolean(enabled) && !this.reduced;
    const D = this.drift;
    if (on === D.on) return;
    D.on = on;
    if (on) {
      if (D.amp < 0.01) D.t0 = performance.now();
      if (!D.off && typeof window !== 'undefined') {
        // Any direct interaction halts the drift until the caller enables it again.
        const stop = () => this.setIdleDrift(false);
        const evs = ['pointerdown', 'wheel', 'touchstart', 'keydown'];
        for (const ev of evs) window.addEventListener(ev, stop, { capture: true, passive: true });
        D.off = () => {
          for (const ev of evs) window.removeEventListener(ev, stop, { capture: true });
        };
      }
    } else {
      D.off?.();
      D.off = null;
    }
    this.requestRender(true);
  }

  /** Eases the drift amplitude in/out; returns the current (az, el) offset in degrees. */
  _stepDrift(dt, now) {
    const D = this.drift;
    const target = D.on ? 1 : 0;
    if (Math.abs(target - D.amp) > 1e-4) D.amp += (target - D.amp) * (1 - Math.exp(-dt * (D.on ? 0.9 : 6)));
    else D.amp = target;
    if (D.amp < 1e-4) return null;
    const t = (now - D.t0) / 1000;
    // ~0.35 deg turntable breathing on a 14 s period, with a fainter elevation sway.
    return { az: 0.35 * D.amp * Math.sin((t * Math.PI * 2) / 14), el: 0.12 * D.amp * Math.sin((t * Math.PI * 2) / 19 + 0.7) };
  }

  precompile() {
    if (this.disposed) return Promise.resolve();
    try {
      this.renderFrame();
    } catch (err) {
      debugLog('precompile draw failed', err);
    }
    return Promise.resolve();
  }

  relayoutPins() {
    this.pins.invalidate();
    this.pinsDirty = true;
    this._layoutPins();
  }

  _anchors() {
    return [];
  }

  /** Projected anchors in pin-layer CSS px: [{id, node, thingId, x, y, inFront}]. */
  getPinAnchors() {
    return this._anchors().map((a) => ({ ...a }));
  }

  _layoutPins() {
    if (this.disposed || this.pinsVisible === false || !this.pinLayer) return;
    const anchors = this._anchors().map((a) => ({ ...a, priority: PIN_PRIORITY[a.id] ?? 0 }));
    if (!anchors.length) return;
    let occ = [];
    try {
      occ = this.getOccluders() || [];
    } catch {
      occ = [];
    }
    const placed = this.pins.layout(anchors, occ, this.margin);
    this.pinsDirty = false;
    if (placed && this.onAnchorsCb) {
      try {
        this.onAnchorsCb(placed.map((p) => ({ ...p })));
      } catch (err) {
        debugLog('onAnchors handler failed', err);
      }
    }
  }

  /** Offset of the canvas host inside the pin layer (both usually fill #km-stage). */
  _hostOffset() {
    if (!this.pinLayer || !this.host) return { x: 0, y: 0 };
    const a = this.host.getBoundingClientRect();
    const b = this.pinLayer.getBoundingClientRect();
    return { x: a.left - b.left, y: a.top - b.top };
  }

  /**
   * Stage-relative insets covered by full-width chrome (dock, header) for preset framing.
   * A full-width panel anchored to the stage bottom that rises past mid-height (the mobile
   * bottom sheet, a tall mobile tour plate) counts too, with a larger cap, so the plant is
   * framed in the strip above it instead of disappearing underneath.
   */
  _safeInsets() {
    const out = { left: 0, right: 0, top: 0, bottom: 0 };
    if (!this.host) return out;
    const hr = this.host.getBoundingClientRect();
    let rects = [];
    try {
      rects = this.getOccluders() || [];
    } catch {
      rects = [];
    }
    let sheet = false;
    for (const r of rects) {
      if (!r || r.width <= 0 || r.height <= 0) continue;
      const x0 = Math.max(r.left, hr.left);
      const x1 = Math.min(r.right, hr.right);
      const y0 = Math.max(r.top, hr.top);
      const y1 = Math.min(r.bottom, hr.bottom);
      if (x1 <= x0 || y1 <= y0) continue;
      if (x1 - x0 < hr.width * 0.35) continue; // side panels (drawer, tour plate) are transient
      if (y0 - hr.top > hr.height * 0.5) out.bottom = Math.max(out.bottom, hr.bottom - y0 + 4);
      else if (hr.bottom - y1 > hr.height * 0.5) out.top = Math.max(out.top, y1 - hr.top + 4);
      else if (x1 - x0 >= hr.width * 0.9 && hr.bottom - y1 <= 32) {
        out.bottom = Math.max(out.bottom, hr.bottom - y0 + 4);
        sheet = true;
      }
    }
    out.top = Math.min(out.top, hr.height * 0.3);
    out.bottom = Math.min(out.bottom, hr.height * (sheet ? 0.7 : 0.3));
    // Keep a usable strip even when a sheet and the header meet.
    if (hr.height - out.top - out.bottom < hr.height * 0.2) out.bottom = Math.max(0, hr.height * 0.8 - out.top);
    return out;
  }

  /**
   * Re-applies the framing after an occluding panel opened, closed or snapped (for example the
   * mobile bottom sheet). An untouched camera re-fits its preset to the new safe frame; an
   * orbited camera keeps its pose and only slides the lens shift by the change in the safe
   * frame's vertical centre.
   */
  reframe({ animate = true } = {}) {
    if (this.disposed || !this.cam) return;
    const safe = this._safeInsets();
    const prev = this._framedSafe || { top: 0, bottom: 0, left: 0, right: 0 };
    if (!this.userMoved) {
      const cam = this._presetCamera(this.presetName);
      if (!cam) return;
      this._goTo(cam, animate, 700);
    } else {
      const dy = (safe.top - safe.bottom - (prev.top - prev.bottom)) / 2;
      const dx = (safe.left - safe.right - (prev.left - prev.right)) / 2;
      if (Math.abs(dy) < 0.5 && Math.abs(dx) < 0.5) return;
      const base = this.goal || this.cam;
      this._goTo({ ...base, sx: base.sx + dx, sy: base.sy + dy }, animate, 700);
      this._framedSafe = safe;
    }
    this.pinsDirty = true;
    this.requestRender(true);
    if (!animate || this.reduced) this.renderFrame();
  }

  // ----- loop and visibility -----------------------------------------------------------

  requestRender(forcePins = false) {
    if (forcePins) this.pinsDirty = true;
    this.needsRender = true;
    this._ensureLoop();
  }

  _ensureLoop() {
    if (this.raf || this.paused || this.disposed || this.docHidden || !this.inView) return;
    this.raf = requestAnimationFrame(this._tick);
  }

  _stopLoop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.lastFrame = 0;
  }

  _animating() {
    return !this.reduced;
  }

  /** Transient choreography that keeps the loop alive even under reduced motion. */
  _busy() {
    return (this.reveal.state === 'playing' && this.reveal.frozen === null) || Boolean(this.camTween) || this.spot.anim.size > 0 || this.drift.amp > 1e-4 || this.drift.on;
  }

  _frame(now) {
    this.raf = 0;
    if (this.disposed || this.paused || this.docHidden) return;
    if (this.reveal.skip && this.reveal.state === 'playing' && this.reveal.frozen === null) {
      this._ensureLoop();
      return;
    }
    // Throttle (software GPUs) before touching any state, so every step sees the real dt.
    if (this.lastFrame && now - this.lastFrame < 1000 / this.maxFps - 2) {
      this._ensureLoop();
      return;
    }
    const dt = this.lastFrame ? clamp((now - this.lastFrame) / 1000, 0, 0.25) : 1 / 60;
    this.lastFrame = now;
    const clock = performance.now();
    const revealing = this._revealTick(clock);
    const spotting = this._stepSpot(clock);
    const camMoving = this._stepCamera(dt);
    const visChanging = this._stepVis(dt);
    this.driftOff = this._stepDrift(dt, clock);
    const live = this._animating();
    const busy = revealing || spotting || Boolean(this.driftOff) || this.sweep.on;
    if (camMoving || visChanging || this.needsRender || live || busy) {
      const step = Math.min(dt, 0.1);
      if (live) this.time += step;
      this._renderNow(step);
      this.lastRender = now;
      this.needsRender = false;
      if (camMoving || this.pinsDirty || this.driftOff) this._layoutPins();
    }
    if (camMoving || visChanging || live || busy || this._busy() || this.needsRender || this.settle.length) this._ensureLoop();
    else this.lastFrame = 0;
  }

  _renderNow() {}

  renderFrame() {
    if (this.disposed) return;
    const clock = performance.now();
    this._revealTick(clock);
    this._stepSpot(clock);
    this._stepVis(0);
    this._renderNow(0);
    this._layoutPins();
  }

  setPaused(p) {
    const next = Boolean(p);
    if (next === this.paused) return;
    this.paused = next;
    if (next) this._stopLoop();
    else {
      this.lastFrame = 0;
      this.requestRender(true);
    }
  }

  _observe() {
    if (typeof ResizeObserver === 'function' && this.host) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(this.host);
    }
    if (typeof IntersectionObserver === 'function' && this.host) {
      this._io = new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        const inView = Boolean(e?.isIntersecting);
        if (inView === this.inView) return;
        this.inView = inView;
        if (inView) {
          this.lastFrame = 0;
          this.resize();
          this.requestRender(true);
        } else this._stopLoop();
      });
      this._io.observe(this.host);
    }
  }

  _markReady() {
    if (this.ready) return;
    this.ready = true;
    this.setStageAttr('data-ready', 'true');
  }

  disposeBase() {
    this.disposed = true;
    this._stopLoop();
    this.drift.off?.();
    this.drift.off = null;
    clearTimeout(this.reveal.timer);
    if (this.camTween) clearTimeout(this.camTween.timer);
    this.camTween = null;
    this._releaseRevealWaiters();
    this.hoverSubs.clear();
    this._ro?.disconnect();
    this._io?.disconnect();
    this._langObserver?.disconnect();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.pins.dispose();
    this._resolveSettle();
  }

  /** The contract StageController facade. */
  controller() {
    const self = this;
    return {
      get kind() {
        return self.kind;
      },
      get model() {
        return self.model;
      },
      update: (s) => self.update(s),
      setCameraPreset: (n, o) => self.setCameraPreset(n, o),
      getCameraPreset: () => self.getCameraPreset(),
      select: (id) => self.select(id),
      highlight: (id) => self.highlight(id),
      setPinsVisible: (v) => self.setPinsVisible(v),
      relayoutPins: () => self.relayoutPins(),
      setPaused: (p) => self.setPaused(p),
      resize: () => self.resize(),
      reframe: (o) => self.reframe(o),
      renderFrame: () => self.renderFrame(),
      getBoundNodeNames: () => self.getBoundNodeNames(),
      getPinAnchors: () => self.getPinAnchors(),
      pulseCommand: (d) => self.pulseCommand(d),
      precompile: () => self.precompile(),
      prepareAssembly: () => self.prepareAssembly(),
      playAssemblyReveal: (o) => self.playAssemblyReveal(o),
      setAssemblyProgress: (p) => self.setAssemblyProgress(p),
      getRevealState: () => self.getRevealState(),
      setSpotlight: (ids) => self.setSpotlight(ids),
      setPinFocus: (ids) => self.setPinFocus(ids),
      setDigitalThreadSweep: (a) => self.setDigitalThreadSweep(a),
      setHovered: (id) => self.setHovered(id),
      onHover: (cb) => self.onHover(cb),
      setIdleDrift: (e) => self.setIdleDrift(e),
      dispose: () => self.dispose(),
    };
  }

  pulseCommand() {}
}

// ---------------------------------------------------------------------------
// WebGL stage
// ---------------------------------------------------------------------------

/** Probes WebGL once: availability and whether the GPU is a software rasteriser. */
function probeWebGL() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { ok: false, soft: false, renderer: '' };
    let renderer = '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    const soft = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer) || document.body?.dataset?.gpuTier === 'software';
    return { ok: true, soft, renderer };
  } catch {
    return { ok: false, soft: false, renderer: '' };
  }
}

const SUN_DIR = (() => {
  const v = [-0.52, 0.74, 0.43];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

class WebGLStage extends StageBase {
  constructor(opts, THREE, probe) {
    super(opts);
    this.kind = 'webgl';
    this.model = 'procedural';
    this.THREE = THREE;
    this.soft = probe.soft;
    this.maxFps = probe.soft ? 12 : 60;
    this.pointers = new Map();
    this.dragging = false;
    this.hoverPending = null;
    this.beads = [];
    this.beadClock = 0;
    this.beadRR = 0;
    this.ballClock = 0;
    this.flowRamp = 1;
    this.gateMech = { pos: 0, from: 0, to: 0, t0: 0 };
    this.drumAngle = 0;
    this.rakeAngle = 0;
    this.phases = {};
    this.nodes = new Map();
    this.boxes = {};
    this.refs = {};
    this.materials = [];
    this.textures = [];
    this.geometries = new Set();
    this.glb = null;
  }

  // ----- lifecycle --------------------------------------------------------------------

  async init() {
    this._createRenderer();
    this._createMaterials();
    this._buildScene();
    const wantGlb = this.opts.model === 'glb';
    if (wantGlb) {
      try {
        await this._loadGlb(this.opts.glbUrl || '/models/shatyrkul-plant.glb');
      } catch (err) {
        const msg = String(err?.message || err || 'GLB load failed').slice(0, 300);
        debugLog('GLB hot-swap failed; keeping the procedural maquette', err);
        this.setStageAttr('data-model-error', msg);
        this.setStatus(this.tr('stage.model.error'));
        this._buildProcedural();
      }
    } else {
      this._buildProcedural();
    }
    this.setStageAttr('data-renderer', 'webgl');
    this.setStageAttr('data-model', this.model);
    this._measureBounds();
    this._buildContactDecals();
    this._initReveal();
    this._indexMaterials();
    this.size = this._measure();
    this._resizeRenderer();
    const initial = PRESETS[urlParam('preset')] ? urlParam('preset') : 'overview';
    this.presetName = initial;
    this.cam = this._presetCamera(initial);
    this.goal = { ...this.cam };
    this.setStageAttr('data-camera', initial);
    this._applyVisuals(0);
    this.gl.renderer.shadowMap.needsUpdate = true;
    this._bindEvents();
    this._observe();
    this.renderFrame();
    this._markReady();
    this.requestRender(true);
    debugLog('webgl stage ready', { soft: this.soft, model: this.model, triangles: this._triangleCount() });
  }

  _createRenderer() {
    const THREE = this.THREE;
    const canvas = document.createElement('canvas');
    canvas.className = 'km-stage-gl';
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', this.tr('stage.aria'));
    const attrs = { alpha: false, antialias: !this.soft, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' };
    const ctx = canvas.getContext('webgl2', attrs) || canvas.getContext('webgl', attrs);
    if (!ctx) throw new Error('WebGL context unavailable');
    const renderer = new THREE.WebGLRenderer({ canvas, context: ctx, antialias: !this.soft, alpha: false });
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.physicallyCorrectLights = true;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = this.soft ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.localClippingEnabled = true;
    const dprCap = this.soft ? 1 : 1.75;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.setClearColor(new THREE.Color(this.tokens['--stage-bg']), 1);
    this.host.querySelectorAll(':scope > canvas').forEach((el) => el.remove());
    this.host.appendChild(canvas);
    this._onContextLost = (e) => {
      e.preventDefault();
      this._contextLost = true;
      this._stopLoop();
      this.setStatus(this.tr('stage.renderer.canvas2d'));
      this.opts._onFatal?.(this);
    };
    canvas.addEventListener('webglcontextlost', this._onContextLost, false);
    const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.5, 900);
    this.canvas = canvas;
    this.gl = { renderer, camera, scene: null, env: null };
    this.raycaster = new THREE.Raycaster();
  }

  _applyLabels() {
    this.canvas?.setAttribute('aria-label', this.tr('stage.aria'));
  }

  // ----- materials ---------------------------------------------------------------------

  _tex(canvas, { srgb = true, own = false } = {}) {
    const THREE = this.THREE;
    this._texCache = this._texCache || new Map();
    const key = canvas;
    const slot = srgb ? 'srgb' : 'lin';
    if (!own) {
      const pair = this._texCache.get(key) || {};
      if (pair[slot]) return pair[slot];
      this._texCache.set(key, pair);
    }
    const tx = new THREE.CanvasTexture(canvas);
    tx.wrapS = THREE.RepeatWrapping;
    tx.wrapT = THREE.RepeatWrapping;
    if (srgb) tx.encoding = THREE.sRGBEncoding;
    tx.anisotropy = Math.min(this.soft ? 1 : 4, this.gl.renderer.capabilities.getMaxAnisotropy?.() || 1);
    this.textures.push(tx);
    if (!own) this._texCache.get(key)[slot] = tx;
    return tx;
  }

  _lin(hex) {
    return new this.THREE.Color(hex).convertSRGBToLinear();
  }

  _createMaterials() {
    const THREE = this.THREE;
    const tok = this.tokens;
    const lin = (h) => this._lin(h);
    const track = (m) => {
      this.materials.push(m);
      return m;
    };
    const std = (o) => track(new THREE.MeshStandardMaterial(o));
    const strata = cachedCanvas('strata', () => paintStrata(tok));
    const gravel = cachedCanvas('gravel', paintGravel);
    const concrete = cachedCanvas('concrete', paintConcrete);
    const brushed = cachedCanvas('brushed', paintBrushed);
    const coil = cachedCanvas('coil', paintCoil);
    const ore = cachedCanvas('ore', paintOre);
    const grating = cachedCanvas('grating', paintGrating);
    const contact = cachedCanvas('contact', paintContactShadow);
    const liner = cachedCanvas('liner', paintLiner);
    this.drumClip = new THREE.Plane(new THREE.Vector3(0, 0, -1), LAYOUT.mill.cut);
    const clip = [this.drumClip];
    const M = {};
    M.concrete = std({ color: lin(tok['--mat-concrete']).multiplyScalar(1.1), map: this._tex(concrete.albedo), normalMap: this._tex(concrete.normal, { srgb: false }), normalScale: new THREE.Vector2(0.5, 0.5), roughness: 0.9, metalness: 0, envMapIntensity: 0.55 });
    M.strata = std({ map: this._tex(strata.albedo), normalMap: this._tex(strata.normal, { srgb: false }), normalScale: new THREE.Vector2(0.7, 0.7), roughness: 0.92, metalness: 0, envMapIntensity: 0.45 });
    M.gravel = std({ map: this._tex(gravel.albedo), normalMap: this._tex(gravel.normal, { srgb: false }), normalScale: new THREE.Vector2(0.8, 0.8), roughness: 0.95, metalness: 0, envMapIntensity: 0.4 });
    M.basePlate = std({ color: lin('#3b3935'), roughness: 0.55, metalness: 0.15, envMapIntensity: 0.6 });
    M.contact = track(new THREE.MeshBasicMaterial({ map: this._tex(contact, { srgb: false }), transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }));
    M.shadowCatcher = track(new THREE.ShadowMaterial({ color: 0x2a241d, opacity: 0.16, depthWrite: false }));
    M.charcoal = std({ color: lin('#232629'), roughness: 0.6, metalness: 0.35 });
    // Datum inlay: backlit glass in the mode colour, set in a dark bronze channel.
    M.datum = std({ color: lin(tok['--mat-gate-monitor']), emissive: lin(tok['--mat-gate-monitor']), emissiveIntensity: 0.04, roughness: 0.7, metalness: 0.05, envMapIntensity: 0.3 });
    M.datumRecess = std({ color: lin('#1e1f21'), roughness: 0.72, metalness: 0.3, envMapIntensity: 0.5 });
    // Hall frame: pale matte steel that recedes into the backdrop like a model's ghosted bay.
    M.hallSteel = std({ color: lin('#a9a69e'), roughness: 0.78, metalness: 0.22, envMapIntensity: 0.55 });
    M.hallGlass = track(new THREE.MeshPhysicalMaterial({ color: lin('#eef2f2'), roughness: 0.05, metalness: 0, transparent: true, opacity: 0.045, envMapIntensity: 1.2, depthWrite: false, side: THREE.DoubleSide }));
    M.sweep = track(makeSweepMaterial(THREE, { brass: lin('#c9a25e').toArray(), teal: lin('#2fae9b').toArray() }));
    M.copperMark = std({ color: lin(tok['--copper']), emissive: lin(tok['--copper']), emissiveIntensity: 0.12, roughness: 0.4, metalness: 0.35 });
    M.capMark = std({ color: lin(tok['--ochre']), emissive: lin(tok['--ochre']), emissiveIntensity: 0.15, roughness: 0.35, metalness: 0.5 });
    M.graphite = std({ color: lin('#2e343b'), roughness: 0.55, metalness: 0.45, envMapIntensity: 0.8 });
    M.trussSteel = std({ color: lin('#8f918d'), roughness: 0.5, metalness: 0.55, envMapIntensity: 0.9 });
    M.slate = std({ color: lin(tok['--mat-steel-dark']), roughness: 0.5, metalness: 0.35, envMapIntensity: 0.85 });
    M.slateDouble = std({ color: lin(tok['--mat-steel-dark']), roughness: 0.5, metalness: 0.35, side: THREE.DoubleSide, envMapIntensity: 0.85 });
    M.manganese = std({ color: lin('#4b4d50'), roughness: 0.6, metalness: 0.55 });
    const brushedA = this._tex(brushed.albedo);
    const brushedR = this._tex(brushed.rough, { srgb: false });
    M.steel = std({ color: lin(tok['--mat-steel']), map: brushedA, roughnessMap: brushedR, roughness: 0.9, metalness: 0.85, envMapIntensity: 1.0 });
    M.steelDouble = std({ color: lin(tok['--mat-steel']), map: brushedA, roughnessMap: brushedR, roughness: 0.9, metalness: 0.85, side: THREE.DoubleSide });
    M.stainless = std({ color: lin('#c3c8cc'), map: brushedA, roughnessMap: brushedR, roughness: 0.6, metalness: 0.9, envMapIntensity: 1.1 });
    M.brass = std({ color: lin(tok['--mat-brass']), map: brushedA, roughness: 0.34, metalness: 0.9, envMapIntensity: 1.15 });
    M.copper = std({ color: lin(tok['--mat-copper-metal']), map: brushedA, roughnessMap: brushedR, roughness: 0.75, metalness: 0.9, envMapIntensity: 1.1 });
    M.driveCopper = std({ color: lin(tok['--mat-copper-metal']), map: brushedA, roughnessMap: brushedR, roughness: 0.75, metalness: 0.9, emissive: lin(tok['--copper']), emissiveIntensity: 0, side: THREE.DoubleSide, envMapIntensity: 1.1 });
    const coilTex = this._tex(coil);
    coilTex.repeat.set(3, 1);
    M.busCopper = std({ color: lin(tok['--mat-copper-metal']), map: brushedA, roughnessMap: brushedR, roughness: 0.75, metalness: 0.9, emissive: lin(tok['--copper']), emissiveIntensity: 0, envMapIntensity: 1.1 });
    M.coil = std({ map: coilTex, roughness: 0.38, metalness: 0.8 });
    M.rubber = std({ color: lin('#26282b'), roughness: 0.88, metalness: 0 });
    const oreA = ore.albedo;
    const oreN = ore.normal;
    const oreTone = lin(tok['--mat-pulp']);
    M.oreStatic = std({ color: oreTone.clone(), map: this._tex(oreA), normalMap: this._tex(oreN, { srgb: false }), roughness: 0.86, metalness: 0.05 });
    const beltMap = this._tex(oreA, { own: true });
    M.oreBelt = std({ color: oreTone.clone(), map: beltMap, normalMap: this._tex(oreN, { srgb: false, own: true }), roughness: 0.86, metalness: 0.05, side: THREE.DoubleSide });
    const chargeMap = this._tex(oreA, { own: true });
    M.oreCharge = std({ color: oreTone.clone(), map: chargeMap, roughness: 0.8, metalness: 0.08, clippingPlanes: clip, side: THREE.DoubleSide });
    this.oreMaps = { belt: beltMap, beltN: M.oreBelt.normalMap, charge: chargeMap };
    M.balls = track(makeBallMaterial(THREE, clip));
    M.drumShell = std({ color: lin('#556169'), roughness: 0.48, metalness: 0.45, clippingPlanes: clip, clipShadows: true, envMapIntensity: 0.95 });
    M.drumEnd = std({ color: lin('#556169'), roughness: 0.48, metalness: 0.45, envMapIntensity: 0.95 });
    const linerTex = this._tex(liner);
    linerTex.repeat.set(6, 2);
    M.liner = std({ color: lin('#3a3e41'), map: linerTex, roughness: 0.78, metalness: 0.35, envMapIntensity: 0.35, side: THREE.BackSide, clippingPlanes: clip });
    M.linerBar = std({ color: lin('#2a2d30'), roughness: 0.7, metalness: 0.4, envMapIntensity: 0.3, clippingPlanes: clip });
    // Cast-iron flywheels and the painted machine housings (copper stays a detail).
    M.castIron = std({ color: lin('#3b3e41'), roughness: 0.6, metalness: 0.55, envMapIntensity: 0.85 });
    M.motorPaint = std({ color: lin('#56615c'), roughness: 0.72, metalness: 0.12, envMapIntensity: 0.55, side: THREE.DoubleSide });
    M.boltSteel = std({ color: lin('#9aa1a6'), roughness: 0.35, metalness: 0.9, clippingPlanes: clip });
    M.cladding = std({ color: lin('#cfd2ce'), roughness: 0.68, metalness: 0.12, envMapIntensity: 0.8 });
    M.glass = track(new THREE.MeshPhysicalMaterial({ color: lin(tok['--mat-glass']), roughness: 0.05, metalness: 0, transparent: true, opacity: 0.14, envMapIntensity: 1.5, depthWrite: false, side: THREE.DoubleSide }));
    M.acrylic = track(new THREE.MeshPhysicalMaterial({ color: lin('#eef2f0'), roughness: 0.07, metalness: 0, transparent: true, opacity: 0.16, envMapIntensity: 1.7, depthWrite: false, side: THREE.DoubleSide }));
    const gt = this._tex(grating, { srgb: false });
    M.grating = std({ color: lin(tok['--mat-steel']), alphaMap: gt, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.7 });
    M.gaugeFace = std({ color: lin('#f2efe7'), roughness: 0.6, metalness: 0 });
    M.sumpPulp = std({ color: lin('#5b564e'), roughness: 0.16, metalness: 0, envMapIntensity: 1.0 });
    M.cellPulp = track(makeCellPulpMaterial(THREE, { color: lin('#5a554d').toArray(), glint: lin(tok['--mat-chalcopyrite']).toArray() }));
    M.froth = track(makeFrothMaterial(THREE, { dull: lin('#8e8a81').toArray(), copper: lin('#8c7650').toArray(), gold: lin('#c6ad6c').toArray(), malachite: lin(tok['--mat-malachite']).toArray() }));
    M.thickLiquor = track(makeThickenerLiquorMaterial(THREE, { clear: lin('#6f8c88').toArray(), turbid: lin('#a48d5f').toArray(), haze: lin('#b5a685').toArray(), mud: lin('#77654c').toArray(), mudDeep: lin('#4e4234').toArray() }));
    M.thickSurface = track(makeThickenerSurfaceMaterial(THREE, { clear: lin('#5d7f80').toArray(), turbid: lin('#9b8455').toArray(), glint: lin(tok['--mat-chalcopyrite']).toArray() }));
    M.thickSurface.userData.uniforms.uCenter.value.set(LAYOUT.thick.x, LAYOUT.thick.z);
    M.mud = std({ color: lin('#4a463f'), roughness: 0.9, metalness: 0 });
    M.ceramic = std({ color: lin('#dce4e8'), roughness: 0.42, metalness: 0.05 });
    M.waterPaint = std({ color: lin('#3a7ca5'), roughness: 0.42, metalness: 0.35 });
    M.pumpRim = std({ color: lin('#9aa1a6'), roughness: 0.32, metalness: 0.85, emissive: lin(tok['--copper']), emissiveIntensity: 0 });
    M.derate = std({ color: lin(tok['--mat-steel']), roughness: 0.35, metalness: 0.8, emissive: lin(tok['--copper']), emissiveIntensity: 0 });
    M.vibRing = track(new THREE.MeshBasicMaterial({ color: lin(tok['--mat-brass']), transparent: true, opacity: 0, depthWrite: false }));
    M.conduitCore = std({ color: lin(tok['--mat-gate-monitor']), emissive: lin(tok['--mat-gate-monitor']), emissiveIntensity: 0.3, roughness: 0.3, metalness: 0.1 });
    M.conduitFluid = std({ color: lin(tok['--mat-gate-auto']), emissive: lin(tok['--mat-gate-auto']), emissiveIntensity: 0.2, roughness: 0.18, metalness: 0.05, transparent: true, opacity: 0.6, depthWrite: false });
    // Seal collars either side of the gate gap: brass at rest, malachite-teal once latched.
    M.seal = std({ color: lin(tok['--mat-brass']), roughness: 0.3, metalness: 0.85, emissive: lin(tok['--mat-gate-auto']), emissiveIntensity: 0, envMapIntensity: 1.1 });
    M.latch = std({ color: lin(tok['--mat-gate-monitor']), emissive: lin(tok['--mat-gate-monitor']), emissiveIntensity: 0.15, roughness: 0.3, metalness: 0.4 });
    M.hold = std({ color: lin(tok['--mat-gate-advisory']), emissive: lin(tok['--mat-gate-advisory']), emissiveIntensity: 0.3, roughness: 0.3, metalness: 0.6 });
    M.barrier = std({ color: lin('#3a4045'), roughness: 0.45, metalness: 0.6 });
    M.vaneGlass = track(new THREE.MeshPhysicalMaterial({ color: lin('#f3f6f5'), roughness: 0.04, metalness: 0, transparent: true, opacity: 0.3, envMapIntensity: 1.8, depthWrite: false }));
    M.vaneCore = GATE_CHECK_IDS.map(() => std({ color: lin(tok['--mat-gate-monitor']), emissive: lin(tok['--mat-gate-monitor']), emissiveIntensity: 0.3, roughness: 0.25, metalness: 0.1 }));
    M.bead = std({ color: lin('#2a9c8b'), emissive: lin('#2a9c8b'), emissiveIntensity: 0.7, roughness: 0.16, metalness: 0.15 });
    M.busBand = std({ color: lin('#c8703f'), emissive: lin(tok['--copper']), emissiveIntensity: 0.12, roughness: 0.3, metalness: 0.65 });
    this.M = M;
    this.flowMats = {
      pulp: track(makeFlowMaterial(THREE, { fine: lin('#b3ab9a').toArray(), coarse: lin('#3e3831').toArray(), fleck: lin(tok['--mat-chalcopyrite']).toArray() })),
      overflow: track(makeFlowMaterial(THREE, { fine: lin('#b9b2a2').toArray(), coarse: lin('#544d43').toArray(), fleck: lin(tok['--mat-chalcopyrite']).toArray() })),
      concentrate: track(makeFlowMaterial(THREE, { fine: lin('#c48a42').toArray(), coarse: lin('#9a6a30').toArray(), fleck: lin('#e6c86e').toArray(), metalness: 0.25, roughness: 0.3 })),
      tailings: track(makeFlowMaterial(THREE, { fine: lin('#a39e94').toArray(), coarse: lin('#5c564c').toArray(), fleck: lin(tok['--mat-chalcopyrite']).toArray() })),
      water: track(makeFlowMaterial(THREE, { fine: lin('#4a8ab0').toArray(), coarse: lin('#3a7ca5').toArray(), roughness: 0.15 })),
      air: track(makeFlowMaterial(THREE, { fine: lin('#e3e9ec').toArray(), coarse: lin('#c9d3d8').toArray(), roughness: 0.45 })),
    };
    for (const k of Object.keys(this.flowMats)) this.phases[k] = 0;
    this.flowMats.water.userData.uniforms.uBubble.value = 0.5;
    this.flowMats.concentrate.userData.uniforms.uFleck.value = 0.75;
    this.flowMats.air.userData.uniforms.uTurb.value = 0.15;
    this.colors = {
      monitor: lin(tok['--mat-gate-monitor']),
      advisory: lin(tok['--mat-gate-advisory']),
      auto: lin(tok['--mat-gate-auto']),
      copper: lin(tok['--copper']),
      copperInk: lin(tok['--copper-ink']),
      ochre: lin(tok['--ochre']),
      charcoal: lin('#2a2f33'),
      steel: lin('#9aa1a6'),
      copperMetal: lin(tok['--mat-copper-metal']),
      copperHot: lin('#d9792f'),
      datumGrey: lin('#7d7a72'),
      pulp: lin(tok['--mat-pulp']),
      pulpHard: lin(tok['--mat-pulp-hard']),
      sumpFine: lin('#6a655b'),
      sumpCoarse: lin('#47433c'),
      band: lin('#a2532f'),
      bandHot: lin('#d9902f'),
      brass: lin(tok['--mat-brass']),
      bead: lin('#2a9c8b'),
    };
  }

  // ----- scene ----------------------------------------------------------------------------

  _buildEnvironment() {
    const THREE = this.THREE;
    const pmrem = new THREE.PMREMGenerator(this.gl.renderer);
    const envScene = new THREE.Scene();
    const sphere = new THREE.SphereGeometry(30, 32, 16);
    const pos = sphere.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const zen = this._lin('#d7dde0');
    const hor = this._lin('#f4efe4');
    const gnd = this._lin('#9a8466');
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 30;
      if (y >= 0) tmp.copy(hor).lerp(zen, Math.pow(y, 0.6));
      else tmp.copy(hor).lerp(gnd, Math.min(1, Math.pow(-y, 0.5) * 1.15));
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    sphere.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
    envScene.add(new THREE.Mesh(sphere, skyMat));
    const plane = new THREE.PlaneGeometry(1, 1);
    const panels = [];
    const addPanel = (p, s, intensity, hex) => {
      const m = new THREE.MeshBasicMaterial({ color: this._lin(hex).multiplyScalar(intensity), side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(plane, m);
      mesh.scale.set(s[0], s[1], 1);
      mesh.position.set(p[0], p[1], p[2]);
      mesh.lookAt(0, 0, 0);
      envScene.add(mesh);
      panels.push(m);
    };
    addPanel([-12, 18, 12], [16, 9], 3.4, '#fff1dc'); // warm key softbox
    addPanel([20, 8, -4], [5, 14], 1.6, '#e4edf5'); // cool side fill
    addPanel([0, 4, 24], [26, 3.5], 1.2, '#fffaf0'); // front strip
    addPanel([0, 26, -6], [18, 6], 1.1, '#f6f1e6'); // top strip
    const rt = pmrem.fromScene(envScene, 0.035);
    pmrem.dispose();
    sphere.dispose();
    plane.dispose();
    skyMat.dispose();
    panels.forEach((m) => m.dispose());
    this.gl.env = rt;
    return rt;
  }

  _buildScene() {
    const THREE = this.THREE;
    const scene = new THREE.Scene();
    this.gl.scene = scene;
    scene.environment = this._buildEnvironment().texture;
    // Radial-vignette backdrop in the stage colour (no tone mapping: exact token colours).
    const bg = this._lin(this.tokens['--stage-bg']);
    const bgMat = new THREE.ShaderMaterial({
      uniforms: {
        uCenter: { value: bg.clone().lerp(this._lin('#f4f1ea'), 0.45) },
        uMid: { value: bg.clone() },
        uEdge: { value: bg.clone().lerp(this._lin('#bdb4a5'), 0.42) },
        uAspect: { value: 1.6 },
      },
      vertexShader: BG_VERT,
      fragmentShader: BG_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.materials.push(bgMat);
    const bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat);
    bgQuad.frustumCulled = false;
    bgQuad.renderOrder = -1000;
    scene.add(bgQuad);
    this.bgMat = bgMat;
    // Lights: warm sun with soft shadows, sky/ground hemisphere, cool rim.
    const hemi = new THREE.HemisphereLight(0xf1ede4, 0x8c7258, 0.95);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff0da, 3.0);
    const c = new THREE.Vector3(0, 4, 0);
    sun.position.set(c.x + SUN_DIR[0] * 90, c.y + SUN_DIR[1] * 90, c.z + SUN_DIR[2] * 90);
    sun.target.position.copy(c);
    sun.castShadow = true;
    const big = (this.gl.renderer.capabilities.maxTextureSize || 4096) >= 8192 && !this.soft;
    const ms = this.soft ? 1024 : big ? 4096 : 2048;
    sun.shadow.mapSize.set(ms, ms);
    Object.assign(sun.shadow.camera, { left: -50, right: 50, top: 36, bottom: -36, near: 20, far: 180 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.04;
    scene.add(sun);
    scene.add(sun.target);
    const rim = new THREE.DirectionalLight(0xe2ebf5, 0.9);
    rim.position.set(40, 30, -60);
    rim.target.position.copy(c);
    scene.add(rim);
    scene.add(rim.target);
    // Stage (plinth, slab, datum, hall) and the plant root.
    const stage = new THREE.Group();
    stage.name = 'KM_Stage';
    scene.add(stage);
    const plant = new THREE.Group();
    plant.name = 'KM_Plant';
    scene.add(plant);
    this.stageRoot = stage;
    this.plantRoot = plant;
    const C = this._ctx();
    buildStage(C);
  }

  _ctx() {
    return { THREE: this.THREE, M: this.M, refs: this.refs, nodes: this.nodes, plant: this.plantRoot, stage: this.stageRoot, flowMats: this.flowMats };
  }

  _buildProcedural() {
    const C = this._ctx();
    buildProceduralPlant(C);
    this.model = 'procedural';
    this.pickRoot = this.plantRoot;
    for (const name of STAGE_NODE_NAMES) this._tagNode(name, this.nodes.get(name));
    const charge = this.refs.charge;
    if (charge) {
      const cap = new this.THREE.Mesh(new this.THREE.PlaneGeometry(1, 1), this.M.oreCharge);
      cap.name = 'Mill_01_Charge:cut';
      charge.root.add(cap);
      charge.cap = cap;
      this._rebuildCharge(this.vis.millLoad, true);
    }
  }

  _tagNode(name, obj) {
    if (!obj) return;
    obj.traverse((o) => {
      if (o.isMesh && !o.userData.kmNode) o.userData.kmNode = name;
    });
  }

  // ----- GLB hot-swap -----------------------------------------------------------------------

  async _loadGlb(url) {
    this.setStatus(this.tr('stage.loading'));
    const mod = await import('./glb_loader.js');
    if (typeof mod.loadGlb !== 'function') throw new Error('glb_loader.js does not export loadGlb');
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), 25000);
    let res;
    try {
      res = await mod.loadGlb(url, this.THREE, ctrl ? { signal: ctrl.signal } : {});
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.root || !res.nodes) throw new Error('glb_loader.js returned no scene');
    if (res.missing?.length) throw new Error(`missing nodes: ${res.missing.join(', ')}`);
    if (res.duplicates?.length) throw new Error(`duplicate nodes: ${res.duplicates.join(', ')}`);
    for (const name of STAGE_NODE_NAMES) if (!res.nodes.get(name)) throw new Error(`node not bound: ${name}`);
    this.plantRoot.add(res.root);
    res.root.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    for (const name of STAGE_NODE_NAMES) {
      const node = res.nodes.get(name);
      this.nodes.set(name, node);
    }
    // Deepest named node wins: tag children first.
    for (const name of [...STAGE_NODE_NAMES].reverse()) this._tagNode(name, this.nodes.get(name));
    // Keep the bedrock plinth; drop the procedural slab a hair to avoid z-fighting with an authored slab.
    if (this.refs.slab) this.refs.slab.position.y -= 0.03;
    this._fitPlinthToGlb(res.root);
    if (this.refs.hall) this.refs.hall.visible = false;
    this._bindGlbMaterials();
    this.model = 'glb';
    this.pickRoot = res.root;
    this.glb = { triangles: res.triangles, bytes: res.bytes };
    this.setStatus('');
  }

  /**
   * An authored slab (an unbound, flat helper mesh spanning the footprint) replaces the
   * procedural slab; the bedrock plinth, datum and shadows are re-proportioned under it.
   */
  _fitPlinthToGlb(root) {
    const THREE = this.THREE;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const size = new THREE.Vector3();
    let foot = null;
    root.traverse((o) => {
      if (!o.isMesh || o.userData.kmNode) return;
      box.setFromObject(o);
      if (box.isEmpty()) return;
      box.getSize(size);
      if (size.y > 1.6 || box.max.y > 0.5 || size.x < 40 || size.z < 12) return;
      if (!foot || size.x * size.z > (foot.x1 - foot.x0) * (foot.z1 - foot.z0)) {
        foot = { x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z };
      }
    });
    if (!foot) return;
    const S = LAYOUT.slab;
    const sx = (foot.x1 - foot.x0) / (S.x1 - S.x0);
    const sz = (foot.z1 - foot.z0) / (S.z1 - S.z0);
    const ox = (foot.x0 + foot.x1) / 2 - sx * ((S.x0 + S.x1) / 2);
    const oz = (foot.z0 + foot.z1) / 2 - sz * ((S.z0 + S.z1) / 2);
    this.stageRoot.scale.set(sx, 1, sz);
    this.stageRoot.position.set(ox, 0, oz);
    this.stageRoot.updateMatrixWorld(true);
    this.plinthXf = { sx, sz, ox, oz };
    if (this.refs.slab) this.refs.slab.visible = false;
  }

  /** Procedural plinth coordinates (LAYOUT) to world, honouring a GLB re-proportioned plinth. */
  _plinthPt(x, y, z) {
    const X = this.plinthXf || { sx: 1, sz: 1, ox: 0, oz: 0 };
    return [x * X.sx + X.ox, y, z * X.sz + X.oz];
  }

  /** Clones the materials of data-driven GLB nodes so their tint can follow the twins. */
  _bindGlbMaterials() {
    const THREE = this.THREE;
    const cloneMats = (name) => {
      const list = [];
      this.nodes.get(name)?.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const next = mats.map((m) => {
          const c = m.clone();
          if (!c.emissive) c.emissive = new THREE.Color(0, 0, 0);
          c.userData.kmBaseColor = c.color ? c.color.clone() : null;
          this.materials.push(c);
          list.push(c);
          return c;
        });
        o.material = Array.isArray(o.material) ? next : next[0];
      });
      return list;
    };
    const frothMats = [];
    this.nodes.get('FlotationFroth_01')?.traverse((o) => {
      if (!o.isMesh) return;
      const m = makeFrothMaterial(THREE, {
        dull: this._lin('#aca697').toArray(),
        copper: this._lin('#8c7650').toArray(),
        gold: this._lin('#c6ad6c').toArray(),
        malachite: this._lin(this.tokens['--mat-malachite']).toArray(),
        flat: true,
      });
      this.materials.push(m);
      o.material = m;
      frothMats.push(m);
    });
    this.glbBind = {
      drum: this.nodes.get('Mill_01_Drum'),
      rake: this.nodes.get('Thickener_01_Rake'),
      pump: this.nodes.get('SlurryPump_01'),
      pumpBase: this.nodes.get('SlurryPump_01')?.position.clone(),
      froth: frothMats,
      drive: cloneMats('Mill_01_Drive'),
      pumpMats: cloneMats('SlurryPump_01'),
      conduit: cloneMats('FeedbackConduit_01'),
      bus: cloneMats('PowerBus_01'),
      pipes: Object.fromEntries(PIPES.map((p) => [p.node, cloneMats(p.node)])),
      ore: cloneMats('FeedConveyor_01'),
    };
    this._bindGlbBeads();
  }

  /** Bead paths along the authored conduit: its longest thin mesh, centre -> each drop X. */
  _bindGlbBeads() {
    const THREE = this.THREE;
    const node = this.nodes.get('FeedbackConduit_01');
    if (!node) return;
    node.updateMatrixWorld(true);
    let best = null;
    const box = new THREE.Box3();
    node.traverse((o) => {
      if (!o.isMesh) return;
      box.setFromObject(o);
      const sx = box.max.x - box.min.x;
      const thin = Math.max(box.max.y - box.min.y, box.max.z - box.min.z);
      if (sx > 6 && thin < 2.5 && (!best || sx > best.sx)) best = { sx, min: box.min.clone(), max: box.max.clone() };
    });
    if (!best) return;
    const y = (best.min.y + best.max.y) / 2;
    const z = (best.min.z + best.max.z) / 2;
    const xc = clamp(0, best.min.x, best.max.x);
    this.glbPaths = {};
    for (const key of ACTUATOR_KEYS) {
      const x = clamp(DROPS[key][0][0], best.min.x + 0.3, best.max.x - 0.3);
      this.glbPaths[key] = filletPath([[xc, y, z], [x, y, z]], 0);
    }
    this.glbBeads = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.15, 1), this.M.bead, 120);
    this.glbBeads.count = 0;
    this.glbBeads.frustumCulled = false;
    this.gl.scene.add(this.glbBeads);
  }

  // ----- bounds, presets, anchors -------------------------------------------------------------

  _measureBounds() {
    const THREE = this.THREE;
    this.plantRoot.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const name of STAGE_NODE_NAMES) {
      const n = this.nodes.get(name);
      if (!n) continue;
      box.makeEmpty();
      box.setFromObject(n);
      if (box.isEmpty()) continue;
      this.boxes[name] = { min: box.min.toArray(), max: box.max.toArray() };
    }
    const all = unionBox(Object.values(this.boxes)) || { min: [-40, 0, -15], max: [40, 18, 15] };
    this.allBox = all;
    const R = LAYOUT.rock;
    const B = LAYOUT.base;
    const lo = this._plinthPt(R.x0, 0, R.z0);
    const hi = this._plinthPt(R.x1, 0, R.z1);
    this.plinthTop = { min: [lo[0], LAYOUT.frameLipY - 0.1, lo[2]], max: [hi[0], all.max[1], hi[2]] };
    this.plinthFull = { min: [lo[0], B.y0, lo[2]], max: [hi[0], all.max[1], hi[2]] };
    this.hullPts = this._contentHull();
  }

  /**
   * Extreme visible vertices of the 23 nodes along a fixed fan of directions: a cheap stand-in
   * for the convex hull, so the overview frames the actual silhouette instead of AABB corners.
   */
  _contentHull() {
    const THREE = this.THREE;
    const dirs = [];
    const fib = 42;
    for (let i = 0; i < fib; i++) {
      const y = 1 - (2 * (i + 0.5)) / fib;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.399963;
      dirs.push([Math.cos(a) * r, y, Math.sin(a) * r]);
    }
    // Plus the overview camera's own screen axes (and perspective tilts toward the eye).
    const ov = PRESETS.overview;
    const az = deg(ov.az);
    const el = deg(ov.el);
    const back = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    const right = new THREE.Vector3().crossVectors(back.clone().negate(), new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, back.clone().negate()).normalize();
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      for (const t of [0, 0.3, -0.3]) {
        const d = right.clone().multiplyScalar(a).addScaledVector(up, b).addScaledVector(back, t).normalize();
        dirs.push([d.x, d.y, d.z]);
      }
    }
    const n = dirs.length;
    const best = dirs.map(() => ({ d: -Infinity, p: null }));
    const v = new THREE.Vector3();
    const roots = this.model === 'glb' && this.pickRoot ? [this.pickRoot] : STAGE_NODE_NAMES.map((name) => this.nodes.get(name));
    for (const node of roots) {
      if (!node) continue;
      node.traverse((o) => {
        if (!o.isMesh || o.isInstancedMesh || !o.visible) return;
        const pos = o.geometry?.attributes?.position;
        if (!pos) return;
        const step = Math.max(1, Math.floor(pos.count / 6000));
        for (let i = 0; i < pos.count; i += step) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          for (let k = 0; k < n; k++) {
            const d = v.x * dirs[k][0] + v.y * dirs[k][1] + v.z * dirs[k][2];
            if (d > best[k].d) {
              best[k].d = d;
              best[k].p = [v.x, v.y, v.z];
            }
          }
        }
      });
    }
    const pts = best.filter((b) => b.p).map((b) => b.p);
    return pts.length >= 8 ? pts : null;
  }

  _presetCamera(name) {
    const p = PRESETS[name];
    if (!p || !this.allBox) return null;
    const w = Math.max(2, this.size.w || this.host.clientWidth || 800);
    const h = Math.max(2, this.size.h || this.host.clientHeight || 500);
    const safe = this._safeInsets();
    this._framedSafe = safe;
    let nodeBox;
    let fitPts;
    let pad;
    if (!p.nodes) {
      nodeBox = this.allBox;
      if (name === 'section') {
        fitPts = boxCorners(unionBox([this.allBox, this.plinthFull]));
      } else {
        // Frame the plant's silhouette (hull extremes, not box corners) plus the plinth datum
        // band, so the whole plant fills the stage; the plinth ends may bleed off.
        fitPts = [];
        if (this.hullPts) fitPts.push(...this.hullPts);
        else for (const b of Object.values(this.boxes)) fitPts.push(...boxCorners(b));
        const R = LAYOUT.rock;
        for (const x of [-0.7, 0, 0.7]) fitPts.push(this._plinthPt(x * R.x1, LAYOUT.frameLipY, R.z1));
        // Keep the slab's four top corners in frame; only the bedrock ends may slide under the HUD.
        const S = LAYOUT.slab;
        for (const x of [S.x0, S.x1]) for (const z of [S.z0, S.z1]) fitPts.push(this._plinthPt(x, 0, z));
      }
      pad = { x: w * 0.03, y: h * 0.045 };
    } else {
      nodeBox = presetNodeBox(p, this.boxes) || this.allBox;
      fitPts = boxCorners(nodeBox);
      pad = { x: w * 0.08, y: h * 0.1 };
    }
    // Portrait stages: the overview turns toward the plant's end so the long flow line recedes
    // in depth and the maquette fills the free strip between the header and the dock.
    const narrow = w / Math.max(1, h - safe.top - safe.bottom) < 0.85;
    const pv = narrow && !p.nodes && name !== 'section' ? { ...p, az: 66, el: 42 } : p;
    // The plinth ends may bleed past the phone's edges; the plant itself stays in the strip.
    if (pv !== p) pad = { x: -w * 0.08, y: h * 0.025 };
    return fitCamera(pv, nodeBox, fitPts, w, h, safe, pad);
  }

  _anchors() {
    if (!this.cam || !this.gl) return [];
    const THREE = this.THREE;
    const cam = this.gl.camera;
    const off = this._hostOffset();
    const w = this.size.w;
    const h = this.size.h;
    const v = new THREE.Vector3();
    const out = [];
    const project = (p) => {
      v.set(p[0], p[1], p[2]).applyMatrix4(cam.matrixWorldInverse);
      const inFront = v.z < -0.1;
      v.set(p[0], p[1], p[2]).project(cam);
      return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, inFront };
    };
    for (const pin of STAGE_PINS) {
      const b = this.boxes[pin.node];
      if (!b) continue;
      let pr;
      const apex = this.nodes.get(pin.node)?.userData?.kmApex;
      if (pin.id === 'gate' && apex) pr = project([apex[0], apex[1] + 0.5, apex[2]]);
      else if (pin.id === 'power') {
        // On the busbar itself, east of the gate; slides west when that stretch is off-frame.
        for (const f of BUS_PIN_FRACTIONS) {
          pr = project([lerp(b.min[0], b.max[0], f), b.max[1] + 0.15, b.max[2] - 0.2]);
          if (pr.inFront && pr.x > 24 && pr.x < w - 24 && pr.y > 24 && pr.y < h - 24) break;
        }
      } else pr = project([(b.min[0] + b.max[0]) / 2, b.max[1] + 0.5, (b.min[2] + b.max[2]) / 2]);
      out.push({ id: pin.id, node: pin.node, thingId: this.thingIdFor(pin.node, pin.twin), x: pr.x + off.x, y: pr.y + off.y, inFront: pr.inFront });
    }
    return out;
  }

  getBoundNodeNames() {
    return STAGE_NODE_NAMES.filter((n) => this.nodes.has(n) && this.nodes.get(n));
  }

  // ----- contact shadows -------------------------------------------------------------------

  /** Soft AO contact decals under every major pedestal, sized from the bound node footprints. */
  _buildContactDecals() {
    const THREE = this.THREE;
    const list = ['Crusher_01', 'Aspiration_01', 'Mill_01', 'Sump_01', 'SlurryPump_01', 'CyclonePack_01', 'ReagentDoser_01', 'FlotationBank_01', 'Thickener_01'];
    const group = new THREE.Group();
    group.name = 'KM_ContactShadows';
    this.gl.scene.add(group);
    this.decals = new Map();
    const dark = this._lin('#2b241c');
    for (const name of list) {
      const b = this.boxes[name];
      if (!b) continue;
      const round = name === 'Thickener_01';
      const w = (b.max[0] - b.min[0]) * 0.94;
      const d = (b.max[2] - b.min[2]) * 0.94;
      const halo = clamp(0.32 * Math.min(w, d), 0.7, 1.9);
      const opacity = round ? 0.34 : 0.4;
      const mat = new THREE.MeshBasicMaterial({ color: dark, vertexColors: true, transparent: true, opacity, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      this.materials.push(mat);
      const mesh = new THREE.Mesh(aoDecalGeo(THREE, round ? Math.max(w, d) : w, d, halo, round), mat);
      mesh.position.set((b.min[0] + b.max[0]) / 2, b.min[1] + 0.025, (b.min[2] + b.max[2]) / 2);
      mesh.renderOrder = -1;
      mesh.userData.kmOpacity = opacity;
      group.add(mesh);
      this.decals.set(name, mesh);
    }
  }

  // ----- assembly reveal --------------------------------------------------------------------

  /**
   * Reveal registry: every top-level bound node gets a window on the 1.9 s timeline. Bulky
   * equipment rises from the slab (scale about its footprint, weighted ease-out, process
   * order west -> east); procedural pipes, the air header and the Feedback conduit extrude ring
   * by ring along their runs; the power bus (and long GLB runs) stretch from the west end.
   * Transforms are applied as world-space matrices, so authored GLB hierarchies work too.
   */
  _initReveal() {
    const THREE = this.THREE;
    this.plantRoot.updateMatrixWorld(true);
    const nodeObjs = new Set(STAGE_NODE_NAMES.map((n) => this.nodes.get(n)).filter(Boolean));
    const items = [];
    for (const name of STAGE_NODE_NAMES) {
      const node = this.nodes.get(name);
      const box = this.boxes[name];
      if (!node || !box) continue;
      let up = node.parent;
      let nested = false;
      while (up) {
        if (nodeObjs.has(up)) {
          nested = true;
          break;
        }
        up = up.parent;
      }
      if (nested) continue;
      const ext = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
      const linear = REVEAL_LINEAR.has(name);
      let kind = 'rise';
      if (linear && this.model !== 'glb' && name !== 'PowerBus_01') kind = 'extrude';
      else if (name === 'PowerBus_01' || (linear && ext[0] > 2 * Math.max(ext[1], ext[2]))) kind = 'stretch';
      node.updateMatrix();
      const cy = (box.min[1] + box.max[1]) / 2;
      const cz = (box.min[2] + box.max[2]) / 2;
      const cx = (box.min[0] + box.max[0]) / 2;
      // Assembly partners rise from a shared footprint (the froth sits on its cell bank).
      let floorY = box.min[1];
      for (const partner of ASSEMBLY[name] || []) if (this.boxes[partner]) floorY = Math.min(floorY, this.boxes[partner].min[1]);
      const item = {
        name,
        node,
        kind,
        linear,
        cx,
        base: node.matrix.clone(),
        auto: node.matrixAutoUpdate,
        parentW: node.parent ? node.parent.matrixWorld.clone() : new THREE.Matrix4(),
        parentInv: node.parent ? node.parent.matrixWorld.clone().invert() : new THREE.Matrix4(),
        pivot: kind === 'stretch' ? new THREE.Vector3(box.min[0], cy, cz) : new THREE.Vector3(cx, floorY, cz),
        meshes: [],
        rises: [],
        t0: 0,
        t1: 1,
        posed: false,
        visible: node.visible,
      };
      if (kind === 'extrude') {
        const walk = (o) => {
          if (o !== node && o.userData?.kmRise) {
            item.rises.push(o);
            return;
          }
          if (o.isMesh && !o.isInstancedMesh && o.geometry) {
            const g = o.geometry;
            const full = g.index ? g.index.count : g.getAttribute('position')?.count || 0;
            item.meshes.push({ geo: g, full, sweep: g.userData?.kmSweep || null });
          }
          for (const c of o.children) walk(c);
        };
        walk(node);
      }
      items.push(item);
    }
    const T = REVEAL.total;
    const place = (group, [a, b], each) => {
      if (!group.length) return;
      const xs = group.map((i) => i.cx);
      const lo = Math.min(...xs);
      const hi = Math.max(...xs);
      for (const it of group) {
        const f = hi > lo ? (it.cx - lo) / (hi - lo) : 0;
        const start = a + f * Math.max(0, b - a - each);
        it.t0 = start / T;
        it.t1 = Math.min(b, start + each) / T;
      }
    };
    place(items.filter((i) => !i.linear), REVEAL.equip, REVEAL.equipEach);
    const runs = items.filter((i) => i.linear && i.name !== 'PowerBus_01' && i.name !== 'FeedbackConduit_01');
    place(runs, REVEAL.linear, REVEAL.linearEach);
    for (const it of items) {
      if (it.name === 'PowerBus_01') [it.t0, it.t1] = [0.85 / T, 1.5 / T];
      if (it.name === 'FeedbackConduit_01') [it.t0, it.t1] = [0.98 / T, 1.55 / T];
    }
    // Partners share one window, so an assembly settles as a single piece.
    for (const it of items) {
      for (const partner of ASSEMBLY[it.name] || []) {
        const other = items.find((o) => o.name === partner);
        if (other && !other.linear && !it.linear && other.cx < it.cx) [it.t0, it.t1] = [other.t0, other.t1];
        else if (other && !other.linear && !it.linear && other.cx === it.cx && other.name < it.name) [it.t0, it.t1] = [other.t0, other.t1];
      }
    }
    this.revealItems = items;
    this._revealTmp = { a: new THREE.Matrix4(), b: new THREE.Matrix4(), s: new THREE.Matrix4() };
  }

  _poseItem(it, k) {
    const e = EASE.out(clamp(k, 0, 1));
    if (it.kind === 'extrude') {
      for (const m of it.meshes) {
        let count;
        if (e >= 1) count = Infinity;
        else if (m.sweep) count = sweepCount(m.sweep, e * m.sweep.length);
        else count = Math.floor((m.full * e) / 3) * 3;
        if (m.geo.drawRange.count !== count) m.geo.setDrawRange(0, count);
      }
      for (const g of it.rises) {
        g.scale.y = Math.max(1e-3, e);
        g.visible = e > 0.015;
      }
      return;
    }
    const node = it.node;
    // A flattened node would z-fight with the slab: it stays hidden until its rise begins.
    node.visible = it.visible && e > 0.015;
    if (e >= 1) {
      if (it.posed) {
        node.matrix.copy(it.base);
        node.matrixAutoUpdate = it.auto;
        node.matrixWorldNeedsUpdate = true;
        it.posed = false;
      }
      return;
    }
    const s = Math.max(1e-3, e);
    const { a, s: S } = this._revealTmp;
    const P = it.pivot;
    S.makeScale(it.kind === 'stretch' ? s : 1, it.kind === 'stretch' ? 1 : s, 1);
    a.makeTranslation(P.x, P.y, P.z).multiply(S);
    a.multiply(this._revealTmp.b.makeTranslation(-P.x, -P.y, -P.z));
    node.matrixAutoUpdate = false;
    node.matrix.copy(it.parentInv).multiply(a).multiply(it.parentW).multiply(it.base);
    node.matrixWorldNeedsUpdate = true;
    it.posed = true;
  }

  /** Poses plinth, hall, contact shadows, every node and the flow ramp for reveal fraction p. */
  _applyReveal(p) {
    if (!this.revealItems) return;
    const t = clamp(p, 0, 1) * REVEAL.total;
    const win = ([a, b]) => clamp((t - a) / (b - a), 0, 1);
    const kp = EASE.out(win(REVEAL.plinth));
    const plinth = this.refs.plinth;
    if (plinth) {
      const sy = lerp(0.3, 1, kp);
      plinth.scale.y = sy;
      plinth.position.y = LAYOUT.base.y0 * (1 - sy);
    }
    this.M.contact.opacity = 0.55 * kp;
    if (this.refs.hall) this.refs.hall.scale.y = Math.max(1e-3, EASE.out(win([0.12, 0.7])));
    for (const it of this.revealItems) {
      const k = clamp((p - it.t0) / Math.max(1e-3, it.t1 - it.t0), 0, 1);
      this._poseItem(it, p >= 1 ? 1 : k);
      const decal = this.decals?.get(it.name);
      if (decal) decal.material.opacity = decal.userData.kmOpacity * EASE.out(p >= 1 ? 1 : k);
    }
    this.flowRamp = p >= 1 ? 1 : smooth01(win(REVEAL.flow));
    if (this.gl?.renderer) this.gl.renderer.shadowMap.needsUpdate = true;
    this.needsRender = true;
  }

  /**
   * Compiles every program (all objects forced visible, plus the hover-rim variants) and draws
   * one warm frame with shadows while the layer is still hidden (contract §3 `scene` stage).
   */
  precompile() {
    if (this.disposed || this._contextLost) return Promise.resolve();
    const THREE = this.THREE;
    const { renderer, scene, camera } = this.gl;
    const forced = [];
    const temp = new THREE.Group();
    try {
      // Pose the camera and the data-driven visuals first; then everything they hide (hold
      // ring, kill barrier, thread spine, vibration rings, unrevealed nodes) is forced visible.
      this._renderNow(0);
      scene.traverse((o) => {
        if (!o.visible) {
          forced.push(o);
          o.visible = true;
        }
      });
      const seen = new Set();
      const geo = new THREE.BoxGeometry(0.01, 0.01, 0.01);
      for (const name of STAGE_NODE_NAMES) {
        for (const o of this._nodeMeshes(name)) {
          const base = o.userData.kmBaseMat || o.material;
          if (!this._variantEligible(base) || o.isInstancedMesh) continue;
          const key = `${base.type}|${Boolean(base.map)}|${Boolean(base.roughnessMap)}|${Boolean(base.normalMap)}|${base.side}|${(base.clippingPlanes || []).length}`;
          if (seen.has(key)) continue;
          seen.add(key);
          temp.add(new THREE.Mesh(geo, this._variant(base, 'hover', name)));
        }
      }
      scene.add(temp);
      renderer.compile(scene, camera);
      // One draw with shadows uploads textures and builds the shadow-depth programs too.
      renderer.shadowMap.needsUpdate = true;
      renderer.render(scene, camera);
    } catch (err) {
      debugLog('precompile failed', err);
    } finally {
      scene.remove(temp);
      for (const o of forced) o.visible = false;
    }
    try {
      renderer.shadowMap.needsUpdate = true;
      this.renderFrame();
    } catch (err) {
      debugLog('warm frame failed', err);
    }
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  // ----- sizing ----------------------------------------------------------------------------

  _measure() {
    const w = Math.round(this.host?.clientWidth || 0);
    const h = Math.round(this.host?.clientHeight || 0);
    return { w, h };
  }

  _resizeRenderer() {
    const { w, h } = this.size;
    if (w < 2 || h < 2) return;
    this.gl.renderer.setSize(w, h, false);
    this.gl.camera.aspect = w / h;
    this.gl.camera.updateProjectionMatrix();
    if (this.bgMat) this.bgMat.uniforms.uAspect.value = w / h;
  }

  resize() {
    if (this.disposed) return;
    const s = this._measure();
    if (s.w < 2 || s.h < 2) return;
    if (s.w === this.size.w && s.h === this.size.h) {
      this.relayoutPins();
      return;
    }
    this.size = s;
    this._resizeRenderer();
    if (!this.userMoved) {
      const cam = this._presetCamera(this.presetName);
      if (cam) this._goTo(cam, false);
    }
    this.pins.invalidate();
    this.requestRender(true);
    this.renderFrame();
  }

  // ----- events --------------------------------------------------------------------------

  _bindEvents() {
    const c = this.canvas;
    this._onDown = (e) => this._pointerDown(e);
    this._onMove = (e) => this._pointerMove(e);
    this._onUp = (e) => this._pointerUp(e);
    this._onLeave = (e) => {
      this.hoverPending = null;
      if (!this.pointers.size) this._meshHover(null, e?.clientX ?? 0, e?.clientY ?? 0);
      c.style.cursor = '';
    };
    this._onWheel = (e) => this._wheel(e);
    this._onDbl = (e) => {
      e.preventDefault();
      this.setCameraPreset('reset');
    };
    this._onKey = (e) => this._key(e);
    this._onCtx = (e) => e.preventDefault();
    c.addEventListener('pointerdown', this._onDown);
    c.addEventListener('pointermove', this._onMove);
    c.addEventListener('pointerup', this._onUp);
    c.addEventListener('pointercancel', this._onUp);
    c.addEventListener('pointerleave', this._onLeave);
    c.addEventListener('wheel', this._onWheel, { passive: false });
    c.addEventListener('dblclick', this._onDbl);
    c.addEventListener('keydown', this._onKey);
    c.addEventListener('contextmenu', this._onCtx);
  }

  _unbindEvents() {
    const c = this.canvas;
    if (!c) return;
    c.removeEventListener('pointerdown', this._onDown);
    c.removeEventListener('pointermove', this._onMove);
    c.removeEventListener('pointerup', this._onUp);
    c.removeEventListener('pointercancel', this._onUp);
    c.removeEventListener('pointerleave', this._onLeave);
    c.removeEventListener('wheel', this._onWheel);
    c.removeEventListener('dblclick', this._onDbl);
    c.removeEventListener('keydown', this._onKey);
    c.removeEventListener('contextmenu', this._onCtx);
    c.removeEventListener('webglcontextlost', this._onContextLost);
  }

  _pointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.downInfo = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events cannot capture; dragging still works inside the canvas.
    }
    this.dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  }

  _pointerMove(e) {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) {
      const r = this.canvas.getBoundingClientRect();
      this.hoverPending = { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY };
      this.requestRender();
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.downInfo && Math.hypot(e.clientX - this.downInfo.x, e.clientY - this.downInfo.y) > 5) this.downInfo.moved = true;
    if (!this.downInfo?.moved) return;
    this.dragging = true;
    if (!this.goal) return;
    this._markUserMoved();
    if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinch > 0 && d > 0) this._zoom(this.pinch / d);
      this.pinch = d;
    } else if (this.dragMode === 'pan') {
      this._pan(dx, dy);
    } else {
      this.goal.az -= dx * 0.28;
      this.goal.el = clamp(this.goal.el + dy * 0.22, EL_MIN, EL_MAX);
    }
    this.requestRender(true);
  }

  _pointerUp(e) {
    const info = this.downInfo;
    this.pointers.delete(e.pointerId);
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Pointer was not captured.
    }
    if (this.pointers.size < 2) this.pinch = 0;
    if (!this.pointers.size) this.dragging = false;
    if (info && !info.moved && performance.now() - info.t < 700 && e.button !== 2) {
      const r = this.canvas.getBoundingClientRect();
      const hit = this._pick(e.clientX - r.left, e.clientY - r.top);
      if (hit) this._activate(this.thingIdFor(hit), hit);
    }
    this.downInfo = null;
  }

  _wheel(e) {
    if (!this.goal) return;
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this._markUserMoved();
    this._zoom(Math.exp(delta * 0.0011));
    this.requestRender(true);
  }

  _zoom(f) {
    const base = this._overviewDist || (this._overviewDist = this._presetCamera('overview')?.dist || 120);
    this.goal.dist = clamp(this.goal.dist * f, base * 0.12, base * 1.8);
  }

  _pan(dx, dy) {
    const g = this.goal;
    const scale = (g.dist * Math.tan(deg(g.fov) / 2) * 2) / Math.max(1, this.size.h);
    const az = deg(g.az);
    g.tx = clamp(g.tx - dx * scale * Math.cos(az), -42, 42);
    g.tz = clamp(g.tz + dx * scale * Math.sin(az), -16, 16);
    g.ty = clamp(g.ty + dy * scale, -2, 18);
  }

  _key(e) {
    if (!this.goal) return;
    this._cancelTween();
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        this.goal.az += 6;
        break;
      case 'ArrowRight':
        this.goal.az -= 6;
        break;
      case 'ArrowUp':
        this.goal.el = clamp(this.goal.el + 4, EL_MIN, EL_MAX);
        break;
      case 'ArrowDown':
        this.goal.el = clamp(this.goal.el - 4, EL_MIN, EL_MAX);
        break;
      case '+':
      case '=':
        this._zoom(0.85);
        break;
      case '-':
      case '_':
        this._zoom(1.18);
        break;
      case 'Home':
      case '0':
        handled = false;
        this.setCameraPreset('reset');
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      this._markUserMoved();
      this.requestRender(true);
    }
  }

  _pick(x, y) {
    if (!this.pickRoot || this.size.w < 2) return null;
    const THREE = this.THREE;
    const ndc = new THREE.Vector2((x / this.size.w) * 2 - 1, -(y / this.size.h) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.gl.camera);
    const hits = this.raycaster.intersectObject(this.pickRoot, true);
    for (const h of hits) {
      let o = h.object;
      if (!o.visible) continue;
      while (o && !(o.name && NODE_SET.has(o.name))) {
        if (o.userData?.kmNode && NODE_SET.has(o.userData.kmNode)) return o.userData.kmNode;
        o = o.parent;
      }
      if (o) return o.name;
    }
    return null;
  }

  // ----- selection visuals ---------------------------------------------------------------------

  /** Meshes owned by each node (deepest-node tagging), cached for the material variants. */
  _nodeMeshes(name) {
    this._meshCache = this._meshCache || new Map();
    if (!this._meshCache.has(name)) {
      const list = [];
      this.nodes.get(name)?.traverse((o) => {
        if (o.isMesh && o.userData.kmNode === name && o !== this.refs.gate?.beads && o !== this.glbBeads) list.push(o);
      });
      this._meshCache.set(name, list);
    }
    return this._meshCache.get(name);
  }

  /** Custom-shader materials (uniforms, no clones) and the nodes that use them. */
  _indexMaterials() {
    this.customUsers = new Map();
    for (const name of STAGE_NODE_NAMES) {
      for (const o of this._nodeMeshes(name)) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m?.userData?.uniforms) continue;
          if (!this.customUsers.has(m)) this.customUsers.set(m, new Set());
          this.customUsers.get(m).add(name);
        }
      }
    }
  }

  _variantEligible(base) {
    return base && !Array.isArray(base) && base.isMeshStandardMaterial && !base.userData?.uniforms && !base.transparent;
  }

  /**
   * Per-node material variant: `dim` (spotlight recession), `lift` (focused warm lift),
   * `hover` (warm fresnel rim) and `select` (copper rim). Synced from the base every frame,
   * so data-driven tints (drive heat, bus load) keep showing through.
   */
  _variant(base, kind, node) {
    this._variants = this._variants || new Map();
    const key = `${base.uuid}|${kind}|${node}`;
    let m = this._variants.get(key);
    if (m) return m;
    m = base.clone();
    m.userData = { kmBase: base, kmKind: kind, kmNode: node, kmRim: { value: new this.THREE.Color(0, 0, 0) } };
    if (kind === 'hover' || kind === 'select') {
      const rim = m.userData.kmRim;
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uKmRim = rim;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uKmRim;')
          .replace(
            '#include <output_fragment>',
            'outgoingLight += uKmRim * pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 1.7);\n#include <output_fragment>'
          );
      };
      m.customProgramCacheKey = () => 'km-rim-v1';
    }
    this.materials.push(m);
    this._variants.set(key, m);
    return m;
  }

  _refreshTints() {
    if (!this.nodes.size) return;
    const sel = new Set(this.nodesForThing(this.selected));
    const hov = this._hoverNodeSet();
    this._variantK = this._variantK || new Map();
    const active = new Set();
    for (const name of STAGE_NODE_NAMES) {
      let kind = null;
      let k = 0;
      const v = this.spot.dim.get(name) || 0;
      if (sel.has(name)) [kind, k] = ['select', 1];
      else if (hov.has(name)) [kind, k] = ['hover', 1];
      else if (v > 0.002) [kind, k] = ['dim', v];
      else if (v < -0.002) [kind, k] = ['lift', -v];
      this._variantK.set(name, k);
      for (const o of this._nodeMeshes(name)) {
        const base = o.userData.kmBaseMat || o.material;
        if (!o.userData.kmBaseMat) o.userData.kmBaseMat = base;
        if (!kind || !this._variantEligible(base)) {
          if (o.material !== base) o.material = base;
          continue;
        }
        const m = this._variant(base, kind, name);
        o.material = m;
        active.add(m);
      }
    }
    this._activeVariants = active;
    // Custom shaders recede only when every node using them is out of focus.
    for (const [m, users] of this.customUsers || []) {
      let d = 1;
      for (const n of users) d = Math.min(d, Math.max(0, this.spot.dim.get(n) || 0));
      const u = m.userData.uniforms;
      if (!u.uKmDim) u.uKmDim = { value: 0 };
      u.uKmDim.value = users.size ? d : 0;
    }
    this._syncVariants();
    this.needsRender = true;
  }

  _syncVariants() {
    if (!this._activeVariants?.size) return;
    const C = this._vc || (this._vc = { em: new this.THREE.Color(), grey: new this.THREE.Color(), warm: this._lin('#f1c27d'), brass: this._lin('#d9b46a'), lift: this._lin('#f2d9a8') });
    for (const m of this._activeVariants) {
      const base = m.userData.kmBase;
      const kind = m.userData.kmKind;
      const k = this._variantK?.get(m.userData.kmNode) ?? 1;
      m.color.copy(base.color);
      m.roughness = base.roughness;
      m.metalness = base.metalness;
      m.envMapIntensity = base.envMapIntensity;
      C.em.copy(base.emissive || C.grey.setRGB(0, 0, 0)).multiplyScalar(base.emissiveIntensity ?? 1);
      m.userData.kmRim.value.setRGB(0, 0, 0);
      if (kind === 'dim') {
        // Mirrors GLSL kmDimCol: desaturate toward a warm paper grey, soften reflections.
        const l = 0.2126 * m.color.r + 0.7152 * m.color.g + 0.0722 * m.color.b;
        C.grey.setRGB(l * 0.72 + 0.085, l * 0.72 + 0.08, l * 0.72 + 0.07);
        m.color.lerp(C.grey, 0.75 * k);
        m.envMapIntensity = base.envMapIntensity * (1 - 0.5 * k);
        C.em.multiplyScalar(1 - 0.7 * k);
      } else if (kind === 'lift') {
        C.em.add(C.grey.copy(C.lift).multiplyScalar(0.035 * k));
      } else if (kind === 'hover') {
        // Hover: a clearly visible warm-ivory edge light plus a faint lift of the whole machine.
        m.userData.kmRim.value.copy(C.warm).multiplyScalar(0.75);
        C.em.add(C.grey.copy(C.warm).multiplyScalar(0.035));
      } else if (kind === 'select') {
        // Selection: a steadier warm-brass edge, distinct from the copper attention state.
        m.userData.kmRim.value.copy(C.brass).multiplyScalar(0.65);
        C.em.add(C.grey.copy(C.brass).multiplyScalar(0.022));
      }
      if (m.emissive) {
        m.emissive.copy(C.em);
        m.emissiveIntensity = 1;
      }
    }
  }

  _applySpotlight() {
    this._refreshTints();
  }

  _applyHighlight() {
    this._refreshTints();
  }

  /** Selection reads as a calm warm-brass rim on the machine (no tint, no brackets). */
  _applySelection() {
    this._refreshTints();
  }

  // ----- data-driven visuals ------------------------------------------------------------------

  _onSnapshot(prev, next) {
    if (!prev) return;
    const mode = String(next.mode || '').toUpperCase();
    if (next.kill_switch?.engaged || (mode !== 'AUTO' && mode !== 'ADVISORY')) return;
    for (const key of ACTUATOR_KEYS) {
      const a = prev.setpoints?.[key]?.value;
      const b = next.setpoints?.[key]?.value;
      if (a !== undefined && b !== undefined && Math.abs(Number(a) - Number(b)) > 1e-6) this._spawnBeads(key, 3);
    }
  }

  pulseCommand(decision) {
    if (!decision || decision.decision !== 'applied') return;
    if (decision.key && DROPS[decision.key]) this._spawnBeads(decision.key, 3);
  }

  _spawnBeads(key, n) {
    if (this.reduced) return;
    const path = this.refs.gate?.paths?.[key] || this.glbPaths?.[key];
    if (!path) return;
    for (let i = 0; i < n; i++) this.beads.push({ path, s: -i * 0.75, speed: 5.5, key });
    if (this.beads.length > 110) this.beads.splice(0, this.beads.length - 110);
    this.requestRender();
  }

  _rebuildCharge(load, force = false) {
    const ch = this.refs.charge;
    if (!ch) return;
    const level = chargeLevel(load);
    if (!force && Math.abs(level - ch.level) < 0.02) return;
    ch.level = level;
    const { geo, shape } = chargeGeometry(this.THREE, level, ch.len);
    ch.mesh.geometry.dispose();
    ch.mesh.geometry = geo;
    ch.shape = shape;
    // Section face where the cut plane meets the charge: x across the drum, y from shell to bed.
    const zc = LAYOUT.mill.cut - 0.01;
    const yBot = -Math.sqrt(Math.max(0, shape.R * shape.R - zc * zc));
    const S = shape.S;
    const T = shape.T;
    const yBed = T[0] === S[0] ? T[1] : S[1] + ((T[1] - S[1]) * (zc - S[0])) / (T[0] - S[0]);
    if (ch.cap) {
      const hgt = yBed - yBot;
      ch.cap.visible = hgt > 0.05 && T[0] > zc;
      ch.cap.scale.set(ch.len, Math.max(0.01, hgt), 1);
      ch.cap.position.set(0, (yBed + yBot) / 2, zc);
    }
  }

  _animateBalls(dt) {
    const ch = this.refs.charge;
    if (!ch?.shape) return;
    const THREE = this.THREE;
    const sh = ch.shape;
    const m4 = this._m4 || (this._m4 = new THREE.Matrix4());
    const q = this._q || (this._q = new THREE.Quaternion());
    const one = this._one || (this._one = new THREE.Vector3(1, 1, 1));
    const v = this._v || (this._v = new THREE.Vector3());
    const e = this._ballEuler || (this._ballEuler = new THREE.Euler());
    this.ballClock += dt * 0.32 * (0.8 + 0.4 * this.vis.millLoad);
    // The media sit packed on the charge surface (shoulder S -> toe T): carried up the rising
    // side at the shoulder, cascading down the bed, sinking back in at the toe.
    const S = sh.S;
    const T = sh.T;
    const dz = T[0] - S[0];
    const dy = T[1] - S[1];
    const l = Math.hypot(dz, dy) || 1;
    let nz = -dy / l;
    let ny = dz / l;
    if (ny < 0) {
      nz = -nz;
      ny = -ny;
    }
    ch.ballParams.forEach((b, i) => {
      const u = (b.c + this.ballClock * b.speed) % 1;
      const rb = 0.19 * b.size;
      let lift = rb * (0.15 + 0.85 * b.h);
      if (u < 0.16) {
        const k = 1 - u / 0.16;
        lift += k * k * 0.55;
      }
      if (b.cat && u < 0.5) lift += Math.sin((u / 0.5) * Math.PI) * 0.75;
      const z = S[0] + dz * u + nz * lift;
      const y = S[1] + dy * u + ny * lift;
      v.set(b.x, y, z);
      // Rolling media: the faceted highlights turn as each ball tumbles.
      e.set(this.ballClock * (3 + b.spin * 4), b.spin * 6.28, 0);
      q.setFromEuler(e);
      one.setScalar(Math.max(1e-3, b.size * smooth01(u / 0.07) * smooth01((1 - u) / 0.1)));
      m4.compose(v, q, one);
      ch.balls.setMatrixAt(i, m4);
    });
    ch.balls.instanceMatrix.needsUpdate = true;
  }

  _animateBeads(dt) {
    const G = this.refs.gate;
    if (!G && !this.glbBeads) return;
    const mesh = G ? G.beads : this.glbBeads;
    const THREE = this.THREE;
    const V = this.vis;
    const live = !this.reduced && V.killed < 0.5;
    if (live && V.auto > 0.5 && this.flowRamp > 0.999) {
      this.beadClock += dt;
      if (this.beadClock > 0.28) {
        this.beadClock = 0;
        const key = ACTUATOR_KEYS[this.beadRR++ % ACTUATOR_KEYS.length];
        this._spawnBeads(key, 1);
      }
    }
    if (live) {
      for (const b of this.beads) b.s += b.speed * dt;
      this.beads = this.beads.filter((b) => b.s < b.path.length);
    }
    const m4 = this._bm || (this._bm = new THREE.Matrix4());
    const q = this._bq || (this._bq = new THREE.Quaternion());
    const sc = this._bs || (this._bs = new THREE.Vector3(1, 1, 1));
    const UP = this._bup || (this._bup = new THREE.Vector3(0, 1, 0));
    const dir = this._bdir || (this._bdir = new THREE.Vector3());
    const p = [0, 0, 0];
    const p2 = [0, 0, 0];
    const v = new THREE.Vector3();
    let n = 0;
    // Capsules point along their run (directional setpoint commands).
    const put = (x, y, z, s = 1, dx = 1, dy = 0, dz = 0) => {
      if (n >= mesh.instanceMatrix.count) return;
      v.set(x, y, z);
      sc.set(s, s, s);
      q.setFromUnitVectors(UP, dir.set(dx, dy, dz).normalize());
      m4.compose(v, q, sc);
      mesh.setMatrixAt(n++, m4);
    };
    const along = (path, s, scale = 1) => {
      samplePath(path, s, p);
      samplePath(path, Math.min(path.length, s + 0.15), p2);
      let dx = p2[0] - p[0];
      let dy = p2[1] - p[1];
      let dz = p2[2] - p[2];
      if (Math.hypot(dx, dy, dz) < 1e-5) {
        samplePath(path, Math.max(0, s - 0.15), p2);
        [dx, dy, dz] = [p[0] - p2[0], p[1] - p2[1], p[2] - p2[2]];
      }
      put(p[0], p[1], p[2], scale, dx, dy, dz);
    };
    if (this.reduced && V.auto > 0.5) {
      // Static representation: evenly spaced beads along every feedback path.
      for (const key of ACTUATOR_KEYS) {
        const path = G?.paths?.[key] || this.glbPaths?.[key];
        if (!path) continue;
        for (let k = 1; k <= 4; k++) along(path, (path.length * k) / 5);
      }
    } else if (V.killed < 0.5 && V.auto < 0.5) {
      this.beads = this.beads.filter((b) => b.s > 0 && V.advisory < 0.5);
    }
    if (!(this.reduced && V.auto > 0.5)) {
      for (const b of this.beads) {
        if (b.s < 0) continue;
        along(b.path, b.s, V.killed > 0.5 ? 0.85 : 1);
      }
    }
    // ADVISORY: pending commands parked at the hold ring.
    if (V.advisory > 0.5 && this.state.pending > 0 && G) {
      const k = Math.min(5, this.state.pending);
      for (let i = 0; i < k; i++) put(-0.95 - 0.55 - i * 0.62, CONDUIT_Y, CONDUIT_Z, 0.95, -1, 0, 0);
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    const bm = this.M.bead;
    const killed = V.killed;
    bm.color.copy(this.colors.bead).lerp(this.colors.advisory, V.advisory).lerp(this.colors.charcoal, killed * 0.8);
    bm.emissive.copy(bm.color);
    bm.emissiveIntensity = 0.7 * (1 - killed * 0.8);
  }

  _gateColor(out) {
    const V = this.vis;
    out.copy(this.colors.monitor).lerp(this.colors.advisory, V.advisory).lerp(this.colors.auto, V.auto).lerp(this.colors.charcoal, V.killed);
    return out;
  }

  _applyVisuals(dt) {
    const THREE = this.THREE;
    const V = this.vis;
    const M = this.M;
    const R = this.refs;
    const t = this.time;
    const live = !this.reduced;
    const ramp = this.flowRamp;
    const tmp = this._tmpC || (this._tmpC = new THREE.Color());
    // Ore tone by Bond Wi (belt, hopper heap, mill charge).
    const ore = tmp.copy(this.colors.pulp).lerp(this.colors.pulpHard, V.hard);
    for (const m of [M.oreBelt, M.oreStatic]) m.color.copy(ore).multiplyScalar(1.25);
    // Charge reads coarser and darker while P80 runs coarse.
    M.oreCharge.color.copy(ore).multiplyScalar(1.5 - 0.75 * V.coarse);
    if (live) {
      this.oreMaps.belt.offset.x -= dt * (0.55 * V.feed) * ramp;
      this.oreMaps.beltN.offset.x = this.oreMaps.belt.offset.x;
      this.oreMaps.charge.offset.y += dt * 0.35 * ramp;
    }
    if (R.oreBed) R.oreBed.scale.set(1, 1, 1);
    // Drum, gear, pinion, flywheels.
    if (live) {
      this.drumAngle += dt * 0.42 * (0.85 + 0.3 * V.millLoad) * ramp;
      for (const w of R.flywheels || []) w.rotation.z -= dt * 2.6 * ramp;
    }
    if (R.drum) R.drum.rotation.x = this.drumAngle;
    if (R.gear) R.gear.rotation.x = this.drumAngle;
    if (R.pinion) R.pinion.rotation.x = -this.drumAngle * 7.5;
    if (R.charge) {
      this._rebuildCharge(V.millLoad);
      if (live || dt === 0) this._animateBalls(live ? dt * ramp : 0);
    }
    // Mill drive warmth with drive power.
    M.driveCopper.color.copy(this.colors.copperMetal).lerp(this.colors.copperHot, V.drive * 0.8);
    M.driveCopper.emissiveIntensity = 0.08 * V.drive;
    // Sump level and pulp tone.
    if (R.sumpSlurry) {
      R.sumpSlurry.mesh.scale.y = Math.max(0.02, R.sumpSlurry.hMax * (0.12 + 0.82 * V.sump) * ramp + (live ? Math.sin(t * 1.3) * 0.02 * ramp : 0));
      M.sumpPulp.color.copy(this.colors.sumpFine).lerp(this.colors.sumpCoarse, V.coarse);
    }
    // Pump: shake, thermal rim, derate ring, vibration rings.
    if (R.pump) {
      const a = live ? 0.045 * V.shake : 0;
      R.pump.root.position.set(Math.sin(t * 53.1) * a, Math.sin(t * 61.7 + 1.3) * a * 0.6, Math.cos(t * 47.3) * a);
      const heat = Math.max(V.rim, V.heat);
      M.pumpRim.color.copy(this.colors.steel).lerp(this.colors.copper, heat);
      M.pumpRim.emissiveIntensity = 0.35 * heat;
      M.pumpRim.roughness = lerp(0.32, 0.45, heat);
      M.derate.color.copy(this.colors.steel).lerp(this.colors.copper, V.derated);
      M.derate.emissiveIntensity = 0.25 * V.derated;
      const frac = V.derated > 0.5 ? V.derateFrac : 1;
      if (Math.abs(frac - R.pump.frac) > 0.01) {
        R.pump.frac = frac;
        R.pump.derate.geometry.dispose();
        R.pump.derate.geometry = new THREE.TorusGeometry(0.52, 0.05, 8, 48, Math.PI * 2 * frac);
      }
      R.pump.rings.forEach((ring, k) => {
        const on = V.shake > 0.25 && live;
        ring.visible = on;
        if (!on) return;
        const ph = (t * 1.6 + k * 0.5) % 1;
        const s = 0.6 + ph * 0.75;
        ring.scale.set(1, s, s);
        ring.material.opacity = (1 - ph) * 0.45 * V.shake;
      });
    }
    if (R.gaugeNeedle) R.gaugeNeedle.rotation.z = lerp(1.1, -1.1, V.cyclone);
    // Flowing pulp, water and air.
    const flow = this.flowMats;
    const speeds = {
      pulp: 0.9 * V.feed * (0.7 + 0.3 * V.pumpSpeed),
      overflow: 0.75 * V.feed,
      concentrate: 0.5 + 0.2 * V.froth,
      tailings: 0.8 * V.feed,
      water: 0.6 + 0.8 * V.water,
      air: 1.6 + 2.2 * V.air,
    };
    for (const [k, m] of Object.entries(flow)) {
      if (live) this.phases[k] += dt * speeds[k] * ramp;
      const u = m.userData.uniforms;
      u.uPhase.value = this.phases[k];
      if (k === 'pulp' || k === 'overflow') {
        u.uCoarse.value = k === 'pulp' ? V.coarse : V.coarse * 0.85;
        u.uTurb.value = 0.25 + 0.75 * V.coarse;
        u.uFleck.value = 0.15 + 0.25 * V.hard;
      } else if (k === 'tailings') {
        u.uCoarse.value = V.loss;
        u.uTurb.value = 0.4;
        u.uFleck.value = 0.1 + 0.9 * V.loss;
      } else if (k === 'concentrate') {
        u.uCoarse.value = 1 - V.froth;
        u.uTurb.value = 0.3;
      }
    }
    // Froth and cell pulp: a loaded froth stands tall and calm; copper loss (MONITOR under hard
    // ore) thins, greys and churns it; AUTO recovery settles it again.
    const fu = M.froth.userData.uniforms;
    if (live) fu.uTime.value += dt;
    fu.uHeight.value = (0.1 + 0.86 * V.froth) * ramp;
    fu.uLoad.value = V.froth;
    fu.uStab.value = clamp(0.35 * V.stability + 0.65 * V.froth, 0, 1);
    fu.uTurb.value = this._frothStress();
    const cu = M.cellPulp.userData.uniforms;
    if (live) cu.uTime.value += dt;
    cu.uAir.value = V.air;
    cu.uLoss.value = V.loss;
    if (live) for (const imp of R.impellers || []) imp.rotation.y += dt * 3.2 * ramp;
    // Thickener rake and overflow clarity.
    if (live) this.rakeAngle += dt * (0.05 + 0.08 * V.rake) * ramp;
    if (R.rake) R.rake.rotation.y = this.rakeAngle;
    const tu = M.thickSurface.userData.uniforms;
    if (live) tu.uTime.value += dt;
    // Overflow clarity responds once losses climb out of the steady band.
    const murk = smooth01((V.loss - 0.25) / 0.6);
    tu.uLoss.value = murk;
    tu.uRake.value = -this.rakeAngle;
    const lu = M.thickLiquor.userData.uniforms;
    if (live) lu.uTime.value += dt;
    lu.uLoss.value = murk;
    // Doser valve stems.
    for (const s of R.doserStems || []) s.position.y = 2.18 + 0.22 * V.reagent;
    // Power bus load band and cap.
    if (R.bus) {
      R.bus.band.scale.x = Math.max(0.05, R.bus.len * V.load);
      M.busBand.color.copy(this.colors.band).lerp(this.colors.bandHot, V.busHeat).lerp(this.colors.copper, V.overCap);
      M.busBand.emissiveIntensity = 0.1 + 0.25 * V.overCap + 0.08 * V.load;
      // Busbar temperature rises with current squared: warmer copper near full load.
      const hot = V.busHeat;
      M.busCopper.color.copy(this.colors.copperMetal).lerp(this.colors.copperHot, hot * 0.85);
      M.busCopper.emissiveIntensity = 0.14 * hot;
      R.bus.cap.visible = V.capOn > 0.02;
      R.bus.cap.position.x = R.bus.x0 + R.bus.len * V.capFrac;
      R.bus.cap.position.y = (LAYOUT.bus.y0 + LAYOUT.bus.y1) / 2 + (1 - V.capOn) * 1.6;
      M.capMark.color.copy(this.colors.ochre).lerp(this.colors.copper, V.overCap);
      M.capMark.emissive.copy(M.capMark.color);
    }
    // Safety Gate: core tint, latch, seals, hold ring, barrier, vanes.
    this._gateColor(M.conduitCore.color);
    M.conduitCore.emissive.copy(M.conduitCore.color);
    M.conduitCore.emissiveIntensity = 0.22 + 0.28 * V.auto;
    if (R.gate) {
      const G = R.gate;
      const y = CONDUIT_Y;
      // AUTO latches the loop: the glass conduit carries the command fluid; ADVISORY a trace.
      const fill = clamp(V.auto + 0.35 * V.advisory, 0, 1) * (1 - V.killed) * ramp;
      for (const f of G.fluid) f.visible = fill > 0.03;
      M.conduitFluid.opacity = 0.68 * fill;
      M.conduitFluid.color.copy(this.colors.advisory).lerp(this.colors.auto, clamp(V.auto / Math.max(1e-3, V.auto + V.advisory), 0, 1));
      M.conduitFluid.emissive.copy(M.conduitFluid.color);
      // Crisp mechanical latch: a timed in-out stroke between open (MONITOR, parked in the
      // gantry head), poised (ADVISORY) and latched (AUTO), not the soft data smoothing.
      const pos = this._gateStroke();
      G.latch.position.y = lerp(y + 1.3, y, pos);
      this._gateColor(M.latch.color);
      M.latch.emissive.copy(M.latch.color);
      M.latch.emissiveIntensity = 0.12 + 0.2 * V.auto;
      const sealed = smooth01((pos - 0.82) / 0.18) * (1 - V.killed);
      M.seal.color.copy(this.colors.brass).lerp(this.colors.auto, sealed * 0.85);
      M.seal.emissiveIntensity = 0.32 * sealed;
      const pulse = live && this.state.pending > 0 ? 1 + 0.07 * Math.sin(t * 3.9) : 1;
      const hs = Math.max(0.001, V.advisory) * pulse;
      G.hold.scale.set(hs, hs, hs);
      G.hold.visible = V.advisory > 0.02;
      M.hold.emissiveIntensity = 0.25 + (live && this.state.pending > 0 ? 0.2 * (0.5 + 0.5 * Math.sin(t * 3.9)) : 0);
      G.barrier.position.y = lerp(y + 1.85, y, V.killed);
      GATE_CHECK_IDS.forEach((id, i) => {
        const m = M.vaneCore[i];
        const c = m.color;
        if (V.killed > 0.5) c.copy(id === 'kill_switch' ? this.colors.copper : this.colors.charcoal);
        else {
          c.copy(this.colors.monitor);
          const pass = id === 'mode' ? V.auto : V.auto + V.advisory;
          c.lerp(this.colors.auto, clamp(pass, 0, 1));
          if (id === 'mode') c.lerp(this.colors.advisory, V.advisory);
          if (id === 'guardrails' && V.interlock > 0.5 && V.monitor < 0.5) c.lerp(this.colors.advisory, 0.8);
        }
        m.emissive.copy(c);
        m.emissiveIntensity = V.killed > 0.5 && id !== 'kill_switch' ? 0.05 : 0.4;
      });
    }
    this._animateBeads(live ? dt : 0);
    // Plinth datum bar (eased mode colour) and disturbance tick.
    this._gateColor(M.datum.color);
    // Muted inlay, not a light: desaturate the mode colour toward warm grey and keep only a faint fill.
    M.datum.color.lerp(this.colors.datumGrey, 0.55);
    M.datum.emissive.copy(M.datum.color);
    M.datum.emissiveIntensity = 0.04;
    // Digital Thread crest along the spine (2.4 s loop).
    if (R.spine) {
      const S = this.sweep;
      const target = S.on ? 1 : 0;
      S.k += (target - S.k) * (dt > 0 ? 1 - Math.exp(-dt * 5) : 1);
      if (Math.abs(target - S.k) < 0.002) S.k = target;
      R.spine.visible = S.k > 0.002;
      const su = M.sweep.uniforms;
      su.uOn.value = S.k;
      su.uPhase.value = ((performance.now() % 2400) / 2400) * 1.3 - 0.15;
    }
    if (R.datumTick) {
      const span = disturbanceSpan(this.state.scenario);
      R.datumTick.visible = Boolean(span);
      if (span) {
        R.datumTick.position.x = span[0];
        R.datumTick.scale.x = span[1] - span[0];
      }
    }
    if (this.glbBind) this._applyGlbVisuals(dt);
    this._syncVariants();
  }

  /** Froth stress 0..1: copper loss and an uncontrolled disturbance churn the head. */
  _frothStress() {
    const V = this.vis;
    return clamp(0.12 + 0.62 * V.loss + 0.22 * V.disturbed * (1 - V.auto) + 0.12 * V.air - 0.18 * V.auto, 0.05, 1);
  }

  /** Latch stroke 0 (open) .. 0.45 (poised) .. 1 (latched), timed on the wall clock. */
  _gateStroke() {
    const g = this.state.goal;
    const target = g.killed ? 0 : g.auto ? 1 : g.advisory ? 0.45 : 0;
    const G = this.gateMech;
    const now = performance.now();
    if (G.to !== target) {
      G.from = G.pos;
      G.to = target;
      G.t0 = now;
    }
    const dur = this.reduced ? 0 : 700;
    const k = dur > 0 ? clamp((now - G.t0) / dur, 0, 1) : 1;
    G.pos = G.from + (G.to - G.from) * EASE.cinematic(k);
    return G.pos;
  }

  _applyGlbVisuals(dt) {
    const B = this.glbBind;
    const V = this.vis;
    const live = !this.reduced;
    const tmp = this._tmpG || (this._tmpG = new this.THREE.Color());
    if (B.drum) B.drum.rotation.x = this.drumAngle;
    if (B.rake) B.rake.rotation.y = this.rakeAngle;
    if (B.pump && B.pumpBase) {
      const a = live ? 0.045 * V.shake : 0;
      const t = this.time;
      B.pump.position.set(B.pumpBase.x + Math.sin(t * 53.1) * a, B.pumpBase.y + Math.sin(t * 61.7) * a * 0.6, B.pumpBase.z + Math.cos(t * 47.3) * a);
    }
    for (const m of B.froth) {
      const u = m.userData.uniforms;
      if (live) u.uTime.value += dt;
      u.uLoad.value = V.froth;
      u.uStab.value = clamp(0.35 * V.stability + 0.65 * V.froth, 0, 1);
      u.uTurb.value = this._frothStress();
    }
    for (const m of B.drive) {
      m.emissive.copy(this.colors.copperHot);
      m.emissiveIntensity = 0.12 * V.drive;
    }
    for (const m of B.pumpMats) {
      m.emissive.copy(this.colors.copper);
      m.emissiveIntensity = 0.3 * Math.max(V.rim, V.heat);
    }
    this._gateColor(tmp);
    for (const m of B.conduit) {
      m.emissive.copy(tmp);
      m.emissiveIntensity = 0.35;
    }
    for (const m of B.bus) {
      m.emissive.copy(this.colors.copper);
      m.emissiveIntensity = 0.08 + 0.3 * V.load * (0.5 + 0.5 * V.overCap);
    }
    for (const [node, mats] of Object.entries(B.pipes)) {
      const coarse = node === 'SlurryPipe_Feed' || node === 'SlurryPipe_Underflow' ? V.coarse : node === 'SlurryPipe_Tailings' ? V.loss : 0;
      for (const m of mats) if (m.userData.kmBaseColor && m.color) m.color.copy(m.userData.kmBaseColor).lerp(this.colors.pulpHard, coarse * 0.6);
    }
    for (const m of B.ore) if (m.userData.kmBaseColor && m.color) m.color.copy(m.userData.kmBaseColor).lerp(this.colors.pulpHard, V.hard * 0.4);
  }

  // ----- render ----------------------------------------------------------------------------

  _renderNow(dt) {
    if (this._contextLost || this.size.w < 2 || this.size.h < 2) return;
    const cam = this.gl.camera;
    const c0 = this.cam;
    if (!c0) return;
    // Idle turntable breathing is a render-time offset: presets and pins stay exact.
    const off = this.driftOff;
    const c = off ? { ...c0, az: c0.az + off.az, el: clamp(c0.el + off.el, EL_MIN, EL_MAX) } : c0;
    const eye = eyeFrom(c);
    cam.position.set(eye[0], eye[1], eye[2]);
    cam.up.set(0, 1, 0);
    cam.lookAt(c.tx, c.ty, c.tz);
    if (Math.abs(cam.fov - c.fov) > 1e-4) cam.fov = c.fov;
    cam.setViewOffset(this.size.w, this.size.h, -c.sx, -c.sy, this.size.w, this.size.h);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this._applyVisuals(dt || 0);
    if (this.hoverPending && !this.dragging) {
      const hp = this.hoverPending;
      this.hoverPending = null;
      const hit = this._pick(hp.x, hp.y);
      this.canvas.style.cursor = hit ? 'pointer' : '';
      this._meshHover(hit, hp.cx, hp.cy);
    }
    this.gl.renderer.render(this.gl.scene, cam);
    this._markReady();
  }

  _animating() {
    return !this.reduced;
  }

  _triangleCount() {
    let n = 0;
    this.gl?.scene?.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const g = o.geometry;
      const c = g.index ? g.index.count / 3 : (g.getAttribute('position')?.count || 0) / 3;
      n += o.isInstancedMesh ? c * o.count : c;
    });
    return Math.round(n);
  }

  dispose() {
    if (this.disposed) return;
    this.disposeBase();
    this._unbindEvents();
    this.gl?.scene?.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    for (const m of this.materials) m.dispose?.();
    for (const t of this.textures) t.dispose?.();
    try {
      this.gl?.env?.dispose();
      this.gl?.renderer?.dispose();
      this.gl?.renderer?.forceContextLoss?.();
    } catch {
      // A lost context can reject cleanup calls; the canvas is discarded either way.
    }
    this.canvas?.remove();
    this.setStageAttr('data-ready', null);
  }
}

// ---------------------------------------------------------------------------
// Canvas2D drafting elevation (WebGL unavailable or `?renderer=canvas2d`)
// ---------------------------------------------------------------------------

const STRATA_2D = [
  { y0: -0.6, y1: -0.9, c: '#8c7258' },
  { y0: -0.9, y1: -1.35, c: '#b39573' },
  { y0: -1.35, y1: -1.6, c: '#cbbba4' },
  { y0: -1.6, y1: -1.98, c: '#a8743a' },
  { y0: -1.98, y1: -2.3, c: '#b39573' },
  { y0: -2.3, y1: -2.65, c: '#5f584c' },
  { y0: -2.65, y1: -2.9, c: '#a8743a' },
  { y0: -2.9, y1: -4.1, c: '#3f4144' },
  { y0: -4.1, y1: -5.4, c: '#2f3033' },
];

class DraftStage extends StageBase {
  constructor(opts) {
    super(opts);
    this.kind = 'canvas2d';
    this.model = 'procedural';
    this.maxFps = 30;
    this.boxes = layoutBounds();
    this.pointers = new Map();
    this.dragging = false;
    this.beads = [];
    this.beadClock = 0;
    this.beadRR = 0;
    this.drumAngle = 0;
    this.rakeAngle = 0;
    this.flowPhase = 0;
    this.revealP = 1;
    this.hoverPending = null;
    const canvas = document.createElement('canvas');
    canvas.className = 'km-stage-2d';
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', this.tr('stage.aria'));
    this.host.querySelectorAll(':scope > canvas').forEach((el) => el.remove());
    this.host.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.size = this._measure();
    this._sizeCanvas();
    const R = LAYOUT.rock;
    this.allBox = unionBox(Object.values(this.boxes));
    this.fullBox = { min: [R.x0, LAYOUT.base.y0, R.z0], max: [R.x1, this.allBox.max[1], R.z1] };
    this.topBox = { min: [R.x0, LAYOUT.datum.y0 - 0.4, R.z0], max: [R.x1, this.allBox.max[1], R.z1] };
    const initial = PRESETS[urlParam('preset')] ? urlParam('preset') : 'overview';
    this.presetName = initial;
    this.cam = this._presetCamera(initial);
    this.goal = { ...this.cam };
    this.setStageAttr('data-renderer', 'canvas2d');
    this.setStageAttr('data-model', 'procedural');
    this.setStageAttr('data-camera', initial);
    this._bindEvents();
    this._observe();
    this.renderFrame();
    this._markReady();
    this.requestRender(true);
  }

  _applyLabels() {
    this.canvas?.setAttribute('aria-label', this.tr('stage.aria'));
  }

  getBoundNodeNames() {
    return [...STAGE_NODE_NAMES];
  }

  _measure() {
    return { w: Math.round(this.host?.clientWidth || 0), h: Math.round(this.host?.clientHeight || 0) };
  }

  _sizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(this.size.w * dpr));
    this.canvas.height = Math.max(1, Math.round(this.size.h * dpr));
  }

  resize() {
    if (this.disposed) return;
    const s = this._measure();
    if (s.w < 2 || s.h < 2) return;
    if (s.w === this.size.w && s.h === this.size.h) {
      this.relayoutPins();
      return;
    }
    this.size = s;
    this._sizeCanvas();
    if (!this.userMoved) this._goTo(this._presetCamera(this.presetName), false);
    this.pins.invalidate();
    this.renderFrame();
  }

  /** 2D camera: tx/ty = view centre (m), dist = scale (px/m), sx/sy = screen shift. */
  _presetCamera(name) {
    const p = PRESETS[name];
    const w = Math.max(2, this.size.w || 800);
    const h = Math.max(2, this.size.h || 500);
    const safe = this._safeInsets();
    this._framedSafe = safe;
    let box;
    let padX;
    let padY;
    if (!p || !p.nodes) {
      // The bedrock ends may bleed: frame the slab so the elevation reads as large as it can.
      const S = LAYOUT.slab;
      const b0 = name === 'section' ? this.fullBox : this.topBox;
      box = { min: [S.x0, b0.min[1], b0.min[2]], max: [S.x1, b0.max[1], b0.max[2]] };
      padX = w * 0.015;
      padY = h * 0.05;
    } else {
      box = presetNodeBox(p, this.boxes) || this.allBox;
      padX = w * 0.12;
      padY = h * 0.14;
    }
    const fw = Math.max(20, w - safe.left - safe.right - padX * 2);
    const fh = Math.max(20, h - safe.top - safe.bottom - padY * 2);
    const bw = box.max[0] - box.min[0];
    const bh = box.max[1] - box.min[1];
    const s = Math.min(fw / bw, fh / bh);
    return {
      az: 0, el: 0, fov: 0, tz: 0,
      tx: (box.min[0] + box.max[0]) / 2,
      ty: (box.min[1] + box.max[1]) / 2,
      dist: s,
      sx: (safe.left - safe.right) / 2,
      sy: (safe.top - safe.bottom) / 2,
    };
  }

  _toScreen(x, y) {
    const c = this.cam;
    return [this.size.w / 2 + (x - c.tx) * c.dist + c.sx, this.size.h / 2 - (y - c.ty) * c.dist + c.sy];
  }

  _toWorld(px, py) {
    const c = this.cam;
    return [c.tx + (px - this.size.w / 2 - c.sx) / c.dist, c.ty - (py - this.size.h / 2 - c.sy) / c.dist];
  }

  _anchors() {
    if (!this.cam) return [];
    const off = this._hostOffset();
    return STAGE_PINS.map((pin) => {
      const b = this.boxes[pin.node];
      let x = pin.id === 'gate' ? 0 : (b.min[0] + b.max[0]) / 2;
      let y = b.max[1] + 0.5;
      if (pin.id === 'power') {
        y = b.max[1] + 0.15;
        for (const f of BUS_PIN_FRACTIONS) {
          x = lerp(b.min[0], b.max[0], f);
          const [px] = this._toScreen(x, y);
          if (px > 24 && px < this.size.w - 24) break;
        }
      }
      const [sx, sy] = this._toScreen(x, y);
      return { id: pin.id, node: pin.node, thingId: this.thingIdFor(pin.node, pin.twin), x: sx + off.x, y: sy + off.y, inFront: true };
    });
  }

  // ----- interaction ---------------------------------------------------------------

  _bindEvents() {
    const c = this.canvas;
    this._onDown = (e) => {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.downInfo = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
      try {
        c.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events cannot be captured.
      }
    };
    this._onMove = (e) => {
      const prev = this.pointers.get(e.pointerId);
      const r = c.getBoundingClientRect();
      if (!prev) {
        // Picked on the next drawn frame: hover callbacks fire at most once per frame.
        this.hoverPending = { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY };
        this.requestRender();
        return;
      }
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.downInfo && Math.hypot(e.clientX - this.downInfo.x, e.clientY - this.downInfo.y) > 5) this.downInfo.moved = true;
      if (!this.downInfo?.moved) return;
      this.dragging = true;
      this._markUserMoved();
      this.goal.tx -= dx / this.goal.dist;
      this.goal.ty += dy / this.goal.dist;
      this.cam.tx = this.goal.tx;
      this.cam.ty = this.goal.ty;
      this.requestRender(true);
    };
    this._onUp = (e) => {
      const info = this.downInfo;
      this.pointers.delete(e.pointerId);
      if (!this.pointers.size) this.dragging = false;
      if (info && !info.moved && performance.now() - info.t < 700) {
        const r = c.getBoundingClientRect();
        const hit = this._hit(e.clientX - r.left, e.clientY - r.top);
        if (hit) this._activate(this.thingIdFor(hit), hit);
      }
      this.downInfo = null;
    };
    this._onWheel = (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      const before = this._toWorld(px, py);
      const base = this._presetCamera('overview').dist;
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      this._markUserMoved();
      this.goal.dist = clamp(this.goal.dist * Math.exp(-delta * 0.0012), base * 0.6, base * 8);
      this.cam.dist = this.goal.dist;
      const after = this._toWorld(px, py);
      this.goal.tx += before[0] - after[0];
      this.goal.ty += before[1] - after[1];
      this.cam.tx = this.goal.tx;
      this.cam.ty = this.goal.ty;
      this.requestRender(true);
    };
    this._onDbl = (e) => {
      e.preventDefault();
      this.setCameraPreset('reset');
    };
    this._onLeave = (e) => {
      this.hoverPending = null;
      c.style.cursor = '';
      if (!this.pointers.size) this._meshHover(null, e?.clientX ?? 0, e?.clientY ?? 0);
    };
    c.addEventListener('pointerleave', this._onLeave);
    c.addEventListener('pointerdown', this._onDown);
    c.addEventListener('pointermove', this._onMove);
    c.addEventListener('pointerup', this._onUp);
    c.addEventListener('pointercancel', this._onUp);
    c.addEventListener('wheel', this._onWheel, { passive: false });
    c.addEventListener('dblclick', this._onDbl);
  }

  _hit(px, py) {
    const [x, y] = this._toWorld(px, py);
    let best = null;
    let bestScore = Infinity;
    for (const name of STAGE_NODE_NAMES) {
      const b = this.boxes[name];
      if (x < b.min[0] || x > b.max[0] || y < b.min[1] || y > b.max[1]) continue;
      const area = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]);
      const score = area - b.max[2] * 4;
      if (score < bestScore) {
        bestScore = score;
        best = name;
      }
    }
    return best;
  }

  _onSnapshot(prev, next) {
    if (!prev || next.kill_switch?.engaged) return;
    const mode = String(next.mode || '').toUpperCase();
    if (mode !== 'AUTO' && mode !== 'ADVISORY') return;
    for (const key of ACTUATOR_KEYS) {
      const a = prev.setpoints?.[key]?.value;
      const b = next.setpoints?.[key]?.value;
      if (a !== undefined && b !== undefined && Math.abs(Number(a) - Number(b)) > 1e-6) this._spawn(key, 3);
    }
  }

  pulseCommand(decision) {
    if (decision?.decision === 'applied' && DROPS[decision.key]) this._spawn(decision.key, 3);
  }

  _spawn(key, n) {
    if (this.reduced) return;
    const pts = DROPS[key];
    const path = filletPath([[Math.sign(pts[0][0]) * 0.2, CONDUIT_Y, CONDUIT_Z], ...pts], 0.5, 6);
    for (let i = 0; i < n; i++) this.beads.push({ path, s: -i * 0.8 });
    if (this.beads.length > 80) this.beads.splice(0, this.beads.length - 80);
  }

  /** 2D reveal: the plinth rises, then a west -> east construction wipe, then flows ramp up. */
  _applyReveal(p) {
    this.revealP = clamp(p, 0, 1);
    this.needsRender = true;
  }

  _applySpotlight() {
    this.needsRender = true;
  }

  // ----- drawing -------------------------------------------------------------------

  _renderNow(dt) {
    const { w, h } = this.size;
    if (w < 2 || h < 2 || !this.cam) return;
    const ctx = this.ctx;
    const V = this.vis;
    const live = !this.reduced;
    const t = this.time;
    const rt = this.revealP * REVEAL.total;
    const win = ([a, b]) => clamp((rt - a) / (b - a), 0, 1);
    const ramp = this.revealP >= 1 ? 1 : smooth01(win(REVEAL.flow));
    if (this.hoverPending && !this.dragging) {
      const hp = this.hoverPending;
      this.hoverPending = null;
      const hit = this._hit(hp.x, hp.y);
      this.canvas.style.cursor = hit ? 'pointer' : '';
      this._meshHover(hit, hp.cx, hp.cy);
    }
    if (live) {
      this.drumAngle += dt * 0.42 * (0.85 + 0.3 * V.millLoad) * ramp;
      this.rakeAngle += dt * (0.05 + 0.08 * V.rake) * ramp;
      this.flowPhase += dt * ramp;
      if (V.auto > 0.5 && V.killed < 0.5 && ramp > 0.999) {
        this.beadClock += dt;
        if (this.beadClock > 0.7) {
          this.beadClock = 0;
          this._spawn(ACTUATOR_KEYS[this.beadRR++ % ACTUATOR_KEYS.length], 1);
        }
      }
      if (V.killed < 0.5) {
        for (const b of this.beads) b.s += dt * 5.5;
        this.beads = this.beads.filter((b) => b.s < b.path.length && (V.auto > 0.5 || V.advisory > 0.5 || b.s > 0));
      }
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const tok = this.tokens;
    const bg = hexToRgb(tok['--stage-bg']);
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    grad.addColorStop(0, rgbCss(mixRgb(bg, [244, 241, 234], 0.45)));
    grad.addColorStop(0.6, rgbCss(bg));
    grad.addColorStop(1, rgbCss(mixRgb(bg, [189, 180, 165], 0.42)));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    const S = (x, y) => this._toScreen(x, y);
    const s = this.cam.dist;
    const ink = hexToRgb(tok['--ink']);
    const line = (alpha = 0.55) => rgbCss(ink, alpha);
    const rect = (x0, y0, x1, y1, fill, stroke = line(0.5), lw = 1) => {
      const [a, b] = S(x0, y1);
      const [c, d] = S(x1, y0);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(a, b, c - a, d - b);
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.strokeRect(Math.round(a) + 0.5, Math.round(b) + 0.5, Math.round(c - a), Math.round(d - b));
      }
    };
    const poly = (pts, fill, stroke = line(0.5), lw = 1) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => {
        const [px, py] = S(x, y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
    };
    const pathStroke = (pts, width, color, dash = null, offset = 0) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => {
        const [px, py] = S(x, y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.lineWidth = Math.max(1, width * s);
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(dash ? dash.map((d) => d * s) : []);
      ctx.lineDashOffset = -offset * s;
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const circle = (x, y, r, fill, stroke = line(0.5), lw = 1) => {
      const [px, py] = S(x, y);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.8, r * s), 0, Math.PI * 2);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
    };
    const C = {
      concrete: hexToRgb(tok['--mat-concrete']),
      concreteDark: hexToRgb(tok['--mat-concrete-dark']),
      steel: hexToRgb(tok['--mat-steel']),
      slate: hexToRgb(tok['--mat-steel-dark']),
      brass: hexToRgb(tok['--mat-brass']),
      copper: hexToRgb(tok['--mat-copper-metal']),
      glass: hexToRgb(tok['--mat-glass']),
      pulp: hexToRgb(tok['--mat-pulp']),
      pulpHard: hexToRgb(tok['--mat-pulp-hard']),
      froth: hexToRgb(tok['--mat-froth']),
      frothCu: hexToRgb(tok['--mat-froth-copper']),
      mala: hexToRgb(tok['--mat-malachite']),
      chalco: hexToRgb(tok['--mat-chalcopyrite']),
      mon: hexToRgb(tok['--mat-gate-monitor']),
      adv: hexToRgb(tok['--mat-gate-advisory']),
      aut: hexToRgb(tok['--mat-gate-auto']),
      accent: hexToRgb(tok['--copper']),
      cladding: [207, 210, 206],
      graphite: [46, 52, 59],
      charcoal: [35, 38, 41],
    };
    const gateCol = mixRgb(mixRgb(mixRgb(C.mon, C.adv, V.advisory), C.aut, V.auto), C.charcoal, V.killed);
    const oreCol = mixRgb(C.pulp, C.pulpHard, V.hard);
    const pulpCol = mixRgb([145, 137, 124], C.pulpHard, V.coarse);

    // Plinth section with strata, slab, datum bar (rises about the base during the reveal).
    const R = LAYOUT.rock;
    const plinthK = lerp(0.3, 1, EASE.out(win(REVEAL.plinth)));
    ctx.save();
    if (plinthK < 1) {
      const by = S(0, LAYOUT.base.y0)[1];
      ctx.translate(0, by);
      ctx.scale(1, plinthK);
      ctx.translate(0, -by);
    }
    rect(R.x0 + 0.45, LAYOUT.base.y0, R.x1 - 0.45, R.y0, '#2f3032', null);
    for (const band of STRATA_2D) rect(R.x0, band.y1, R.x1, band.y0, band.c, null);
    const rnd = mulberry32(0x2d2d);
    for (let k = 0; k < 260; k++) {
      const x = R.x0 + rnd() * (R.x1 - R.x0);
      const y = -2.3 - rnd() * 1.9;
      circle(x, y, 0.06 + rnd() * 0.05, rgbCss(rnd() < 0.4 ? C.chalco : [230, 224, 212], 0.8), null);
    }
    for (let k = 0; k < 18; k++) circle(R.x0 + rnd() * (R.x1 - R.x0), -2.45 - rnd() * 0.15, 0.18 + rnd() * 0.15, rgbCss(C.mala, 0.55), null);
    rect(R.x0, R.y0, R.x1, R.y1, null, line(0.45));
    rect(LAYOUT.slab.x0, R.y1, LAYOUT.slab.x1, 0, rgbCss(C.concrete), line(0.5));
    // Slim recessed datum bar on the lower lip: dark channel, mode-coloured inlay, brass lips and ticks.
    const Dm = LAYOUT.datum;
    const dx0 = R.x0 + 0.8;
    const dx1 = R.x1 - 0.8;
    rect(dx0, Dm.y0 - 0.06, dx1, Dm.y1 + 0.06, rgbCss([30, 31, 33]), null);
    rect(dx0 + 0.05, Dm.y0 + 0.05, dx1 - 0.05, Dm.y1 - 0.05, rgbCss(mixRgb(gateCol, [125, 122, 114], 0.55)), null);
    rect(dx0, Dm.y1 + 0.02, dx1, Dm.y1 + 0.055, rgbCss(C.brass), null);
    rect(dx0, Dm.y0 - 0.055, dx1, Dm.y0 - 0.02, rgbCss(C.brass), null);
    for (let x = -40; x <= 40.01; x += 5) {
      const major = Math.abs(x % 20) < 0.01;
      rect(x - 0.03, Dm.y0 - 0.06 - (major ? 0.2 : 0.11), x + 0.03, Dm.y0 - 0.06, rgbCss(C.brass), null);
    }
    ctx.restore();
    // Everything above the slab is built by a west -> east construction wipe.
    const wipe = this.revealP >= 1 ? 1 : EASE.out(win([REVEAL.equip[0], REVEAL.linear[1]]));
    ctx.save();
    if (wipe < 1) {
      const [wx] = S(lerp(R.x0, R.x1 + 1, wipe), 0);
      ctx.beginPath();
      ctx.rect(0, 0, Math.max(0, wx), S(0, 0)[1] + 1);
      ctx.clip();
    }

    // Back layer: hall frame, power bus, aspiration, doser, water riser.
    const B = LAYOUT.bus;
    rect(B.x0, B.y0, B.x1, B.y1, null, rgbCss([143, 145, 141], 0.9));
    for (let x = B.x0; x < B.x1; x += 2.3) pathStroke([[x, B.y0], [x + 2.3, B.y1]], 0.05, rgbCss([143, 145, 141], 0.8));
    rect(B.x0, B.y1 + 0.27, B.x1, B.y1 + 0.49, rgbCss(C.copper), null);
    const bandLen = (B.x1 - B.x0 - 0.2) * V.load;
    const bandY = (B.y0 + B.y1) / 2;
    rect(B.x0 + 0.1, bandY - 0.17, B.x0 + 0.1 + bandLen, bandY + 0.17, rgbCss(V.overCap > 0.5 ? C.accent : [200, 112, 63]), null);
    rect(B.x0 + 0.1, bandY - 0.17, B.x1 - 0.1, bandY + 0.17, null, line(0.35));
    if (V.capOn > 0.5) {
      const cx = B.x0 + 0.1 + (B.x1 - B.x0 - 0.2) * V.capFrac;
      rect(cx - 0.06, B.y0, cx + 0.06, B.y1, rgbCss(V.overCap > 0.5 ? C.accent : C.adv), null);
      rect(cx - 1.3, B.y1 - 0.1, cx, B.y1, rgbCss(V.overCap > 0.5 ? C.accent : C.adv), null);
    }
    for (const x of [-30, -23.5, -4.5, 12.5, 28.5]) {
      rect(x - 0.18, 2.2, x + 0.18, B.y0, rgbCss(C.copper), null);
      rect(x - 0.65, 0, x + 0.65, 2.2, rgbCss(C.slate), line(0.5));
    }
    rect(-36.2, 3.6, -32.8, 8.6, rgbCss(C.cladding), line(0.5));
    poly([[-36.2, 3.6], [-32.8, 3.6], [-34.15, 2.0], [-34.85, 2.0]], rgbCss(C.cladding), line(0.5));
    for (const x of [-36.05, -32.95]) rect(x - 0.13, 0, x + 0.13, 3.6, rgbCss(C.graphite), null);
    rect(-37.95, 0.4, -37.05, 17.3, rgbCss(C.steel), line(0.5));
    for (const x of [6.9, 8.4, 9.9]) {
      rect(x - 0.62, 0.3, x + 0.62, 2.55, rgbCss([195, 200, 204]), line(0.5));
      poly([[x - 0.62, 2.55], [x - 0.3, 2.9], [x + 0.3, 2.9], [x + 0.62, 2.55]], rgbCss([195, 200, 204]), line(0.5));
    }
    const flowDash = [0.9, 0.7];
    const flowOff = this.flowPhase * 0.9 * V.feed;
    const pipe = (pts, r, core, glassAlpha = 0.5, speed = 1) => {
      pathStroke(pts, r * 2, rgbCss(C.glass, glassAlpha));
      pathStroke(pts, r * 1.3, rgbCss(core));
      pathStroke(pts, r * 0.5, rgbCss(mixRgb(core, [255, 255, 255], 0.35), 0.7), flowDash, flowOff * speed);
    };
    pipe(PIPES[5].pts, 0.3, [58, 124, 165]);

    // Feedback conduit, arch, drop lines, gate mechanism, beads.
    const K = LAYOUT.conduit;
    const A = LAYOUT.arch;
    const k = A.apexY / (A.legX * A.legX);
    const arch = [];
    for (let i = 0; i <= 40; i++) {
      const x = lerp(-A.legX, A.legX, i / 40);
      arch.push([x, A.apexY - k * x * x]);
    }
    pathStroke(arch, 0.62, rgbCss(C.brass));
    for (const pts of Object.values(DROPS)) {
      pathStroke(pts.map((p) => [p[0], p[1]]), 0.34, rgbCss(C.glass, 0.7));
      pathStroke(pts.map((p) => [p[0], p[1]]), 0.12, rgbCss(gateCol));
    }
    for (const [x0, x1] of [[K.x0, -K.gap], [K.gap, K.x1]]) {
      pathStroke([[x0, K.y], [x1, K.y]], 0.68, rgbCss(C.glass, 0.75));
      pathStroke([[x0, K.y], [x1, K.y]], 0.24, rgbCss(gateCol));
    }
    for (const x of [K.x0, -14, K.x1]) rect(x - 0.17, 0, x + 0.17, K.y - 0.35, rgbCss(C.brass), null);
    rect(-1.35, 15.47, 1.35, 16.42, rgbCss(C.brass), line(0.5));
    const latchY = lerp(K.y + 1.3, K.y, clamp(V.auto + 0.45 * V.advisory, 0, 1) * (1 - V.killed));
    rect(-K.gap, latchY - 0.2, K.gap, latchY + 0.2, rgbCss(gateCol), line(0.6));
    if (V.advisory > 0.05) {
      const pulse = live && this.state.pending > 0 ? 1 + 0.07 * Math.sin(t * 3.9) : 1;
      rect(-0.08, K.y - 0.62 * pulse, 0.08, K.y + 0.62 * pulse, rgbCss(C.adv), null);
    }
    const barY = lerp(K.y + 1.45, K.y, V.killed);
    rect(-0.06, barY - 0.62, 0.06, barY + 0.62, rgbCss(C.charcoal), rgbCss(C.accent), 1.5);
    GATE_CHECK_IDS.forEach((id, i) => {
      let col;
      if (V.killed > 0.5) col = id === 'kill_switch' ? C.accent : C.charcoal;
      else {
        col = mixRgb(C.mon, C.aut, clamp(id === 'mode' ? V.auto : V.auto + V.advisory, 0, 1));
        if (id === 'mode') col = mixRgb(col, C.adv, V.advisory);
      }
      const x = (i - 2) * 0.55;
      poly([[x - 0.12, 16.45], [x + 0.12, 16.45], [x + 0.12 - (i - 2) * 0.12, 17.65], [x - 0.12 - (i - 2) * 0.12, 17.65]], rgbCss(col), line(0.4));
    });
    const bp = [0, 0, 0];
    for (const b of this.beads) {
      if (b.s < 0) continue;
      samplePath(b.path, b.s, bp);
      circle(bp[0], bp[1], 0.17, rgbCss(V.killed > 0.5 ? C.charcoal : C.aut), rgbCss([255, 255, 255], 0.6));
    }
    if (V.advisory > 0.5) for (let i = 0; i < Math.min(5, this.state.pending); i++) circle(-1.45 - i * 0.42, K.y, 0.16, rgbCss(C.adv), null);

    // Middle layer: cyclones, overflow / underflow pipes.
    const Cy = LAYOUT.cyclone;
    for (const x of [Cy.x - 2.3, Cy.x + 2.3]) rect(x - 0.15, 0, x + 0.15, Cy.deck, rgbCss(C.graphite), null);
    rect(Cy.x - 2.4, Cy.deck - 0.2, Cy.x + 2.4, Cy.deck, rgbCss(C.graphite), null);
    rect(Cy.x - 0.5, 7.9, Cy.x + 0.5, 10.75, rgbCss(C.slate), line(0.5));
    for (const dx of [-1.03, 1.03]) {
      const x = Cy.x + dx;
      poly([[x - 0.36, 10.7], [x + 0.36, 10.7], [x + 0.36, 9.9], [x + 0.09, 8.1], [x - 0.09, 8.1], [x - 0.36, 9.9]], rgbCss([195, 200, 204]), line(0.5));
    }
    rect(Cy.x - 1.65, 11.15, Cy.x + 1.65, 11.55, rgbCss(C.slate), null);
    pipe(PIPES[1].pts, 0.32, pulpCol);
    pipe(PIPES[2].pts, 0.34, mixRgb([157, 149, 135], C.pulp, V.coarse * 0.75));
    pipe(PIPES[3].pts, 0.3, mixRgb([196, 138, 66], [154, 106, 48], 1 - V.froth), 0.5, 0.6);
    pathStroke(AIR_HEADER, 0.56, rgbCss(C.glass, 0.6));
    pathStroke(AIR_HEADER, 0.36, rgbCss([220, 228, 232]));

    // Front layer: crusher, conveyor, mill, sump, pump, flotation, thickener.
    rect(-37.0, 0, -31.2, 3.0, rgbCss(C.concrete), line(0.5));
    rect(-36.2, 3.0, -32.0, 6.2, rgbCss(C.slate), line(0.5));
    poly([[-36.8, 9.4], [-31.4, 9.4], [-32.7, 6.4], [-35.5, 6.4]], rgbCss(C.slate, 0.95), line(0.5));
    poly([[-36.3, 9.4], [-31.9, 9.4], [-33.9, 10.0], [-34.3, 10.0]], rgbCss(oreCol), null);
    circle(-33.0, 6.0, 1.4, rgbCss(C.slate), line(0.6));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + this.drumAngle * 6;
      pathStroke([[-33.0, 6.0], [-33.0 + Math.cos(a) * 1.25, 6.0 + Math.sin(a) * 1.25]], 0.12, rgbCss(C.steel));
    }
    const T = LAYOUT.conveyor.tail;
    const Hd = LAYOUT.conveyor.head;
    pathStroke([[T[0], T[1] - 0.6], [Hd[0], Hd[1] - 0.6]], 0.75, rgbCss(C.graphite));
    pathStroke([[T[0], T[1]], [Hd[0], Hd[1]]], 0.12, rgbCss([38, 40, 43]));
    pathStroke([[T[0], T[1] + 0.16], [Hd[0], Hd[1] + 0.16]], 0.28, rgbCss(oreCol), [0.5, 0.25], this.flowPhase * 0.55 * V.feed);
    for (const f of [0.18, 0.5, 0.82]) {
      const x = lerp(T[0], Hd[0], f);
      const y = lerp(T[1], Hd[1], f) - 1.0;
      rect(x - 0.08, 0, x + 0.08, y, rgbCss(C.graphite), null);
    }
    // Mill: pedestals, cones, drum section with charge, bolts riding the shell, gear, drive motor.
    const Mi = LAYOUT.mill;
    for (const px of [-19.07, -8.9]) rect(px - 0.72, 0, px + 0.72, 4.3, rgbCss(C.concrete), line(0.5));
    poly([[Mi.x - Mi.half - 1.1, Mi.y + 1], [Mi.x - Mi.half, Mi.y + Mi.R], [Mi.x - Mi.half, Mi.y - Mi.R], [Mi.x - Mi.half - 1.1, Mi.y - 1]], rgbCss([85, 97, 105]), line(0.5));
    poly([[Mi.x + Mi.half + 1.1, Mi.y + 1], [Mi.x + Mi.half, Mi.y + Mi.R], [Mi.x + Mi.half, Mi.y - Mi.R], [Mi.x + Mi.half + 1.1, Mi.y - 1]], rgbCss([85, 97, 105]), line(0.5));
    rect(Mi.x - Mi.half - 2.1, Mi.y - 1, Mi.x - Mi.half - 1.1, Mi.y + 1, rgbCss(C.steel), line(0.5));
    rect(Mi.x + Mi.half + 1.1, Mi.y - 1, Mi.x + Mi.half + 2.1, Mi.y + 1, rgbCss(C.steel), line(0.5));
    rect(Mi.x - Mi.half, Mi.y - Mi.R, Mi.x + Mi.half, Mi.y + Mi.R, rgbCss([78, 76, 72]), line(0.6), 1.2);
    const sh = chargeShape(chargeLevel(V.millLoad));
    const zc = Mi.cut;
    const yBot = -Math.sqrt(Math.max(0, sh.R * sh.R - zc * zc));
    const yBed = sh.S[1] + ((sh.T[1] - sh.S[1]) * (zc - sh.S[0])) / (sh.T[0] - sh.S[0] || 1);
    rect(Mi.x - Mi.half + 0.1, Mi.y + yBot, Mi.x + Mi.half - 0.1, Mi.y + yBed, rgbCss(oreCol), null);
    const br = mulberry32(0xba12);
    for (let i = 0; i < 40; i++) {
      const x = Mi.x - Mi.half + 0.3 + br() * (Mi.half * 2 - 0.6);
      const ph = (br() + this.drumAngle * 0.25) % 1;
      const y = Mi.y + yBed - 0.1 + Math.sin(ph * Math.PI) * 0.6;
      circle(x, y, 0.19, rgbCss(br() < 0.3 ? [86, 80, 72] : [72, 77, 82]), rgbCss([200, 204, 206], 0.5));
    }
    for (const fx of [-Mi.half, 0, Mi.half]) {
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2 + this.drumAngle;
        if (Math.sin(a) < 0.15) continue;
        circle(Mi.x + fx, Mi.y + Math.cos(a) * (Mi.R + 0.1), 0.07, rgbCss(C.steel), null);
      }
    }
    rect(Mi.gearX - 0.26, Mi.y - 4.0, Mi.gearX + 0.26, Mi.y + 4.0, rgbCss(C.steel), line(0.5));
    rect(-22.2, 6.6, -20.8, 8.0, rgbCss(C.slate), line(0.5));
    rect(-25.2, 0.6, -21.8, 2.9, rgbCss(mixRgb(C.copper, [217, 121, 47], V.drive * 0.55)), line(0.5));
    for (let x = -25.0; x < -22.0; x += 0.25) rect(x, 0.8, x + 0.12, 2.7, rgbCss([138, 72, 38], 0.6), null);
    // Sump with live level, pump with shake and thermal rim.
    const Sp = LAYOUT.sump;
    rect(Sp.x0, Sp.y0, Sp.x1, Sp.y1, rgbCss(C.glass, 0.5), line(0.55));
    rect(Sp.x0 + 0.08, Sp.y0 + 0.08, Sp.x1 - 0.08, Sp.y0 + 0.08 + 3.3 * (0.12 + 0.82 * V.sump), rgbCss(mixRgb([106, 101, 91], [71, 67, 60], V.coarse)), null);
    const P = LAYOUT.pump;
    const a = live ? 0.06 * V.shake : 0;
    const jx = Math.sin(t * 53.1) * a;
    const jy = Math.sin(t * 61.7) * a;
    rect(-6.1, 0, -1.0, 0.35, rgbCss(C.graphite), null);
    const heat = Math.max(V.rim, V.heat);
    rect(P.x - 0.38 + jx, P.y - 0.98 + jy, P.x + 0.38 + jx, P.y + 0.98 + jy, rgbCss(C.slate), rgbCss(mixRgb(C.steel, C.accent, heat)), 1 + 2 * heat);
    rect(-3.45 + jx, P.y - 0.7 + jy, -1.3 + jx, P.y + 0.7 + jy, rgbCss(C.slate), line(0.5));
    const derateCol = V.derated > 0.5 ? C.accent : C.steel;
    rect(-3.7 + jx, P.y - 0.52 * (V.derated > 0.5 ? V.derateFrac : 1) + jy, -3.54 + jx, P.y + 0.52 + jy, rgbCss(derateCol), null);
    pipe(PIPES[0].pts, 0.36, pulpCol, 0.5, 1.2);
    // Flotation cells: pulp, froth band (height and sheen by recovery), launders, motors.
    const F = LAYOUT.flot;
    rect(5.0, 0, 21.7, F.base, rgbCss(C.concrete), line(0.5));
    rect(5.15, F.base, 6.05, 4.85, rgbCss(C.slate), line(0.5));
    const frothCol = mixRgb([172, 166, 151], [196, 138, 66], V.froth);
    for (let i = 0; i < F.n; i++) {
      const x0 = cellX0(i);
      const x1 = x0 + F.w;
      const top = cellTop(i);
      const inter = top - 1.1;
      const frothTop = lerp(inter + 0.15, top + 0.08, 0.1 + 0.86 * V.froth);
      rect(x0, F.base, x1, top, rgbCss(C.glass, 0.35), line(0.55));
      rect(x0 + 0.04, F.base + 0.05, x1 - 0.04, inter, rgbCss([77, 73, 67]), null);
      rect(x0 + 0.04, inter, x1 - 0.04, frothTop, rgbCss(frothCol), null);
      const fr = mulberry32(0xf0 + i);
      for (let j = 0; j < 9; j++) {
        const bx = x0 + 0.15 + fr() * (F.w - 0.3);
        const bub = 0.05 + (1 - V.froth) * 0.08 + fr() * 0.05;
        circle(bx, frothTop - bub * 0.4 + (live ? Math.sin(t * 2 + j) * 0.02 : 0), bub, rgbCss(mixRgb(frothCol, [255, 255, 255], 0.25)), rgbCss(ink, 0.18));
      }
      rect(x0 + 0.65, top + 0.23, x1 - 0.65, top + 0.95, rgbCss(C.copper), line(0.45));
      rect((x0 + x1) / 2 - 0.035, 1.0, (x0 + x1) / 2 + 0.035, top + 0.2, rgbCss(C.steel), null);
      const ia = this.drumAngle * 6 + i;
      rect((x0 + x1) / 2 - 0.46 * Math.abs(Math.cos(ia)), 1.0, (x0 + x1) / 2 + 0.46 * Math.abs(Math.cos(ia)), 1.3, rgbCss([75, 77, 80]), null);
    }
    rect(20.75, 2.4, 21.6, 3.95, rgbCss(C.slate), line(0.5));
    pipe(PIPES[4].pts, 0.34, mixRgb([140, 135, 126], [106, 101, 92], V.coarse * 0.5));
    // Thickener in section: water clarity by copper loss, rake projected as it turns.
    const Th = LAYOUT.thick;
    rect(Th.x - Th.R - 0.35, 0, Th.x + Th.R + 0.35, 0.35, rgbCss(C.concrete), line(0.5));
    const water = mixRgb([109, 130, 125], [138, 124, 92], V.loss);
    rect(Th.x - Th.R, 0.35, Th.x + Th.R, Th.surf, rgbCss(water, 0.88), null);
    poly([[Th.x - Th.R, 0.45], [Th.x - 0.7, 0.12], [Th.x + 0.7, 0.12], [Th.x + Th.R, 0.45], [Th.x + Th.R, 0.35], [Th.x - Th.R, 0.35]], rgbCss([74, 70, 63]), null);
    rect(Th.x - Th.R, 0.35, Th.x + Th.R, 3.3, null, line(0.6), 1.2);
    rect(Th.x - 1.2, 1.9, Th.x + 1.2, 3.75, null, line(0.5));
    const ra = Math.cos(this.rakeAngle) * (Th.R - 0.45);
    pathStroke([[Th.x - ra, 0.75], [Th.x + ra, 0.75]], 0.14, rgbCss(C.graphite));
    pathStroke([[Th.x, 3.3], [Th.x + ra, 3.3]], 0.1, rgbCss(C.graphite));
    rect(Th.x - Th.R - 0.3, 3.6, Th.x + Th.R + 0.3, 4.1, rgbCss(C.slate), null);
    rect(Th.x - 0.85, 4.15, Th.x + 0.85, 5.0, rgbCss(C.slate), line(0.5));
    const loss = mulberry32(0x7a1);
    for (let i = 0; i < Math.round(V.loss * 40); i++) circle(Th.x - Th.R + 0.3 + loss() * (Th.R * 2 - 0.6), 0.6 + loss() * 2.3, 0.05, rgbCss(C.chalco, 0.9), null);

    // Selection / hover brackets.
    const bracket = (thingId, col, lw) => {
      const box = unionBox(this.nodesForThing(thingId).map((n) => this.boxes[n]));
      if (!box) return;
      const [x0, y0] = S(box.min[0] - 0.3, box.max[1] + 0.3);
      const [x1, y1] = S(box.max[0] + 0.3, box.min[1] - 0.3);
      const l = Math.min(14, (x1 - x0) * 0.25, (y1 - y0) * 0.25);
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.beginPath();
      for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
        ctx.moveTo(cx + dx * l, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + dy * l);
      }
      ctx.stroke();
    };
    ctx.restore();

    // Spotlight: a warm-paper veil over the plant with the focused assemblies cut out.
    let dimK = 0;
    for (const v of this.spot.dim.values()) dimK = Math.max(dimK, v);
    if (dimK > 0.002) {
      const top = this.allBox.max[1] + 1.2;
      const [ax, ay] = S(R.x0, top);
      const [bx, byy] = S(R.x1, -0.02);
      ctx.save();
      ctx.beginPath();
      ctx.rect(ax, ay, bx - ax, byy - ay);
      for (const name of this.spot.focus || []) {
        const b = this.boxes[name];
        if (!b) continue;
        const [x0, y0] = S(b.min[0] - 0.5, b.max[1] + 0.5);
        const [x1, y1] = S(b.max[0] + 0.5, b.min[1]);
        ctx.rect(x0, y0, x1 - x0, y1 - y0);
      }
      ctx.fillStyle = rgbCss(hexToRgb(tok['--paper']), 0.62 * dimK);
      ctx.fill('evenodd');
      ctx.restore();
    }

    // Digital Thread crest along the spine (slab front edge in elevation).
    if (this.sweep.on) {
      const Sp = LAYOUT.spine;
      const [x0, yy] = S(Sp.x0, 0.12);
      const [x1] = S(Sp.x1, 0.12);
      const ph = ((performance.now() % 2400) / 2400) * 1.3 - 0.15;
      const cx = lerp(x0, x1, ph);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgbCss(C.brass, 0.45);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, yy);
      ctx.lineTo(x1, yy);
      ctx.stroke();
      const gw = Math.max(24, (x1 - x0) * 0.06);
      const gr = ctx.createLinearGradient(cx - gw, 0, cx + gw, 0);
      gr.addColorStop(0, rgbCss([47, 174, 155], 0));
      gr.addColorStop(0.5, rgbCss([47, 174, 155], 0.95));
      gr.addColorStop(1, rgbCss([47, 174, 155], 0));
      ctx.strokeStyle = gr;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(Math.max(x0, cx - gw), yy);
      ctx.lineTo(Math.min(x1, cx + gw), yy);
      ctx.stroke();
      for (const sx of Sp.stations) {
        const [px] = S(sx, 0.12);
        const lit = Math.exp(-Math.pow((px - cx) / gw, 2));
        ctx.fillStyle = rgbCss(mixRgb(C.brass, [47, 174, 155], lit), 0.6 + 0.4 * lit);
        ctx.beginPath();
        ctx.arc(px, yy, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (this.highlighted && this.highlighted !== this.selected) bracket(this.highlighted, rgbCss([217, 180, 106], 0.9), 1.5);
    if (this.selected) bracket(this.selected, rgbCss(C.brass), 2);
    this._markReady();
  }

  _animating() {
    return !this.reduced;
  }

  dispose() {
    if (this.disposed) return;
    this.disposeBase();
    const c = this.canvas;
    c.removeEventListener('pointerdown', this._onDown);
    c.removeEventListener('pointermove', this._onMove);
    c.removeEventListener('pointerup', this._onUp);
    c.removeEventListener('pointercancel', this._onUp);
    c.removeEventListener('wheel', this._onWheel);
    c.removeEventListener('dblclick', this._onDbl);
    c.removeEventListener('pointerleave', this._onLeave);
    c.remove();
    this.setStageAttr('data-ready', null);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Wraps the active implementation so a lost WebGL context can swap to the drawing in place. */
function makeFacade(holder) {
  holder.hoverSubs = holder.hoverSubs || new Set();
  holder.emit = (info) => {
    for (const cb of [...holder.hoverSubs]) {
      try {
        cb({ ...info });
      } catch (err) {
        debugLog('onHover subscriber failed', err);
      }
    }
  };
  const call = (name) => (...args) => {
    try {
      return holder.impl?.[name]?.(...args);
    } catch (err) {
      debugLog(`stage.${name} failed`, err);
      return undefined;
    }
  };
  return {
    get kind() {
      return holder.impl?.kind || 'canvas2d';
    },
    get model() {
      return holder.impl?.model || 'procedural';
    },
    update: call('update'),
    setCameraPreset: (name, o) => {
      try {
        return Promise.resolve(holder.impl?.setCameraPreset(name, o)).catch(() => undefined);
      } catch {
        return Promise.resolve();
      }
    },
    getCameraPreset: () => holder.impl?.getCameraPreset() ?? null,
    select: call('select'),
    highlight: call('highlight'),
    setPinsVisible: call('setPinsVisible'),
    relayoutPins: call('relayoutPins'),
    setPaused: call('setPaused'),
    resize: call('resize'),
    reframe: call('reframe'),
    renderFrame: call('renderFrame'),
    getBoundNodeNames: () => holder.impl?.getBoundNodeNames() || [],
    getPinAnchors: () => holder.impl?.getPinAnchors() || [],
    pulseCommand: call('pulseCommand'),
    precompile: () => {
      try {
        return Promise.resolve(holder.impl?.precompile()).catch(() => undefined);
      } catch {
        return Promise.resolve();
      }
    },
    prepareAssembly: call('prepareAssembly'),
    playAssemblyReveal: (o) => {
      try {
        return Promise.resolve(holder.impl?.playAssemblyReveal(o)).catch(() => undefined);
      } catch {
        return Promise.resolve();
      }
    },
    setAssemblyProgress: call('setAssemblyProgress'),
    getRevealState: () => holder.impl?.getRevealState() || 'idle',
    setSpotlight: call('setSpotlight'),
    setPinFocus: call('setPinFocus'),
    setDigitalThreadSweep: call('setDigitalThreadSweep'),
    setHovered: call('setHovered'),
    // Subscriptions survive a WebGL -> Canvas2D swap: the facade owns the subscriber list.
    onHover: (cb) => {
      if (typeof cb !== 'function') return () => {};
      holder.hoverSubs.add(cb);
      return () => holder.hoverSubs.delete(cb);
    },
    setIdleDrift: call('setIdleDrift'),
    dispose: () => {
      holder.impl?.dispose();
      holder.impl = null;
    },
  };
}

/** Canvas2D drafting elevation with the same StageController surface. */
export function createCanvas2DStage(options = {}) {
  const holder = { impl: null };
  const opts = { ...options, _hoverSink: (info) => holder.emit?.(info) };
  const stage = new DraftStage(opts);
  if (opts.model === 'glb' || urlParam('model') === 'glb') stage.setStageAttr('data-model-error', 'The Canvas2D drawing cannot display the .glb model');
  else stage.setStageAttr('data-model-error', null);
  if (opts._fallbackNotice) stage.setStatus(stage.tr('stage.renderer.canvas2d'));
  holder.impl = stage;
  return makeFacade(holder);
}

/**
 * Creates the plant stage (contract §5.2). Never rejects: no THREE / no WebGL / a failing
 * scene build falls back to the Canvas2D drawing; a failing `.glb` falls back to the
 * procedural maquette and sets `#km-stage[data-model-error]`.
 */
export async function createStage(options = {}) {
  const holder = { impl: null };
  const opts = { ...options, _hoverSink: (info) => holder.emit?.(info) };
  if (!opts.model && urlParam('model') === 'glb') opts.model = 'glb';
  const forced = opts.renderer === 'canvas2d' || urlParam('renderer') === 'canvas2d';
  const facade = makeFacade(holder);
  const fallback = (notice) => {
    const stage = new DraftStage({ ...opts, snapshot: holder.impl?.snapshot || opts.snapshot });
    if (opts.model === 'glb') stage.setStageAttr('data-model-error', 'The Canvas2D drawing cannot display the .glb model');
    else stage.setStageAttr('data-model-error', null);
    if (notice) stage.setStatus(stage.tr('stage.renderer.canvas2d'));
    return stage;
  };
  const THREE = typeof window !== 'undefined' ? window.THREE : null;
  if (!forced && THREE && typeof THREE.WebGLRenderer === 'function') {
    const probe = probeWebGL();
    if (probe.ok) {
      const stage = new WebGLStage(
        {
          ...opts,
          _onFatal: (s) => {
            // Lost context: replace the WebGL stage with the drawing in place.
            const preset = s.getCameraPreset() || 'overview';
            const sel = s.selected;
            holder.impl = null;
            s.dispose();
            const next = fallback(true);
            holder.impl = next;
            next.setCameraPreset(preset, { animate: false });
            if (sel) next.select(sel);
          },
        },
        THREE,
        probe
      );
      holder.impl = stage;
      try {
        await stage.init();
        return facade;
      } catch (err) {
        debugLog('WebGL stage failed; using the Canvas2D drawing', err);
        try {
          stage.dispose();
        } catch {
          // Partially initialised stage; nothing else to release.
        }
        holder.impl = null;
      }
    }
  }
  holder.impl = fallback(!forced);
  return facade;
}
