import { h } from '../core/dom';
import { t } from '../core/i18n';
import { iconButton, setPressed } from '../ui/components';
import { DomFind } from './domFind';
import { FontZoom } from './fontZoom';
import { decodeText } from './textDecode';
import type { DocumentView, ViewHost } from './types';

/** Above this the text is cut, with a note. Browsers struggle with hundreds of MB of text. */
const MAX_CHARS = 40_000_000;
/** Text is split into chunks the browser can skip drawing while off screen. */
const CHUNK_CHARS = 60_000;

/** Splits at line ends so a chunk never cuts a line in half. */
function chunks(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_CHARS);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end);
      if (newline > start) end = newline + 1;
    }
    out.push(text.slice(start, end));
    start = end;
  }
  return out;
}

export function createTextView(bytes: Uint8Array, host: ViewHost): DocumentView {
  let text = decodeText(bytes);
  const cut = text.length > MAX_CHARS;
  if (cut) text = text.slice(0, MAX_CHARS);
  const content = h('div', { class: 'plain-text wrap' }, ...chunks(text).map((part) => h('div', { class: 'text-chunk' }, part)));
  const scroller = h('div', { class: 'doc-scroller text-scroller', tabIndex: 0 }, content);
  const wrap = iconButton('text', t('view_wrap'), () => {
    const on = !content.classList.contains('wrap');
    content.classList.toggle('wrap', on);
    setPressed(wrap, on);
  }, { pressed: true });
  return {
    element: scroller,
    note: cut ? t('note_text_cut') : undefined,
    toolbar: [wrap],
    zoom: new FontZoom(scroller, content, host.onZoomChange, 14),
    find: new DomFind(() => content),
    mounted: () => scroller.focus({ preventScroll: true }),
  };
}
