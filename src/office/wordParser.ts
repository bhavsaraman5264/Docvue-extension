import { paragraph, type DocBlock, type Run } from '../core/docBlocks';
import { decode1252, decodeUtf16, i32, u16, u32, u8, UnsupportedOffice } from './bytes';

/**
 * Word 97-2003 (.doc): text, tables and headings, ported from the app's WordParser.kt.
 * No pictures or character styling: those need a far bigger parser, and the text is what matters.
 */
const WORD_MAGIC = 0xa5ec;
const NFIB_WORD_97 = 101;
const FLAG_ENCRYPTED = 0x0100;
const FLAG_TABLE_1 = 0x0200;
const FLAG_OBFUSCATED = 0x8000;
const CSW_AT = 32;
const CCP_TEXT_SLOT = 3;
const PAPX_SLOT = 13;
const CLX_SLOT = 33;
const FC_COMPRESSED = 0x40000000;
const PAGE_BYTES = 512;
const PAGE_NUMBER_MASK = 0x3fffff;
const BX_BYTES = 13;
const SPRM_IN_TABLE = 0x2416;
const SPRM_TTP = 0x2417;
const SPRM_INNER_TTP = 0x244c;
const SPRM_LIST_LEVEL = 0x260a;
const SPRM_LIST = 0x460b;
const SPRM_TABS = 0xc615;
const SPRM_WIDE_A = 0xd606;
const SPRM_WIDE_B = 0xd608;
const HEADING_MAX = 9;
const HEADING_SIZES = [0, 18, 15, 13, 12, 12, 12, 12, 12, 12];

/** The start of the WordDocument stream: what kind of file it is before reading further. */
export class WordHeader {
  readonly flags: number;

  constructor(document: Uint8Array) {
    if (u16(document, 0) !== WORD_MAGIC) throw new UnsupportedOffice('not word');
    if (u16(document, 2) < NFIB_WORD_97) throw new UnsupportedOffice('word 6/95');
    this.flags = u16(document, 0x0a);
    i32(document, 0x0e); // A cut file fails here rather than later.
  }

  get encrypted(): boolean {
    return (this.flags & FLAG_ENCRYPTED) !== 0;
  }

  get obfuscated(): boolean {
    return (this.flags & FLAG_OBFUSCATED) !== 0;
  }

  get tableName(): string {
    return (this.flags & FLAG_TABLE_1) !== 0 ? '1Table' : '0Table';
  }
}

interface ParagraphProps {
  fcStart: number;
  fcEnd: number;
  heading: number;
  inTable: boolean;
  rowEnd: boolean;
  list: boolean;
  level: number;
}

interface Piece {
  cpStart: number;
  cpEnd: number;
  fc: number;
  compressed: boolean;
}

export function parseWord(document: Uint8Array, table: Uint8Array): DocBlock[] {
  return new WordParser(document, table).parse();
}

class WordParser {
  private readonly rgFc: number;
  private readonly textLength: number;
  private readonly blocks: DocBlock[] = [];
  private line = '';
  private cell = '';
  private row: Run[][] = [];
  private rows: Run[][][] = [];
  private readonly fields: boolean[] = [];
  private sawPicture = false;
  private props: ParagraphProps[] = [];

  constructor(
    private readonly document: Uint8Array,
    private readonly table: Uint8Array,
  ) {
    const csw = u16(document, CSW_AT);
    const cslwAt = CSW_AT + 2 + csw * 2;
    const cslw = u16(document, cslwAt);
    const rgLw = cslwAt + 2;
    this.textLength = i32(document, rgLw + CCP_TEXT_SLOT * 4);
    this.rgFc = rgLw + cslw * 4 + 2;
    if (this.textLength < 0) throw new RangeError('bad text length');
  }

  parse(): DocBlock[] {
    this.props = this.readProps().sort((a, b) => a.fcStart - b.fcStart);
    for (const piece of this.readPieces()) {
      const count = Math.min(piece.cpEnd, this.textLength) - piece.cpStart;
      if (count <= 0) continue;
      const start = piece.compressed ? piece.fc / 2 : piece.fc;
      const width = piece.compressed ? 1 : 2;
      const text = piece.compressed ? decode1252(this.document, start, count) : decodeUtf16(this.document, start, count * 2);
      for (let index = 0; index < text.length; index++) this.feed(text[index]!, start + index * width);
    }
    this.endParagraph(null);
    this.flushTable();
    if (this.sawPicture) this.blocks.push({ kind: 'skipped' });
    return this.blocks;
  }

  private slot(index: number): [number, number] {
    const at = this.rgFc + index * 8;
    return [u32(this.document, at), u32(this.document, at + 4)];
  }

  private readPieces(): Piece[] {
    const [start, length] = this.slot(CLX_SLOT);
    const end = start + length;
    let at = start;
    while (at < end && u8(this.table, at) === 1) at += 1 + 2 + u16(this.table, at + 1);
    if (at >= end || u8(this.table, at) !== 2) throw new RangeError('no piece table');
    const size = u32(this.table, at + 1);
    const plc = at + 5;
    const count = Math.floor((size - 4) / 12);
    if (count <= 0) throw new RangeError('empty piece table');
    const descriptors = plc + (count + 1) * 4;
    return Array.from({ length: count }, (_, index) => {
      const raw = u32(this.table, descriptors + index * 8 + 2);
      return {
        cpStart: i32(this.table, plc + index * 4),
        cpEnd: i32(this.table, plc + (index + 1) * 4),
        fc: (raw & ~FC_COMPRESSED) >>> 0,
        compressed: (raw & FC_COMPRESSED) !== 0,
      };
    });
  }

  private readProps(): ParagraphProps[] {
    const [start, length] = this.slot(PAPX_SLOT);
    if (length <= 4) return [];
    const count = Math.floor((length - 4) / 8);
    const found: ParagraphProps[] = [];
    for (let index = 0; index < count; index++) {
      const number = u32(this.table, start + (count + 1 + index) * 4) & PAGE_NUMBER_MASK;
      this.readPage(number * PAGE_BYTES, found);
    }
    return found;
  }

  private readPage(page: number, target: ParagraphProps[]): void {
    const runs = u8(this.document, page + 511);
    for (let run = 0; run < runs; run++) {
      const from = u32(this.document, page + run * 4);
      const to = u32(this.document, page + (run + 1) * 4);
      const bx = page + (runs + 1) * 4 + run * BX_BYTES;
      const offset = u8(this.document, bx) * 2;
      target.push(offset === 0 ? { fcStart: from, fcEnd: to, heading: 0, inTable: false, rowEnd: false, list: false, level: 0 } : this.readPapx(page + offset, from, to));
    }
  }

  private readPapx(at: number, from: number, to: number): ParagraphProps {
    const first = u8(this.document, at);
    const start = first === 0 ? at + 2 : at + 1;
    const length = first === 0 ? u8(this.document, at + 1) * 2 : first * 2 - 1;
    const style = u16(this.document, start);
    const props: ParagraphProps = { fcStart: from, fcEnd: to, heading: style >= 1 && style <= HEADING_MAX ? style : 0, inTable: false, rowEnd: false, list: false, level: 0 };
    let cursor = start + 2;
    const end = start + length;
    while (cursor + 2 < end) {
      const sprm = u16(this.document, cursor);
      const operand = cursor + 2;
      switch (sprm) {
        case SPRM_IN_TABLE:
          props.inTable = u8(this.document, operand) !== 0;
          break;
        case SPRM_TTP:
        case SPRM_INNER_TTP:
          props.rowEnd = u8(this.document, operand) !== 0;
          break;
        case SPRM_LIST:
          props.list = u16(this.document, operand) !== 0;
          break;
        case SPRM_LIST_LEVEL:
          props.level = u8(this.document, operand);
          break;
      }
      const size = this.operandSize(sprm, operand);
      if (size < 0) break;
      cursor = operand + size;
    }
    return props;
  }

  /** -1 for an unknown length: the rest of that paragraph's properties are skipped; text is unaffected. */
  private operandSize(sprm: number, at: number): number {
    if (sprm === SPRM_TABS) return -1;
    if (sprm === SPRM_WIDE_A || sprm === SPRM_WIDE_B) return u16(this.document, at) + 2;
    switch (sprm >> 13) {
      case 0:
      case 1:
        return 1;
      case 2:
      case 4:
      case 5:
        return 2;
      case 3:
        return 4;
      case 6:
        return u8(this.document, at) + 1;
      default:
        return 3;
    }
  }

  private propsAt(fc: number): ParagraphProps | null {
    let low = 0;
    let high = this.props.length - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const candidate = this.props[middle]!;
      if (fc < candidate.fcStart) high = middle - 1;
      else if (fc >= candidate.fcEnd) low = middle + 1;
      else return candidate;
    }
    return null;
  }

  private feed(char: string, fc: number): void {
    const code = char.charCodeAt(0);
    if (code === 0x13) {
      this.fields.push(true);
    } else if (code === 0x14) {
      if (this.fields.length) this.fields[this.fields.length - 1] = false;
    } else if (code === 0x15) {
      this.fields.pop();
    } else if (this.fields.some(Boolean)) {
      // Field instructions (like HYPERLINK "...") are not shown, only their results.
    } else if (char === '\r') {
      this.endParagraph(this.propsAt(fc));
    } else if (code === 0x07) {
      this.endCell(this.propsAt(fc));
    } else if (code === 0x0c) {
      this.endParagraph(this.propsAt(fc));
      this.flushTable();
      this.blocks.push({ kind: 'pageBreak' });
    } else if (code === 0x0b) {
      this.line += '\n';
    } else if (code === 0x01 || code === 0x08) {
      this.sawPicture = true;
    } else if (code === 0x1e) {
      this.line += '-';
    } else if (code === 0x09 || code >= 0x20) {
      this.line += char;
    }
  }

  private endParagraph(props: ParagraphProps | null): void {
    if (props?.inTable) {
      this.cell += `${this.line}\n`;
      this.line = '';
      return;
    }
    this.flushTable();
    const text = this.line.trim();
    this.line = '';
    if (!text) return;
    const heading = props?.heading ?? 0;
    const block = paragraph(text, {
      heading: Math.min(heading, 6),
      marker: props?.list ? '•' : undefined,
      level: props?.level ?? 0,
      spaceAfter: 6,
    });
    if (heading > 0) block.runs = [{ text, bold: true, size: HEADING_SIZES[heading] ?? 12 }];
    this.blocks.push(block);
  }

  private endCell(props: ParagraphProps | null): void {
    if (props?.rowEnd) {
      this.line = '';
      this.cell = '';
      this.rows.push(this.row);
      this.row = [];
      return;
    }
    this.cell += this.line;
    this.line = '';
    const text = this.cell.trim();
    this.cell = '';
    this.row.push([{ text }]);
  }

  private flushTable(): void {
    if (this.row.length) {
      this.rows.push(this.row);
      this.row = [];
    }
    if (this.rows.length) {
      this.blocks.push({ kind: 'table', rows: this.rows });
      this.rows = [];
    }
  }
}
