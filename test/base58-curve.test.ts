// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode, isKey, isSignature } from '../src/base58';
import { findProgramAddress, isOnCurve } from '../src/curve';
import { key, keyBytes, sig } from './helpers';

describe('base58', () => {
  it('reads the system program as 32 zero bytes and writes it back', () => {
    const b = base58Decode('11111111111111111111111111111111');
    expect(b).toEqual(new Uint8Array(32));
    expect(base58Encode(new Uint8Array(32))).toBe('11111111111111111111111111111111');
  });

  it('round-trips made-up keys and signatures', () => {
    for (const label of ['a', 'b', 'c']) {
      expect(base58Encode(keyBytes(key(label)))).toBe(key(label));
      expect(isKey(key(label))).toBe(true);
      expect(isSignature(sig(label))).toBe(true);
      expect(isSignature(key(label))).toBe(false);
    }
  });

  it('refuses characters outside the alphabet', () => {
    expect(base58Decode('0OIl')).toBeUndefined();
    expect(isKey('not a key')).toBe(false);
    expect(isKey(42)).toBe(false);
  });
});

describe('curve', () => {
  it('a program derived address is off the curve and the same every time', () => {
    const program = 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw';
    const a = findProgramAddress([Buffer.from('governance'), keyBytes(key('proposal'))], program);
    const b = findProgramAddress([Buffer.from('governance'), keyBytes(key('proposal'))], program);
    expect(a).toEqual(b);
    expect(a.bump).toBeGreaterThanOrEqual(0);
    expect(a.bump).toBeLessThanOrEqual(255);
    expect(isOnCurve(a.address)).toBe(false);
  });

  it('tells a key from a program derived address on real mainnet addresses', () => {
    // A program upgrade authority held by one key (a wallet), so on the curve.
    expect(isOnCurve('21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT')).toBe(true);
    // Drift DAO's Realms treasury and a Squads vault: program derived, so off the curve.
    expect(isOnCurve('A1eC8n2tQBHPodn8sZHsc5XWciunZy9B1VgmcHgK1xhP')).toBe(false);
    expect(isOnCurve('GzFgdRJXmawPhGeBsyRCDLx4jAKPsvbUqoqitzppkzkW')).toBe(false);
    // BonkDAO's Realms treasury, which signed BIP-76's instructions through its program, is off the curve too.
    expect(isOnCurve('AGkGWK1R669KDT4FCqgDgK7PgahGJPjD4J9xmVjuL9kn')).toBe(false);
  });

  it('counts the all-zero key as on the curve, so callers must treat it as no authority', () => {
    expect(isOnCurve('11111111111111111111111111111111')).toBe(true);
  });

  it('answers undefined for something that is not an address', () => {
    expect(isOnCurve('not-an-address')).toBeUndefined();
  });
});
