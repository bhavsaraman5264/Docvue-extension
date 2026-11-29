import { h } from '../core/dom';
import { CssZoom } from './cssZoom';
import type { DocumentView, ViewHost } from './types';

/** Photos open too, so a dropped JPG is not a dead end. */
export async function createImageView(blob: Blob, host: ViewHost): Promise<DocumentView> {
  const url = URL.createObjectURL(blob);
  const image = h('img', { class: 'image-view', src: url, alt: host.fileName });
  await image.decode().catch(() => undefined);
  const holder = h('div', { class: 'image-holder' }, image);
  const scroller = h('div', { class: 'doc-scroller', tabIndex: 0 }, holder);
  const zoom = new CssZoom(scroller, holder, () => image.naturalWidth || 800, host.onZoomChange);
  return {
    element: scroller,
    zoom,
    mounted: () => {
      zoom.initial();
      scroller.focus({ preventScroll: true });
    },
    destroy: () => {
      zoom.destroy();
      URL.revokeObjectURL(url);
    },
  };
}
