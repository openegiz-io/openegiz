# Shatyrkul portal v2: experience contract

Frozen seams between the v2 frontend modules. Each specialist builds against this file and
nothing else; if a seam here is wrong, report it instead of inventing a private one.
Paths are relative to `examples/kazakhmys/portal/static/` unless stated.

## 0. Ownership (strictly disjoint)

| Owner | Files (write) |
|---|---|
| Lead Director | `index.html`, `js/app.js`, `js/tour.js`, `js/motion.js`, `i18n/tour.{ru,kk,en}.json`, `img/*`, this file, `tests/e2e/kazakhmys-e2e.mjs`, `.gitignore` |
| S1 3D maquette & motion | `js/cutaway3d.js`, `js/cutaway2d.js` |
| S2 preloader & map | `js/map.js`, `data/sites.json`, `preloader-critical.css`, `i18n/map.{ru,kk,en}.json` |
| S3 executive UI & copy | `styles.css`, `js/drawers.js`, `js/charts.js`, `js/i18n.js`, `i18n/{ru,kk,en}.json` |

Everything else is read-only: backend Python, `js/api.js`, `js/store.js`, `js/glb_loader.js`,
`vendor/`, `fonts/`, `models/`. `js/motion.js` is shared read-only for S1–S3.

## 1. Invariants (every module)

- Write `ISO 23247` only (never a part number or range). Only the five Kazakhmys concentrating
  plants appear on the map (no other company's sites). No published
  `% Cu` grade claim; only the simulator target floor marked `СИМ`. `18 узлов NVIDIA GB10`.
  Simulator-backed, not connected to the plant DCS; architecture built in accordance with
  ISO 23247, not third-party certified.
- Same-origin assets only (no JS or font CDNs). Esri raster tiles are the only external fetch.
- WCAG AA text contrast >= 4.5:1, HTML text >= 12 px, SVG chart text >= 10 px. No eyebrow or
  kicker labels above headings. `IBM Plex Mono` only for numeric figures and unit measures,
  never for words (mode names, "ресурс", "лимит", "Wi", "P80" stay in Plex Sans).
- Icons are authored SVG (sprite in `index.html` or inline `<svg>`), never Unicode glyphs or
  emoji. The `›` chevron and `→` arrows in the brief are drawn as SVG (`#km-i-chev`,
  `#km-i-arrow`), not typed characters. Text CTAs may end with a drawn arrow icon.
- Keep the v1 warm survey-sheet palette tokens in `styles.css :root`. Material tokens
  (`--mat-*`) stay; S1 may read them.
- Preserve `data-mode-set="MONITOR|ADVISORY|AUTO"`, `body[data-mode]` and every backend API
  string. Mode labels shown to people are localized (§9.1).
- Preserve the v1 kill-switch proposal UX (`syncProposalsKill`, `core.gate.proposals.kill_notice`,
  `.km-proposals-status`, disabled Apply buttons while engaged).
- `prefers-reduced-motion: reduce`: every timeline here resolves instantly or within 250 ms,
  no drift, no counters, no stroke reveals.

## 2. Motion tokens

CSS (`styles.css :root`, S3; the preloader critical CSS repeats literals):

```
--ease-cinematic: cubic-bezier(0.76, 0, 0.24, 1);  /* camera, veil, curtain, view swap */
--ease-out:       cubic-bezier(0.16, 1, 0.3, 1);   /* entrances, pins, panels, counters */
--ease-soft:      cubic-bezier(0.22, 1, 0.36, 1);  /* settling, hover lift, chart strokes */
--dur-fast: 160ms; --dur: 160ms; --dur-base: 240ms; --dur-slow: 320ms; --dur-panel: 420ms;
--dur-veil: 520ms; --dur-curtain: 760ms; --dur-pin-stagger: 70ms;
```

JS: `import { EASE, DUR, tween, pause, wait, nextFrame, animateCounter, prefersReducedMotion }
from './motion.js'` (exact values in `js/motion.js`: camera 1400, cluster 1700, dive 1100,
overview 1600, reveal 1900, revealFast 250, counter 720, chartReveal 1400 ms).

Hover/press: `--dur-fast` + `--ease-soft`. Panels (drawer, showcase dock, closing card):
`--dur-panel` + `--ease-out`, translate 12–16 px plus opacity, no bounce. One authored moment
per transition; do not stack entrance animations on every child.

## 3. Boot and preloader ready-gate (app.js, index.html, S2 CSS)

Stages, in order: `['atlas', 'sites', 'scene', 'stream']`; `minDisplayMs: 1500` (120 ms with
`?notour=1` or reduced motion); `hardTimeoutMs: 8500` (lift anyway, never hang).

| Stage | Done when |
|---|---|
| `atlas` | `map.waitUntilReady()` resolved (MapLibre `load` + first viewport tiles idle, or the offline paper map drawn) |
| `sites` | sites fetched and the 5 plant markers mounted (`map.waitUntilReady()` returns `{ sitesMounted: true }`) |
| `scene` | `stage.precompile()` resolved (shaders compiled, one warm frame rendered off-screen) |
| `stream` | first SSE `hello` or `snapshot` (or 4 s without SSE, then REST state) |

Lift: add `.is-lifting` to `#cinema-preloader` (clip-path `inset(0 0 100% 0)`, 760 ms,
`--ease-cinematic`), set `body[data-curtain-lifted="true"]`, then `.is-gone` after 680 ms.

Critical CSS (S2 writes `preloader-critical.css`; the Lead inlines it verbatim in `<head>`):
mirrors hydro `index.html` lines 37–248 with these DOM ids/classes and values:

```html
<div class="cinema-preloader" id="cinema-preloader" role="status" aria-live="polite" aria-label="OpenEgiz">
  <div class="preloader-sheet" aria-hidden="true">
    <p class="preloader-extent is-nw" translate="no">56° N · 46° E</p>
    <p class="preloader-extent is-se" translate="no">40° N · 88° E</p>
  </div>
  <div class="preloader-brand-wrap">
    <img class="preloader-logo" src="/img/openegiz-logo-animated-light.svg" alt="OpenEgiz" width="220" height="192" fetchpriority="high" loading="eager">
    <p class="preloader-tagline" id="preloader-tagline" data-i18n="core.preloader.tagline">…</p>
  </div>
  <div class="preloader-progress">
    <div class="preloader-rail" aria-hidden="true"><div class="preloader-bar-fill" id="preloader-bar-fill"></div></div>
    <ol class="preloader-stages" id="preloader-stages">
      <li class="preloader-stage is-active" data-stage="atlas"><span class="pl-idx" aria-hidden="true">1</span><span data-i18n="core.preloader.stage_atlas">…</span></li>
      … sites (2), scene (3), stream (4)
    </ol>
  </div>
</div>
```

- Paper `#f6f4ee`, outer neatline `#b9b09f`, inner `#d8d2c5`, extents Plex Mono 12 px
  `#55606a`. Active bar and ticks copper `#c84b31`; done stages teal `#1f7a6e` text
  `#17665c`. `.pl-idx` figures in Plex Mono; stage words in Plex Sans 12 px (not mono).
- `body:not([data-curtain-lifted="true"]) #km-shell { visibility: hidden; }` (layout stays,
  so the map and the WebGL canvas measure real sizes behind the curtain: CLS 0).
- Tagline hidden until translated and Plex Sans loaded (`.is-set`), as in hydro.
- Mobile <= 600 px: inset 12 px, stages 2×2 grid. Reduced motion: opacity fade 160 ms.
- Also the old v1 `.km-curtain*` markup and rules are removed (S3 deletes the v1 rules).

## 4. Shell DOM and body state (index.html, app.js)

`<body data-view="map" data-mode="MONITOR" data-scenario="normal" data-drawer="none"
data-tour="off" data-lang="ru">` — the first paint is the map; `plant` is never shown first
unless `?view=plant`.

Body attributes (only `app.js` writes them): `data-view` `map|plant`; `data-mode`;
`data-scenario`; `data-drawer` `none|passport|gate|thread|about`; `data-tour` `on|off`;
`data-tour-scene` (`sites|cluster|assembly|hard_ore|auto_gate|energy|closing`, absent when off);
`data-transition` `idle|diving|surfacing`; `data-curtain-lifted`; `data-stream`;
`data-kill-switch` `engaged|released`; `data-explore` `true` once free mode has started.

Structure:

```
#cinema-preloader
#km-shell
  a.km-skip
  header#km-header[data-occluder]
    .km-header-start: a#km-brand > img.km-brand-mark(src=/img/openegiz-icon-animated-light.svg, 28×28) + span.km-brand-word; span.km-header-rule; h1#km-site-title
    nav#km-view-switch: button.km-view-btn[data-view-target="map"|"plant"][aria-current]  (map first)
    .km-header-end: nav#km-drawer-buttons (gate, thread, about), nav#km-lang, button#km-tour-replay
  main#km-workbench
    section#km-map[data-active]   > #km-map-canvas, #km-map-basemap[data-occluder]
    section#km-stage[data-active] > #km-stage-canvas, #km-pins, #km-stage-status
  div#km-transition-veil[aria-hidden="true"][data-state="idle"]
  nav#km-cam-bar[data-occluder]
  nav#km-dock[data-occluder]           (three .km-dock-group, §9.2)
  div#km-hover-tip[role="tooltip"][data-visible="false"]
  p#km-explore-hint[role="status"][data-visible="false"]
  aside#km-drawer[data-occluder]       (unchanged v1 structure)
  section#km-showcase-dock[data-occluder][hidden]   (§10.1)
  section#km-closing[hidden]                         (§10.2)
  div#km-live.visually-hidden
```

`#km-tour` (v1 left plate) is removed. Favicon: `/img/openegiz-icon-animated-dark.svg`.
Build: `<meta name="km-build" content="20261210-v2">`, every `?v=20261210-v2`.

## 5. Layers and view transitions

- `#km-map` and `#km-stage` are both always laid out full-bleed inside `#km-workbench` and
  never carry `[hidden]` in v2. The inactive one has `data-active="false"`, `inert`,
  `aria-hidden="true"`; CSS (S3): `[data-active="false"] { visibility: hidden; opacity: 0;
  pointer-events: none; }`. The stage is `setPaused(true)` while inactive (except during
  `precompile()` and the hand-off frame).
- `#km-transition-veil` (S3 styles, app.js drives): warm-paper optical zoom-dissolve.
  `data-state`: `idle` (transparent, no pointer events) → `in` (blooms from `--veil-x`/`--veil-y`
  viewport px, radial paper `#f6f4ee` + slight blur/scale of the layer below, `--dur-veil`
  `--ease-cinematic`) → `hold` (opaque paper) → `out` (dissolves to reveal the new layer,
  `--dur-veil` `--ease-out`) → `idle`.
- Enter plant (`app.enterPlantFromMap({ dive = true, fast = false })`):
  `body[data-transition="diving"]` → `map.flyDiveIntoPlant()` (the veil starts blooming at
  ~60 % of the dive from `map.getHeroScreenPoint()`) → veil `hold` → `stage.prepareAssembly()`,
  swap layers, `stage.setPaused(false)`, `stage.setCameraPreset('overview', { animate: false })`
  → veil `out` together with `stage.playAssemblyReveal({ fast })` → pins stagger in on
  reveal-complete → `data-transition="idle"`.
- Return to map (`app.returnToMap()`): veil `in` from centre → swap layers →
  `map.flyToCluster({ animate: false })` → veil `out` → `map.flyToOverview()` (soaring out).
- `?view=plant` deep link: no dive; after the curtain lifts, `playAssemblyReveal({ fast: true })`.

## 6. Stage (cutaway3d.js; cutaway2d.js mirrors the same facade)

`createStage(opts)` keeps v1 options (`host, pinLayer, meta, snapshot, model, renderer, t,
reducedMotion, onSelect, onHover, getOccluderRects`) and the v1 facade (`update,
setCameraPreset, getCameraPreset, select, highlight, setPinsVisible, relayoutPins, setPaused,
resize, reframe, renderFrame, getBoundNodeNames, getPinAnchors, pulseCommand, dispose`,
`kind`, `model`). All 23 canonical node names, `STAGE_NODE_NAMES`, `STAGE_PINS`,
`computePinLayout` and `?model=glb` binding stay. New facade members (DraftStage: same names,
2D-appropriate or no-op, never throwing, Promises always resolve):

| Member | Contract |
|---|---|
| `precompile(): Promise<void>` | `renderer.compile(scene, camera)` + one warm render while the layer is hidden; resolves after that frame. 2D: resolves after one draw. |
| `prepareAssembly(): void` | Put every tier in its pre-reveal rest pose (plinth sunk, equipment lifted/hidden, pipes unextruded, flows 0) and hide pins (`data-visible="false"`). `#km-stage[data-reveal="pending"]`. |
| `playAssemblyReveal({ fast = false } = {}): Promise<void>` | ~1.9 s −X→+X construction wave: 0.00–0.45 s plinth/slab rise and shadow growth; 0.28–1.25 s equipment settles crusher→thickener with weighted ease-out, no bounce; 0.85–1.55 s pipes, `PowerBus_01`, `FeedbackConduit_01`, Safety Gate arch extrude along their axis; 1.30–1.75 s pulp, froth, drum and rake ramp 0→1; 1.60–1.90 s complete. Sets `data-reveal="playing"` then `"done"`, dispatches `km:reveal-complete` on `#km-stage`, then pins stagger in (`data-visible="true"`, `--pin-i` index, CSS delay). `fast` or reduced motion: <= 250 ms. Calling without `prepareAssembly()` first prepares implicitly. |
| `setAssemblyProgress(p: number \| null)` | Test hook: freeze the reveal at fraction `p` (0..1) and render; `null` releases to the settled state. Used for storyboard frames 04/05. |
| `getRevealState(): 'idle'\|'pending'\|'playing'\|'done'` | Mirrors `#km-stage[data-reveal]`. |
| `setSpotlight(ids: string[] \| null)` | `ids` are full thing ids (`org.openegiz.shatyrkul:mill-01`), short twin names (`mill-01`) or node names (`Mill_01`). Non-focused equipment eases (~400 ms) to lower saturation/contrast; focused assemblies keep full material and a faint warm lift. `null` restores. Sets `#km-stage[data-spotlight]` (comma list or absent). |
| `setPinFocus(pinIds: string[] \| null)` | Pin ids from `STAGE_PINS` (`ore, mill, pump, gate, flotation, power`). Others get `data-dimmed="true"` (faded out, `tabindex=-1`, leader hidden, excluded from collision layout). `null` clears. |
| `setDigitalThreadSweep(active: boolean)` | A refined brass-teal crest travels west→east along the process spine `Crusher_01 → Thickener_01` (~2.4 s loop, calm, not neon). `#km-stage[data-thread-sweep]`. |
| `setHovered(thingId \| null)` | External hover: warm rim on the mesh group + `data-hovered="true"` on its pin. |
| `onHover(cb): () => void` | Subscribe; returns unsubscribe. `cb({ thingId, pinId, label, value, clientX, clientY, source })`; `source` `'mesh'\|'pin'`; `thingId: null` on leave. `label` = localized twin name from `meta.twins[].names[lang]`; `value` = the pin's headline reading as plain text (may be `''`). Mesh hover also sets `#km-stage[data-hovering="true"]` (CSS cursor pointer) and the pin's `data-hovered`; pin hover lights the mesh rim. Emitted at most once per frame. |
| `setIdleDrift(enabled: boolean)` | ~0.35° slow turntable breathing around the current preset; any pointer down / wheel / touch / key cancels it until re-enabled. Off under reduced motion. |
| `setCameraPreset(name, { animate = true, durationMs } = {}): Promise<void>` | Eased glide (quintic or critically damped, no overshoot), default 1400 ms. Names: `overview, mill, safetyGate, flotation, pump, energy, section, reset`. `energy` frames `SlurryPump_01` + `Sump_01` + `PowerBus_01` + `Mill_01_Drive`. Sets `#km-stage[data-camera]`. |

Also: hover rim and spotlight never repaint the whole plinth; MONITOR / ADVISORY / AUTO are
expressed by the slim recessed datum bar on the front plinth lip (slate / warm ochre /
malachite-teal), the Safety Gate arch motion, conduit beads, pulp and froth. No full-slab
cyan fill anywhere. The rear `-Z` hall skeleton never occludes `overview`, `mill`,
`safetyGate`, `flotation`, `pump`, `energy` framings.

## 7. Pins (DOM by S1, look by S3)

```html
<button type="button" class="km-pin" data-pin="mill" data-thing-id="org.openegiz.shatyrkul:mill-01"
  data-node="Mill_01" data-side="right|left" data-hidden="false" data-state="normal|attention|auto|pending"
  data-visible="true|false" data-dimmed="false" data-hovered="false" data-selected="false"
  aria-pressed="false" aria-label="…" style="--pin-i: 1; transform: translate3d(x, y, 0)">
  <span class="km-pin-label">Мельница</span>
  <span class="km-pin-value">
    <span class="km-pin-w">P80</span> <span class="km-pin-n">128</span> <span class="km-pin-u">мкм</span>
    <span class="km-pin-sep" aria-hidden="true">·</span> <span class="km-pin-n">2 840</span> <span class="km-pin-u">кВт</span>
  </span>
  <svg class="km-pin-chev" aria-hidden="true" focusable="false"><use href="#km-i-chev"/></svg>
</button>
```

- `.km-pin-w` words (Plex Sans), `.km-pin-n` figures (Plex Mono, tabular), `.km-pin-u` units
  (Plex Mono), `.km-pin-sep` separator. The gate pin value is the localized mode label
  (`core.mode.<MODE>.label`) as `.km-pin-w`, plus pending count / kill state.
- `data-hidden` = layout culling (v1). `data-visible` = reveal/stagger. `data-dimmed` = tour
  focus. `data-hovered` = linked hover. `data-selected` mirrors `aria-pressed`.
- `--pin-i` = order 0..5 by process position (ore, mill, pump, flotation, gate, power) for
  the stagger delay `calc(var(--pin-i) * var(--dur-pin-stagger))`.
- `ensurePinStyle()` in cutaway3d.js keeps only zero-specificity structural fallbacks; all
  look (chevron, lift, borders, states, transitions) lives in `styles.css` (S3).

## 8. Map (map.js, sites.json)

`createMap({ container, sites, t, lang, offline, onEnterPlant })` keeps the v1 controller
(`kind`, `setBasemap`, `getBasemap`, `whenIdle`, `frameSites`, `focusSite`, `setLang`,
`resize`, `dispose`) and adds:

| Member | Contract |
|---|---|
| `waitUntilReady({ timeout = 7000 } = {}): Promise<{ mode: 'maplibre'\|'offline', tilesLoaded: boolean, sitesMounted: boolean }>` | Never rejects. MapLibre `load` + first viewport tiles idle, or the offline map drawn. |
| `onSitesMounted(cb)` / or `sitesMounted` in the above | app.js marks the `sites` stage when markers exist. |
| `flyToOverview({ animate = true, durationMs = 1600 } = {}): Promise<void>` | All 5 plants framed with pitch 16–20°, clear of header, legend, basemap toggle and the bottom dock/showcase dock (read `[data-occluder]` rects). |
| `flyToCluster({ animate = true, durationMs = 1700 } = {}): Promise<void>` | Arc into the Shu cluster, `pitch 56°`, `bearing −16°`, zoom >= 7.2 so mines and haul lines show. |
| `flyDiveIntoPlant({ durationMs = 1100, onProgress } = {}): Promise<void>` | Accelerating dive into the Shatyrkul pin; `onProgress(p)` 0..1 each frame; resolves at the hand-off peak. |
| `getHeroScreenPoint(): { x, y } \| null` | Shatyrkul marker centre in viewport px (veil origin). |
| `showRegionalCard(siteId \| null)` | Anchored compact card for a regional plant: name, region, status line ("Действующая обогатительная фабрика · двойник не подключён"), CTA "К живому двойнику Шатыркуля" (`[data-fly-hero]`) that calls `flyToCluster()` then shows the hero card. |
| `setTourMode(active: boolean)` | Closes cards/tooltips; legend stays; hero CTA hidden while the tour drives. |

Sites data: `features` stays exactly the 5 concentrating plants (backend test
`test_static_mime_and_sites` asserts the ids). Add a top-level
`"cluster_mines": [ { "id": "shatyrkul-mine", "coordinates": [74.24, 43.61], "approx": true,
"name": {ru,kk,en}, "note": {ru,kk,en} }, { "id": "zhaisan-mine", "coordinates": [73.759,
43.546], "approx": true, … "ориентир" … } ]` plus `"haul_lines"` if needed. Mines render
only at `zoom >= 6.8` as small mineral-diamond glyphs with dashed haul arcs to the plant;
labels say approximate reference (`ориентир`). Optional faint direction note toward Balkhash.

DOM hooks: `#km-map[data-zoom-tier="national|cluster"]`, markers
`button.km-site[data-site-id][data-role="hero|beacon"]`, hero card `.km-site-card--hero` with
`[data-enter-plant]` (`Шатыркульская ОФ · Живой двойник · Войти в фабрику`), regional card
`.km-site-card[data-site-id]` with `[data-fly-hero]`, mines `.km-mine[data-mine-id][data-approx="true"]`,
legend `.km-map-legend[data-occluder]` (Пилотный двойник · Региональные фабрики · Рудники
кластера when zoomed). Map styling stays inside map.js `MODULE_CSS` using the shared tokens.
Clicking the hero marker or `[data-enter-plant]` calls `onEnterPlant('shatyrkul-of')`; app.js
runs the dive. A hover tooltip closes when a card opens or a zoom starts.

## 9. Shell UI (S3 styles + copy; app.js wiring)

### 9.1 Mode labels
`core.mode.MONITOR.label` Наблюдение / Бақылау / Monitor; `core.mode.ADVISORY.label`
Советник / Кеңесші / Advisory; `core.mode.AUTO.label` Авто / Авто / Auto. The canonical codes
appear only as quiet secondary metadata inside the Gate drawer and its audit log
(`.km-mode-code`, Plex Mono 12 px, `--ink-3`).

### 9.2 Dock `#km-dock`
```
nav#km-dock
  div.km-dock-group[data-group="control"]  > span.km-dock-caption[data-i18n=core.dock.group.control] + div#km-mode-switch[role=radiogroup] > button[data-mode-set] (span.km-mode-dot + span.km-mode-name[data-i18n=core.mode.X.label] [+ #km-pending-count])
  div.km-dock-group[data-group="scenario"] > span.km-dock-caption + div#km-scenarios > button[data-scenario-set] (v1 four)
  div.km-dock-group[data-group="result"]   > span.km-dock-caption + abbr.km-badge--sim + div#km-kpis
      button.km-kpi[data-kpi="recovery_pct"][data-kpi-jump] > span.km-kpi-label + span.km-kpi-value[data-kpi-value] + span[data-kpi-delta] + svg.km-kpi-cue(#km-i-chart)
      (p80_um, specific_energy_kwh_t likewise)
```
Groups separated by hairlines; captions 12 px Plex Sans `--ink-3`. Desktop
`?view=plant&notour=1` keeps >= 84 % of the stage unobstructed. `charts.js createDock` renders
the KPI values/deltas into this DOM (one writer). KPI click → `shell.openDrawer('gate', { kpi })`.

### 9.3 Other surfaces
- `#km-cam-bar`: `button[data-cam-preset="overview|mill|safetyGate|flotation|pump"][aria-pressed]`
  with `span[data-i18n="core.cam.<name>"]`; top-centre under the header; hidden on the map
  view, during the tour and on <= 600 px (collapses to a compact scroller or hides).
- `#km-hover-tip`: `.km-hover-tip-title`, `.km-hover-tip-value` (figures split as in §7 is
  optional; plain text allowed), `.km-hover-tip-hint` (`core.hover.hint` + `#km-i-arrow`).
  Positioned by app.js with `transform: translate3d()`; kept 12 px inside the viewport; shown
  only for `source: 'mesh'`.
- `#km-explore-hint`: pill above the dock, `core.explore.hint`, `data-visible`; app.js shows
  it once after the tour's «Попробовать самому» (localStorage `openegiz_km_explore_hint`) and
  hides it on first drag/click or after 9 s.
- `body[data-tour="on"]`: `#km-dock`, `#km-cam-bar`, `#km-drawer-buttons`, `#km-view-switch`
  and `#km-tour-replay` fade out (and are `inert` via app.js); brand, title, language stay.

## 10. Tour surfaces (tour.js fills; S3 styles)

### 10.1 `#km-showcase-dock`
Wide calm bottom-centred plate modelled on hydro `#showcase-dock` (hydro `styles.css` 4908+):
```
section#km-showcase-dock[data-occluder][data-scene][hidden]
  div.km-sd-main
    div.km-sd-copy > h2#km-sd-title.km-sd-title + p#km-sd-body.km-sd-body
    div#km-sd-side.km-sd-side     (scene extras, below)
  div.km-sd-foot
    div.km-sd-progress > span#km-sd-count.km-sd-count (mono figures "3 / 7") + ol#km-sd-dots.km-sd-dots > li > button[data-step][aria-current="step"]
    div.km-sd-actions > button[data-tour-action="skip"].km-sd-btn--ghost, button[data-tour-action="prev"].km-sd-btn--ghost,
                         button[data-tour-action="next"].km-sd-btn--primary > span.km-sd-next-label + svg.km-sd-arrow(#km-i-arrow)
```
Side-slot pieces: `dl.km-sd-figures > div.km-sd-figure > dt + dd[data-tone="good|bad|caution"]`
(figures mono, `[data-counter]`); `abbr.km-sd-badge` (СИМ); `ul.km-sd-facts > li` (scene 2);
`div.km-sd-chart[data-tour-chart]` + `div.km-sd-legend`; `div.km-sd-toggle[role="radiogroup"]
> button[data-tour-mode|data-tour-scenario][aria-checked]`; `p.km-sd-note` (simulator note).
Desktop: max-width ~1080 px, bottom 16 px, never covering the focused machinery's centre; the
3D stage reframes into the space above it via `[data-occluder]`. <= 600 px: full-width
bottom sheet, side slot below the copy, chart >= 120 px tall.

### 10.2 `#km-closing`
```
section#km-closing[hidden][role="dialog"][aria-modal="false"][aria-labelledby="km-closing-title"][data-state]
  div.km-closing-card
    img.km-closing-logo(src=/img/openegiz-logo-animated-light.svg, 140×122)
    h2#km-closing-title.km-closing-title + p.km-closing-body
    ol.km-closing-chain > li[data-kind][data-present] > span   (7 links, drawn arrows between)
    div.km-closing-pillars > div.km-closing-pillar > h3 + p   (×3)
    p.km-closing-lab   (credential line; figures in span.km-num)
    div.km-closing-actions > button[data-closing-cta="back"].km-closing-btn--quiet,
                             button[data-closing-cta="replay"].km-closing-btn--ghost,
                             button[data-closing-cta="explore"].km-closing-btn--primary
```
Centred over the softly blurred maquette (`--dur-panel`), max-width ~880 px, generous padding,
12–16 px radius, single soft shadow. The showcase dock is hidden in scene 7.

### 10.3 Scenes (tour.js; manual only — no timers)
1 `sites` map overview, 5 plants; 2 `cluster` `flyToCluster`; 3 `assembly` dive +
`playAssemblyReveal`, pins `['mill','flotation']`; 4 `hard_ore` preset `mill`, spotlight
crusher/conveyor/mill/flotation, `hard_ore_25` + MONITOR, pins `['ore','mill']`; 5 `auto_gate`
preset `safetyGate`, spotlight gate + conduit + actuators, AUTO, chart + inline toggle, pins
`['gate','flotation']`; 6 `energy` preset `energy`, spotlight pump + power bus,
`pump_bearing_wear`, pins `['pump','power']`; 7 `closing` preset `overview`,
`setDigitalThreadSweep(true)`, `#km-closing`. Keys: `←`/`→`, `Esc` exits (Skip semantics),
dots jump. Camera `setIdleDrift(true)` after each glide settles.

## 11. Charts (charts.js, S3)

`renderTrajectoryChart(host, opts)` keeps v1 options and gains `reveal` (bool; stroke-
dashoffset entrance over `DUR.chartReveal` with `--ease-soft` on first draw and on
`replay()`), `tStart` (sim time; the x-domain and both series start there, so no pre-switch
samples or clock jumps appear), and `compact` (tour styling, no axis note). The live path is
monotone in time; if consecutive samples go backwards in `t` or jump by more than 5× the
median step, the buffer resets to the later segment instead of drawing a vertical drop.
Methods: `update(history)`, `setKpi(kpi, label)`, `replay()`, `resize()`, `dispose()`.
`createHistoryBuffer` keeps its v1 API and drops out-of-order samples.

## 12. Drawers (drawers.js, S3)

`createDrawer(...)`/`createDrawerHost` keep v1 behaviour. `open('gate', { kpi })` selects that
KPI chart tab and scrolls the chart section into view (smooth, reduced-motion aware). Gate
mode buttons show the localized label with the canonical code as `.km-mode-code` metadata.
Drawer slide-in uses `--dur-panel` `--ease-out`; tab content cross-fades `--dur-slow`.

## 13. i18n

Base catalogs `{ru,kk,en}.json` (S3) add: `core.mode.{MONITOR,ADVISORY,AUTO}.label`,
`core.dock.group.{control,scenario,result}`, `core.kpi.open_chart` (`{kpi}` placeholder),
`core.cam.{aria,overview,mill,safetyGate,flotation,pump}`, `core.hover.hint`,
`core.explore.hint`, `core.preloader.{tagline,stage_atlas,stage_sites,stage_scene,stage_stream}`,
`core.view.back_to_map`, `core.transition.entering` (live-region text), `stage.reveal.done`.
RU default; ҚАЗ idiomatic (no mid-word breaks, no English leaks); EN natural. Explain jargon
at first use (`P80 — крупность помола`, `MPC — оптимизатор уставок`).
Map overlay `map.{ru,kk,en}.json` (S2): legend, regional card, mines, haul note, hero card.
Tour overlay `tour.{ru,kk,en}.json` (Lead): all scene and closing copy. Do not add new
`map.*`/`tour.*` keys to the base catalogs.

## 14. Test hooks (E2E)

`window.KM` = `{ version, ready, store, api, shell, stage, map, tour, preloader, motion }`;
`window` event `km:ready`; `#km-stage[data-ready|data-reveal|data-camera|data-spotlight|data-hovering]`;
`#km-map[data-active|data-zoom-tier]`; `#cinema-preloader.is-lifting|.is-gone`;
`body[data-curtain-lifted]`; `KM.stage.setAssemblyProgress(p)`; `KM.tour.go(index)`;
`KM.preloader.hold()` (test only, `?holdcurtain=1` keeps the curtain up for frame 01).
