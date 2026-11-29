import { cbc, ecb } from '@noble/ciphers/aes';
import { sha1 } from '@noble/hashes/legacy';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2';
import { concat, equalBytes, hexBytes, i32, littleEndian, u16, u64, UnsupportedOffice, utf16le } from './bytes';

/**
 * MS-OFFCRYPTO: a password-protected DOCX, XLSX or PPTX is a ZIP sealed inside an OLE2 file.
 * Office 2010+ uses Agile encryption (XML descriptor, usually SHA-512); Office 2007 uses Standard
 * (AES-ECB, SHA-1). Ported from the app's OoxmlCrypto.kt.
 */
const AGILE_VERSION = 4;
const STANDARD_MINOR = 2;
const SEGMENT = 4096;
const STANDARD_SPIN = 50_000;
const MAX_SPIN = 10_000_000;
const AES_128 = 0x660e;
const AES_256 = 0x6610;
const AES_BLOCK = 16;

const VERIFIER_INPUT = hexBytes('FEA7D2763B4B9E79');
const VERIFIER_VALUE = hexBytes('D7AA0F6D3061344E');
const KEY_VALUE = hexBytes('146E0BE7ABACD0D6');

type Hash = (data: Uint8Array) => Uint8Array;

export type PackageKey = (encryptedPackage: Uint8Array) => Uint8Array;

function hashNamed(name: string): Hash {
  switch (name.toUpperCase().replace('-', '')) {
    case 'SHA1':
      return sha1;
    case 'SHA256':
      return sha256;
    case 'SHA384':
      return sha384;
    case 'SHA512':
      return sha512;
    default:
      throw new UnsupportedOffice(`hash ${name}`);
  }
}

function attributes(xml: string, tag: string, needed: string): Map<string, string> | null {
  const tagPattern = new RegExp(`<(?:\\w+:)?${tag}\\b([^>]*)>`, 'g');
  for (const match of xml.matchAll(tagPattern)) {
    const map = new Map<string, string>();
    for (const attr of (match[1] ?? '').matchAll(/(\w+)="([^"]*)"/g)) map.set(attr[1]!, attr[2]!);
    if (map.has(needed)) return map;
  }
  return null;
}

function required(map: Map<string, string>, name: string): string {
  const value = map.get(name);
  if (value === undefined) throw new UnsupportedOffice(`missing ${name}`);
  return value;
}

function base64(map: Map<string, string>, name: string): Uint8Array {
  return Uint8Array.from(atob(required(map, name)), (char) => char.charCodeAt(0));
}

function positive(map: Map<string, string>, name: string): number {
  const value = Number(required(map, name));
  if (!Number.isInteger(value) || value <= 0) throw new RangeError(`bad ${name}`);
  return value;
}

/** Pads with 0x36 or cuts to `size`, as the spec says. */
function fit(value: Uint8Array, size: number): Uint8Array {
  if (value.length >= size) return value.slice(0, size);
  const out = new Uint8Array(size).fill(0x36);
  out.set(value);
  return out;
}

function spunHash(hash: Hash, salt: Uint8Array, password: string, spin: number): Uint8Array {
  let value = hash(concat(salt, utf16le(password)));
  const counter = new Uint8Array(4 + value.length);
  for (let round = 0; round < spin; round++) {
    if (counter.length !== 4 + value.length) throw new RangeError('hash size changed');
    counter.set(littleEndian(round), 0);
    counter.set(value, 4);
    value = hash(counter);
  }
  return value;
}

/** Null when the password is wrong. Throws UnsupportedOffice for certificate or unknown methods. */
export function packageKey(info: Uint8Array, password: string): PackageKey | null {
  const major = u16(info, 0);
  const minor = u16(info, 2);
  if (major === AGILE_VERSION && minor === AGILE_VERSION) return agile(info, password);
  if (minor === STANDARD_MINOR) return standard(info, password);
  throw new UnsupportedOffice('unknown package encryption');
}

function agile(info: Uint8Array, password: string): PackageKey | null {
  const xml = new TextDecoder('utf-8').decode(info.subarray(8));
  const data = attributes(xml, 'keyData', 'saltValue');
  // Certificate-based encryptors have no spinCount, so the password one is found by it.
  const encryptor = attributes(xml, 'encryptedKey', 'spinCount');
  if (!data || !encryptor) throw new UnsupportedOffice('no password encryptor');
  if (!/CBC/i.test(required(encryptor, 'cipherChaining')) || required(encryptor, 'cipherAlgorithm').toUpperCase() !== 'AES') {
    throw new UnsupportedOffice('cipher');
  }
  const hash = hashNamed(required(encryptor, 'hashAlgorithm'));
  const salt = base64(encryptor, 'saltValue');
  const keyBytes = positive(encryptor, 'keyBits') / 8;
  const blockSize = positive(encryptor, 'blockSize');
  const spin = positive(encryptor, 'spinCount');
  if (spin > MAX_SPIN) throw new RangeError('spin too high');
  const base = spunHash(hash, salt, password, spin);
  const open = (block: Uint8Array, value: Uint8Array) => {
    const key = fit(hash(concat(base, block)), keyBytes);
    return cbc(key, fit(salt, blockSize), { disablePadding: true }).decrypt(value);
  };
  const input = open(VERIFIER_INPUT, base64(encryptor, 'encryptedVerifierHashInput'));
  const value = open(VERIFIER_VALUE, base64(encryptor, 'encryptedVerifierHashValue'));
  const expected = hash(input.slice(0, positive(encryptor, 'saltSize')));
  if (!equalBytes(expected, value.slice(0, expected.length))) return null;
  const secret = open(KEY_VALUE, base64(encryptor, 'encryptedKeyValue')).slice(0, keyBytes);
  const dataHash = hashNamed(required(data, 'hashAlgorithm'));
  const dataSalt = base64(data, 'saltValue');
  const dataBlock = positive(data, 'blockSize');
  return (encrypted) =>
    segments(encrypted, (index, segment) => {
      const iv = fit(dataHash(concat(dataSalt, littleEndian(index))), dataBlock);
      return cbc(secret, iv, { disablePadding: true }).decrypt(segment.subarray(0, segment.length - (segment.length % dataBlock)));
    });
}

/** The package is an 8-byte size followed by 4096-byte encrypted segments. */
function segments(encrypted: Uint8Array, open: (index: number, segment: Uint8Array) => Uint8Array): Uint8Array {
  const size = u64(encrypted, 0);
  if (size > encrypted.length) throw new RangeError('bad package size');
  const out = new Uint8Array(size);
  let written = 0;
  for (let index = 0, at = 8; written < size && at < encrypted.length; index++, at += SEGMENT) {
    const plain = open(index, encrypted.subarray(at, Math.min(at + SEGMENT, encrypted.length)));
    const keep = Math.min(size - written, plain.length);
    if (keep <= 0) break;
    out.set(plain.subarray(0, keep), written);
    written += keep;
  }
  if (written < size) throw new RangeError('package cut short');
  return out;
}

function standard(info: Uint8Array, password: string): PackageKey | null {
  const headerSize = i32(info, 8);
  if (headerSize < 0) throw new RangeError('bad header');
  const algorithm = i32(info, 12 + 8);
  if (algorithm < AES_128 || algorithm > AES_256) throw new UnsupportedOffice('standard cipher');
  const keyBytes = i32(info, 12 + 16) / 8;
  const saltAt = 12 + headerSize + 4;
  const salt = info.slice(saltAt, saltAt + 16);
  const encryptedAt = saltAt + 16;
  const hashAt = encryptedAt + 16 + 4;
  const key = standardKey(salt, password, keyBytes);
  const aes = ecb(key, { disablePadding: true });
  const plain = aes.decrypt(info.slice(encryptedAt, encryptedAt + 16));
  const expected = ecb(key, { disablePadding: true }).decrypt(info.slice(hashAt, hashAt + 32)).slice(0, 20);
  if (!equalBytes(sha1(plain), expected)) return null;
  return (encrypted) =>
    segments(encrypted, (_, segment) => ecb(key, { disablePadding: true }).decrypt(segment.subarray(0, segment.length - (segment.length % AES_BLOCK))));
}

function standardKey(salt: Uint8Array, password: string, keyBytes: number): Uint8Array {
  const hash = spunHash(sha1, salt, password, STANDARD_SPIN);
  const final = sha1(concat(hash, littleEndian(0)));
  const mix = (pad: number) => {
    const block = new Uint8Array(64).fill(pad);
    final.forEach((byte, index) => (block[index]! ^= byte));
    return sha1(block);
  };
  return concat(mix(0x36), mix(0x5c)).slice(0, keyBytes);
}
