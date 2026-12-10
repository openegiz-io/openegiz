/**
 * Shared motion vocabulary for the Shatyrkul v2 portal (V2_EXPERIENCE_CONTRACT.md §2).
 *
 * One easing family and one timing scale for every module (stage, map, tour, shell), so the
 * map dive, the veil, the assembly reveal, the drawers and the counters breathe at the same
 * tempo. The CSS twins of these values live in styles.css `:root` (`--ease-*`, `--dur-*`).
 *
 * Owned by the Lead Director; specialists import it read-only.
 */

/** Solve a CSS cubic-bezier(x1, y1, x2, y2) timing function for progress t in [0, 1]. */
export function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  const dsx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  const solve = (x) => {
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const err = sx(t) - x;
      if (Math.abs(err) < 1e-6) return t;
      const d = dsx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 24; i += 1) {
      const v = sx(t);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };
  return (p) => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    return sy(solve(p));
  };
}

/** Easing curves; names match the CSS custom properties `--ease-cinematic|out|soft`. */
export const EASE = Object.freeze({
  cinematic: cubicBezier(0.76, 0, 0.24, 1), // camera glides, veil, curtain, view swaps
  out: cubicBezier(0.16, 1, 0.3, 1), // entrances, pins, panels, counters
  soft: cubicBezier(0.22, 1, 0.36, 1), // equipment settling, hover lifts, chart strokes
  linear: (p) => Math.min(1, Math.max(0, p)),
});

/** Timing scale in ms; CSS twins are `--dur-*` in styles.css. */
export const DUR = Object.freeze({
  instant: 0,
  fast: 160, // hover, focus, pressed
  base: 240, // small state changes, tooltip
  slow: 320, // text swaps, tab content
  panel: 420, // drawer, showcase dock, closing card
  veil: 520, // #km-transition-veil bloom / release
  curtain: 760, // preloader clip-path lift
  camera: 1400, // default preset glide
  cluster: 1700, // map.flyToCluster
  dive: 1100, // map.flyDiveIntoPlant
  overview: 1600, // map.flyToOverview
  reveal: 1900, // stage.playAssemblyReveal
  revealFast: 250, // reveal with { fast: true }
  pinStagger: 70, // per-pin delay after reveal-complete
  counter: 720, // animateCounter
  chartReveal: 1400, // tour chart stroke-dashoffset entrance
});

export function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * rAF tween. Returns a Promise (resolves `true` when finished, `false` when cancelled) with a
 * `cancel()` method. Reduced motion or duration <= 0 jumps straight to the end state.
 */
export function tween({ duration = DUR.base, ease = EASE.out, onUpdate, signal } = {}) {
  let raf = 0;
  let settle = null;
  const promise = new Promise((resolve) => {
    settle = resolve;
    if (prefersReducedMotion() || duration <= 0) {
      onUpdate?.(1, 1);
      resolve(true);
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      if (signal?.aborted) {
        resolve(false);
        return;
      }
      const p = Math.min(1, (now - t0) / duration);
      onUpdate?.(ease(p), p);
      if (p < 1) raf = requestAnimationFrame(step);
      else resolve(true);
    };
    raf = requestAnimationFrame(step);
  });
  promise.cancel = () => {
    cancelAnimationFrame(raf);
    settle?.(false);
  };
  return promise;
}

export const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** Resolve after `ms`, or immediately under reduced motion. */
export const pause = (ms) => (prefersReducedMotion() ? Promise.resolve() : wait(ms));

/** Next painted frame (two rAFs: style flush + paint). */
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

/**
 * Count a figure toward `target` on the compositor rhythm without widening its column.
 * `format(value)` returns the full display string (number + unit); mono figures make 1 glyph
 * ~ 1ch, so the final string length is reserved as `min-width` before counting starts.
 * Counting starts from the figure currently shown (`el.dataset.countValue`) or `from`.
 */
export function animateCounter(el, target, { format = (v) => String(Math.round(v)), duration = DUR.counter, from } = {}) {
  if (!el) return Promise.resolve(false);
  const end = Number(target);
  if (!Number.isFinite(end)) {
    el.textContent = '—';
    delete el.dataset.countValue;
    return Promise.resolve(false);
  }
  const startVal = Number.isFinite(Number(from)) ? Number(from) : Number(el.dataset.countValue);
  const finalText = format(end);
  el.style.minWidth = `${finalText.length}ch`;
  el._kmCounter?.cancel?.();
  if (!Number.isFinite(startVal) || startVal === end) {
    el.textContent = finalText;
    el.dataset.countValue = String(end);
    return Promise.resolve(true);
  }
  const run = tween({
    duration,
    ease: EASE.out,
    onUpdate: (e) => {
      el.textContent = e >= 1 ? finalText : format(startVal + (end - startVal) * e);
    },
  });
  el._kmCounter = run;
  return run.then((ok) => {
    // A newer count took over this element: leave its text alone.
    if (el._kmCounter !== run) return ok;
    el._kmCounter = null;
    el.textContent = finalText;
    el.dataset.countValue = String(end);
    return ok;
  });
}
