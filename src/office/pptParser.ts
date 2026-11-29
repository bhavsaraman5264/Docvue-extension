import { paragraph, type DocBlock } from '../core/docBlocks';
import { decode1252, decodeUtf16, i32, u16, u32 } from './bytes';

/**
 * PowerPoint 97-2003 (.ppt) text in slide order, ported from the app's PptParser.kt.
 * Placeholder text lives in the document's slide list and text box text inside the slide, so
 * both are read. No pictures.
 */
const HEADER_BYTES = 8;
const DOCUMENT = 0x03e8;
const SLIDE = 0x03ee;
const SLIDE_PERSIST = 0x03f3;
const SLIDE_LIST = 0x0ff0;
const TEXT_HEADER = 0x0f9f;
const TEXT_CHARS = 0x0fa0;
const TEXT_BYTES = 0x0fa8;
const PERSIST_DIRECTORY = 0x1772;
const TITLE_TYPE = 0;
const CENTER_TITLE_TYPE = 6;
const MAX_DEPTH = 32;

interface PptRecord {
  type: number;
  instance: number;
  container: boolean;
  body: number;
  end: number;
}

interface SlideText {
  type: number;
  text: string;
}

export function parsePpt(data: Uint8Array): DocBlock[] {
  const recordAt = (at: number): PptRecord | null => {
    if (at < 0 || at + HEADER_BYTES > data.length) return null;
    const first = u16(data, at);
    const end = at + HEADER_BYTES + u32(data, at + 4);
    if (end > data.length) return null;
    return { type: u16(data, at + 2), instance: first >> 4, container: (first & 0x0f) === 0x0f, body: at + HEADER_BYTES, end };
  };

  const forEachRecord = (from: number, to: number, each: (record: PptRecord) => void) => {
    let at = from;
    while (at + HEADER_BYTES <= to) {
      const record = recordAt(at);
      if (!record || record.end > to) return;
      each(record);
      at = record.end;
    }
  };

  const textOf = (record: PptRecord) =>
    record.type === TEXT_CHARS ? decodeUtf16(data, record.body, record.end - record.body) : decode1252(data, record.body, record.end - record.body);

  const persist = new Map<number, number>();
  let document: PptRecord | null = null;
  const slideRecords: PptRecord[] = [];
  forEachRecord(0, data.length, (record) => {
    if (record.type === PERSIST_DIRECTORY) {
      let at = record.body;
      while (at + 4 <= record.end) {
        const entry = u32(data, at);
        const first = entry & 0xfffff;
        const count = entry >>> 20;
        at += 4;
        for (let index = 0; index < count && at + 4 <= record.end; index++, at += 4) persist.set(first + index, i32(data, at));
      }
    } else if (record.type === DOCUMENT) {
      // Saves append a new copy at the end, so the last one is current.
      document = record;
    } else if (record.type === SLIDE) {
      slideRecords.push(record);
    }
  });

  const entries: Array<{ persistId: number; texts: SlideText[] }> = [];
  const doc = document as PptRecord | null;
  if (doc) {
    forEachRecord(doc.body, doc.end, (child) => {
      if (child.type !== SLIDE_LIST || child.instance !== 0) return;
      let type = -1;
      forEachRecord(child.body, child.end, (item) => {
        if (item.type === SLIDE_PERSIST) entries.push({ persistId: i32(data, item.body), texts: [] });
        else if (item.type === TEXT_HEADER) type = i32(data, item.body);
        else if (item.type === TEXT_CHARS || item.type === TEXT_BYTES) entries[entries.length - 1]?.texts.push({ type, text: textOf(item) });
      });
    });
  }

  const collect = (record: PptRecord, target: SlideText[], depth: number) => {
    if (depth > MAX_DEPTH) return;
    let type = -1;
    forEachRecord(record.body, record.end, (child) => {
      if (child.type === TEXT_HEADER) type = i32(data, child.body);
      else if (child.type === TEXT_CHARS || child.type === TEXT_BYTES) target.push({ type, text: textOf(child) });
      else if (child.container) collect(child, target, depth + 1);
    });
  };

  const isTitle = (item: SlideText) => item.type === TITLE_TYPE || item.type === CENTER_TITLE_TYPE;
  const blocks: DocBlock[] = [];
  const addSlide = (number: number, listed: SlideText[], record: PptRecord | null) => {
    blocks.push({ kind: 'slide', number });
    const texts = [...listed];
    if (record) collect(record, texts, 0);
    const seen = new Set<string>();
    for (const item of texts.sort((a, b) => Number(!isTitle(a)) - Number(!isTitle(b)))) {
      const text = item.text.trim();
      if (!text || text === '*' || seen.has(text)) continue;
      seen.add(text);
      text
        .split('\r')
        .map((line) => line.replace(/\u000b/g, '\n').trim())
        .filter(Boolean)
        .forEach((line) => blocks.push(paragraph(line, isTitle(item) ? { heading: 2 } : {})));
    }
  };

  if (entries.length === 0) {
    slideRecords.forEach((record, index) => addSlide(index + 1, [], record));
  } else {
    entries.forEach((entry, index) => {
      const at = persist.get(entry.persistId);
      const record = at === undefined ? null : recordAt(at);
      addSlide(index + 1, entry.texts, record?.type === SLIDE ? record : null);
    });
  }
  // Headings carry bold text for the shared renderer.
  blocks.forEach((block) => {
    if (block.kind === 'paragraph' && block.heading > 0) block.runs = block.runs.map((run) => ({ ...run, bold: true, size: 16 }));
  });
  return blocks;
}
