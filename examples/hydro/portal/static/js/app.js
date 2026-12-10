/**
 * OpenEgiz Hydro Portal main controller and public extension API (#88, #89, #90).
 *
 * Atlas information architecture (progressive disclosure):
 *   Layer 0  full-bleed map + four quiet floating controls (filters/objective, camera,
 *            result summary/top rivers, layers & legend)
 *   Layer 1  filter sheet, opened on demand and collapsed whenever a passport opens
 *   Layer 2  Site Passport inspector and longitudinal river profile drawer, opened on selection
 */

import {
  buildExportUrl,
  getBackboneProfile,
  getBackbones,
  getPlantPassport,
  getSitePassport,
  getSites,
  getSummary,
} from './api.js';
import { initI18n, onLangChange, setLang, t, tn } from './i18n.js';
import { getNationalCamera, HydroMap } from './map.js';
import { basinShort, formatNumber, HydroPassport } from './passport.js';
import { HydroCadProfile } from './profile.js';
import { HydroTour } from './tour.js';
import { initValidationAndSwot } from './validation.js';
import { computeWhatIfClient } from './whatif.js';

const FILTER_FIELDS = [
  ['filter-basin', 'basin', ''],
  ['filter-min-power', 'min_power_mw', ''],
  ['filter-min-head', 'min_head_m', ''],
  ['filter-max-head', 'max_head_m', ''],
  ['filter-max-lcoe', 'max_lcoe', ''],
  ['filter-risk', 'risk_class', ''],
  ['filter-max-grid', 'max_grid_km', ''],
  ['filter-protected', 'protected_filter', 'all'],
  ['filter-swot-visibility', 'swot_visibility', ''],
  ['filter-sort', 'sort_by', 'energy_desc'],
];

const LAYER_TOGGLES = [
  ['toggle-terrain', 'showTerrain'],
  ['toggle-rivers', 'showRivers'],
  ['toggle-cascades', 'showCascades'],
  ['toggle-curtains', 'showCurtains'],
  ['toggle-existing', 'showExisting'],
  ['toggle-excluded', 'showExcluded'],
  ['toggle-swot-reaches', 'showSwotReaches'],
  ['toggle-blind-zones', 'showBlindZones'],
  ['toggle-ctx-hv-lines', 'showCtxHvLines'],
  ['toggle-ctx-substations', 'showCtxSubstations'],
  ['toggle-ctx-protected', 'showCtxProtected'],
];

const CAMERA_PRESETS = {
  'btn-cam-kz': () => getNationalCamera(),
  // Sweeps across the Zailiyskiy Alatau & Zhetysu mountain gorges where dense high-head 3D columns rise over steep terrain.
  'btn-cam-tianshan': { lon: 79.35, lat: 44.35, zoom: 7.45, pitch: 58, bearing: 155 },
  // Looks north-east up the Bukhtarma reservoir arm into the Altai valleys.
  'btn-cam-altai': { lon: 84.6, lat: 49.35, zoom: 8.0, pitch: 58, bearing: 35 },
};

const PRELOADER_STAGE_ORDER = ['atlas', 'rivers', 'sites', 'scene'];
const PRELOADER_HARD_TIMEOUT_MS = 6500;
const PRELOADER_MIN_DISPLAY_MS = 1500;

function createPreloaderController() {
  const el = document.getElementById('cinema-preloader');
  const fillEl = document.getElementById('preloader-bar-fill');
  const stageEls = new Map();
  el?.querySelectorAll('.preloader-stage[data-stage]').forEach((li) => {
    stageEls.set(li.dataset.stage, li);
  });
  const done = new Set();
  const startedAt = performance.now();
  let lifted = false;

  const render = () => {
    if (!el) return;
    let passed = 0;
    let activeMarked = false;
    for (const key of PRELOADER_STAGE_ORDER) {
      const li = stageEls.get(key);
      const isDone = done.has(key);
      if (isDone) passed += 1;
      if (li) {
        li.classList.toggle('is-done', isDone);
        if (!isDone && !activeMarked) {
          li.classList.add('is-active');
          activeMarked = true;
        } else {
          li.classList.remove('is-active');
        }
      }
    }
    if (fillEl) {
      const ratio = Math.max(0.1, passed / PRELOADER_STAGE_ORDER.length);
      fillEl.style.transform = `scaleX(${ratio})`;
    }
  };

  const markDone = (stage) => {
    if (!PRELOADER_STAGE_ORDER.includes(stage)) return;
    done.add(stage);
    render();
  };

  const lift = async ({ onLift } = {}) => {
    if (lifted) return;
    lifted = true;
    for (const key of PRELOADER_STAGE_ORDER) done.add(key);
    render();
    const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const noTour = new URLSearchParams(window.location.search).get('notour') === '1';
    const minWait = reduced || noTour ? 120 : PRELOADER_MIN_DISPLAY_MS;
    const remain = Math.max(0, minWait - (performance.now() - startedAt));
    if (remain > 0) await new Promise((r) => window.setTimeout(r, remain));
    if (el) {
      el.classList.add('is-lifting');
      el.setAttribute('aria-hidden', 'true');
    }
    document.body.dataset.curtainLifted = 'true';
    onLift?.();
    window.setTimeout(() => {
      el?.classList.add('is-gone');
    }, reduced ? 160 : 680);
  };

  render();
  // The tagline stays hidden until its translation is applied and Plex Sans is ready, so neither the
  // i18n swap nor the font swap can move text on the curtain (keeps CLS at 0).
  const revealTagline = () => {
    const tag = document.getElementById('preloader-tagline');
    if (!tag || tag.classList.contains('is-set')) return;
    const show = () => tag.classList.add('is-set');
    const fontReady = document.fonts?.load?.('500 16px "IBM Plex Sans"', tag.textContent || 'OpenEgiz');
    if (!fontReady) {
      show();
      return;
    }
    Promise.race([fontReady, new Promise((r) => window.setTimeout(r, 700))]).then(show, show);
  };
  return { markDone, lift, revealTagline, isLifted: () => lifted };
}

const BASEMAP_OPTIONS = ['relief', 'topo', 'satellite'];
const BASEMAP_STORAGE_KEY = 'openegiz_hydro_basemap';
/** Gap between the cursor and the hover tooltip, and the minimum margin to the map edge (px). */
const TOOLTIP_OFFSET = 14;
const TOOLTIP_MARGIN = 8;

function readStoredBasemap() {
  try {
    const v = window.localStorage?.getItem(BASEMAP_STORAGE_KEY);
    return BASEMAP_OPTIONS.includes(v) ? v : null;
  } catch {
    return null;
  }
}

function storeBasemap(name) {
  try {
    window.localStorage?.setItem(BASEMAP_STORAGE_KEY, name);
  } catch {
    // Storage may be blocked (private mode); the choice then lasts for this page only.
  }
}

const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/** 2314.4 -> "2 314" (no-break space grouping, as on survey sheets). */
function fmtGrouped(n) {
  return formatNumber(Math.round(Number(n)), 0);
}

function fmtFixed(n, digits) {
  return formatNumber(Number(n), digits);
}

function fmtCoord(value, posKey, negKey) {
  return `${Math.abs(value).toFixed(4)}° ${t(value >= 0 ? posKey : negKey)}`;
}

function fmtPlantStatus(status) {
  const s = Number(status);
  if (s === 1) return t('status.operational');
  if (s === 2) return t('status.planned');
  if (s === 3) return t('status.retired');
  return t('status.missing');
}

const state = {
  summary: null,
  filters: {
    profile: 'max_sustainable_energy',
    basin: '',
    min_power_mw: '',
    min_head_m: '',
    max_head_m: '',
    max_lcoe: '',
    risk_class: '',
    max_grid_km: '',
    protected_filter: 'all',
    swot_visibility: '',
    sort_by: 'energy_desc',
    strict_only: false,
  },
  backbones: [],
  topSites: [],
  popoverTab: 'rivers',
  activeBackboneId: null,
  activeBackboneProfile: null,
  selectedPassport: null,
  lastSitesResp: null,
  activeView: 'atlas',
};

const stateListeners = new Set();
const topViewRenderers = new Map();
const $ = (id) => document.getElementById(id);

function notifyState() {
  for (const fn of stateListeners) {
    fn(state);
  }
}

function fmtInt(n) {
  return formatNumber(Number(n || 0), 0);
}

function updateSummary() {
  const resp = state.lastSitesResp;
  if (!resp) return;
  const mw = Number(resp.total_power_mw || 0);
  const gwh = Number(resp.total_annual_energy_gwh || 0);
  const power = mw >= 1000 ? `${(mw / 1000).toFixed(1)} ${t('unit.gw')}` : `${mw.toFixed(0)} ${t('unit.mw')}`;
  const energy =
    gwh >= 1000 ? `${(gwh / 1000).toFixed(1)} ${t('unit.twh_yr')}` : `${gwh.toFixed(0)} ${t('unit.gwh_yr')}`;
  const line = `${tn('atlas.sites', resp.total_matching, { n: fmtInt(resp.total_matching) })} · ${power} · ${energy}`;
  $('atlas-summary').textContent = line;
  const funnelEl = $('filter-funnel-summary');
  if (funnelEl) funnelEl.textContent = line;
}

function updateExportLinks() {
  const csvBtn = $('btn-export-csv');
  const gjBtn = $('btn-export-geojson');
  if (csvBtn) csvBtn.href = buildExportUrl('csv', state.filters);
  if (gjBtn) gjBtn.href = buildExportUrl('geojson', state.filters);
}

function activeFilterCount() {
  return FILTER_FIELDS.filter(([, key, def]) => {
    const v = state.filters[key];
    return v !== def && v !== '' && v !== null && v !== undefined;
  }).length;
}

function updateFilterCount() {
  const n = activeFilterCount();
  const badge = $('filter-count');
  badge.textContent = n > 0 ? String(n) : '';
  badge.classList.toggle('hidden', n === 0);
  $('btn-filters').classList.toggle('has-active', n > 0);
}

/** Floating Atlas panels are mutually exclusive: opening one closes the others. */
const floatingPanels = new Set();

/**
 * Small disclosure controller: a trigger button toggles a panel, keeps aria-expanded in sync,
 * and (for light-dismiss popovers) closes on outside click.
 */
function createDisclosure(trigger, panel, { lightDismiss = true, onChange = null } = {}) {
  const ctl = {
    isOpen: () => !panel.classList.contains('hidden'),
    set(open) {
      if (open === ctl.isOpen()) return;
      if (open) {
        for (const other of floatingPanels) if (other !== ctl) other.close();
      }
      panel.classList.toggle('hidden', !open);
      trigger.setAttribute('aria-expanded', String(open));
      onChange?.(open);
    },
    open: () => ctl.set(true),
    close: () => ctl.set(false),
    toggle: () => ctl.set(!ctl.isOpen()),
  };
  floatingPanels.add(ctl);
  trigger.addEventListener('click', () => ctl.toggle());
  if (lightDismiss) {
    document.addEventListener('pointerdown', (ev) => {
      if (ctl.isOpen() && !panel.contains(ev.target) && !trigger.contains(ev.target)) ctl.close();
    });
  }
  return ctl;
}

const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;

const PAGE_TITLES = {
  kz: 'OpenEgiz Hydro — Қазақстан гидроэнергетика атласы',
  ru: 'OpenEgiz Hydro — Атлас гидроэнергетики Казахстана',
  en: 'OpenEgiz Hydro — Kazakhstan Hydropower Atlas',
};

async function bootstrap() {
  const preloader = createPreloaderController();
  const initialLang = await initI18n();
  preloader.revealTagline();
  const syncLangButtons = (lang) => {
    document.querySelectorAll('.lang-btn').forEach((b) => {
      const on = b.dataset.lang === lang;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.title = PAGE_TITLES[lang] || PAGE_TITLES.kz;
  };
  syncLangButtons(initialLang);
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLang(btn.dataset.lang);
      syncLangButtons(btn.dataset.lang);
    });
  });

  state.summary = await getSummary();

  const atlasEl = $('view-atlas');
  const cadEl = $('cad-plane');
  const drawerEl = $('passport-drawer');
  let hydroMap = null;
  let cadProfile = null;
  let passport = null;

  // ---- Floating disclosures -------------------------------------------------
  const closeSecondarySheetsOnMobile = () => {
    if (!isMobileViewport()) return;
    if (passport?.isOpen()) passport.close();
    if (!cadEl.classList.contains('hidden')) setCadOpen(false);
  };
  const filterSheet = createDisclosure($('btn-filters'), $('filter-sheet'), {
    lightDismiss: false,
    onChange: (open) => {
      if (open) closeSecondarySheetsOnMobile();
      atlasEl.classList.toggle('filters-open', open);
      if (open && !isMobileViewport()) $('filter-basin').focus({ preventScroll: true });
    },
  });
  const riversPopover = createDisclosure($('btn-rivers'), $('rivers-popover'), {
    onChange: (open) => {
      if (open) closeSecondarySheetsOnMobile();
      atlasEl.classList.toggle('rivers-open', open);
    },
  });
  const layersPopover = createDisclosure($('btn-layers'), $('layers-popover'), {
    onChange: (open) => {
      if (open) closeSecondarySheetsOnMobile();
      atlasEl.classList.toggle('layers-open', open);
    },
  });
  const disclosures = [
    [layersPopover, $('btn-layers')],
    [riversPopover, $('btn-rivers')],
    [filterSheet, $('btn-filters')],
  ];
  $('btn-close-filters').addEventListener('click', () => {
    filterSheet.close();
    $('btn-filters').focus();
  });
  $('btn-close-rivers')?.addEventListener('click', () => {
    riversPopover.close();
    $('btn-rivers').focus();
  });
  $('btn-close-layers')?.addEventListener('click', () => {
    layersPopover.close();
    $('btn-layers').focus();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    for (const [ctl, trigger] of disclosures) {
      if (ctl.isOpen()) {
        ctl.close();
        trigger.focus();
        ev.preventDefault();
        return;
      }
    }
  });

  // ---- Layer 2: river profile drawer ---------------------------------------
  function setCadOpen(open) {
    if (open && isMobileViewport()) {
      for (const [ctl] of disclosures) ctl.close();
      if (passport?.isOpen()) passport.close();
    }
    cadEl.classList.toggle('hidden', !open);
    atlasEl.classList.toggle('cad-open', open);
    passport?.setProfileOpen(open);
    const cadPad = open
      ? isMobileViewport()
        ? Math.min(cadEl.offsetHeight, Math.round(window.innerHeight * 0.4))
        : cadEl.offsetHeight
      : 0;
    hydroMap?.setPadding({ bottom: cadPad });
    if (open) {
      window.requestAnimationFrame(() => cadProfile.render());
    } else {
      state.activeBackboneId = null;
      state.activeBackboneProfile = null;
      hydroMap?.setActiveBackbone(null);
      renderBackboneList();
    }
  }
  $('btn-close-cad').addEventListener('click', () => setCadOpen(false));

  function renderBackboneList() {
    const container = $('backbone-list');
    container.innerHTML = '';
    if (!state.backbones.length) {
      const empty = document.createElement('p');
      empty.className = 'popover-empty';
      empty.textContent = t('filter.no_backbones');
      container.appendChild(empty);
      return;
    }
    for (const bb of state.backbones) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `backbone-item${bb.backbone_id === state.activeBackboneId ? ' active' : ''}`;
      const main = document.createElement('span');
      main.className = 'backbone-item-main';
      main.textContent = t('filter.backbone_item', {
        basin: basinShort(bb.basin_code),
        length: fmtInt(Math.round(bb.total_length_km)),
      });
      const ref = document.createElement('span');
      ref.className = 'backbone-item-ref';
      ref.translate = false;
      ref.textContent = `#${bb.backbone_id}`;
      const sub = document.createElement('span');
      sub.className = 'backbone-item-sub';
      sub.textContent = `${tn('atlas.sites', bb.site_count, { n: fmtInt(bb.site_count) })} · ${bb.total_power_mw.toFixed(0)} ${t('unit.mw')} · ${fmtInt(Math.round(bb.total_annual_energy_gwh))} ${t('unit.gwh_yr')}`;
      btn.append(main, ref, sub);
      btn.addEventListener('click', () => {
        riversPopover.close();
        selectBackbone(bb.backbone_id, { fly: bb });
      });
      container.appendChild(btn);
    }
  }

  function protectedStatusLabel(status) {
    if (status === 'overlap') return { text: t('siting.protected_overlap_short'), tone: 'ochre-solid' };
    if (status === 'within_5km') return { text: t('siting.protected_within_5km_short'), tone: 'ochre' };
    return { text: t('siting.protected_none_short'), tone: 'neutral' };
  }

  function renderTopSitesList() {
    const container = $('top-sites-list');
    if (!container) return;
    container.innerHTML = '';
    if (!state.topSites.length) {
      const empty = document.createElement('p');
      empty.className = 'popover-empty';
      empty.textContent = t('siting.no_sites');
      container.appendChild(empty);
      return;
    }
    state.topSites.forEach((site, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `backbone-item top-site-item${site.site_id === state.selectedPassport?.site_id ? ' active' : ''}`;
      btn.dataset.siteId = site.site_id;

      const main = document.createElement('span');
      main.className = 'backbone-item-main';
      main.textContent = t('passport.site_title', {
        basin: basinShort(site.basin_code),
        mw: fmtFixed(site.power_mw, 1),
      });

      const ref = document.createElement('span');
      ref.className = 'backbone-item-ref';
      ref.translate = false;
      ref.textContent = `#${idx + 1}`;

      const sub = document.createElement('span');
      sub.className = 'backbone-item-sub';
      const gwh = Number(site.annual_energy_gwh || 0);
      const parts = [
        `${fmtFixed(gwh, gwh < 100 ? 1 : 0)} ${t('unit.gwh_yr')}`,
        `${fmtFixed(site.lcoe_usd_mwh, 1)} ${t('unit.usd_mwh')}`,
      ];
      if (isNum(site.dist_hv_line_km)) {
        parts.push(`${t('siting.grid_short')} ${fmtFixed(site.dist_hv_line_km, 1)} ${t('unit.km')}`);
      }
      sub.textContent = parts.join(' · ');

      btn.append(main, ref, sub);

      if (site.protected_status) {
        const badgeRow = document.createElement('span');
        badgeRow.className = 'top-site-badges';
        const st = protectedStatusLabel(site.protected_status);
        const chip = document.createElement('span');
        chip.className = `status-badge ${st.tone}`;
        chip.textContent = st.text;
        badgeRow.appendChild(chip);
        btn.appendChild(badgeRow);
      }

      btn.addEventListener('click', () => {
        riversPopover.close();
        selectSite(site.site_id, { fly: true }).catch(warnSelect);
      });
      container.appendChild(btn);
    });
  }

  function setPopoverTab(tabName) {
    state.popoverTab = tabName === 'sites' ? 'sites' : 'rivers';
    const isSites = state.popoverTab === 'sites';
    $('tab-popover-rivers')?.classList.toggle('active', !isSites);
    $('tab-popover-rivers')?.setAttribute('aria-selected', String(!isSites));
    $('tab-popover-sites')?.classList.toggle('active', isSites);
    $('tab-popover-sites')?.setAttribute('aria-selected', String(isSites));
    $('backbone-list')?.classList.toggle('hidden', isSites);
    $('top-sites-list')?.classList.toggle('hidden', !isSites);
  }
  $('tab-popover-rivers')?.addEventListener('click', () => setPopoverTab('rivers'));
  $('tab-popover-sites')?.addEventListener('click', () => setPopoverTab('sites'));

  async function selectBackbone(backboneId, { fly = null, open = true } = {}) {
    state.activeBackboneId = backboneId;
    const prof = await getBackboneProfile(backboneId, state.filters.profile);
    if (state.activeBackboneId !== backboneId) return;
    state.activeBackboneProfile = prof;
    hydroMap.setActiveBackbone(prof);
    cadProfile.setProfile(prof, state.selectedPassport?.site_id || null);
    if (open) setCadOpen(true);
    renderBackboneList();
    if (fly) {
      hydroMap.flyTo({
        lon: fly.center_lon ?? prof.center_lon,
        lat: fly.center_lat ?? prof.center_lat,
        zoom: 8.6,
        pitch: 52,
        bearing: -18,
      });
    }
    notifyState();
  }

  const warnSelect = (err) => console.warn('Hydro selection failed:', err);

  async function selectSite(siteId, { fly = true } = {}) {
    dismissHover();
    const data = await getSitePassport(siteId);
    state.selectedPassport = data;
    hydroMap.setFocusedSite(siteId);
    passport.open(data);
    if (fly) passport.focusOnMap({ close: false });
    if (!cadEl.classList.contains('hidden')) {
      if (data.backbone_id !== state.activeBackboneId) {
        await selectBackbone(data.backbone_id);
      } else {
        cadProfile.setSelectedSite(siteId);
      }
    }
    notifyState();
  }

  async function selectPlant(featureId, { fly = true } = {}) {
    dismissHover();
    const data = await getPlantPassport(featureId);
    state.selectedPassport = data;
    hydroMap.setFocusedSite(null);
    passport.open(data);
    if (fly) passport.focusOnMap({ close: false });
    cadProfile.setSelectedSite(null);
    notifyState();
  }

  // ---- Map telemetry (cursor position, ground elevation, scale ruler) -------
  const teleLat = $('tele-lat');
  const teleLon = $('tele-lon');
  const teleElev = $('tele-elev');
  const telemetryEl = $('map-telemetry');
  let lastCursor = null;
  let lastScale = null;

  function renderCursor() {
    const c = lastCursor;
    if (!c || !isNum(c.lat) || !isNum(c.lon)) {
      teleLat.textContent = '—';
      teleLon.textContent = '—';
      teleElev.textContent = '—';
      telemetryEl.title = t('atlas.tele_idle');
      return;
    }
    telemetryEl.removeAttribute('title');
    teleLat.textContent = fmtCoord(Number(c.lat), 'atlas.tele_north', 'atlas.tele_south');
    teleLon.textContent = fmtCoord(Number(c.lon), 'atlas.tele_east', 'atlas.tele_west');
    teleElev.textContent = isNum(c.elevation_m) ? `${fmtGrouped(c.elevation_m)} ${t('unit.m')}` : '—';
  }

  function renderScale() {
    const s = lastScale;
    const rule = $('map-scale-rule');
    const label = $('map-scale-label');
    if (!s || !isNum(s.distance_m) || !isNum(s.width_px)) {
      label.textContent = '—';
      return;
    }
    rule.style.width = `${Math.max(8, Math.round(Number(s.width_px)))}px`;
    const d = Number(s.distance_m);
    label.textContent = d >= 1000 ? `${fmtGrouped(d / 1000)} ${t('unit.km')}` : `${fmtGrouped(d)} ${t('unit.m')}`;
  }

  // ---- Map hover tooltip -----------------------------------------------------
  const mapCanvasEl = $('map-canvas');
  const tooltipEl = $('map-hover-tooltip');
  let lastHover = null;
  let mapDragging = false;
  // True while the camera flies programmatically: features slide under a still cursor, so a
  // tooltip anchored to the last pointer position would point at the wrong place.
  let mapFlying = false;
  // Feature whose tooltip was dismissed by a selection; it stays quiet until the pointer leaves it.
  let dismissedHoverKey = null;

  function hideTooltip() {
    tooltipEl.classList.add('hidden');
    tooltipEl.removeAttribute('data-kind');
  }

  const hoverKey = (info) => (info ? `${info.kind}:${info.id}` : null);

  /** Drop the hover tooltip for good (selection, passport open, flight start). */
  function dismissHover() {
    if (lastHover) dismissedHoverKey = hoverKey(lastHover);
    lastHover = null;
    hideTooltip();
  }

  function tooltipRows(info) {
    const p = info.props || {};
    const rows = [];
    const add = (key, value) => rows.push([t(key), value]);
    if (info.kind === 'beacon') {
      add('beacon.sites', fmtGrouped(p.site_count || 0));
      if (isNum(p.total_power_mw)) add('beacon.capacity', `${fmtFixed(p.total_power_mw, 1)} ${t('unit.mw')}`);
      if (isNum(p.total_annual_energy_gwh)) add('beacon.energy', `${fmtFixed(p.total_annual_energy_gwh, 0)} ${t('unit.gwh_yr')}`);
      if (isNum(p.max_head_m)) add('beacon.max_head', `${fmtGrouped(p.max_head_m)} ${t('unit.m')}`);
      return rows;
    }
    if (info.kind === 'plant') {
      add('atlas.hover_capacity', isNum(p.design_capacity_mw) ? `${fmtFixed(p.design_capacity_mw, 1)} ${t('unit.mw')}` : t('status.missing'));
      add('atlas.hover_status', fmtPlantStatus(p.status ?? p.operational_status));
      return rows;
    }
    if (info.kind === 'ctx_hv_line') {
      if (isNum(p.voltage_kv)) add('siting.hover_voltage', `${fmtGrouped(p.voltage_kv)} ${t('unit.kv')}`);
      if (p.operator) add('field.operator', String(p.operator));
      return rows;
    }
    if (info.kind === 'ctx_substation') {
      if (isNum(p.voltage_kv)) add('siting.hover_voltage', `${fmtGrouped(p.voltage_kv)} ${t('unit.kv')}`);
      if (p.operator) add('field.operator', String(p.operator));
      return rows;
    }
    if (info.kind === 'ctx_protected') {
      if (p.iucn_cat || p.protect_class) {
        add('siting.hover_iucn', String(p.iucn_cat || p.protect_class));
      }
      return rows;
    }
    add('atlas.hover_head', isNum(p.net_head_m) ? `${fmtGrouped(p.net_head_m)} ${t('unit.m')}` : t('status.missing'));
    add('atlas.hover_power', isNum(p.power_mw) ? `${fmtFixed(p.power_mw, 1)} ${t('unit.mw')}` : t('status.missing'));
    if (isNum(p.annual_energy_gwh)) {
      const gwh = Number(p.annual_energy_gwh);
      add('atlas.hover_energy', `${fmtFixed(gwh, gwh < 100 ? 1 : 0)} ${t('unit.gwh_yr')}`);
    }
    if (isNum(p.lcoe_usd_mwh)) add('atlas.hover_lcoe', `${fmtFixed(p.lcoe_usd_mwh, 1)} ${t('unit.usd_mwh')}`);
    return rows;
  }

  function tooltipTitle(info) {
    const p = info.props || {};
    if (info.kind === 'beacon') {
      return p.basin_code ? basinShort(p.basin_code) : t('beacon.kind');
    }
    if (info.kind === 'plant') return p.name || p.alt_name || info.id || t('atlas.hover_plant');
    if (info.kind === 'ctx_hv_line') {
      return p.name || (isNum(p.voltage_kv) ? `${fmtGrouped(p.voltage_kv)} ${t('unit.kv')}` : t('siting.layer_hv_lines'));
    }
    if (info.kind === 'ctx_substation') {
      return p.name || t('siting.layer_substations');
    }
    if (info.kind === 'ctx_protected') {
      return p.name_kk || p.name_ru || p.name || t('siting.layer_protected');
    }
    // Same heading the Site Passport uses for a candidate site.
    if (p.basin_code && isNum(p.power_mw)) {
      return t('passport.site_title', { basin: basinShort(p.basin_code), mw: fmtFixed(p.power_mw, 1) });
    }
    if (p.basin_code && isNum(p.net_head_m)) {
      return `${basinShort(p.basin_code)} · ${fmtGrouped(p.net_head_m)} ${t('unit.m')}`;
    }
    return t('atlas.hover_site');
  }

  function tooltipKindText(kindName) {
    if (kindName === 'beacon') return t('beacon.kind');
    if (kindName === 'plant') return t('atlas.hover_plant');
    if (kindName === 'ctx_hv_line') return t('siting.layer_hv_lines');
    if (kindName === 'ctx_substation') return t('siting.layer_substations');
    if (kindName === 'ctx_protected') return t('siting.layer_protected');
    return t('atlas.hover_site');
  }

  function renderTooltip() {
    const info = lastHover;
    if (!info || mapDragging || mapFlying || state.activeView !== 'atlas' || isMobileViewport()) {
      hideTooltip();
      return;
    }
    tooltipEl.replaceChildren();
    const kind = document.createElement('span');
    kind.className = 'tip-kind';
    kind.textContent = tooltipKindText(info.kind);
    const title = document.createElement('strong');
    title.className = 'tip-title';
    title.textContent = tooltipTitle(info);
    const grid = document.createElement('dl');
    grid.className = 'tip-grid';
    const rows = tooltipRows(info);
    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      grid.append(dt, dd);
    }
    const hint = document.createElement('span');
    hint.className = 'tip-hint';
    const isOsmCtx = info.kind === 'ctx_hv_line' || info.kind === 'ctx_substation' || info.kind === 'ctx_protected';
    hint.textContent =
      info.kind === 'beacon'
        ? t('beacon.click_zoom')
        : isOsmCtx
          ? t('siting.osm_attribution')
          : t('atlas.hover_open');
    // Title first; the kind reads as a meta line beneath it, never as a label above the heading.
    if (rows.length > 0) tooltipEl.append(title, kind, grid, hint);
    else tooltipEl.append(title, kind, hint);
    tooltipEl.dataset.kind = info.kind;
    tooltipEl.classList.remove('hidden');
    positionTooltip(info);
  }

  function positionTooltip(info) {
    // Hover coordinates are relative to the map container; the tooltip lives in the atlas view.
    const atlasRect = atlasEl.getBoundingClientRect();
    const mapRect = mapCanvasEl.getBoundingClientRect();
    const ox = mapRect.left - atlasRect.left;
    const oy = mapRect.top - atlasRect.top;
    const w = tooltipEl.offsetWidth;
    const h = tooltipEl.offsetHeight;
    // Keep clear of the passport drawer when it is open.
    const rightEdge = atlasEl.classList.contains('passport-open') ? drawerEl.getBoundingClientRect().left - mapRect.left : mapRect.width;
    let x = info.x + TOOLTIP_OFFSET;
    let y = info.y + TOOLTIP_OFFSET;
    if (x + w > rightEdge - TOOLTIP_MARGIN) x = info.x - TOOLTIP_OFFSET - w;
    if (y + h > mapRect.height - TOOLTIP_MARGIN) y = info.y - TOOLTIP_OFFSET - h;
    x = Math.max(TOOLTIP_MARGIN, Math.min(x, rightEdge - w - TOOLTIP_MARGIN));
    y = Math.max(TOOLTIP_MARGIN, Math.min(y, mapRect.height - h - TOOLTIP_MARGIN));
    tooltipEl.style.transform = `translate(${Math.round(x + ox)}px, ${Math.round(y + oy)}px)`;
  }

  mapCanvasEl.addEventListener('pointerdown', () => {
    mapDragging = true;
    hideTooltip();
  });
  window.addEventListener('pointerup', () => {
    mapDragging = false;
  });

  hydroMap = new HydroMap({
    containerId: 'map-canvas',
    tilesMode: state.summary.tiles_mode,
    onStageReady: (stage) => preloader.markDone(stage),
    // Fire-and-forget selections: a dropped request must not surface as an uncaught rejection.
    onSelectSite: (id) => selectSite(id).catch(warnSelect),
    onSelectPlant: (id) => selectPlant(id).catch(warnSelect),
    onHover: (info) => {
      const key = hoverKey(info);
      if (key !== dismissedHoverKey) dismissedHoverKey = null;
      lastHover = dismissedHoverKey ? null : info;
      renderTooltip();
    },
    onCursor: (c) => {
      lastCursor = c;
      renderCursor();
    },
    onScale: (s) => {
      lastScale = s;
      renderScale();
    },
  });
  renderCursor();

  // ---- Basemap switcher (restored from the previous visit) -------------------
  const basemapButtons = [...document.querySelectorAll('[data-basemap-option]')];
  const mobileBasemapButtons = [...document.querySelectorAll('[data-mobile-basemap]')];
  function applyBasemap(name, { persist = true } = {}) {
    if (!BASEMAP_OPTIONS.includes(name)) return;
    hydroMap.setBasemap(name);
    document.documentElement.dataset.basemap = name;
    for (const btn of basemapButtons) {
      const on = btn.dataset.basemapOption === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    for (const btn of mobileBasemapButtons) {
      const on = btn.dataset.mobileBasemap === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    if (persist) storeBasemap(name);
  }
  applyBasemap(readStoredBasemap() || 'relief', { persist: false });
  for (const btn of basemapButtons) {
    btn.addEventListener('click', () => applyBasemap(btn.dataset.basemapOption));
  }
  for (const btn of mobileBasemapButtons) {
    btn.addEventListener('click', () => applyBasemap(btn.dataset.mobileBasemap));
  }

  cadProfile = new HydroCadProfile({
    onHoverSegment: (seg) => hydroMap.setHoverCursor(seg.mid_lon, seg.mid_lat),
    onLeave: () => hydroMap.setHoverCursor(null, null),
    onSelectStep: (step) => selectSite(step.site_id).catch(warnSelect),
  });

  passport = new HydroPassport({
    onFlyTo: (opts) => {
      if (opts?.fromButton && isMobileViewport() && passport?.isOpen()) {
        passport.close();
      }
      hydroMap.flyTo(opts);
    },
    onOpenBackbone: (backboneId) => {
      const isShowing = !cadEl.classList.contains('hidden') && state.activeBackboneId === backboneId;
      if (isShowing) setCadOpen(false);
      else selectBackbone(backboneId);
    },
    onOpen: () => {
      dismissHover();
      // Keep the map readable at 1024 px and on mobile: the passport replaces other sheets.
      filterSheet.close();
      riversPopover.close();
      layersPopover.close();
      if (isMobileViewport() && !cadEl.classList.contains('hidden')) {
        setCadOpen(false);
      }
      atlasEl.classList.add('passport-open');
      hydroMap.setPadding({ right: isMobileViewport() ? 0 : drawerEl.offsetWidth });
      passport.setProfileOpen(!cadEl.classList.contains('hidden') && state.activeBackboneId === state.selectedPassport?.backbone_id);
    },
    onClose: () => {
      state.selectedPassport = null;
      hydroMap.setFocusedSite(null);
      atlasEl.classList.remove('passport-open');
      hydroMap.setPadding({ right: 0 });
      cadProfile.setSelectedSite(null);
      notifyState();
    },
  });

  // Public extension API for #88 (Validation/SWOT), #89 (3D Cutaway/What-If), #90 (Twin Promotion)
  // Exposed before the map finishes loading so extension modules can register immediately.
  window.HydroPortal = {
    getState: () => state,
    onStateChange: (fn) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    registerPassportTab: (tabName, renderFn) => passport.registerTabRenderer(tabName, renderFn),
    registerTopView: (viewName, renderFn) => topViewRenderers.set(viewName, renderFn),
    showView,
    flyTo: (opts) => hydroMap.flyTo(opts),
    getMap: () => hydroMap,
    selectSite,
    selectPlant,
    selectBackbone: (backboneId, flyTarget = null) => selectBackbone(backboneId, { fly: flyTarget }),
    setLayerVisibility: (flags) => {
      hydroMap.setLayerVisibility(flags);
      const vis = hydroMap.getLayerVisibility();
      for (const [id, key] of LAYER_TOGGLES) $(id).checked = vis[key];
    },
  };
  window.dispatchEvent(new CustomEvent('hydro:portal-ready'));

  const mapInitPromise = hydroMap
    .init()
    .then(() => {
      document.body.dataset.mapReady = 'true';
      // Programmatic flights (no originalEvent) hide the tooltip until the camera settles.
      const map = hydroMap.map;
      if (map?.on) {
        map.on('movestart', (e) => {
          if (e?.originalEvent) return;
          mapFlying = true;
          dismissHover();
        });
        map.on('moveend', () => {
          mapFlying = false;
        });
      }
    })
    .catch((err) => console.warn('Hydro map init failed:', err));

  // Reflect the map's calm defaults in the Layers popover.
  const visibility = hydroMap.getLayerVisibility();
  for (const [id, key] of LAYER_TOGGLES) {
    const input = $(id);
    input.checked = visibility[key];
    input.addEventListener('change', () => hydroMap.setLayerVisibility({ [key]: input.checked }));
  }

  async function refreshFilteredData() {
    updateFilterCount();
    updateExportLinks();
    const [sitesResp, bbResp] = await Promise.all([
      getSites({ ...state.filters, limit: 25 }),
      getBackbones({ profile: state.filters.profile, basin: state.filters.basin, limit: 12 }),
    ]);
    state.lastSitesResp = sitesResp;
    state.topSites = sitesResp.sites || [];
    state.backbones = bbResp.backbones || [];
    updateSummary();
    renderBackboneList();
    renderTopSitesList();
    hydroMap.applyFilters({
      ...state.filters,
      _sitingContextAvailable: Boolean(sitesResp.siting_context_available),
    });

    if (state.activeBackboneId !== null && !cadEl.classList.contains('hidden')) {
      // Cascade steps depend on the objective, so reload the open profile.
      await selectBackbone(state.activeBackboneId);
    }
    notifyState();
  }

  // ---- Objective (single source of truth for the optimization profile) -----
  const profileSelect = $('filter-profile');
  profileSelect.value = state.filters.profile;
  profileSelect.addEventListener('change', () => {
    state.filters.profile = profileSelect.value;
    refreshFilteredData();
  });

  // ---- Filter sheet inputs ---------------------------------------------------
  for (const [id, key] of FILTER_FIELDS) {
    $(id)?.addEventListener('change', (ev) => {
      state.filters[key] = ev.target.value;
      refreshFilteredData();
    });
  }
  $('btn-reset-filters').addEventListener('click', () => {
    for (const [id, key, def] of FILTER_FIELDS) {
      state.filters[key] = def;
      const el = $(id);
      if (el) el.value = def;
    }
    refreshFilteredData();
  });

  // ---- Top view navigation ---------------------------------------------------
  function showView(target) {
    if (!['atlas', 'validation', 'twins'].includes(target)) return;
    state.activeView = target;
    document.querySelectorAll('.nav-btn[data-view]').forEach((b) => {
      const on = b.dataset.view === target;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    for (const v of ['atlas', 'validation', 'twins']) {
      $(`view-${v}`)?.classList.toggle('hidden', v !== target);
    }
    for (const [ctl] of disclosures) ctl.close();
    dismissHover();
    hydroMap.setAtlasVisible(target === 'atlas');
    if (target === 'atlas') {
      hydroMap.resize();
    } else if (topViewRenderers.has(target)) {
      topViewRenderers.get(target)($(`view-${target}`), state);
    }
  }
  document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });

  // ---- Camera cluster --------------------------------------------------------
  const mobileCamButtons = [...document.querySelectorAll('[data-mobile-cam-mode]')];
  const syncPitchButtons = (is3d) => {
    $('btn-cam-3d').classList.toggle('active', is3d);
    $('btn-cam-2d').classList.toggle('active', !is3d);
    $('btn-cam-3d').setAttribute('aria-pressed', String(is3d));
    $('btn-cam-2d').setAttribute('aria-pressed', String(!is3d));
    for (const btn of mobileCamButtons) {
      const on = btn.dataset.mobileCamMode === (is3d ? '3d' : '2d');
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  };
  const setViewMode = (mode) => {
    hydroMap.setViewMode(mode);
    syncPitchButtons(hydroMap.getViewMode() === '3d');
  };
  syncPitchButtons(hydroMap.getViewMode() === '3d');
  $('btn-cam-2d').addEventListener('click', () => setViewMode('2d'));
  $('btn-cam-3d').addEventListener('click', () => setViewMode('3d'));
  for (const btn of mobileCamButtons) {
    btn.addEventListener('click', () => setViewMode(btn.dataset.mobileCamMode));
  }
  const flyRegionPreset = (id) => {
    const raw = CAMERA_PRESETS[id];
    const preset = typeof raw === 'function' ? raw() : raw;
    if (!preset) return;
    // Regional presets are oblique views: leave flat 2D first. The flight carries its own pitch
    // and cancels the mode switch's ease, so only one camera move is visible.
    if (hydroMap.getViewMode() !== '3d') setViewMode('3d');
    hydroMap.flyTo(preset);
  };
  for (const id of Object.keys(CAMERA_PRESETS)) {
    $(id).addEventListener('click', () => flyRegionPreset(id));
  }
  document.querySelectorAll('[data-mobile-cam-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      flyRegionPreset(btn.dataset.mobileCamPreset);
      layersPopover.close();
    });
  });
  $('btn-zoom-in').addEventListener('click', () => hydroMap.zoomBy(1));
  $('btn-zoom-out').addEventListener('click', () => hydroMap.zoomBy(-1));

  window.addEventListener('resize', () => {
    if (passport?.isOpen()) {
      hydroMap.setPadding({ right: isMobileViewport() ? 0 : drawerEl.offsetWidth });
    }
    if (!cadEl.classList.contains('hidden')) {
      const cadPad = isMobileViewport()
        ? Math.min(cadEl.offsetHeight, Math.round(window.innerHeight * 0.4))
        : cadEl.offsetHeight;
      hydroMap.setPadding({ bottom: cadPad });
    }
  });

  // Re-render dynamic chrome on KZ / RU / EN toggle (extension modules re-render themselves).
  onLangChange(() => {
    renderBackboneList();
    renderTopSitesList();
    cadProfile.render();
    passport.render();
    updateSummary();
    renderCursor();
    renderScale();
    renderTooltip();
  });

  // ---- Flagship 6-scene choreographed executive showcase ---------------------
  const tour = new HydroTour({
    showAtlas: () => {
      if (state.activeView !== 'atlas') showView('atlas');
    },
    showValidation: () => {
      if (state.activeView !== 'validation') showView('validation');
    },
    showTwins: () => {
      if (state.activeView !== 'twins') showView('twins');
    },
    closeDisclosures: () => {
      for (const [ctl] of disclosures) ctl.close();
      if (!cadEl.classList.contains('hidden')) setCadOpen(false);
    },
    flyKazakhstan: () => {
      if (hydroMap.getViewMode() !== '3d') setViewMode('3d');
      hydroMap.flyTo(getNationalCamera({ showcase: true }));
    },
    flyTianShan: () => {
      if (hydroMap.getViewMode() !== '3d') setViewMode('3d');
      hydroMap.flyTo(CAMERA_PRESETS['btn-cam-tianshan']);
    },
    flyAltai: () => {
      if (hydroMap.getViewMode() !== '3d') setViewMode('3d');
      hydroMap.flyTo(CAMERA_PRESETS['btn-cam-altai']);
    },
    getFeaturedSitePassport: async () => {
      const profile = state.filters.profile || 'max_sustainable_energy';
      // Scene 3 tells one truthful story: the featured gorge holds its environmental flow all year in a
      // Normal year, and a -30% Drought pushes real months below the eco-flow margin. Scan high-head Tian
      // Shan candidates (best energy first) and take the first whose own hydrograph does exactly that.
      const tellsEcoStory = (passport) => {
        const eng = passport?.engineering;
        if (!eng?.defaults) return false;
        const defaults = { ...eng.defaults, ...eng.cutaway_params };
        const controls = { tariff_usd_mwh: 65, capex_per_kw: 2400, wacc_pct: 9, use_mapped_grid_distance: false };
        const normal = computeWhatIfClient(defaults, { ...controls, scenario: 'normal' });
        const drought = computeWhatIfClient(defaults, { ...controls, scenario: 'drought_30' });
        return normal.economics.eco_stress_months === 0 && drought.economics.eco_stress_months > 0;
      };
      let fallback = null;
      const pools = [
        { profile, basin: 'ili_balkhash', min_head_m: 60, limit: 8 },
        { profile, min_head_m: 40, limit: 8 },
      ];
      for (const query of pools) {
        const resp = await getSites(query).catch(() => null);
        for (const site of resp?.sites || []) {
          const passport = await getSitePassport(site.site_id).catch(() => null);
          if (!passport) continue;
          fallback ??= passport;
          if (tellsEcoStory(passport)) return passport;
        }
      }
      if (fallback) return fallback;
      const any = await getSites({ profile, limit: 1 }).catch(() => null);
      return any?.sites?.[0]?.site_id ? getSitePassport(any.sites[0].site_id) : null;
    },
    getNationalStats: () => {
      const resp = state.lastSitesResp;
      const mw = Number(resp?.total_power_mw || 0);
      const gwh = Number(resp?.total_annual_energy_gwh || 0);
      return {
        siteCount: Number(resp?.total_matching || 0),
        gw: mw / 1000,
        twh: gwh / 1000,
        plantCount: Number(state.summary?.counts?.existing_plants || 68),
      };
    },
    getBasemap: () => hydroMap.getBasemap(),
    setBasemap: (name) => applyBasemap(name, { persist: false }),
    closePassport: () => passport.close(),
  });
  window.HydroPortal.tour = tour;

  $('btn-guide')?.addEventListener('click', () => {
    void tour.start({ manual: true });
  });

  // Safety hard timeout so the cinema curtain can NEVER hang even offline
  const safetyTimer = window.setTimeout(() => {
    void preloader.lift({
      onLift: () => {
        hydroMap.playEntranceGlide({ showcase: tour.willAutoStart() });
        tour.maybeAutoStart();
      },
    });
  }, PRELOADER_HARD_TIMEOUT_MS);

  initValidationAndSwot();
  const prewarmPromise = Promise.resolve()
    .then(() => window.HydroPortal.prewarmCutaway?.())
    .catch(() => {});

  await refreshFilteredData();
  preloader.markDone('sites');
  document.body.dataset.ready = 'true';

  // Hold the cinema curtain until initial map tiles/layers + 3D cutaway engine are ready
  await Promise.race([
    Promise.all([mapInitPromise, prewarmPromise]),
    new Promise((r) => window.setTimeout(r, PRELOADER_HARD_TIMEOUT_MS - 300)),
  ]);
  preloader.markDone('scene');
  window.clearTimeout(safetyTimer);

  await preloader.lift({
    onLift: () => {
      hydroMap.playEntranceGlide({ showcase: tour.willAutoStart() });
      tour.maybeAutoStart();
    },
  });
}

bootstrap().catch((err) => {
  console.error('Hydro Portal bootstrap error:', err);
});
