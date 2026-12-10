// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Decode, base58Encode } from './base58';

/** The ed25519 field prime and the curve's d. */
const P = (1n << 255n) - 19n;
function pow(b: bigint, e: bigint): bigint {
  let r = 1n;
  let x = ((b % P) + P) % P;
  for (let k = e; k > 0n; k >>= 1n) {
    if (k & 1n) r = (r * x) % P;
    x = (x * x) % P;
  }
  return r;
}
const D = (((-121665n * pow(121666n, P - 2n)) % P) + P) % P;

/**
 * True when 32 bytes are a point on the ed25519 curve, so a private key can exist for them (a real wallet). False for a
 * program derived address, which no key can sign for. The same test Solana's `is_on_curve` makes: y is the low 255 bits,
 * and the point exists when (y^2 - 1) / (d y^2 + 1) is a square mod p.
 */
export function bytesOnCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i -= 1) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  y %= P;
  const yy = (y * y) % P;
  const u = (yy - 1n + P) % P;
  const v = (D * yy + 1n) % P;
  if (v === 0n) return u === 0n;
  const w = (u * pow(v, P - 2n)) % P;
  const legendre = pow(w, (P - 1n) / 2n);
  return legendre === 0n || legendre === 1n;
}

/** `bytesOnCurve` for a base58 address; undefined when the text is not a 32 byte address. */
export function isOnCurve(address: string): boolean | undefined {
  const bytes = base58Decode(address);
  if (bytes === undefined || bytes.length !== 32) return undefined;
  return bytesOnCurve(bytes);
}

/**
 * Solana's `find_program_address`: the first bump from 255 down whose
 * sha256(seeds || bump || program id || "ProgramDerivedAddress") is OFF the curve.
 */
export function findProgramAddress(seeds: readonly Uint8Array[], programId: string): { address: string; bump: number } {
  const program = base58Decode(programId);
  if (program === undefined || program.length !== 32) throw new Error(`not a program id: ${programId}`);
  for (let bump = 255; bump >= 0; bump -= 1) {
    const h = createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump));
    h.update(program);
    h.update('ProgramDerivedAddress');
    const out = new Uint8Array(h.digest());
    if (!bytesOnCurve(out)) return { address: base58Encode(out), bump };
  }
  throw new Error('no bump gave an address off the curve');
}
