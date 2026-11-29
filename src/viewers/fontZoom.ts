import { wheelZoomFactor } from '../pdf/zoomRules';
import type { ZoomTarget } from './types';

const MIN = 0.6;
const MAX = 3;
const BASE_PX = 17;

/**
 * Zoom for reflowing text (reading view, plain text): the text gets bigger and re-wraps to the
 * window, so there is never sideways scrolling. Like the app's PinchFontSize.
 */
export class FontZoom implements ZoomTarget {
  private scale = 1;
  private readonly listeners = new AbortController();

  constructor(
    scroller: HTMLElement,
    private readonly content: HTMLElement,
    private readonly onChange: () => void,
    private readonly basePx = BASE_PX,
  ) {
    this.apply();
    scroller.addEventListener(
      'wheel',
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        this.set(this.scale * wheelZoomFactor(event.deltaY, event.deltaMode));
      },
      { passive: false, signal: this.listeners.signal },
    );
  }

  destroy(): void {
    this.listeners.abort();
  }

  private set(scale: number): void {
    this.scale = Math.min(MAX, Math.max(MIN, scale));
    this.apply();
    this.onChange();
  }

  private apply(): void {
    this.content.style.fontSize = `${(this.basePx * this.scale).toFixed(2)}px`;
  }

  zoomIn(): void {
    this.set(this.scale * 1.15);
  }

  zoomOut(): void {
    this.set(this.scale / 1.15);
  }

  fitWidth(): void {
    this.set(1);
  }

  label(): string {
    return `${Math.round(this.scale * 100)}%`;
  }
}
