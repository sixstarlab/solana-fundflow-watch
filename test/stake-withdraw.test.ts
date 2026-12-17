// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// A stake account drained with no authority change: with the withdrawer key an attacker can Deactivate (tag 5) and
// later Withdraw (tag 4) to his own address. Withdraw takes the withdraw authority at one slot: account 2, or account 4
// when account 2 is the Clock sysvar, then an optional custodian; both must sign (solana-program/stake processor.rs
// process_withdraw and collect_signers_checked; instruction order read from interface/src/instruction.rs, 2026-12-17).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { PROGRAMS, decodeInstruction } from '../src/decode';
import type { SolTransaction } from '../src/tx';
import { movesOf } from '../src/realms/moves';
import { stakeWithdrawalsOf, walletEvents } from '../src/wallet';

const k = (seed: string): string => base58Encode(createHash('sha256').update(seed).digest());
const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const u64 = (n: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 255n));
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const HISTORY = 'SysvarStakeHistory1111111111111111111111111';
const WALLET = k('withdraw test wallet');
const STAKE = k('withdraw test stake');
const THIEF = k('withdraw test thief');
const STRANGER = k('withdraw test stranger');

const withdraw = (accounts: string[], lamports: bigint) => ({ programId: PROGRAMS.stake, accounts, data: Uint8Array.from([...u32(4), ...u64(lamports)]) });
const deactivate = () => ({ programId: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET], data: Uint8Array.from(u32(5)) });
const tx = (signers: string[], ...instructions: unknown[]): SolTransaction => ({ signature: 'withdrawTestSig', slot: 1, success: true, instructions, signers, inner: instructions.map(() => false) }) as unknown as SolTransaction;

describe('stake Withdraw', () => {
  it('decodes both account orders', () => {
    expect(decodeInstruction(withdraw([STAKE, THIEF, CLOCK, HISTORY, WALLET], 5_000_000_000n))).toEqual({ kind: 'StakeWithdraw', stakeAccount: STAKE, to: THIEF, authority: WALLET, custodian: null, lamports: 5_000_000_000n });
    expect(decodeInstruction(withdraw([STAKE, THIEF, WALLET, k('custodian')], 1n))).toMatchObject({ authority: WALLET, custodian: k('custodian') });
  });

  it('the wallet signs a Withdraw to another address: one event', () => {
    const e = stakeWithdrawalsOf(WALLET, tx([WALLET], deactivate(), withdraw([STAKE, THIEF, CLOCK, HISTORY, WALLET], 5_000_000_000n)));
    expect(e).toEqual([{ alertId: 'SA-618', kind: 'WALLET_STAKE_WITHDRAW', key: `stakewd|${WALLET}|withdrawTestSig|1`, signature: 'withdrawTestSig', fields: { wallet: WALLET, stake: STAKE, to: THIEF, asset: 'SOL', amount: '5', signed: 'yes' } }]);
    expect(walletEvents(WALLET, tx([WALLET], withdraw([STAKE, THIEF, WALLET], 1n))).map((x) => x.kind)).toContain('WALLET_STAKE_WITHDRAW');
  });

  it('nothing for a Withdraw back to the wallet, a Deactivate alone, an unsigned listing, or a decoy at a non-authority slot', () => {
    expect(stakeWithdrawalsOf(WALLET, tx([WALLET], withdraw([STAKE, WALLET, CLOCK, HISTORY, WALLET], 1n)))).toEqual([]);
    expect(stakeWithdrawalsOf(WALLET, tx([WALLET], deactivate()))).toEqual([]);
    expect(stakeWithdrawalsOf(WALLET, tx([STRANGER], withdraw([STAKE, THIEF, STRANGER, WALLET], 1n)))).toEqual([]);
    expect(stakeWithdrawalsOf(WALLET, tx([STRANGER, WALLET], withdraw([STAKE, WALLET, CLOCK, HISTORY, STRANGER], 1n)))).toEqual([]);
  });

  it('a Realms proposal that withdraws from a stake account is a SOL move, not "not read"', () => {
    const ix = { programId: PROGRAMS.stake, accounts: [{ pubkey: STAKE, isSigner: false, isWritable: true }, { pubkey: THIEF, isSigner: false, isWritable: true }, { pubkey: WALLET, isSigner: true, isWritable: false }], data: withdraw([], 7n).data };
    expect(movesOf([ix])).toEqual({ moves: [{ kind: 'sol', from: STAKE, to: THIEF, lamports: 7n }], unread: 0 });
  });
});
