/// <reference lib="webworker" />
/**
 * Image helpers that work in a worker: decode with createImageBitmap, draw on OffscreenCanvas,
 * encode JPEG. No DOM needed.
 */

export interface Encoded {
  bytes: Uint8Array;
  width: number;
  height: number;
}

export async function decodeImage(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('unreadable image');
  }
}

export function fitInside(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Draws on white, so transparent PNGs and signatures do not turn black in JPEG. */
export function drawFlattened(source: CanvasImageSource, width: number, height: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false })!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

export async function encodeJpeg(canvas: OffscreenCanvas, quality: number): Promise<Uint8Array> {
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * "Scan" look: grey, with the darkest 2% made black and the lightest 2% made white, so paper
 * turns white and ink turns dark even in poor light.
 */
export function enhanceDocument(canvas: OffscreenCanvas): void {
  const context = canvas.getContext('2d')!;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  const histogram = new Uint32Array(256);
  for (let at = 0; at < data.length; at += 4) {
    const grey = Math.round(0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!);
    data[at] = grey;
    histogram[grey]!++;
  }
  const pixels = data.length / 4;
  let low = 0;
  let high = 255;
  for (let sum = 0; low < 255 && (sum += histogram[low]!) < pixels * 0.02; ) low++;
  for (let sum = 0; high > 0 && (sum += histogram[high]!) < pixels * 0.02; ) high--;
  const span = Math.max(1, high - low);
  for (let at = 0; at < data.length; at += 4) {
    let value = ((data[at]! - low) * 255) / span;
    // A gentle curve pushes paper to white without losing faint pencil.
    value = 255 * Math.pow(Math.min(1, Math.max(0, value / 255)), 1.25);
    data[at] = data[at + 1] = data[at + 2] = value;
  }
  context.putImageData(image, 0, 0);
}
