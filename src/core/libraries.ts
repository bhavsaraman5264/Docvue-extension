/**
 * Docvue's big libraries, loaded the first time something needs them instead of with every page,
 * so a page that lists files or shows a text file never downloads or parses them. Reach them
 * through these loaders; `tests/startup.test.ts` fails if a page imports one at start.
 */

/** pdf.js, ~470 KB: opening PDFs, page counts, thumbnails. */
export const loadPdfjs = () => import('../pdf/pdfjs');

/** JSZip, ~100 KB: Office files are ZIPs inside. */
export const loadZip = async () => (await import('jszip')).default;

/** Old Word, Excel and PowerPoint files and Office passwords. */
export const loadOffice = () => import('../office/officeFile');
