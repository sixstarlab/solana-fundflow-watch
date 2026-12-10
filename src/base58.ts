// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab

/**
 * Base58 for Solana keys and signatures: Bitcoin's alphabet, no checksum. A key is 32 bytes, a signature 64.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const b of bytes) {
    let carry = b;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return '1'.repeat(zeros) + digits.reverse().map((d) => ALPHABET[d]).join('');
}

/** The bytes of a base58 string, or undefined for a character outside the alphabet. */
export function base58Decode(s: string): Uint8Array | undefined {
  let zeros = 0;
  while (zeros < s.length && s[zeros] === '1') zeros++;
  const bytes: number[] = [];
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return undefined;
    let carry = v;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes.reverse()]);
}

/** A Solana public key: base58, 32 to 44 characters, decoding to exactly 32 bytes. */
export function isKey(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 32 && v.length <= 44 && base58Decode(v)?.length === 32;
}

/** A transaction signature: base58 decoding to exactly 64 bytes. */
export function isSignature(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 64 && v.length <= 90 && base58Decode(v)?.length === 64;
}
