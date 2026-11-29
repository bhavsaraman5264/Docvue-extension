import { h, replaceChildren } from '../core/dom';
import { t } from '../core/i18n';
import { updateSettings, type Settings } from '../core/settings';
import { CssZoom } from './cssZoom';
import { DomFind } from './domFind';
import { FontZoom } from './fontZoom';
import type { DocumentView, ViewHost, ZoomTarget } from './types';

/**
 * Word (.docx) with docx-preview. "Page" view draws real pages with margins, headers and
 * footers; "Read" view lets the text flow to the window, like the app's two Word modes.
 */
export async function createDocxView(blob: Blob, host: ViewHost, settings: Settings): Promise<DocumentView> {
  const { renderAsync } = await import('docx-preview');
  const styleHost = h('div');
  const body = h('div', { class: 'docx-body' });
  const scroller = h('div', { class: 'doc-scroller', tabIndex: 0 }, styleHost, body);
  let pageView = settings.wordPageView;
  let zoom: (ZoomTarget & { destroy(): void }) | null = null;
  let cssZoom: CssZoom | null = null;
  let isMounted = false;

  const render = async () => {
    zoom?.destroy();
    body.style.zoom = '';
    body.style.fontSize = '';
    replaceChildren(body);
    replaceChildren(styleHost);
    scroller.classList.toggle('read-view', !pageView);
    await renderAsync(blob, body, styleHost, {
      className: 'docx',
      inWrapper: true,
      ignoreWidth: !pageView,
      ignoreHeight: !pageView,
      ignoreFonts: false,
      breakPages: pageView,
      ignoreLastRenderedPageBreak: true,
      experimental: true,
      trimXmlDeclaration: true,
      useBase64URL: false,
      renderHeaders: pageView,
      renderFooters: pageView,
      renderFootnotes: true,
      renderEndnotes: true,
    });
    if (pageView) {
      const naturalWidth = () => (body.querySelector('section.docx') as HTMLElement | null)?.offsetWidth ?? 816;
      cssZoom = new CssZoom(scroller, body, naturalWidth, host.onZoomChange);
      // Fit needs the real window width, known only once the view is on screen.
      if (isMounted) cssZoom.initial();
      zoom = cssZoom;
    } else {
      cssZoom = null;
      zoom = new FontZoom(scroller, body, host.onZoomChange, 16);
    }
    host.onZoomChange();
  };
  await render();

  const toggle = h(
    'div',
    { class: 'segmented', attrs: { role: 'group' } },
    ...(['page', 'read'] as const).map((mode) => {
      const button = h(
        'button',
        {
          type: 'button',
          attrs: { 'aria-pressed': String((mode === 'page') === pageView) },
          on: {
            click: async () => {
              if ((mode === 'page') === pageView) return;
              pageView = mode === 'page';
              toggle.querySelectorAll('button').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
              await updateSettings({ wordPageView: pageView });
              await render();
            },
          },
        },
        t(mode === 'page' ? 'view_page' : 'view_read'),
      );
      return button;
    }),
  );

  return {
    element: scroller,
    toolbar: [toggle],
    zoom: {
      zoomIn: () => zoom?.zoomIn(),
      zoomOut: () => zoom?.zoomOut(),
      fitWidth: () => zoom?.fitWidth(),
      label: () => zoom?.label() ?? '100%',
    },
    find: new DomFind(() => body),
    mounted: () => {
      isMounted = true;
      cssZoom?.initial();
      scroller.focus({ preventScroll: true });
    },
    print: async () => window.print(),
    destroy: () => zoom?.destroy(),
  };
}
