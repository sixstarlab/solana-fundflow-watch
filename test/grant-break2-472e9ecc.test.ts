// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
// Second break pass by the grant checks thread (not the builder) on head 472e9ecc: "a lockup already over".
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { PROGRAMS } from '../src/decode';
import { readTransaction } from '../src/tx';
import { stakeAuthorityChangesOf } from '../src/wallet';
import { i64, key, keyBytes, u32, u64 } from './helpers';
const W = key('q w'), S = key('q s'), T = key('q t');
const one = Buffer.from([1]), none = Buffer.from([0]);
const tx = (data: Buffer, blockTime: number | null | undefined) => { const keys = [W, S, PROGRAMS.stake];
  return readTransaction('q', { slot: 1, ...(blockTime === undefined ? {} : { blockTime }), transaction: { message: { header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }, accountKeys: keys, instructions: [{ programIdIndex: 2, accounts: [1, 0], data: base58Encode(data) }] }, signatures: ['s'] }, meta: { err: null, fee: 1, preBalances: [1, 1, 1], postBalances: [1, 1, 1], innerInstructions: [] } }); };
const n = (data: Buffer, bt: number | null | undefined) => stakeAuthorityChangesOf(W, tx(data, bt)).length;
const NOW = 1775059200;
describe('grant break pass 2: lockup already over', () => {
  it('q1 a null block time does not crash and still fires', () => { expect(n(Buffer.concat([u32(6), one, i64(1), none, none]), null)).toBe(1); });
  it('q2 no block time field still fires', () => { expect(n(Buffer.concat([u32(6), one, i64(1), none, none]), undefined)).toBe(1); });
  it('q3 past unix time but a FUTURE epoch still fires', () => { expect(n(Buffer.concat([u32(6), one, i64(1), one, u64(99999n), none]), NOW)).toBe(1); });
  it('q4 unix time one second after the transaction still fires', () => { expect(n(Buffer.concat([u32(6), one, i64(NOW + 1), none, none]), NOW)).toBe(1); });
  it('q5 past unix time with a NEW custodian still fires', () => { expect(n(Buffer.concat([u32(6), one, i64(1), none, one, keyBytes(T)]), NOW)).toBe(1); });
  it('q6 epoch 0 with a far future unix time still fires', () => { expect(n(Buffer.concat([u32(6), one, i64(4102444800), one, u64(0n), none]), NOW)).toBe(1); });
  it('q7 a past unix time alone, and epoch 0 alone, raise nothing', () => { expect(n(Buffer.concat([u32(6), one, i64(1), none, none]), NOW)).toBe(0); expect(n(Buffer.concat([u32(6), none, one, u64(0n), none]), NOW)).toBe(0); });
});
