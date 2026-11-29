import 'pdfjs-dist/web/pdf_viewer.css';
import '../styles/pdf.css';
import { debounce, h } from '../core/dom';
import { t } from '../core/i18n';
import { loadReadingState, saveReadingState } from '../core/readingState';
import type { Settings } from '../core/settings';
import { updateSettings } from '../core/settings';
import { loadViewerComponents, type PDFDocumentProxy } from '../pdf/pdfjs';
import { clampScale, fitScale, scaleAfterResize, shouldSnapToFit, wheelZoomFactor } from '../pdf/zoomRules';
import { iconButton, setPressed, type MenuEntry } from '../ui/components';
import { printPdf } from './pdfPrint';
import { PdfSidebar } from './pdfSidebar';
import type { DocumentView, FindResult, ViewHost } from './types';

/** pdf.js enums, repeated here so this file does not import pdf.js values eagerly. */
const SCROLL_VERTICAL = 0;
const SCROLL_PAGE = 3;
const SPREAD_NONE = 0;
const SPREAD_ODD = 1;
const FIND_NOT_FOUND = 1;
const FIND_PENDING = 3;
/** Space pdf.js keeps around pages when it fits them to the width. */
const VIEW_PADDING = 40;
const PRESETS = ['auto', 'page-width', 'page-fit', 'page-actual'];

/**
 * The PDF view. pdf.js draws the pages; Docvue owns the zoom behaviour, which is the app's main
 * promise: zoom keeps the point under the cursor or fingers fixed, never leaves pages off-centre,
 * snaps to fit width when close, and re-renders sharp once the gesture ends.
 */
export async function createPdfView(pdf: PDFDocumentProxy, host: ViewHost, settings: Settings): Promise<DocumentView> {
  const { EventBus, PDFLinkService, PDFFindController, PDFViewer, LinkTarget } = await loadViewerComponents();

  const viewerElement = h('div', { class: 'pdfViewer' });
  const container = h('div', { class: 'pdf-container', tabIndex: 0 }, viewerElement);
  const sidebar = new PdfSidebar(
    pdf,
    (page) => (viewer.currentPageNumber = page),
    (dest) => void linkService.goToDestination(dest),
  );
  const root = h('div', { class: 'pdf-root' }, sidebar.element, h('div', { class: 'pdf-stage' }, container));
  root.classList.toggle('night', settings.pdfNight);

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({
    container,
    viewer: viewerElement,
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    annotationMode: 2, // ENABLE_FORMS: forms can be filled in
    removePageBorders: false,
    maxCanvasPixels: 2 ** 25,
  });
  linkService.setViewer(viewer);

  const saved = settings.rememberPage ? await loadReadingState(host.readingKey) : undefined;

  /* ---------- Zoom ---------- */

  const pageWidthAtOne = (): number => {
    const view = viewer.getPageView(Math.max(0, viewer.currentPageNumber - 1)) as { viewport?: { width: number } } | undefined;
    return view?.viewport ? view.viewport.width / viewer.currentScale : 612 * (96 / 72);
  };
  const viewWidth = () => container.clientWidth - VIEW_PADDING;

  /** Origin for pdf.js, which measures from the container's offset position. */
  const originFor = (clientX: number, clientY: number): [number, number] => {
    const rect = container.getBoundingClientRect();
    const [top, left] = [container.offsetTop, container.offsetLeft];
    return [clientX - rect.left + left, clientY - rect.top + top];
  };

  const settle = debounce(() => {
    const fit = fitScale(viewWidth(), pageWidthAtOne());
    if (shouldSnapToFit(viewer.currentScale, fit)) viewer.currentScaleValue = 'page-width';
  }, 350);

  const zoomBy = (factor: number, origin?: [number, number]) => {
    const target = clampScale(viewer.currentScale * factor);
    if (Math.abs(target - viewer.currentScale) < 0.001) return;
    viewer.updateScale({ scaleFactor: target / viewer.currentScale, origin, drawingDelay: 300 });
    settle();
  };

  const stepZoom = (direction: 1 | -1) => {
    const rect = container.getBoundingClientRect();
    // Buttons zoom around the middle of the screen, so the page stays where the reader is looking.
    zoomBy(direction > 0 ? 1.2 : 1 / 1.2, originFor(rect.left + rect.width / 2, rect.top + rect.height / 2));
  };

  container.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomBy(wheelZoomFactor(event.deltaY, event.deltaMode), originFor(event.clientX, event.clientY));
    },
    { passive: false },
  );

  // Touch screens: two-finger pinch zooms around the point between the fingers.
  let pinch: { distance: number } | null = null;
  const touchDistance = (touches: TouchList) => {
    const [a, b] = [touches[0], touches[1]];
    return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  };
  container.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length === 2) pinch = { distance: touchDistance(event.touches) };
    },
    { passive: true },
  );
  container.addEventListener(
    'touchmove',
    (event) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const distance = touchDistance(event.touches);
      if (pinch.distance > 0 && distance > 0) {
        const [a, b] = [event.touches[0]!, event.touches[1]!];
        zoomBy(distance / pinch.distance, originFor((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2));
      }
      pinch.distance = distance;
    },
    { passive: false },
  );
  container.addEventListener('touchend', () => (pinch = null), { passive: true });

  // Window resize: fit modes refit; a custom zoom keeps its size relative to the new width.
  let lastWidth = 0;
  const resizeObserver = new ResizeObserver(() => {
    const width = viewWidth();
    if (width <= 0 || !viewer.pdfDocument) return;
    if (lastWidth > 0 && width !== lastWidth) {
      const value = viewer.currentScaleValue;
      if (PRESETS.includes(value)) viewer.currentScaleValue = value;
      else viewer.currentScale = scaleAfterResize(viewer.currentScale, lastWidth, width, pageWidthAtOne());
    }
    lastWidth = width;
  });

  /* ---------- Pages and reading state ---------- */

  const remember = debounce(() => {
    if (!settings.rememberPage) return;
    void saveReadingState({
      key: host.readingKey,
      page: viewer.currentPageNumber,
      scale: String(viewer.currentScaleValue),
      scrollMode: viewer.scrollMode,
      spreadMode: viewer.spreadMode,
      rotation: viewer.pagesRotation,
    });
  }, 600);

  eventBus.on('pagesinit', () => {
    if (saved) {
      viewer.scrollMode = saved.scrollMode ?? SCROLL_VERTICAL;
      viewer.spreadMode = saved.spreadMode ?? SPREAD_NONE;
      viewer.pagesRotation = saved.rotation ?? 0;
      viewer.currentScaleValue = saved.scale || 'auto';
      if (saved.page > 1 && saved.page <= pdf.numPages) viewer.currentPageNumber = saved.page;
    } else {
      viewer.currentScaleValue = 'auto';
    }
    lastWidth = viewWidth();
    resizeObserver.observe(container);
    host.onPageChange(viewer.currentPageNumber, pdf.numPages);
    host.onZoomChange();
    container.focus({ preventScroll: true });
  });
  eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
    host.onPageChange(pageNumber, pdf.numPages);
    sidebar.setCurrent(pageNumber);
    remember();
  });
  eventBus.on('scalechanging', () => {
    host.onZoomChange();
    remember();
  });
  eventBus.on('rotationchanging', remember);

  viewer.setDocument(pdf);
  linkService.setDocument(pdf, null);

  /* ---------- Find ---------- */

  let findResolve: ((result: FindResult) => void) | null = null;
  let lastCount: FindResult = { current: 0, total: 0 };
  eventBus.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: FindResult }) => {
    lastCount = matchesCount;
    findResolve?.(matchesCount);
  });
  eventBus.on('updatefindcontrolstate', ({ state, matchesCount }: { state: number; matchesCount: FindResult }) => {
    if (state === FIND_PENDING) return;
    lastCount = matchesCount ?? lastCount;
    findResolve?.(state === FIND_NOT_FOUND ? { current: 0, total: 0 } : lastCount);
  });

  const find = (query: string, direction: 'new' | 'next' | 'previous'): Promise<FindResult> =>
    new Promise((resolve) => {
      findResolve = (result) => {
        findResolve = null;
        resolve(result);
      };
      eventBus.dispatch('find', {
        source: null,
        type: direction === 'new' ? '' : 'again',
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: direction === 'previous',
        matchDiacritics: false,
      });
      // Very long documents report counts while still searching; never leave the bar waiting.
      setTimeout(() => findResolve?.(lastCount), 1500);
    });

  /* ---------- Toolbar ---------- */

  const sidebarButton = iconButton('sidebar', t('action_sidebar'), () => {
    sidebar.toggle();
    setPressed(sidebarButton, sidebar.isOpen);
  }, { pressed: false });
  const rotateButton = iconButton('rotate_right', t('action_rotate'), () => {
    viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
  });
  const nightButton = iconButton('night', t('action_night_on'), () => {
    const on = !root.classList.contains('night');
    root.classList.toggle('night', on);
    setPressed(nightButton, on);
    nightButton.title = t(on ? 'action_night_off' : 'action_night_on');
    void updateSettings({ pdfNight: on });
  }, { pressed: settings.pdfNight });

  const viewMode = (scrollMode: number, spreadMode: number) => {
    viewer.scrollMode = scrollMode;
    viewer.spreadMode = spreadMode;
    remember();
  };

  const menu = (): MenuEntry[] => [
    { heading: t('view_page') },
    { label: t('view_continuous'), checked: viewer.scrollMode === SCROLL_VERTICAL && viewer.spreadMode === SPREAD_NONE, onSelect: () => viewMode(SCROLL_VERTICAL, SPREAD_NONE) },
    { label: t('view_single'), checked: viewer.scrollMode === SCROLL_PAGE && viewer.spreadMode === SPREAD_NONE, onSelect: () => viewMode(SCROLL_PAGE, SPREAD_NONE) },
    { label: t('view_spread'), checked: viewer.spreadMode === SPREAD_ODD, onSelect: () => viewMode(SCROLL_VERTICAL, SPREAD_ODD) },
    { separator: true },
    { label: t('action_rotate_left'), icon: 'rotate_left', onSelect: () => (viewer.pagesRotation = (viewer.pagesRotation + 270) % 360) },
  ];

  const onKey = (event: KeyboardEvent): boolean => {
    const ctrl = event.ctrlKey || event.metaKey;
    if (!ctrl && (event.key === 'n' || event.key === 'j')) {
      viewer.nextPage();
      return true;
    }
    if (!ctrl && (event.key === 'p' || event.key === 'k')) {
      viewer.previousPage();
      return true;
    }
    if (!ctrl && event.key === 'r') {
      viewer.pagesRotation = (viewer.pagesRotation + (event.shiftKey ? 270 : 90)) % 360;
      return true;
    }
    if (viewer.scrollMode === SCROLL_PAGE && !ctrl) {
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        viewer.nextPage();
        return true;
      }
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        viewer.previousPage();
        return true;
      }
    }
    return false;
  };

  return {
    element: root,
    toolbar: [sidebarButton, rotateButton, nightButton],
    menu,
    onKey,
    mounted: () => {
      container.focus({ preventScroll: true });
    },
    zoom: {
      zoomIn: () => stepZoom(1),
      zoomOut: () => stepZoom(-1),
      fitWidth: () => (viewer.currentScaleValue = 'page-width'),
      fitPage: () => (viewer.currentScaleValue = 'page-fit'),
      label: () => `${Math.round(viewer.currentScale * 100)}%`,
    },
    pages: {
      count: () => pdf.numPages,
      current: () => viewer.currentPageNumber,
      goTo: (page) => (viewer.currentPageNumber = Math.min(pdf.numPages, Math.max(1, page))),
    },
    find: {
      find,
      clear: () => eventBus.dispatch('findbarclose', { source: null }),
    },
    print: () => printPdf(pdf, viewer.pagesRotation),
    exportBytes: async () => (pdf.annotationStorage.size > 0 ? pdf.saveDocument() : null),
    destroy: () => {
      resizeObserver.disconnect();
      sidebar.destroy();
      viewer.cleanup();
      void pdf.destroy();
    },
  };
}
