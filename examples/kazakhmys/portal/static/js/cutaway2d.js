/**
 * Canvas2D stage entry (STAGE2B_CONTRACT.md §5.2, V2_EXPERIENCE_CONTRACT.md §6). The fallback
 * renderer lives in cutaway3d.js (one module, so a lost WebGL context can swap in place) and
 * exposes the same v2 facade (assembly reveal, spotlight, pin focus, thread sweep, linked
 * hover, eased presets); this file only re-exports it under the contract name. app.js uses
 * cutaway3d.js with `renderer: 'canvas2d'` for `?renderer=canvas2d`.
 */
export { createCanvas2DStage, createCanvas2DStage as createStage } from './cutaway3d.js';
