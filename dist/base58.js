"use strict";
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
Object.defineProperty(exports, "__esModule", { value: true });
exports.base58Encode = base58Encode;
exports.base58Decode = base58Decode;
exports.isKey = isKey;
exports.isSignature = isSignature;
/**
 * Base58 for Solana keys and signatures: Bitcoin's alphabet, no checksum. A key is 32 bytes, a signature 64.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Encode(bytes) {
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0)
        zeros++;
    const digits = [];
    for (const b of bytes) {
        let carry = b;
        for (let i = 0; i < digits.length; i++) {
            carry += digits[i] << 8;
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
function base58Decode(s) {
    let zeros = 0;
    while (zeros < s.length && s[zeros] === '1')
        zeros++;
    const bytes = [];
    for (const ch of s) {
        const v = ALPHABET.indexOf(ch);
        if (v < 0)
            return undefined;
        let carry = v;
        for (let i = 0; i < bytes.length; i++) {
            carry += bytes[i] * 58;
            bytes[i] = carry & 0xff;
            carry >>= 8;
        }
        while (carry > 0) {
            bytes.push(carry & 0xff);
            carry >>= 8;
        }
    }
    return Uint8Array.from([...new Array(zeros).fill(0), ...bytes.reverse()]);
}
/** A Solana public key: base58, 32 to 44 characters, decoding to exactly 32 bytes. */
function isKey(v) {
    return typeof v === 'string' && v.length >= 32 && v.length <= 44 && base58Decode(v)?.length === 32;
}
/** A transaction signature: base58 decoding to exactly 64 bytes. */
function isSignature(v) {
    return typeof v === 'string' && v.length >= 64 && v.length <= 90 && base58Decode(v)?.length === 64;
}
