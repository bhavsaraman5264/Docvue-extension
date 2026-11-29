import { md5, sha1 } from '@noble/hashes/legacy';
import { concat, equalBytes, i32, littleEndian, u16, UnsupportedOffice, utf16le } from './bytes';

/** Word and Excel 97-2003 RC4 (MS-OFFCRYPTO 2.3.5 and 2.3.6), ported from the app's LegacyCrypto.kt. */
const SALT_LENGTH = 16;
const VERIFIER_LENGTH = 16;
const MD5_LENGTH = 16;
const SHA1_LENGTH = 20;
const TRUNCATED = 5;
const REPEATS = 16;
const KEY_40_BITS = 40;
const KEY_128_BYTES = 16;
const VERSION_RC4 = 1;
const CRYPTO_API_MINOR = 2;

export function rc4(key: Uint8Array, bytes: Uint8Array, offset: number, length: number): void {
  const state = new Uint8Array(256);
  for (let index = 0; index < 256; index++) state[index] = index;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + state[i]! + key[i % key.length]!) & 0xff;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  let a = 0;
  let b = 0;
  for (let index = offset; index < offset + length; index++) {
    a = (a + 1) & 0xff;
    b = (b + state[a]!) & 0xff;
    [state[a], state[b]] = [state[b]!, state[a]!];
    bytes[index]! ^= state[(state[a]! + state[b]!) & 0xff]!;
  }
}

/** Each block of `blockSize` bytes has its own RC4 key. */
export class LegacyKey {
  constructor(private readonly keyFor: (block: number) => Uint8Array) {}

  decrypt(bytes: Uint8Array, blockSize: number): void {
    for (let block = 0, start = 0; start < bytes.length; block++, start += blockSize) {
      rc4(this.keyFor(block), bytes, start, Math.min(blockSize, bytes.length - start));
    }
  }
}

/** Null when the password is wrong. The header comes from Word's table stream or Excel's FilePass. */
export function legacyKey(header: Uint8Array, at: number, password: string): LegacyKey | null {
  const major = u16(header, at);
  const minor = u16(header, at + 2);
  if (major === VERSION_RC4 && minor === VERSION_RC4) return plainRc4(header, at + 4, password);
  if (minor === CRYPTO_API_MINOR) return cryptoApi(header, at, password);
  throw new UnsupportedOffice('unknown legacy encryption');
}

function plainRc4(header: Uint8Array, at: number, password: string): LegacyKey | null {
  const salt = header.slice(at, at + SALT_LENGTH);
  const first = md5(utf16le(password)).slice(0, TRUNCATED);
  const mixed = concat(...Array.from({ length: REPEATS }, () => concat(first, salt)));
  const second = md5(mixed).slice(0, TRUNCATED);
  const keyOf = (block: number) => md5(concat(second, littleEndian(block)));
  const verifierAt = at + SALT_LENGTH;
  const check = header.slice(verifierAt, verifierAt + VERIFIER_LENGTH + MD5_LENGTH);
  rc4(keyOf(0), check, 0, check.length);
  const hash = md5(check.slice(0, VERIFIER_LENGTH));
  return equalBytes(hash, check.slice(VERIFIER_LENGTH)) ? new LegacyKey(keyOf) : null;
}

function cryptoApi(header: Uint8Array, at: number, password: string): LegacyKey | null {
  const headerSize = i32(header, at + 8);
  if (headerSize < 0) throw new RangeError('bad header');
  const start = at + 12;
  const declaredBits = i32(header, start + 16);
  const bits = declaredBits === 0 ? KEY_40_BITS : declaredBits;
  const saltAt = start + headerSize + 4;
  const salt = header.slice(saltAt, saltAt + SALT_LENGTH);
  const base = sha1(concat(salt, utf16le(password)));
  const keyOf = (block: number) => {
    const hash = sha1(concat(base, littleEndian(block)));
    if (bits !== KEY_40_BITS) return hash.slice(0, bits / 8);
    // A 40-bit key runs as a 128-bit RC4 key padded with zeros.
    const key = new Uint8Array(KEY_128_BYTES);
    key.set(hash.slice(0, TRUNCATED));
    return key;
  };
  const encryptedAt = saltAt + SALT_LENGTH;
  const hashAt = encryptedAt + VERIFIER_LENGTH + 4;
  const check = concat(header.slice(encryptedAt, encryptedAt + VERIFIER_LENGTH), header.slice(hashAt, hashAt + SHA1_LENGTH));
  rc4(keyOf(0), check, 0, check.length);
  const hash = sha1(check.slice(0, VERIFIER_LENGTH));
  return equalBytes(hash, check.slice(VERIFIER_LENGTH)) ? new LegacyKey(keyOf) : null;
}
