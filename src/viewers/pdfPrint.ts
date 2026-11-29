import { h } from '../core/dom';
import { t } from '../core/i18n';
import { canvasToBlob, renderPageToCanvas, type PDFDocumentProxy } from '../pdf/pdfjs';
import { toast } from '../ui/components';

/** 150 DPI is sharp on paper and keeps memory reasonable for long documents. */
const PRINT_SCALE = 150 / 72;

/**
 * Prints through Chrome's own print dialog: every page is drawn to an image, the images go into a
 * print-only container, and the browser does the rest (printer, Save as PDF, page range).
 */
export async function printPdf(pdf: PDFDocumentProxy, rotation: number): Promise<void> {
  const root = h('div', { id: 'print-root' });
  const urls: string[] = [];
  const first = await pdf.getPage(1);
  const viewport = first.getViewport({ scale: 1, rotation: (first.rotate + rotation) % 360 });
  const style = h('style', null, `@page { size: ${viewport.width}pt ${viewport.height}pt; margin: 0; }`);
  let lastToast = -1;
  for (let page = 1; page <= pdf.numPages; page++) {
    const percent = Math.floor((page / pdf.numPages) * 100);
    if (pdf.numPages > 5 && percent - lastToast >= 25) {
      lastToast = percent;
      toast(t('printing', percent), 1500);
    }
    const canvas = await renderPageToCanvas(pdf, page, { scale: PRINT_SCALE, rotation });
    const url = URL.createObjectURL(await canvasToBlob(canvas, 'image/jpeg', 0.92));
    urls.push(url);
    root.append(h('img', { src: url, alt: '' }));
    canvas.width = 0;
    canvas.height = 0;
  }
  document.head.append(style);
  document.body.append(root);
  await Promise.all([...root.querySelectorAll('img')].map((img) => img.decode().catch(() => undefined)));
  const cleanup = () => {
    root.remove();
    style.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
}
