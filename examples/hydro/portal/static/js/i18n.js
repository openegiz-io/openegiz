/**
 * KZ / RU / EN localization engine for OpenEgiz Hydro Portal (Kazakh by default).
 */

const SUPPORTED_LANGS = ['kz', 'ru', 'en'];
const HTML_LANG_MAP = { kz: 'kk', ru: 'ru', en: 'en' };
const catalogs = { kz: {}, ru: {}, en: {} };
const loaded = { kz: false, ru: false, en: false };
const inflight = { kz: null, ru: null, en: null };
let currentLang = 'kz';
const listeners = new Set();

const I18N_ASSET_VERSION = '20261205-3';

function loadCatalog(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) return Promise.resolve({});
  if (loaded[lang]) return Promise.resolve(catalogs[lang]);
  if (!inflight[lang]) {
    inflight[lang] = fetch(`/i18n/${lang}.json?v=${I18N_ASSET_VERSION}`)
      .then((res) => res.json())
      .then((data) => {
        catalogs[lang] = data;
        loaded[lang] = true;
        return data;
      })
      .catch(() => catalogs[lang]);
  }
  return inflight[lang];
}

export async function initI18n() {
  try {
    const saved = window.localStorage?.getItem('openegiz_hydro_lang');
    if (SUPPORTED_LANGS.includes(saved)) {
      currentLang = saved;
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }

  // Load the active language first for fastest first paint; warm alternates in the background.
  await loadCatalog(currentLang);
  for (const lang of SUPPORTED_LANGS) {
    if (lang !== currentLang) void loadCatalog(lang);
  }

  document.documentElement.lang = HTML_LANG_MAP[currentLang] || 'kk';
  applyTranslations();
  return currentLang;
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) return;
  currentLang = lang;
  try {
    window.localStorage?.setItem('openegiz_hydro_lang', lang);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  document.documentElement.lang = HTML_LANG_MAP[lang] || 'kk';
  const finish = () => {
    if (currentLang !== lang) return;
    applyTranslations();
    for (const fn of listeners) {
      fn(currentLang);
    }
  };
  if (loaded[lang]) {
    finish();
  } else {
    void loadCatalog(lang).then(finish);
  }
}

export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key, vars = null) {
  const dict = catalogs[currentLang] || catalogs.en;
  let text = dict[key] ?? catalogs.en[key] ?? catalogs.kz[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) {
      const value = t(key);
      if (value !== key || !el.textContent.trim()) {
        el.textContent = value;
      }
    }
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
}

/** Plural-aware lookup: uses `${base}_one` for n === 1 and `${base}_many` otherwise. */
export function tn(base, n, vars = {}) {
  return t(Number(n) === 1 ? `${base}_one` : `${base}_many`, { n, ...vars });
}
