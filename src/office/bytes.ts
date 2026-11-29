/** Little-endian readers for the binary Office formats. Bad offsets throw, like the app's Bytes.kt. */
export class UnsupportedOffice extends Error {
  constructor(message = 'unsupported office format') {
    super(message);
    this.name = 'UnsupportedOffice';
  }
}

function check(bytes: Uint8Array, at: number, size: number): void {
  if (at < 0 || at + size > bytes.length) throw new RangeError(`read outside data at ${at}`);
}

export function u8(bytes: Uint8Array, at: number): number {
  check(bytes, at, 1);
  return bytes[at]!;
}

export function u16(bytes: Uint8Array, at: number): number {
  check(bytes, at, 2);
  return bytes[at]! | (bytes[at + 1]! << 8);
}

export function i32(bytes: Uint8Array, at: number): number {
  check(bytes, at, 4);
  return bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24);
}

export function u32(bytes: Uint8Array, at: number): number {
  return i32(bytes, at) >>> 0;
}

/** 64-bit little-endian size. Sizes above 2^53 are not real files. */
export function u64(bytes: Uint8Array, at: number): number {
  return u32(bytes, at) + u32(bytes, at + 4) * 2 ** 32;
}

export function littleEndian(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    out[index * 2] = code & 0xff;
    out[index * 2 + 1] = code >>> 8;
  }
  return out;
}

const windows1252 = new TextDecoder('windows-1252');
const utf16 = new TextDecoder('utf-16le');

export function decode1252(bytes: Uint8Array, at: number, length: number): string {
  check(bytes, at, length);
  return windows1252.decode(bytes.subarray(at, at + length));
}

export function decodeUtf16(bytes: Uint8Array, at: number, length: number): string {
  check(bytes, at, length);
  return utf16.decode(bytes.subarray(at, at + length));
}

export function hexBytes(hex: string): Uint8Array {
  return new Uint8Array(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
}
