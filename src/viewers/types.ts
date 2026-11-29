import type { MenuEntry } from '../ui/components';

export interface FindResult {
  current: number;
  total: number;
}

/** Search inside a document. `direction` is 'new' for a fresh query. */
export interface FindTarget {
  find(query: string, direction: 'new' | 'next' | 'previous'): Promise<FindResult> | FindResult;
  clear(): void;
}

export interface ZoomTarget {
  zoomIn(): void;
  zoomOut(): void;
  fitWidth(): void;
  fitPage?(): void;
  /** "125%" or similar. */
  label(): string;
}

export interface PageTarget {
  count(): number;
  current(): number;
  goTo(page: number): void;
}

/**
 * What every document view (PDF, Word, sheet, slides, text) offers the viewer shell.
 * The shell builds the toolbar from whatever is present.
 */
export interface DocumentView {
  element: HTMLElement;
  find?: FindTarget;
  zoom?: ZoomTarget;
  pages?: PageTarget;
  /** Extra toolbar buttons, shown before the zoom controls. */
  toolbar?: HTMLElement[];
  /** Extra entries for the "more" menu. */
  menu?: () => MenuEntry[];
  /** A note shown above the document, e.g. "Layout may differ from Word". */
  note?: string;
  /** Called after the element is in the page. */
  mounted?(): void;
  /** Return true when the key was handled. */
  onKey?(event: KeyboardEvent): boolean;
  print?(): Promise<void>;
  /** Bytes to download (e.g. a PDF with filled form fields). Defaults to the original file. */
  exportBytes?(): Promise<Uint8Array | null>;
  destroy?(): void;
}

/** What the shell tells a view: how to report page and zoom changes. */
export interface ViewHost {
  onPageChange(page: number, count: number): void;
  onZoomChange(): void;
  readingKey: string;
  fileName: string;
}
