/**
 * OpenEgiz Hydro — Flagship 6-Scene Choreographed Executive Showcase.
 *
 * Clean showcase mode runs by default on entry (unless `?notour=1` or previously dismissed),
 * quieting technical workbench chrome while keeping effortless Skip, Replay, KZ/RU/EN switching,
 * and full transition into free 3D exploration.
 */

import { onLangChange, t } from './i18n.js';
import { basinShort, formatNumber } from './passport.js';

export const TOUR_STORAGE_KEY = 'openegiz_hydro_tour_done';

const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

function readTourDone() {
  try {
    return window.localStorage?.getItem(TOUR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeTourDone() {
  try {
    window.localStorage?.setItem(TOUR_STORAGE_KEY, '1');
  } catch {
    // Restricted storage context.
  }
}

function hasNoTourParam() {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('notour') === '1';
  } catch {
    return false;
  }
}

function fmtNum(val, digits = 0) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  return formatNumber(Number(val), digits);
}

/** Smoothly count an integer/decimal KPI value on the compositor rhythm. */
function animateCounter(el, target, { digits = 0, suffix = '', duration = 720 } = {}) {
  if (!el) return;
  const end = Number(target);
  if (!Number.isFinite(end)) {
    el.textContent = '—';
    return;
  }
  if (prefersReducedMotion() || duration <= 0) {
    el.textContent = `${fmtNum(end, digits)}${suffix}`;
    return;
  }
  // Reserve the final width (mono figures: 1ch per glyph) so counting never widens its column.
  el.style.minWidth = `${`${fmtNum(end, digits)}${suffix}`.length}ch`;
  const start = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = `${fmtNum(end * eased, digits)}${suffix}`;
    if (p < 1) window.requestAnimationFrame(tick);
    else el.textContent = `${fmtNum(end, digits)}${suffix}`;
  };
  window.requestAnimationFrame(tick);
}

function buildScenes() {
  return [
    {
      id: 'national',
      titleKey: 'showcase.s1_title',
      bodyKey: 'showcase.s1_body',
      async enter(ctx) {
        ctx.hideCutawayStage();
        ctx.hideClosingCard();
        ctx.removeTwinsBridge();
        ctx.closeTourPassport();
        ctx.closeDisclosures();
        ctx.showAtlas();
        ctx.flyKazakhstan();
      },
    },
    {
      id: 'mountains',
      titleKey: 'showcase.s2_title',
      bodyKey: 'showcase.s2_body',
      async enter(ctx) {
        ctx.hideCutawayStage();
        ctx.hideClosingCard();
        ctx.removeTwinsBridge();
        ctx.closeTourPassport();
        ctx.closeDisclosures();
        ctx.showAtlas();
        ctx.flyTianShan();
      },
    },
    {
      id: 'cutaway',
      titleKey: 'showcase.s3_title',
      bodyKey: 'showcase.s3_body',
      async enter(ctx, isCurrent) {
        ctx.hideClosingCard();
        ctx.removeTwinsBridge();
        ctx.closeTourPassport();
        ctx.closeDisclosures();
        ctx.showAtlas();
        await ctx.showCutawayStage(isCurrent);
      },
    },
    {
      id: 'validation',
      titleKey: 'showcase.s4_title',
      bodyKey: 'showcase.s4_body',
      async enter(ctx) {
        ctx.hideCutawayStage();
        ctx.hideClosingCard();
        ctx.removeTwinsBridge();
        ctx.closeTourPassport();
        ctx.showValidation();
      },
    },
    {
      id: 'twins',
      titleKey: 'showcase.s5_title',
      bodyKey: 'showcase.s5_body',
      async enter(ctx, isCurrent) {
        ctx.hideCutawayStage();
        ctx.hideClosingCard();
        ctx.closeTourPassport();
        ctx.showTwins();
        ctx.injectTwinsBridge(isCurrent);
      },
    },
    {
      id: 'closing',
      titleKey: 'showcase.s6_title',
      bodyKey: 'showcase.s6_body',
      isFinal: true,
      async enter(ctx) {
        ctx.hideCutawayStage();
        ctx.removeTwinsBridge();
        ctx.closeTourPassport();
        ctx.showAtlas();
        ctx.flyKazakhstan();
        ctx.showClosingCard();
      },
    },
  ];
}

export class HydroTour {
  constructor(callbacks) {
    this.cb = callbacks;
    this.steps = buildScenes();
    this.active = false;
    this.stepIndex = 0;
    this.stepToken = 0;
    this.previousFocus = null;
    this.mounted = false;
    this.activeRegion = 'tianshan';
    this.cutawayCtrl = null;
    this.cutawayPassport = null;
    this.cutawayScenario = 'normal';
    this.cutawayPreset = 'overview';
    this._kpiAnimatedOnce = false;

    this._onKeyDown = (ev) => {
      if (!this.active) return;
      const cutawayModal = document.getElementById('cutaway-modal');
      if (cutawayModal?.open) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close({ markDone: true, restoreFocus: true });
      } else if (ev.key === 'ArrowRight' && !this._isInteractiveTarget(ev.target)) {
        ev.preventDefault();
        if (this.stepIndex < this.steps.length - 1) void this.goToStep(this.stepIndex + 1);
      } else if (ev.key === 'ArrowLeft' && !this._isInteractiveTarget(ev.target)) {
        ev.preventDefault();
        if (this.stepIndex > 0) void this.goToStep(this.stepIndex - 1);
      }
    };

    onLangChange(() => {
      if (!this.active) return;
      this._renderDock();
      if (this.steps[this.stepIndex]?.id === 'cutaway') this._renderCutawayChrome();
      if (this.steps[this.stepIndex]?.id === 'twins') this._mountTwinsBridgeBanner();
      if (this.steps[this.stepIndex]?.id === 'closing') this._renderClosingCard();
    });
  }

  _isInteractiveTarget(el) {
    return Boolean(el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));
  }

  _ensureDom() {
    if (this.mounted) return;
    this.mounted = true;

    // 1. Cartographic key (Scenes 1-2, top-left): glyphs drawn to match the map encoding.
    const legend = document.createElement('div');
    legend.id = 'showcase-legend';
    legend.className = 'showcase-legend hidden';
    legend.innerHTML = `
      <div class="sleg-row">
        <svg class="sleg-glyph" width="14" height="16" viewBox="0 0 14 16" aria-hidden="true">
          <path d="M3 4.5 7 3l4 1.5v9L7 15l-4-1.5z" fill="#c84b31" />
          <path d="M7 6v9l4-1.5v-9z" fill="#8a2a17" />
          <path d="M3 4.5 7 3l4 1.5L7 6z" fill="#d98a5f" />
        </svg>
        <span id="sleg-potential"></span>
      </div>
      <div class="sleg-ramp" aria-hidden="true">
        <span>1</span><span class="sleg-ramp-bar"></span><span id="sleg-ramp-max">140+</span>
      </div>
      <div class="sleg-row">
        <svg class="sleg-glyph" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="7" cy="7" r="6" fill="#0f5c8a" stroke="#ffffff" stroke-width="1.5" />
          <path d="M7 4.2 9.8 7 7 9.8 4.2 7z" fill="#ffffff" />
        </svg>
        <span id="sleg-existing"></span>
      </div>
    `;

    // 2. Hero 3D Gorge Cutaway Stage (Scene 3 centerpiece)
    const cutawayStage = document.createElement('section');
    cutawayStage.id = 'showcase-cutaway-stage';
    cutawayStage.className = 'showcase-cutaway-stage hidden';
    cutawayStage.setAttribute('aria-label', '3D Gorge Cutaway');
    cutawayStage.innerHTML = `
      <div class="sc-stage-head">
        <div class="sc-stage-ident">
          <h3 class="sc-site-title" id="sc-site-title">—</h3>
          <span class="sc-site-meta" id="sc-site-meta"></span>
        </div>
        <div class="seg sc-scen-group" role="group" id="sc-scen-group">
          <button type="button" class="seg-btn sc-scen-btn" data-sc-scen="drought_30" aria-pressed="false"></button>
          <button type="button" class="seg-btn sc-scen-btn active" data-sc-scen="normal" aria-pressed="true"></button>
          <button type="button" class="seg-btn sc-scen-btn" data-sc-scen="wet_25" aria-pressed="false"></button>
        </div>
        <span class="eng-eco-badge" id="sc-eco-badge" role="status"></span>
      </div>
      <div class="sc-stage-body">
        <div class="sc-canvas-host" id="sc-canvas-host"></div>
        <div class="cutaway-callouts" id="sc-callouts" aria-hidden="true"></div>
        <div class="seg float-surface sc-cam-bar" role="group" id="sc-cam-bar">
          <button type="button" class="seg-btn sc-cam-btn active" data-sc-cam="overview"></button>
          <button type="button" class="seg-btn sc-cam-btn" data-sc-cam="intake"></button>
          <button type="button" class="seg-btn sc-cam-btn" data-sc-cam="turbine"></button>
          <button type="button" class="seg-btn sc-cam-btn" data-sc-cam="section"></button>
        </div>
      </div>
      <div class="sc-metrics-strip" id="sc-metrics-strip">
        <div class="sc-metric"><span class="sc-m-label" id="sc-l-power"></span><strong class="sc-m-val" id="sc-v-power">—</strong></div>
        <div class="sc-metric"><span class="sc-m-label" id="sc-l-energy"></span><strong class="sc-m-val is-accent" id="sc-v-energy">—</strong></div>
        <div class="sc-metric"><span class="sc-m-label" id="sc-l-flow"></span><strong class="sc-m-val" id="sc-v-flow">—</strong></div>
        <div class="sc-metric"><span class="sc-m-label" id="sc-l-head"></span><strong class="sc-m-val" id="sc-v-head">—</strong></div>
      </div>
      <div class="sc-dock-slot" id="sc-dock-slot"></div>
    `;

    // 3. Scene 6 Closing OpenEgiz Sovereign Brand Overlay
    const closingWrap = document.createElement('div');
    closingWrap.id = 'showcase-closing-overlay';
    closingWrap.className = 'showcase-closing-overlay hidden';
    closingWrap.setAttribute('role', 'dialog');
    closingWrap.setAttribute('aria-modal', 'true');
    closingWrap.setAttribute('aria-labelledby', 'sc-closing-title');
    closingWrap.innerHTML = `
      <div class="showcase-closing-card">
        <div class="sc-closing-brand">
          <img
            class="sc-closing-logo"
            src="/img/openegiz-logo-animated-light.svg"
            alt="OpenEgiz"
            width="176"
            height="153"
          />
        </div>
        <h2 class="sc-closing-title" id="sc-closing-title"></h2>
        <p class="sc-closing-body" id="sc-closing-body"></p>
        <div class="sc-pillars">
          <div class="sc-pillar">
            <strong class="sc-pillar-title" id="sc-p1-title"></strong>
            <p class="sc-pillar-desc" id="sc-p1-desc"></p>
          </div>
          <div class="sc-pillar">
            <strong class="sc-pillar-title" id="sc-p2-title"></strong>
            <p class="sc-pillar-desc" id="sc-p2-desc"></p>
          </div>
          <div class="sc-pillar">
            <strong class="sc-pillar-title" id="sc-p3-title"></strong>
            <p class="sc-pillar-desc" id="sc-p3-desc"></p>
          </div>
        </div>
        <div class="sc-closing-actions">
          <button type="button" class="sc-cta-primary" id="sc-btn-explore"></button>
          <button type="button" class="sc-cta-ghost" id="sc-btn-replay"></button>
        </div>
      </div>
    `;

    // 4. Bottom Floating Executive Showcase Dock (Scenes 1–5)
    const dock = document.createElement('section');
    dock.id = 'showcase-dock';
    dock.className = 'showcase-dock hidden';
    dock.setAttribute('role', 'region');
    dock.setAttribute('aria-labelledby', 'showcase-title');
    dock.innerHTML = `
      <div class="sd-main">
        <div class="sd-copy">
          <h2 class="sd-title" id="showcase-title"></h2>
          <p class="sd-body" id="showcase-body"></p>
        </div>
        <div class="sd-extras" id="sd-extras"></div>
      </div>
      <div class="sd-foot">
        <div class="sd-progress">
          <span class="sd-step-count" id="sd-step-count"></span>
          <div class="sd-dots" id="sd-dots" role="tablist"></div>
        </div>
        <div class="sd-actions">
          <button type="button" class="sd-btn-ghost" id="sd-btn-skip"></button>
          <button type="button" class="sd-btn-ghost" id="sd-btn-back"></button>
          <button type="button" class="sd-btn-primary" id="sd-btn-next">
            <span id="sd-btn-next-label"></span>
            <svg class="sd-btn-arrow" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M2.5 7h8.2M7.6 3.6 11 7l-3.4 3.4" fill="none" stroke="currentColor" stroke-width="1.5" />
            </svg>
          </button>
        </div>
      </div>
    `;

    document.body.append(legend, cutawayStage, closingWrap, dock);

    this.legendEl = legend;
    this.cutawayStageEl = cutawayStage;
    this.closingEl = closingWrap;
    this.dockEl = dock;

    this.dockSlotEl = cutawayStage.querySelector('#sc-dock-slot');
    this.stepCountEl = dock.querySelector('#sd-step-count');
    this.titleEl = dock.querySelector('#showcase-title');
    this.bodyEl = dock.querySelector('#showcase-body');
    this.extrasEl = dock.querySelector('#sd-extras');
    this.dotsEl = dock.querySelector('#sd-dots');
    this.btnSkip = dock.querySelector('#sd-btn-skip');
    this.btnBack = dock.querySelector('#sd-btn-back');
    this.btnNext = dock.querySelector('#sd-btn-next');
    this.btnNextLabel = dock.querySelector('#sd-btn-next-label');

    for (let i = 0; i < this.steps.length; i += 1) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'sd-dot';
      dot.dataset.sceneIdx = String(i);
      dot.setAttribute('aria-label', `${i + 1} / ${this.steps.length}`);
      dot.addEventListener('click', () => void this.goToStep(i));
      this.dotsEl.appendChild(dot);
    }

    this.btnSkip.addEventListener('click', () => this.close({ markDone: true, restoreFocus: true }));
    this.btnBack.addEventListener('click', () => {
      if (this.stepIndex > 0) void this.goToStep(this.stepIndex - 1);
    });
    this.btnNext.addEventListener('click', () => {
      if (this.stepIndex >= this.steps.length - 1) {
        this.close({ markDone: true, restoreFocus: true });
      } else {
        void this.goToStep(this.stepIndex + 1);
      }
    });

    // Cutaway scenario buttons
    cutawayStage.querySelectorAll('[data-sc-scen]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setCutawayScenario(btn.dataset.scScen);
      });
    });
    cutawayStage.querySelectorAll('[data-sc-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cutawayPreset = btn.dataset.scCam;
        this.cutawayCtrl?.setCameraPreset(this.cutawayPreset);
        cutawayStage.querySelectorAll('[data-sc-cam]').forEach((b) => {
          b.classList.toggle('active', b.dataset.scCam === this.cutawayPreset);
        });
      });
    });

    // Closing card buttons
    closingWrap.querySelector('#sc-btn-explore')?.addEventListener('click', () => {
      this.close({ markDone: true, restoreFocus: true });
    });
    closingWrap.querySelector('#sc-btn-replay')?.addEventListener('click', () => {
      void this.goToStep(0);
    });
  }

  isActive() {
    return this.active;
  }

  getStepIndex() {
    return this.stepIndex;
  }

  maybeAutoStart() {
    if (!this.willAutoStart()) return false;
    void this.start({ manual: false });
    return true;
  }

  /** True when the showcase will open on its own after the curtain lifts. */
  willAutoStart() {
    return !hasNoTourParam();
  }

  async start({ manual = true } = {}) {
    this._ensureDom();
    this.previousFocus = manual && document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!this.active) {
      this.active = true;
      document.body.dataset.tourActive = 'true';
      document.body.dataset.showcase = 'active';
      document.addEventListener('keydown', this._onKeyDown, true);
    }

    // Resolve Scene 3's featured gorge in the background while Scenes 1-2 play.
    this._prefetchFeatured();
    await this.goToStep(0);
    if (manual && this.active && !this.dockEl.classList.contains('hidden')) {
      this.btnNext.focus({ preventScroll: true });
    }
  }

  _prefetchFeatured() {
    if (!this._featuredPromise) {
      this._featuredPromise = Promise.resolve()
        .then(() => this.cb.getFeaturedSitePassport?.())
        .catch(() => null)
        .then((passport) => {
          if (!passport) this._featuredPromise = null;
          return passport || null;
        });
    }
    return this._featuredPromise;
  }

  close({ markDone = true, restoreFocus = true } = {}) {
    if (!this.active) return;
    this.active = false;
    this.stepToken += 1;
    delete document.body.dataset.tourActive;
    delete document.body.dataset.showcase;
    delete document.body.dataset.showcaseScene;

    if (markDone) writeTourDone();

    document.removeEventListener('keydown', this._onKeyDown, true);
    this._disposeCutawayStage();
    this._placeDock(false);
    this._removeTwinsBridgeBanner();
    this.legendEl.classList.add('hidden');
    this.cutawayStageEl.classList.add('hidden');
    this.closingEl.classList.add('hidden');
    this.dockEl.classList.add('hidden');

    // Return cleanly to the full interactive 3D Atlas
    this.cb.showAtlas?.();

    if (restoreFocus) {
      const target =
        this.previousFocus && this.previousFocus.isConnected ? this.previousFocus : document.getElementById('btn-guide');
      target?.focus?.({ preventScroll: true });
    }
    this.previousFocus = null;
  }

  _disposeCutawayStage() {
    if (this.cutawayCtrl) {
      try {
        this.cutawayCtrl.dispose();
      } catch {
        // Ignore disposal errors.
      }
      this.cutawayCtrl = null;
    }
    const host = this.cutawayStageEl?.querySelector('#sc-canvas-host');
    if (host) host.replaceChildren();
    const callouts = this.cutawayStageEl?.querySelector('#sc-callouts');
    if (callouts) callouts.replaceChildren();
  }

  async _openCutawayStage(isCurrent) {
    this.cutawayStageEl.classList.remove('hidden');
    this._placeDock(true);
    this.cutawayScenario = 'normal';
    this.cutawayPreset = 'overview';
    this._kpiAnimatedOnce = false;
    this._renderCutawayChrome();

    if (!this.cutawayPassport) {
      this.cutawayPassport = await this._prefetchFeatured();
    }
    if (!isCurrent() || !this.cutawayPassport) return;

    this._disposeCutawayStage();
    const host = this.cutawayStageEl.querySelector('#sc-canvas-host');
    const callouts = this.cutawayStageEl.querySelector('#sc-callouts');
    this._renderCutawayChrome();

    const factory = window.HydroPortal?.createShowcaseCutaway;
    if (typeof factory === 'function') {
      const ctrl = await factory(host, callouts, this.cutawayPassport);
      if (!isCurrent()) {
        ctrl?.dispose?.();
        return;
      }
      this.cutawayCtrl = ctrl;
      this._renderCutawayMetrics(ctrl?.getResult?.());
    }
  }

  /**
   * Scene 3 docks the narration into the cutaway plate's foot so the scene reads as one survey sheet;
   * every other scene floats the dock at the bottom of the viewport. Focus survives the move.
   */
  _placeDock(intoStage) {
    const target = intoStage ? this.dockSlotEl : document.body;
    if (!target || this.dockEl.parentElement === target) return;
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && this.dockEl.contains(active);
    target.appendChild(this.dockEl);
    this.dockEl.classList.toggle('is-in-stage', intoStage);
    if (hadFocus && active.isConnected) active.focus({ preventScroll: true });
  }

  _setCutawayScenario(scen) {
    this.cutawayScenario = scen;
    this.cutawayStageEl.querySelectorAll('[data-sc-scen]').forEach((b) => {
      const on = b.dataset.scScen === scen;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const res = this.cutawayCtrl?.setScenario?.(scen);
    if (res) this._renderCutawayMetrics(res);
  }

  _renderCutawayChrome() {
    const p = this.cutawayPassport;
    const title = this.cutawayStageEl.querySelector('#sc-site-title');
    const meta = this.cutawayStageEl.querySelector('#sc-site-meta');
    if (title) title.textContent = t('showcase.cutaway_badge');
    if (meta) {
      meta.textContent = p
        ? [
            basinShort(p.basin_code),
            `${fmtNum(p.power_mw, 1)} ${t('unit.mw')}`,
            `${fmtNum(p.net_head_m, 0)} ${t('unit.m')}`,
            p.turbine_class || '',
          ]
            .filter(Boolean)
            .join(' · ')
        : '';
    }
    this.cutawayStageEl.setAttribute('aria-label', t('showcase.cutaway_badge'));
    this.cutawayStageEl.querySelector('#sc-scen-group')?.setAttribute('aria-label', t('whatif.scenario_label'));
    const scenMap = {
      drought_30: 'showcase.scen_drought',
      normal: 'showcase.scen_normal',
      wet_25: 'showcase.scen_wet',
    };
    this.cutawayStageEl.querySelectorAll('[data-sc-scen]').forEach((b) => {
      const key = scenMap[b.dataset.scScen];
      if (key) b.textContent = t(key);
      const on = b.dataset.scScen === this.cutawayScenario;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const camMap = {
      overview: 'cutaway.cam_overview',
      intake: 'cutaway.cam_intake',
      turbine: 'cutaway.cam_turbine',
      section: 'cutaway.cam_section',
    };
    this.cutawayStageEl.querySelectorAll('[data-sc-cam]').forEach((b) => {
      const key = camMap[b.dataset.scCam];
      if (key) b.textContent = t(key);
      b.classList.toggle('active', b.dataset.scCam === this.cutawayPreset);
    });
    this.cutawayStageEl.querySelector('#sc-l-power').textContent = t('showcase.cutaway_power');
    this.cutawayStageEl.querySelector('#sc-l-energy').textContent = t('showcase.cutaway_energy');
    this.cutawayStageEl.querySelector('#sc-l-flow').textContent = t('showcase.cutaway_flow');
    this.cutawayStageEl.querySelector('#sc-l-head').textContent = t('showcase.cutaway_head');
    if (this.cutawayCtrl) {
      this._renderCutawayMetrics(this.cutawayCtrl.getResult());
    }
  }

  _renderCutawayMetrics(result) {
    const p = this.cutawayPassport;
    if (!result || !p) return;
    const meanQ = result.months.reduce((s, m) => s + m.q_river_m3s, 0) / 12;
    const energyGwh = result.economics.annual_energy_gwh;
    const effPowerMw = Number(p.power_mw || 0) * Math.min(1.15, Math.max(0.45, result.multiplier));
    const headM = Number(p.net_head_m || 0);

    const vPower = this.cutawayStageEl.querySelector('#sc-v-power');
    const vEnergy = this.cutawayStageEl.querySelector('#sc-v-energy');
    const vFlow = this.cutawayStageEl.querySelector('#sc-v-flow');
    const vHead = this.cutawayStageEl.querySelector('#sc-v-head');
    if (vPower) vPower.textContent = `${fmtNum(effPowerMw, 1)} ${t('unit.mw')}`;
    if (vEnergy) vEnergy.textContent = `${fmtNum(energyGwh, energyGwh < 100 ? 1 : 0)} ${t('unit.gwh_yr')}`;
    if (vFlow) vFlow.textContent = `${fmtNum(meanQ, meanQ < 10 ? 2 : 1)} ${t('unit.m3s')}`;
    if (vHead) vHead.textContent = `${fmtNum(headM, 0)} ${t('unit.m')}`;

    const eco = this.cutawayStageEl.querySelector('#sc-eco-badge');
    const stress = Boolean(result.cutawayState?.ecoStress);
    this.cutawayStageEl.classList.toggle('is-stress', stress);
    if (eco) {
      if (stress) {
        eco.className = 'eng-eco-badge stress';
        eco.textContent = t('cutaway.eco_stress');
      } else if (result.scenario === 'wet_25') {
        eco.className = 'eng-eco-badge wet';
        eco.textContent = t('cutaway.spill_active');
      } else {
        eco.className = 'eng-eco-badge ok';
        eco.textContent = t('cutaway.eco_ok');
      }
    }
  }

  _mountTwinsBridgeBanner() {
    const view = document.getElementById('view-twins');
    if (!view) return;
    let banner = view.querySelector('#showcase-twins-bridge');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'showcase-twins-bridge';
      banner.className = 'showcase-twins-bridge';
      view.prepend(banner);
    }
    banner.innerHTML = `
      <div class="stb-card is-today">
        <h3 class="stb-tag">${t('showcase.bridge_today_tag')}</h3>
        <p class="stb-text">${t('showcase.bridge_today_text')}</p>
      </div>
      <div class="stb-card is-next">
        <h3 class="stb-tag">${t('showcase.bridge_next_tag')}</h3>
        <p class="stb-text">${t('showcase.bridge_next_text')}</p>
      </div>
      <span class="stb-arrow" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 14 14"><path d="M2.5 7h8.2M7.6 3.6 11 7l-3.4 3.4" fill="none" stroke="currentColor" stroke-width="1.5" /></svg>
      </span>
    `;
  }

  _removeTwinsBridgeBanner() {
    document.getElementById('showcase-twins-bridge')?.remove();
  }

  _renderClosingCard() {
    this.closingEl.querySelector('#sc-closing-title').textContent = t('showcase.s6_title');
    this.closingEl.querySelector('#sc-closing-body').textContent = t('showcase.s6_body');
    this.closingEl.querySelector('#sc-p1-title').textContent = t('showcase.pillar1_title');
    this.closingEl.querySelector('#sc-p1-desc').textContent = t('showcase.pillar1_desc');
    this.closingEl.querySelector('#sc-p2-title').textContent = t('showcase.pillar2_title');
    this.closingEl.querySelector('#sc-p2-desc').textContent = t('showcase.pillar2_desc');
    this.closingEl.querySelector('#sc-p3-title').textContent = t('showcase.pillar3_title');
    this.closingEl.querySelector('#sc-p3-desc').textContent = t('showcase.pillar3_desc');
    this.closingEl.querySelector('#sc-btn-explore').textContent = t('showcase.cta_explore');
    this.closingEl.querySelector('#sc-btn-replay').textContent = t('showcase.cta_replay');
  }

  _sceneContext() {
    return {
      showAtlas: () => this.cb.showAtlas?.(),
      showValidation: () => {
        this.cb.showValidation?.();
        const el = document.getElementById('view-validation');
        if (el) el.scrollTop = 0;
      },
      showTwins: () => {
        this.cb.showTwins?.();
        const el = document.getElementById('view-twins');
        if (el) el.scrollTop = 0;
      },
      closeDisclosures: () => this.cb.closeDisclosures?.(),
      closeTourPassport: () => this.cb.closePassport?.(),
      flyKazakhstan: () => this.cb.flyKazakhstan?.(),
      flyTianShan: () => {
        this.activeRegion = 'tianshan';
        this.cb.flyTianShan?.();
      },
      showCutawayStage: (isCurrent) => this._openCutawayStage(isCurrent),
      hideCutawayStage: () => {
        this._disposeCutawayStage();
        this._placeDock(false);
        this.cutawayStageEl.classList.add('hidden');
      },
      injectTwinsBridge: (isCurrent) => {
        this._mountTwinsBridgeBanner();
        // Twins workspace renders async on first open, so re-attach once settled.
        window.setTimeout(() => {
          if (isCurrent()) this._mountTwinsBridgeBanner();
        }, 350);
      },
      removeTwinsBridge: () => this._removeTwinsBridgeBanner(),
      showClosingCard: () => {
        this._renderClosingCard();
        this.closingEl.classList.remove('hidden');
      },
      hideClosingCard: () => {
        this.closingEl.classList.add('hidden');
      },
    };
  }

  async goToStep(index) {
    if (!this.active) return;
    const clamped = Math.max(0, Math.min(this.steps.length - 1, index));
    this.stepIndex = clamped;
    const token = ++this.stepToken;
    const isCurrent = () => this.active && this.stepToken === token;
    const scene = this.steps[clamped];

    document.body.dataset.showcaseScene = scene.id;
    this.dockEl.dataset.scene = scene.id;
    this._renderDock();

    try {
      await scene.enter?.(this._sceneContext(), isCurrent);
    } catch (err) {
      console.warn(`Hydro showcase scene ${scene.id} failed:`, err);
    }
    if (!isCurrent()) return;
    this._renderDock();
  }

  _renderDock() {
    const scene = this.steps[this.stepIndex];
    const num = this.stepIndex + 1;
    const total = this.steps.length;

    // On Scene 6 (Closing Card), the centered brand card IS the full UI; hide bottom dock & map legend.
    const isClosing = scene.id === 'closing';
    this.dockEl.classList.toggle('hidden', isClosing);
    const showLegend = scene.id === 'national' || scene.id === 'mountains';
    this.legendEl.classList.toggle('hidden', !showLegend);
    if (showLegend) {
      this.legendEl.querySelector('#sleg-potential').textContent = t('showcase.legend_potential');
      this.legendEl.querySelector('#sleg-existing').textContent = t('showcase.legend_existing');
      this.legendEl.querySelector('#sleg-ramp-max').textContent = `140+ ${t('unit.mw')}`;
    }

    if (isClosing) return;

    this.stepCountEl.textContent = `${num} / ${total}`;
    this.stepCountEl.setAttribute('aria-label', t('showcase.scene_aria', { step: num, total }));

    this.titleEl.textContent = t(scene.titleKey);
    this.bodyEl.textContent = t(scene.bodyKey);

    const dots = this.dotsEl.children;
    for (let i = 0; i < dots.length; i += 1) {
      dots[i].classList.toggle('is-done', i < this.stepIndex);
      dots[i].classList.toggle('is-active', i === this.stepIndex);
      dots[i].setAttribute('aria-selected', String(i === this.stepIndex));
    }

    this.btnSkip.textContent = t('showcase.skip');
    this.btnBack.textContent = t('tour.back');
    this.btnBack.classList.toggle('hidden', this.stepIndex === 0);
    this.btnNextLabel.textContent = t('tour.next');

    this._renderSceneExtras(scene.id);
  }

  _renderSceneExtras(sceneId) {
    this.extrasEl.replaceChildren();
    this.extrasEl.classList.toggle('hidden', sceneId !== 'national' && sceneId !== 'mountains');

    if (sceneId === 'national') {
      const kpis = this.cb.getNationalStats?.() || {};
      const grid = document.createElement('div');
      grid.className = 'sd-kpi-strip';
      // Keys repeat the map encoding: copper prism = candidate sites, hydro dot = existing plants.
      const items = [
        { label: t('showcase.kpi_sites'), val: kpis.siteCount, digits: 0, suffix: '', key: 'potential' },
        { label: t('showcase.kpi_capacity'), val: kpis.gw, digits: 1, suffix: ` ${t('unit.gw')}` },
        { label: t('showcase.kpi_energy'), val: kpis.twh, digits: 1, suffix: ` ${t('unit.twh_yr')}` },
        { label: t('showcase.kpi_plants'), val: kpis.plantCount, digits: 0, suffix: '', key: 'plant' },
      ];
      const shouldAnimate = !this._kpiAnimatedOnce;
      this._kpiAnimatedOnce = true;
      for (const item of items) {
        const cell = document.createElement('div');
        cell.className = 'sd-kpi';
        const v = document.createElement('strong');
        v.className = 'sd-kpi-val';
        const l = document.createElement('span');
        l.className = 'sd-kpi-label';
        if (item.key) {
          const k = document.createElement('i');
          k.className = `sd-kpi-key is-${item.key}`;
          k.setAttribute('aria-hidden', 'true');
          l.appendChild(k);
        }
        l.append(item.label);
        cell.append(v, l);
        grid.appendChild(cell);
        animateCounter(v, item.val, { digits: item.digits, suffix: item.suffix, duration: shouldAnimate ? 680 : 0 });
      }
      this.extrasEl.appendChild(grid);
    } else if (sceneId === 'mountains') {
      const bar = document.createElement('div');
      bar.className = 'seg sd-region-seg';
      bar.setAttribute('role', 'group');

      const mkBtn = (label, active, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `seg-btn${active ? ' active' : ''}`;
        b.setAttribute('aria-pressed', String(active));
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };

      const isSat = this.cb.getBasemap?.() === 'satellite';
      bar.append(
        mkBtn(t('showcase.region_tianshan'), this.activeRegion === 'tianshan', () => {
          this.activeRegion = 'tianshan';
          this.cb.flyTianShan?.();
          this._renderSceneExtras('mountains');
        }),
        mkBtn(t('showcase.region_altai'), this.activeRegion === 'altai', () => {
          this.activeRegion = 'altai';
          this.cb.flyAltai?.();
          this._renderSceneExtras('mountains');
        })
      );
      const base = document.createElement('div');
      base.className = 'seg sd-region-seg';
      base.setAttribute('role', 'group');
      const setBase = (name) => {
        this.cb.setBasemap?.(name);
        this._renderSceneExtras('mountains');
      };
      base.append(
        mkBtn(t('showcase.basemap_relief'), !isSat, () => setBase('relief')),
        mkBtn(t('showcase.basemap_satellite'), isSat, () => setBase('satellite'))
      );
      const wrap = document.createElement('div');
      wrap.className = 'sd-region-controls';
      wrap.append(bar, base);
      this.extrasEl.appendChild(wrap);
    }
  }
}
