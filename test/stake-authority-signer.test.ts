// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode } from '../src/base58';
import { isOnCurve } from '../src/curve';
import { PROGRAMS } from '../src/decode';
import { readTransaction, type SolTransaction } from '../src/tx';
import { stakeAuthorityChangesOf } from '../src/wallet';
import { txJson } from './helpers';

/**
 * SA-617 must follow who SIGNED, not which account sits at the authority slot. The stake program collects every signer
 * of the instruction and checks the current authority is among them; with the Clock sysvar at account 1 it ignores
 * account 2 entirely (solana-program/stake processor.rs, process_authorize, read 2026-12-17). Built instructions only.
 */
const k = (seed: string): string => base58Encode(createHash('sha256').update(seed).digest());
const bytes = (seed: string): number[] => Array.from(createHash('sha256').update(seed).digest());
const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const u64 = (n: number): number[] => [...u32(n), 0, 0, 0, 0];
const keyBytes = (a: string): number[] => Array.from(base58Decode(a)!);
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const WALLET = k('signer test wallet');
const STAKE = k('signer test stake account');
const NEW = k('signer test new authority');
const STRANGER = k('signer test stranger');
const OWNER = PROGRAMS.system;
const SEED = 'stake:0';
/** sha256(base || seed || owner): Solana's create_with_seed. */
const withSeed = (base: string, seed: string, owner: string): string => base58Encode(createHash('sha256').update(Buffer.from([...keyBytes(base), ...Buffer.from(seed), ...keyBytes(owner)])).digest());

const authorize = (accounts: string[], role: 0 | 1) => ({ programId: PROGRAMS.stake, accounts, data: Uint8Array.from([...u32(1), ...bytes('signer test new authority'), ...u32(role)]) });
const authorizeWithSeed = (base: string, role: 0 | 1, seed = SEED, owner = OWNER) => ({
  programId: PROGRAMS.stake,
  accounts: [STAKE, base, CLOCK],
  data: Uint8Array.from([...u32(8), ...keyBytes(NEW), ...u32(role), ...u64(Buffer.byteLength(seed)), ...Buffer.from(seed), ...keyBytes(owner)]),
});
const checkedWithSeed = (base: string, role: 0 | 1, clock: boolean) => ({
  programId: PROGRAMS.stake,
  accounts: clock ? [STAKE, base, CLOCK, NEW] : [STAKE, base, NEW],
  data: Uint8Array.from([...u32(11), ...u32(role), ...u64(Buffer.byteLength(SEED)), ...Buffer.from(SEED), ...keyBytes(OWNER)]),
});
const tx = (signers: string[] | undefined, instructions: unknown[], inner?: boolean[]): SolTransaction =>
  ({ signature: 'signerTestSig', slot: 1, success: true, instructions, ...(signers ? { signers } : {}), ...(inner ? { inner } : {}) }) as unknown as SolTransaction;

describe('SA-617 follows the signer', () => {
  it('evasion: Clock at 1, a decoy at 2, the wallet signs at 4: it fires', () => {
    const t = tx([WALLET], [authorize([STAKE, CLOCK, STRANGER, k('signer test custodian'), WALLET], 1)]);
    const e = stakeAuthorityChangesOf(WALLET, t);
    expect(e).toHaveLength(1);
    expect(e[0]!.fields).toEqual({ wallet: WALLET, stake: STAKE, role: 'withdrawer', to: NEW, signed: 'yes' });
  });

  it('spoof: the wallet is listed at the authority slot but did not sign, a stranger did: nothing', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([STRANGER], [authorize([STAKE, CLOCK, WALLET, STRANGER], 1)]))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx([STRANGER], [authorize([STAKE, WALLET], 0)]))).toEqual([]);
  });

  it('the stranger moving his own stake account is not the wallet’s event, even when the wallet paid', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET, STRANGER], [authorize([STAKE, STRANGER], 1)]))).toEqual([]);
  });

  it('an inner instruction: an on-curve wallet that did not sign the transaction cannot have signed it: nothing', () => {
    const onCurve = [...Array(40).keys()].map((i) => k(`signer test key ${i}`)).find((a) => isOnCurve(a) === true)!;
    expect(stakeAuthorityChangesOf(onCurve, tx([STRANGER], [{ programId: k('signer test program'), accounts: [], data: new Uint8Array() }, authorize([STAKE, onCurve], 1)], [false, true]))).toEqual([]);
  });

  it('an inner instruction: a program address wallet can sign through its program: it fires, marked not proven, for a stake account the watch names', () => {
    const pda = [...Array(40).keys()].map((i) => k(`signer test pda ${i}`)).find((a) => isOnCurve(a) === false)!;
    const t = tx([STRANGER], [{ programId: k('signer test program'), accounts: [], data: new Uint8Array() }, authorize([STAKE, pda], 1)], [false, true]);
    expect(stakeAuthorityChangesOf(pda, t, { knownStake: new Set([STAKE]) }).map((x) => x.fields.signed)).toEqual(['unproven']);
  });

  it('spoof on a program address wallet: a stranger lists the watched vault in an inner Authorize of HIS stake account: nothing', () => {
    const pda = [...Array(40).keys()].map((i) => k(`signer test pda ${i}`)).find((a) => isOnCurve(a) === false)!;
    const HIS = k('signer test his stake');
    const t = tx([STRANGER], [{ programId: k('signer test program'), accounts: [], data: new Uint8Array() }, authorize([HIS, CLOCK, STRANGER, pda], 1)], [false, true]);
    expect(stakeAuthorityChangesOf(pda, t)).toEqual([]);
    expect(stakeAuthorityChangesOf(pda, t, { knownStake: new Set([STAKE]) })).toEqual([]);
  });

  it('no signer list (an answer without a message header): only for a stake account the watch names, marked not proven', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx(undefined, [authorize([STAKE, WALLET], 1)]), { knownStake: new Set([STAKE]) }).map((x) => x.fields.signed)).toEqual(['unproven']);
    expect(stakeAuthorityChangesOf(WALLET, tx(undefined, [authorize([STAKE, WALLET], 1)]))).toEqual([]);
  });

  it('AuthorizeWithSeed (8): the wallet is the base and signs: it fires; the base did not sign: nothing', () => {
    const e = stakeAuthorityChangesOf(WALLET, tx([WALLET], [authorizeWithSeed(WALLET, 1)]));
    expect(e.map((x) => x.fields)).toEqual([{ wallet: WALLET, stake: STAKE, role: 'withdrawer', to: NEW, signed: 'yes', via: withSeed(WALLET, SEED, OWNER) }]);
    expect(stakeAuthorityChangesOf(WALLET, tx([STRANGER], [authorizeWithSeed(WALLET, 1)]))).toEqual([]);
  });

  it('AuthorizeCheckedWithSeed (11), both account orders: it fires with the new authority read from the right slot', () => {
    const t = tx([WALLET, NEW], [checkedWithSeed(WALLET, 1, true), checkedWithSeed(WALLET, 1, false)]);
    expect(stakeAuthorityChangesOf(WALLET, t).map((x) => [x.fields.role, x.fields.to])).toEqual([
      ['withdrawer', NEW],
      ['withdrawer', NEW],
    ]);
  });

  it('a staker-only change is not reported (the staker can never withdraw); the withdrawer change is (CC437 S5b)', () => {
    const t = tx([WALLET], [authorize([STAKE, WALLET], 0), authorize([STAKE, WALLET], 1)]);
    expect(stakeAuthorityChangesOf(WALLET, t).map((x) => x.fields.role)).toEqual(['withdrawer']);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [authorize([STAKE, WALLET], 0)]))).toEqual([]);
  });

  it('readTransaction carries the signers from the message header and marks inner instructions', () => {
    const json = txJson({ signers: [WALLET, STRANGER], instructions: [{ program: k('signer test program'), accounts: [], data: new Uint8Array() }], inner: { 0: [{ program: PROGRAMS.stake, accounts: [STAKE, WALLET], data: authorize([STAKE, WALLET], 1).data }] } });
    const t = readTransaction('signerTestSig', json);
    expect(t.signers).toEqual([WALLET, STRANGER]);
    expect(t.inner).toEqual([false, true]);
  });
});
