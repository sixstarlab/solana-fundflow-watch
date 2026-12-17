// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { PROGRAMS } from '../src/decode';
import type { SolTransaction } from '../src/tx';
import { stakeAuthorityChangesOf, walletEvents } from '../src/wallet';

/**
 * SA-617: a watched wallet hands a stake account's authority to another address. Built instructions only, no network.
 * The takeover shape is the one the Step Finance treasury transaction carried (2026-01-31): two Authorize instructions
 * with the Clock sysvar at account 1 and the wallet at account 2, staker then withdrawer.
 */
const k = (seed: string): string => base58Encode(createHash('sha256').update(seed).digest());
const bytes = (seed: string): number[] => Array.from(createHash('sha256').update(seed).digest());
const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const WALLET = k('stake test wallet');
const STAKE = k('stake test account');
const NEW = k('stake test new authority');
const OTHER = k('stake test other wallet');

const authorize = (current: string, newSeed: string, role: 0 | 1, clock: boolean) => ({
  programId: PROGRAMS.stake,
  accounts: clock ? [STAKE, CLOCK, current] : [STAKE, current],
  data: Uint8Array.from([...u32(1), ...bytes(newSeed), ...u32(role)]),
});
const checked = (current: string, next: string, role: 0 | 1, clock: boolean) => ({
  programId: PROGRAMS.stake,
  accounts: clock ? [STAKE, CLOCK, current, next] : [STAKE, current, next],
  data: Uint8Array.from([...u32(10), ...u32(role)]),
});
const tx = (success: boolean, ...instructions: unknown[]): SolTransaction => ({ signature: 'stakeTestSig', slot: 1, success, instructions, signers: [WALLET] } as unknown as SolTransaction);

describe('SA-617 a watched wallet hands over a stake account', () => {
  it('the Step shape (Clock order, staker then withdrawer) is two events', () => {
    const t = tx(true, authorize(WALLET, 'stake test new authority', 0, true), authorize(WALLET, 'stake test new authority', 1, true));
    expect(stakeAuthorityChangesOf(WALLET, t)).toEqual([
      { alertId: 'SA-617', kind: 'WALLET_STAKE_AUTHORITY_CHANGE', key: `stake|${WALLET}|stakeTestSig|0`, signature: 'stakeTestSig', fields: { wallet: WALLET, stake: STAKE, role: 'staker', to: NEW, signed: 'yes' } },
      { alertId: 'SA-617', kind: 'WALLET_STAKE_AUTHORITY_CHANGE', key: `stake|${WALLET}|stakeTestSig|1`, signature: 'stakeTestSig', fields: { wallet: WALLET, stake: STAKE, role: 'withdrawer', to: NEW, signed: 'yes' } },
    ]);
    expect(walletEvents(WALLET, t).map((e) => e.alertId)).toEqual(['SA-617', 'SA-617']);
  });

  it('the plain order and both Checked orders also fire', () => {
    const t = tx(true, authorize(WALLET, 'stake test new authority', 1, false), checked(WALLET, NEW, 1, false), checked(WALLET, NEW, 0, true));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => e.fields.to)).toEqual([NEW, NEW, NEW]);
  });

  it('nothing for another wallet, a move back to the wallet, or a failed transaction', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx(true, authorize(OTHER, 'stake test new authority', 1, true)))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx(true, authorize(WALLET, 'stake test wallet', 1, true)))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx(false, authorize(WALLET, 'stake test new authority', 1, true)))).toEqual([]);
  });
});
