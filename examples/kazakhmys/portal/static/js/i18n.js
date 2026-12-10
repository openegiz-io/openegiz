/**
 * RU (default) / ҚАЗ / EN localization for the Shatyrkul showcase portal.
 *
 * Contract: STAGE2B_CONTRACT.md §5.1 (`i18n.js`) and §9.
 *
 * Catalogs are flat JSON maps whose keys carry their namespace prefix
 * (`core.*` shell, `stage.*` cutaway, `map.*` and `tour.*` map/tour).
 *
 *   /i18n/{lang}.json        base catalog, complete for every namespace (always loaded)
 *   /i18n/{ns}.{lang}.json   optional per-module overlay; loaded only for the namespaces
 *                            listed in <meta name="km-i18n-overlays" content="stage,map,tour">
 *                            (so a missing file never produces a 404 console error).
 *                            Overlay keys win over base keys.
 *
 * Lookup order: active language -> RU -> the key itself. No console output unless ?debug=1.
 */

export const LANGS = ['ru', 'kk', 'en'];
export const DEFAULT_LANG = 'ru';
export const STORAGE_KEY = 'openegiz_km_lang';

const LOCALES = { ru: 'ru-RU', kk: 'kk-KZ', en: 'en-GB' };

// Localized unit strings (contract §9). '%' and '°C' stay unchanged.
const UNITS = {
  'kWh/t': { ru: 'кВт·ч/т', kk: 'кВт·сағ/т', en: 'kWh/t' },
  kW: { ru: 'кВт', kk: 'кВт', en: 'kW' },
  MW: { ru: 'МВт', kk: 'МВт', en: 'MW' },
  'µm': { ru: 'мкм', kk: 'мкм', en: 'µm' },
  't/h': { ru: 'т/ч', kk: 'т/сағ', en: 't/h' },
  'm³/h': { ru: 'м³/ч', kk: 'м³/сағ', en: 'm³/h' },
  'g/t': { ru: 'г/т', kk: 'г/т', en: 'g/t' },
  rpm: { ru: 'об/мин', kk: 'айн/мин', en: 'rpm' },
  'mm/s': { ru: 'мм/с', kk: 'мм/с', en: 'mm/s' },
  kPa: { ru: 'кПа', kk: 'кПа', en: 'kPa' },
  h: { ru: 'ч', kk: 'сағ', en: 'h' },
  ms: { ru: 'мс', kk: 'мс', en: 'ms' },
  s: { ru: 'с', kk: 'с', en: 's' },
  min: { ru: 'мин', kk: 'мин', en: 'min' },
  A: { ru: 'А', kk: 'А', en: 'A' },
  '%': { ru: '%', kk: '%', en: '%' },
  '°C': { ru: '°C', kk: '°C', en: '°C' },
};

const NARROW_NBSP = ' ';
const MINUS = '−';

const catalogs = { ru: {}, kk: {}, en: {} };
const loaded = { ru: false, kk: false, en: false };
const inflight = { ru: null, kk: null, en: null };
const listeners = new Set();

let currentLang = DEFAULT_LANG;
let namespaces = ['core', 'stage', 'map', 'tour'];
let overlays = null;
let debug = false;

function readMeta(name) {
  const el = typeof document !== 'undefined' ? document.querySelector(`meta[name="${name}"]`) : null;
  return el ? el.getAttribute('content') || '' : '';
}

function buildTag() {
  return readMeta('km-build') || 'dev';
}

function log(...args) {
  // eslint-disable-next-line no-console
  if (debug) console.debug('[km:i18n]', ...args);
}

function resolveOverlays() {
  if (overlays) return overlays;
  const declared = readMeta('km-i18n-overlays')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  overlays = declared.filter((ns) => ns !== 'core' && namespaces.includes(ns));
  return overlays;
}

async function fetchJson(url) {
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'default' });
    if (!res.ok) {
      log('catalog not available', url, res.status);
      return null;
    }
    const data = await res.json();
    return data && typeof data === 'object' ? data : null;
  } catch (err) {
    log('catalog failed', url, err);
    return null;
  }
}

function loadCatalog(lang) {
  if (!LANGS.includes(lang)) return Promise.resolve({});
  if (loaded[lang]) return Promise.resolve(catalogs[lang]);
  if (!inflight[lang]) {
    const v = encodeURIComponent(buildTag());
    const urls = [`/i18n/${lang}.json?v=${v}`, ...resolveOverlays().map((ns) => `/i18n/${ns}.${lang}.json?v=${v}`)];
    inflight[lang] = Promise.all(urls.map(fetchJson)).then((parts) => {
      const merged = {};
      for (const part of parts) {
        if (part) Object.assign(merged, part);
      }
      catalogs[lang] = merged;
      loaded[lang] = true;
      inflight[lang] = null;
      return merged;
    });
  }
  return inflight[lang];
}

function initialLang() {
  let lang = null;
  try {
    const param = new URLSearchParams(window.location.search).get('lang');
    if (LANGS.includes(param)) lang = param;
  } catch {
    // Ignore malformed URLs.
  }
  if (!lang) {
    try {
      const saved = window.localStorage?.getItem(STORAGE_KEY);
      if (LANGS.includes(saved)) lang = saved;
    } catch {
      // Storage can be blocked (private mode, sandboxed iframe).
    }
  }
  return lang || DEFAULT_LANG;
}

/**
 * Load the catalogs and translate the static DOM.
 * @param {{namespaces?: string[]}} [options]
 * @returns {Promise<string>} active language code
 */
export async function initI18n(options = {}) {
  if (Array.isArray(options.namespaces) && options.namespaces.length) {
    namespaces = options.namespaces.slice();
    overlays = null;
  }
  try {
    debug = new URLSearchParams(window.location.search).get('debug') === '1';
  } catch {
    debug = false;
  }
  currentLang = initialLang();
  const jobs = [loadCatalog(currentLang)];
  if (currentLang !== DEFAULT_LANG) jobs.push(loadCatalog(DEFAULT_LANG));
  await Promise.all(jobs);
  // Warm the remaining language so a switch re-translates instantly.
  for (const lang of LANGS) {
    if (!loaded[lang]) void loadCatalog(lang);
  }
  syncDocumentLang();
  applyTranslations(document);
  return currentLang;
}

export function getLang() {
  return currentLang;
}

export function getLocale(lang = currentLang) {
  return LOCALES[lang] || LOCALES.ru;
}

/**
 * Switch language, persist it and re-translate. Listeners fire after the catalog is ready.
 * @returns {Promise<string>}
 */
export async function setLang(lang) {
  if (!LANGS.includes(lang)) return currentLang;
  try {
    window.localStorage?.setItem(STORAGE_KEY, lang);
  } catch {
    // Ignore storage errors.
  }
  await loadCatalog(lang);
  if (lang === currentLang) {
    syncDocumentLang();
    return currentLang;
  }
  currentLang = lang;
  syncDocumentLang();
  applyTranslations(document);
  for (const fn of Array.from(listeners)) {
    try {
      fn(currentLang);
    } catch (err) {
      log('listener failed', err);
    }
  }
  return currentLang;
}

/** @returns {() => void} unsubscribe */
export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function syncDocumentLang() {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = currentLang;
  for (const btn of document.querySelectorAll('[data-lang-set]')) {
    btn.setAttribute('aria-pressed', btn.getAttribute('data-lang-set') === currentLang ? 'true' : 'false');
  }
}

export function hasKey(key, lang = currentLang) {
  return Object.prototype.hasOwnProperty.call(catalogs[lang] || {}, key);
}

function interpolate(str, vars) {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null ? String(vars[name]) : match,
  );
}

/**
 * Translate a key. Missing key -> RU value -> the key itself.
 * @param {string} key
 * @param {Record<string, string|number>} [vars]  `{name}` placeholders
 */
export function t(key, vars) {
  const own = catalogs[currentLang]?.[key];
  if (typeof own === 'string') return interpolate(own, vars);
  const ru = catalogs[DEFAULT_LANG]?.[key];
  if (typeof ru === 'string') {
    log('missing key, RU fallback', currentLang, key);
    return interpolate(ru, vars);
  }
  log('missing key', key);
  return key;
}

/**
 * Plural-aware lookup: `${baseKey}.one|few|many|other` chosen by Intl.PluralRules.
 * The count is available as `{n}` (already locale-formatted).
 */
export function tn(baseKey, count, vars = {}) {
  let category = 'other';
  try {
    category = new Intl.PluralRules(getLocale()).select(Number(count) || 0);
  } catch {
    category = Number(count) === 1 ? 'one' : 'other';
  }
  const all = { n: formatNumber(count), ...vars };
  const key = `${baseKey}.${category}`;
  if (hasKey(key) || hasKey(key, DEFAULT_LANG)) return t(key, all);
  return t(`${baseKey}.other`, all);
}

/** Pick the active-language entry of a `{ru, kk, en}` names object (meta twin names, scenario labels). */
export function localName(names, fallback = '') {
  if (!names || typeof names !== 'object') return fallback;
  return names[currentLang] || names[DEFAULT_LANG] || names.en || fallback;
}

/**
 * Translate `[data-i18n]` text and `[data-i18n-attr="aria-label:core.y;title:core.z"]` attributes.
 * Elements with element children are skipped for text (wrap the label in its own span).
 */
export function applyTranslations(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const scope = root === document ? document : root;
  const textNodes = Array.from(scope.querySelectorAll('[data-i18n]'));
  if (root !== document && root.matches?.('[data-i18n]')) textNodes.push(root);
  for (const el of textNodes) {
    const key = el.getAttribute('data-i18n');
    if (!key) continue;
    if (el.childElementCount > 0) {
      log('data-i18n on element with children skipped', key);
      continue;
    }
    const value = t(key);
    if (el.textContent !== value) el.textContent = value;
  }
  const attrNodes = Array.from(scope.querySelectorAll('[data-i18n-attr]'));
  if (root !== document && root.matches?.('[data-i18n-attr]')) attrNodes.push(root);
  for (const el of attrNodes) {
    const spec = el.getAttribute('data-i18n-attr') || '';
    for (const pair of spec.split(';')) {
      const idx = pair.indexOf(':');
      if (idx <= 0) continue;
      const attr = pair.slice(0, idx).trim();
      const key = pair.slice(idx + 1).trim();
      if (attr && key) el.setAttribute(attr, t(key));
    }
  }
  if (root === document) syncDocumentLang();
}

function groupInteger(intStr, sep, minDigits) {
  if (intStr.length < minDigits) return intStr;
  let out = '';
  for (let i = 0; i < intStr.length; i += 1) {
    const fromEnd = intStr.length - i;
    out += intStr[i];
    if (fromEnd > 1 && (fromEnd - 1) % 3 === 0) out += sep;
  }
  return out;
}

/**
 * Locale number formatting.
 * ru/kk: ',' decimal, U+202F grouping (5+ digit integers), U+2212 minus.
 * en: '.' decimal, ',' grouping (4+ digits), U+2212 minus.
 * @param {number|null|undefined} value
 * @param {{digits?: number, signed?: boolean}} [opts]
 */
export function formatNumber(value, { digits = 0, signed = false } = {}) {
  const num = typeof value === 'string' ? Number(value) : value;
  if (num == null || !Number.isFinite(num)) return '—';
  const d = Math.max(0, Math.min(6, digits | 0));
  let fixed = Math.abs(num).toFixed(d);
  const isZero = Number(fixed) === 0;
  const negative = num < 0 && !isZero;
  let [intPart, frac] = fixed.split('.');
  const en = currentLang === 'en';
  intPart = groupInteger(intPart, en ? ',' : NARROW_NBSP, en ? 4 : 5);
  fixed = frac ? `${intPart}${en ? '.' : ','}${frac}` : intPart;
  if (negative) return `${MINUS}${fixed}`;
  if (signed && !isZero) return `+${fixed}`;
  return fixed;
}

/** Schema unit string -> localized unit (contract §9). Unknown units pass through. */
export function formatUnit(unitKey) {
  if (!unitKey) return '';
  const entry = UNITS[unitKey];
  return entry ? entry[currentLang] || entry.ru : unitKey;
}

/** Joiner between a figure and its unit: narrow no-break space, except EN '%'. */
export function unitJoiner(unitKey) {
  if (!unitKey) return '';
  if (unitKey === '%' && currentLang === 'en') return '';
  return NARROW_NBSP;
}

/** `88,6 %` / `124 мкм` / `—` */
export function formatValue(value, unitKey, opts = {}) {
  const num = formatNumber(value, opts);
  if (num === '—' || !unitKey) return num;
  return `${num}${unitJoiner(unitKey)}${formatUnit(unitKey)}`;
}

/** Wall-clock `HH:MM:SS` (24 h) for an ISO timestamp or Date. */
export function formatClock(ts) {
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Compact duration: `2 мин 22 с` / `45 с` / `1 ч 05 мин`. */
export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const u = (k) => formatUnit(k);
  if (h > 0) return `${h}${NARROW_NBSP}${u('h')} ${String(m).padStart(2, '0')}${NARROW_NBSP}${u('min')}`;
  if (m > 0) return `${m}${NARROW_NBSP}${u('min')} ${String(sec).padStart(2, '0')}${NARROW_NBSP}${u('s')}`;
  return `${sec}${NARROW_NBSP}${u('s')}`;
}

/** Simulated-time clock `T+00:30:42` for engine seconds. */
export function formatSimTime(tS) {
  const s = Math.max(0, Math.floor(Number(tS) || 0));
  const pad = (n) => String(n).padStart(2, '0');
  return `T+${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
