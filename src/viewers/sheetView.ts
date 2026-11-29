import { frameThrottle, h, replaceChildren } from '../core/dom';
import { AppError, PasswordRequired } from '../core/errors';
import { formatNumber, t } from '../core/i18n';
import type { SheetData, SheetRequest, SheetResponse } from '../office/sheet.worker';
import { wheelZoomFactor } from '../pdf/zoomRules';
import type { DocumentView, FindResult, ViewHost } from './types';

const ROW_HEIGHT = 26;
const HEADER_HEIGHT = 28;
const ROW_HEADER_WIDTH = 56;
const MIN_COL = 56;
const MAX_COL = 360;
const SAMPLE_ROWS = 300;
const OVERSCAN = 6;

/** Runs the sheet worker once. A fresh worker per file keeps memory from piling up. */
export function readSheets(request: SheetRequest): Promise<SheetData[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../office/sheet.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<SheetResponse>) => {
      worker.terminate();
      const response = event.data;
      if (response.ok) resolve(response.sheets);
      else if (response.error === 'password' || response.error === 'wrong-password') reject(new PasswordRequired(response.error === 'wrong-password'));
      else reject(new AppError('error_corrupt'));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new AppError('error_corrupt', event.message));
    };
    worker.postMessage(request);
  });
}

/** "A", "B", ..., "Z", "AA". */
export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function measureColumns(sheet: SheetData, font: string): number[] {
  const context = document.createElement('canvas').getContext('2d')!;
  context.font = font;
  const widths: number[] = [];
  const rows = sheet.rows.slice(0, SAMPLE_ROWS);
  for (let column = 0; column < sheet.columns; column++) {
    let widest = context.measureText(columnName(column)).width;
    for (const row of rows) {
      const value = row[column];
      if (value) widest = Math.max(widest, context.measureText(value.length > 60 ? value.slice(0, 60) : value).width);
    }
    widths.push(Math.min(MAX_COL, Math.max(MIN_COL, Math.ceil(widest + 18))));
  }
  return widths;
}

/**
 * A virtual grid: only the rows and columns on screen exist in the page, so a sheet with
 * 100,000 rows scrolls as smoothly as one with ten. Like the app's GridScreen.
 */
export function createSheetView(sheets: SheetData[], host: ViewHost): DocumentView {
  let sheetIndex = 0;
  let scale = 1;
  let widths: number[] = [];
  let lefts: number[] = [];
  let selected: { row: number; column: number } | null = null;
  let matches: Array<{ row: number; column: number }> = [];
  let matchIndex = 0;
  let matchSet = new Set<string>();

  const cellRef = h('span', { class: 'cell-ref' });
  const cellValue = h('span', { class: 'cell-value' });
  const formulaBar = h('div', { class: 'formula-bar' }, cellRef, cellValue);
  const canvas = h('div', { class: 'grid-canvas' });
  const header = h('div', { class: 'grid-header' });
  const body = h('div', { class: 'grid-body' });
  canvas.append(header, body);
  const scroller = h('div', { class: 'grid-scroller', tabIndex: 0 }, canvas);
  const tabs = h('div', { class: 'sheet-tabs', attrs: { role: 'tablist' } });
  const status = h('span', { class: 'sheet-status' });
  const root = h('div', { class: 'sheet-root' }, formulaBar, scroller, h('div', { class: 'sheet-footer' }, tabs, status));

  const sheet = () => sheets[sheetIndex]!;
  const rowHeight = () => Math.round(ROW_HEIGHT * scale);
  const headerHeight = () => Math.round(HEADER_HEIGHT * scale);
  const rowHeaderWidth = () => Math.round(ROW_HEADER_WIDTH * scale);

  const layout = () => {
    const current = sheet();
    const fontPx = 13 * scale;
    root.style.setProperty('--grid-font', `${fontPx.toFixed(1)}px`);
    widths = measureColumns(current, `${fontPx}px Segoe UI, system-ui, sans-serif`);
    lefts = [];
    let left = rowHeaderWidth();
    for (const width of widths) {
      lefts.push(left);
      left += width;
    }
    canvas.style.width = `${left}px`;
    canvas.style.height = `${headerHeight() + Math.max(1, current.rows.length) * rowHeight()}px`;
    header.style.height = `${headerHeight()}px`;
    status.textContent = t('table_rows', formatNumber(current.rows.length));
    draw();
  };

  /** First column whose right edge is past `x`. */
  const columnAt = (x: number) => {
    let low = 0;
    let high = widths.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (lefts[middle]! + widths[middle]! <= x) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  const cellClass = (row: number, column: number) => {
    let name = 'cell';
    if (selected && selected.row === row && selected.column === column) name += ' selected';
    if (matchSet.has(`${row}:${column}`)) {
      const current = matches[matchIndex];
      name += current && current.row === row && current.column === column ? ' match current' : ' match';
    }
    return name;
  };

  const draw = frameThrottle(() => {
    const current = sheet();
    if (current.rows.length === 0) {
      replaceChildren(body, h('div', { class: 'grid-empty' }, t('table_empty')));
      replaceChildren(header);
      return;
    }
    const top = scroller.scrollTop;
    const height = scroller.clientHeight;
    const first = Math.max(0, Math.floor(top / rowHeight()) - OVERSCAN);
    const last = Math.min(current.rows.length - 1, Math.ceil((top + height) / rowHeight()) + OVERSCAN);
    const firstColumn = widths.length ? columnAt(scroller.scrollLeft + rowHeaderWidth()) : 0;
    const lastColumn = widths.length ? columnAt(scroller.scrollLeft + scroller.clientWidth) : -1;

    const headCells: HTMLElement[] = [h('div', { class: 'corner', style: `width:${rowHeaderWidth()}px;height:${headerHeight()}px` })];
    for (let column = firstColumn; column <= lastColumn; column++) {
      headCells.push(h('div', { class: 'col-head', style: `left:${lefts[column]}px;width:${widths[column]}px;height:${headerHeight()}px` }, columnName(column)));
    }
    replaceChildren(header, ...headCells);

    const rows: HTMLElement[] = [];
    for (let row = first; row <= last; row++) {
      const values = current.rows[row] ?? [];
      const cells: HTMLElement[] = [h('div', { class: 'row-head', style: `width:${rowHeaderWidth()}px` }, String(row + 1))];
      for (let column = firstColumn; column <= lastColumn; column++) {
        const value = values[column] ?? '';
        cells.push(
          h(
            'div',
            {
              class: cellClass(row, column),
              style: `left:${lefts[column]}px;width:${widths[column]}px`,
              dataset: { row: String(row), column: String(column) },
              title: value.length > 40 ? value : '',
            },
            value,
          ),
        );
      }
      rows.push(h('div', { class: 'grid-row', style: `top:${row * rowHeight()}px;height:${rowHeight()}px` }, ...cells));
    }
    body.style.top = `${headerHeight()}px`;
    replaceChildren(body, ...rows);
  });

  const select = (row: number, column: number, reveal = false) => {
    selected = { row, column };
    cellRef.textContent = `${columnName(column)}${row + 1}`;
    cellValue.textContent = sheet().rows[row]?.[column] ?? '';
    if (reveal) {
      const top = row * rowHeight();
      if (top < scroller.scrollTop || top + rowHeight() > scroller.scrollTop + scroller.clientHeight - headerHeight()) {
        scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 2);
      }
      const left = lefts[column]! - rowHeaderWidth();
      if (left < scroller.scrollLeft || lefts[column]! + widths[column]! > scroller.scrollLeft + scroller.clientWidth) {
        scroller.scrollLeft = Math.max(0, left - 40);
      }
    }
    draw();
  };

  body.addEventListener('click', (event) => {
    const cell = (event.target as HTMLElement).closest('.cell') as HTMLElement | null;
    if (cell) select(Number(cell.dataset.row), Number(cell.dataset.column));
  });

  scroller.addEventListener('scroll', draw, { passive: true });
  scroller.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setScale(scale * wheelZoomFactor(event.deltaY, event.deltaMode));
    },
    { passive: false },
  );
  const resize = new ResizeObserver(draw);
  resize.observe(scroller);

  const setScale = (next: number) => {
    const ratio = Math.min(2.5, Math.max(0.5, next)) / scale;
    scale *= ratio;
    const top = scroller.scrollTop * ratio;
    const left = scroller.scrollLeft * ratio;
    layout();
    scroller.scrollTop = top;
    scroller.scrollLeft = left;
    host.onZoomChange();
  };

  const showSheet = (index: number) => {
    sheetIndex = index;
    selected = null;
    matches = [];
    matchSet = new Set();
    cellRef.textContent = '';
    cellValue.textContent = '';
    tabs.querySelectorAll('button').forEach((button, at) => button.setAttribute('aria-selected', String(at === index)));
    scroller.scrollTop = 0;
    scroller.scrollLeft = 0;
    layout();
  };

  sheets.forEach((item, index) => {
    tabs.append(h('button', { class: 'sheet-tab', type: 'button', attrs: { role: 'tab', 'aria-selected': String(index === 0) }, on: { click: () => showSheet(index) } }, item.name));
  });
  tabs.hidden = sheets.length < 2 && sheets[0]?.name === 'Sheet1';

  const find = (query: string, direction: 'new' | 'next' | 'previous'): FindResult => {
    if (direction === 'new') {
      const needle = query.toLocaleLowerCase();
      matches = [];
      sheet().rows.forEach((row, rowIndex) =>
        row.forEach((value, column) => {
          if (matches.length < 10_000 && value && value.toLocaleLowerCase().includes(needle)) matches.push({ row: rowIndex, column });
        }),
      );
      matchSet = new Set(matches.map((match) => `${match.row}:${match.column}`));
      matchIndex = 0;
    } else if (matches.length) {
      matchIndex = (matchIndex + (direction === 'next' ? 1 : -1) + matches.length) % matches.length;
    }
    const current = matches[matchIndex];
    if (current) select(current.row, current.column, true);
    else draw();
    return { current: matches.length ? matchIndex + 1 : 0, total: matches.length };
  };

  const onKey = (event: KeyboardEvent): boolean => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && selected && !window.getSelection()?.toString()) {
      void navigator.clipboard.writeText(sheet().rows[selected.row]?.[selected.column] ?? '');
      return true;
    }
    if (!selected) return false;
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Enter: [1, 0], Tab: [0, event.shiftKey ? -1 : 1] };
    const move = moves[event.key];
    if (!move) return false;
    const row = Math.min(Math.max(0, selected.row + move[0]), Math.max(0, sheet().rows.length - 1));
    const column = Math.min(Math.max(0, selected.column + move[1]), Math.max(0, sheet().columns - 1));
    select(row, column, true);
    return true;
  };

  return {
    element: root,
    zoom: {
      zoomIn: () => setScale(scale * 1.15),
      zoomOut: () => setScale(scale / 1.15),
      fitWidth: () => setScale(1),
      label: () => `${Math.round(scale * 100)}%`,
    },
    find: {
      find,
      clear: () => {
        matches = [];
        matchSet = new Set();
        draw();
      },
    },
    onKey,
    mounted: () => {
      layout();
      scroller.focus({ preventScroll: true });
    },
    destroy: () => resize.disconnect(),
  };
}
