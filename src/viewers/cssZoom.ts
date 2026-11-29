import { debounce } from '../core/dom';
import { clampScale, scaleAfterResize, shouldSnapToFit, wheelZoomFactor } from '../pdf/zoomRules';
import type { ZoomTarget } from './types';

const GUTTER = 32;

/**
 * Zoom for fixed-width HTML pages (Word page view, slides). Same rules as the PDF view: the point
 * under the cursor stays put, a zoom that ends near fit width snaps to it, and resizing the
 * window keeps fit-width readers at fit width.
 */
export class CssZoom implements ZoomTarget {
  private scale = 1;
  private atFit = true;
  private lastWidth = 0;
  private readonly observer: ResizeObserver;
  private readonly listeners = new AbortController();

  constructor(
    private readonly scroller: HTMLElement,
    private readonly content: HTMLElement,
    /** Width of the content at 100%, in CSS px. */
    private readonly naturalWidth: () => number,
    private readonly onChange: () => void,
  ) {
    scroller.addEventListener(
      'wheel',
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        this.zoomAt(this.scale * wheelZoomFactor(event.deltaY, event.deltaMode), event.clientX, event.clientY);
      },
      { passive: false, signal: this.listeners.signal },
    );
    this.observer = new ResizeObserver(() => this.resized());
    this.observer.observe(scroller);
  }

  private fit(): number {
    return clampScale((this.scroller.clientWidth - GUTTER) / Math.max(1, this.naturalWidth()));
  }

  private readonly settle = debounce(() => {
    if (shouldSnapToFit(this.scale, this.fit())) this.fitWidth();
  }, 350);

  private apply(scale: number, anchorX: number, anchorY: number): void {
    const rect = this.scroller.getBoundingClientRect();
    const x = anchorX - rect.left;
    const y = anchorY - rect.top;
    const contentX = (this.scroller.scrollLeft + x) / this.scale;
    const contentY = (this.scroller.scrollTop + y) / this.scale;
    this.scale = scale;
    this.content.style.zoom = String(scale);
    this.scroller.scrollLeft = contentX * scale - x;
    this.scroller.scrollTop = contentY * scale - y;
    this.onChange();
  }

  private zoomAt(scale: number, clientX: number, clientY: number): void {
    this.atFit = false;
    this.apply(clampScale(scale), clientX, clientY);
    this.settle();
  }

  private zoomCentered(scale: number): void {
    const rect = this.scroller.getBoundingClientRect();
    this.zoomAt(scale, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  private resized(): void {
    const width = this.scroller.clientWidth;
    if (width <= 0) return;
    if (this.lastWidth > 0 && width !== this.lastWidth) {
      const next = this.atFit ? this.fit() : scaleAfterResize(this.scale, this.lastWidth - GUTTER, width - GUTTER, this.naturalWidth());
      const rect = this.scroller.getBoundingClientRect();
      this.apply(next, rect.left, rect.top);
    }
    this.lastWidth = width;
  }

  zoomIn(): void {
    this.zoomCentered(this.scale * 1.2);
  }

  zoomOut(): void {
    this.zoomCentered(this.scale / 1.2);
  }

  fitWidth(): void {
    this.atFit = true;
    const rect = this.scroller.getBoundingClientRect();
    this.apply(this.fit(), rect.left, rect.top);
  }

  /** Starts at fit width, but never blows small pages up past 100% on wide screens. */
  initial(): void {
    this.lastWidth = this.scroller.clientWidth;
    const fit = this.fit();
    this.atFit = fit <= 1;
    const rect = this.scroller.getBoundingClientRect();
    this.apply(Math.min(1, fit), rect.left, rect.top);
  }

  label(): string {
    return `${Math.round(this.scale * 100)}%`;
  }

  destroy(): void {
    this.observer.disconnect();
    this.listeners.abort();
  }
}
