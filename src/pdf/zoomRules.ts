/**
 * Pure zoom rules, ported from the app's ZoomRules.kt. They keep pages straight and in place:
 * a zoom that ends close to "fit width" snaps to it, and a window resize keeps the reader's
 * chosen size relative to the new width instead of leaving the page half off screen.
 */
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 8;
const FIT_EPSILON = 0.01;
const SNAP_TO_FIT_RANGE = 0.08;

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** The scale at which a page `pageWidth` CSS px wide (at scale 1) fills `viewWidth`. */
export function fitScale(viewWidth: number, pageWidth: number): number {
  if (viewWidth <= 0 || pageWidth <= 0) return 1;
  return clampScale(viewWidth / pageWidth);
}

export function isAtFit(scale: number, fit: number): boolean {
  return Math.abs(scale - fit) <= FIT_EPSILON * fit;
}

/** After a pinch, a page almost at fit width goes exactly to fit width rather than staying slightly off. */
export function shouldSnapToFit(scale: number, fit: number): boolean {
  return !isAtFit(scale, fit) && Math.abs(scale - fit) <= SNAP_TO_FIT_RANGE * fit;
}

/** New scale after the window width changes. Readers at fit stay at fit; others keep their relative size. */
export function scaleAfterResize(oldScale: number, oldViewWidth: number, newViewWidth: number, pageWidth: number): number {
  const oldFit = fitScale(oldViewWidth, pageWidth);
  const newFit = fitScale(newViewWidth, pageWidth);
  const wanted = isAtFit(oldScale, oldFit) ? newFit : (oldScale * newFit) / oldFit;
  return clampScale(wanted);
}

/**
 * Converts a wheel event into a zoom factor. Mouse wheels send big line steps; trackpad pinches
 * arrive as ctrl+wheel with small pixel deltas and need a smooth exponential curve.
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  if (deltaMode === 1) return Math.pow(1.1, -Math.sign(deltaY) * Math.min(3, Math.abs(deltaY)));
  if (Math.abs(deltaY) >= 50 && Number.isInteger(deltaY)) return Math.pow(1.1, -Math.sign(deltaY));
  return Math.exp(-deltaY / 100);
}
