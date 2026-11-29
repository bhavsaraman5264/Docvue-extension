/**
 * A simple document model shared by the old Word/PowerPoint readers, the text-only views and the
 * Word/Text to PDF writer. Like the app's DocBlock.kt.
 */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Font size in points. */
  size?: number;
  /** "#RRGGBB". */
  color?: string;
}

export type Align = 'left' | 'center' | 'right' | 'justify';

export interface ParagraphBlock {
  kind: 'paragraph';
  runs: Run[];
  /** 1 to 6, or 0 for body text. */
  heading: number;
  /** Bullet or number shown before the text. */
  marker?: string;
  /** List nesting level, 0 based. */
  level?: number;
  align?: Align;
  /** Space after the paragraph, in points. */
  spaceAfter?: number;
}

export interface TableBlock {
  kind: 'table';
  rows: Run[][][];
}

export interface ImageBlock {
  kind: 'image';
  bytes: Uint8Array;
  mime: string;
  /** Size in points when known. */
  width?: number;
  height?: number;
}

export type DocBlock =
  | ParagraphBlock
  | TableBlock
  | ImageBlock
  | { kind: 'pageBreak' }
  | { kind: 'slide'; number: number }
  /** Something could not be shown (pictures in old files, charts...). */
  | { kind: 'skipped' };

export function paragraph(text: string, options: Partial<Omit<ParagraphBlock, 'kind' | 'runs'>> = {}): ParagraphBlock {
  return { kind: 'paragraph', runs: [{ text }], heading: 0, ...options };
}

export function plainText(runs: Run[]): string {
  return runs.map((run) => run.text).join('');
}
