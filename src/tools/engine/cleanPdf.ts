import { concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from '@cantoo/pdf-lib';
import { renameWith } from '../../core/format';
import type { MessageKey } from '../../core/i18n';
import { loadPdf, newDocument, type PdfInput, type Progress, type ToolResult } from './pdfOps';
import { hasFix, type CleanChoice, type CleanedPage } from './scanClean';
import { visiblePage } from './stamp';

/** A4 width, like photos made into a PDF: a cut sheet keeps its own shape at a page width that prints well. */
const SHEET_WIDTH = 595.28;

function sheetSize(page: CleanedPage): { width: number; height: number } {
  return { width: SHEET_WIDTH, height: (SHEET_WIDTH * page.height) / page.width };
}

/**
 * Puts the reviewed pages into a new PDF, in the order shown, like the app's CleanPages.kt. Pages
 * with nothing to clean, and pages the user kept as they were, are copies of the original page, so
 * their quality and size stay the same.
 */
export async function assembleClean(input: PdfInput, pages: CleanedPage[], choice: CleanChoice, progress: Progress): Promise<ToolResult> {
  const source = await loadPdf(input, 'modify');
  const out = await newDocument();
  const asItWas = (page: CleanedPage) => page.kind === 'same' || page.keep === true;
  const copyAt = pages.flatMap((page, index) => (asItWas(page) ? [index] : []));
  const copies = await out.copyPages(source, copyAt.map((index) => pages[index]!.source));
  const copied = new Map(copies.map((page, at) => [copyAt[at]!, page]));
  const dropBlank = hasFix(choice, 'blank');
  let found = 0;
  for (const [index, page] of pages.entries()) {
    progress(index, pages.length);
    // Even if every page is blank, the PDF keeps its last page rather than coming out empty.
    const keepOne = index === pages.length - 1 && out.getPageCount() === 0;
    if (dropBlank && page.blank && !page.keep && !keepOne) continue;
    const same = copied.get(index);
    if (same) {
      out.addPage(same);
      continue;
    }
    if (page.found) found++;
    const original = source.getPage(page.source);
    const seen = visiblePage(original.getCropBox(), original.getRotation().angle);
    const visible = page.cut.corners ? sheetSize(page) : page.cut.turn % 180 ? { width: seen.height, height: seen.width } : seen;
    const made = out.addPage([visible.width, visible.height]);
    if (page.kind === 'jpeg') {
      const image = await out.embedJpg(page.bytes!);
      made.drawImage(image, { x: 0, y: 0, width: visible.width, height: visible.height });
    } else {
      // A 1-bit image: ink is 1, and Decode [1 0] shows 1 as black.
      const stream = out.context.flateStream(page.bytes!, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: page.width,
        Height: page.height,
        BitsPerComponent: 1,
        ColorSpace: 'DeviceGray',
        Decode: [1, 0],
      });
      const name = made.node.newXObject('Clean', out.context.register(stream));
      made.pushOperators(pushGraphicsState(), concatTransformationMatrix(visible.width, 0, 0, visible.height, 0, 0), drawObject(name), popGraphicsState());
    }
  }
  progress(pages.length, pages.length);
  const notes: MessageKey[] = found > 0 ? ['clean_found'] : pages.every(asItWas) ? ['clean_nothing'] : [];
  const bytes = await out.save();
  return { files: [{ name: renameWith(input.name, '-clean', '.pdf'), bytes, mime: 'application/pdf' }], notes };
}
