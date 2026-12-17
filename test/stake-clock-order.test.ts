// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { PROGRAMS, decodeInstruction } from '../src/decode';
import { movesOf } from '../src/realms/moves';

/**
 * Stake Authorize and AuthorizeChecked in the Clock order (2026-12-16). The stake program also takes them with the Clock
 * sysvar at account 1, the order @solana/web3.js v1 builds: the authority is then account 2, and the checked new authority
 * account 3 (solana-program/stake program/src/processor.rs, process_authorize and process_authorize_checked, at 76fd2b91).
 */
const k = (seed: string): string => base58Encode(createHash('sha256').update(seed).digest());
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const STAKE = k('a stake account');
const OLD = k('the old withdrawer');
const NEW = k('the new withdrawer');
const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const newBytes = Array.from(createHash('sha256').update('the new withdrawer').digest());

describe('stake authority moves in the Clock order', () => {
  it('Authorize: the authority is account 2 when account 1 is the Clock', () => {
    const d = decodeInstruction({ programId: PROGRAMS.stake, accounts: [STAKE, CLOCK, OLD], data: Uint8Array.from([...u32(1), ...newBytes, ...u32(1)]) });
    expect(d).toEqual({ kind: 'StakeAuthorize', checked: false, newAuthority: NEW, role: 'withdrawer', stakeAccount: STAKE, currentAuthority: OLD, signerSlots: [OLD] });
  });
  it('AuthorizeChecked: the new authority is account 3 when account 1 is the Clock, never the old one', () => {
    const d = decodeInstruction({ programId: PROGRAMS.stake, accounts: [STAKE, CLOCK, OLD, NEW], data: Uint8Array.from([...u32(10), ...u32(1)]) });
    expect(d).toEqual({ kind: 'StakeAuthorize', checked: true, role: 'withdrawer', stakeAccount: STAKE, currentAuthority: OLD, newAuthority: NEW, signerSlots: [OLD] });
  });
  it('the order without the Clock is unchanged', () => {
    const d = decodeInstruction({ programId: PROGRAMS.stake, accounts: [STAKE, OLD, NEW], data: Uint8Array.from([...u32(10), ...u32(0)]) });
    expect(d).toMatchObject({ role: 'staker', currentAuthority: OLD, newAuthority: NEW });
  });
  it('a Realms proposal moving a stake withdrawer in the Clock order is a control move', () => {
    const ix = {
      programId: PROGRAMS.stake,
      accounts: [
        { pubkey: STAKE, isSigner: false, isWritable: true },
        { pubkey: CLOCK, isSigner: false, isWritable: false },
        { pubkey: OLD, isSigner: true, isWritable: false },
      ],
      data: Uint8Array.from([...u32(1), ...newBytes, ...u32(1)]),
    };
    expect(movesOf([ix]).moves).toEqual([{ kind: 'control', what: 'stake withdrawer authority', account: STAKE, to: NEW }]);
  });
  it('a Realms proposal whose signer sits past a decoy at account 2 is still a control move', () => {
    const ix = {
      programId: PROGRAMS.stake,
      accounts: [
        { pubkey: STAKE, isSigner: false, isWritable: true },
        { pubkey: CLOCK, isSigner: false, isWritable: false },
        { pubkey: k('a decoy'), isSigner: false, isWritable: false },
        { pubkey: OLD, isSigner: true, isWritable: false },
      ],
      data: Uint8Array.from([...u32(1), ...newBytes, ...u32(1)]),
    };
    expect(movesOf([ix]).moves).toEqual([{ kind: 'control', what: 'stake withdrawer authority', account: STAKE, to: NEW }]);
  });
});
