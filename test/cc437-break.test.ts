// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Break-it pass on the CC437 code (lockup hand-over, staker-only rule, check multisig program-address authority):
// dodge and spoof attempts kept as tests, each with the shape the stake program would accept on chain
// (solana-program/stake at 8fd8e404: SetLockup and SetLockupChecked use collect_signers over every account).
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { checkMultisigs } from '../src/commands/check';
import { isOnCurve } from '../src/curve';
import { PROGRAMS, decodeInstruction } from '../src/decode';
import { type SolTransaction, readTransaction } from '../src/tx';
import { stakeAuthorityChangesOf } from '../src/wallet';
import { SQUADS_V4, offKey, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, i64, key, keyBytes, u32 } from './helpers';

const WALLET = key('break wallet');
const THIEF = key('break thief');
const STRANGER = key('break stranger');
const STAKE = key('break stake');
const some = (b: Buffer): Buffer => Buffer.concat([Buffer.from([1]), b]);
const none = Buffer.from([0]);
const LOCK = some(i64(4102444800));

const tx = (signers: string[], accounts: string[], data: Buffer) => {
  const keys = [...signers, ...accounts.filter((a, i, all) => !signers.includes(a) && all.indexOf(a) === i), PROGRAMS.stake];
  return readTransaction('breakSig', {
    slot: 1,
    blockTime: 1775059200,
    transaction: {
      message: { header: { numRequiredSignatures: signers.length, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }, accountKeys: keys, instructions: [{ programIdIndex: keys.length - 1, accounts: accounts.map((a) => keys.indexOf(a)), data: base58Encode(Uint8Array.from(data)) }] },
      signatures: signers.map((_, i) => `s${i}`),
    },
    meta: { err: null, fee: 5000, preBalances: keys.map(() => 1), postBalances: keys.map(() => 1), innerInstructions: [] },
  });
};
const built = (signers: string[] | undefined, instructions: unknown[], inner?: boolean[]): SolTransaction =>
  ({ signature: 'breakBuilt', slot: 1, success: true, instructions, ...(signers ? { signers } : {}), ...(inner ? { inner } : {}) }) as unknown as SolTransaction;
const lockupIx = (accounts: string[], data: Buffer) => ({ programId: PROGRAMS.stake, accounts, data: Uint8Array.from(data) });
const router = { programId: key('break router'), accounts: [], data: new Uint8Array() };

describe('break-it: lockup hand-over dodges', () => {
  it('dodge: the wallet signs from a trailing slot of SetLockupChecked, a decoy at the authority slot: it fires', () => {
    const t = tx([WALLET, THIEF], [STAKE, STRANGER, THIEF, WALLET], Buffer.concat([u32(12), LOCK, none]));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => [e.fields.role, e.fields.to])).toEqual([['custodian', THIEF]]);
  });
  it('dodge: SetLockupChecked with no new custodian account, only a longer lock: it fires as unchanged', () => {
    const t = tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(12), LOCK, none]));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => [e.fields.to, e.fields.until])).toEqual([['unchanged', '2100-01-01T00:00:00Z']]);
  });
  it('dodge: a negative unix time (always in the past) with a new custodian still fires: the custodian change is the hand-over', () => {
    const t = tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(-1)), none, some(keyBytes(THIEF))]));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => e.fields.to)).toEqual([THIEF]);
  });
  it('dodge: the stake account listed twice and the wallet listed twice changes nothing: one event', () => {
    const t = tx([WALLET], [STAKE, WALLET, WALLET, STAKE], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF))]));
    expect(stakeAuthorityChangesOf(WALLET, t)).toHaveLength(1);
  });
  it('dodge: an inner SetLockup run for a program-address wallet fires, not proven, for a stake account the watch names', () => {
    const pda = [...Array(40).keys()].map((i) => key(`break pda ${i}`)).find((a) => isOnCurve(a) === false)!;
    const t = built([STRANGER], [router, lockupIx([STAKE, pda], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF))]))], [false, true]);
    expect(stakeAuthorityChangesOf(pda, t, { knownStake: new Set([STAKE]) }).map((e) => e.fields.signed)).toEqual(['unproven']);
  });
});

describe('break-it: lockup and staker spoofs', () => {
  it('spoof: a stranger sets HIS lockup with the unsigned on-curve wallet listed at every slot after the stake account: nothing', () => {
    const his = key('break his stake');
    expect(stakeAuthorityChangesOf(WALLET, tx([STRANGER], [his, STRANGER, WALLET], Buffer.concat([u32(12), LOCK, none])))).toEqual([]);
  });
  it('spoof: an inner SetLockup naming an on-curve wallet that did not sign the transaction: nothing', () => {
    const onCurve = [...Array(40).keys()].map((i) => key(`break key ${i}`)).find((a) => isOnCurve(a) === true)!;
    const t = built([STRANGER], [router, lockupIx([STAKE, onCurve], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF))]))], [false, true]);
    expect(stakeAuthorityChangesOf(onCurve, t)).toEqual([]);
  });
  it('spoof: a program-address wallet listed in an inner SetLockup of a stake account the watch does not name: nothing', () => {
    const pda = [...Array(40).keys()].map((i) => key(`break pda ${i}`)).find((a) => isOnCurve(a) === false)!;
    const t = built([STRANGER], [router, lockupIx([key('break other stake'), STRANGER, pda], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF))]))], [false, true]);
    expect(stakeAuthorityChangesOf(pda, t, { knownStake: new Set([STAKE]) })).toEqual([]);
  });
  it('spoof: no signer list and no named stake account: nothing (control: named, it fires not proven)', () => {
    const t = built(undefined, [lockupIx([STAKE, WALLET], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF))]))]);
    expect(stakeAuthorityChangesOf(WALLET, t)).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, t, { knownStake: new Set([STAKE]) }).map((e) => e.fields.signed)).toEqual(['unproven']);
  });
  it('the staker rule cannot be used to hide a withdrawer change: staker and withdrawer in one transaction still fire once', () => {
    const t = tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(0)]));
    const w = tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(1)]));
    expect(stakeAuthorityChangesOf(WALLET, t)).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, w)).toHaveLength(1);
  });
  it('a role value other than 0 or 1 is MALFORMED, never read as staker (the stake program rejects it, so the transaction fails on chain)', () => {
    expect(() => decodeInstruction({ programId: PROGRAMS.stake, accounts: [STAKE, WALLET], data: Uint8Array.from(Buffer.concat([u32(1), keyBytes(THIEF), u32(7)])) })).toThrow(/MALFORMED|not 0 or 1/);
  });
});

describe('break-it: check multisig program-address config authority', () => {
  const MS = key('break v4 multisig');
  const members = Array.from({ length: 7 }, (_, i) => [key(`break member ${i}`), 7] as const);
  const run = async (cfg: string, cfgAccount: (() => unknown) | unknown) => {
    const out: string[] = [];
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => (a === MS ? accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: cfg, members })) : a === cfg ? (typeof cfgAccount === 'function' ? (cfgAccount as () => unknown)() : cfgAccount) : { context: { slot: 1 }, value: null }),
      getSignaturesForAddress: () => [],
    });
    const code = await checkMultisigs([MS], { rpc, say: (l) => out.push(l) });
    return { code, out };
  };
  it('dodge: a strong-looking council whose config authority is a 1 of 1 Squads v4 multisig is weak (authority)', async () => {
    const inner = offKey('break one of one');
    const { code, out } = await run(inner, accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 1, timeLock: 0, members: [[key('break lone key'), 7]] })));
    expect(out[0]).toContain('weak=authority');
    expect(code).toBe(1);
  });
  it('fail closed: the config authority read throws: not read, exit 2, never weak=no', async () => {
    const { code, out } = await run(offKey('break flaky'), () => {
      throw new Error('node down');
    });
    expect(out.join('\n')).not.toContain('weak=no');
    expect(code).toBe(2);
  });
});

describe('a lockup the wallet signs that is already over, with the custodian left as it was, is not a hand-over', () => {
  // SetLockup sets only the fields it carries; a field set to a time already past cannot lock the stake longer than before.
  it('unix time before the transaction time, or epoch 0, custodian unchanged: nothing', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(1)), none, none])))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), none, some(Buffer.alloc(8)), none])))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(12), some(i64(1)), some(Buffer.alloc(8))])))).toEqual([]);
  });
  it('controls: a past lock with a new custodian, a future lock, or a past time with an epoch above 0 still fire', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(1)), none, some(keyBytes(THIEF))])))).toHaveLength(1);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), LOCK, none, none])))).toHaveLength(1);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(1)), some(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0])), none])))).toHaveLength(1);
  });
  it('control: with no transaction time a past unix time still fires (it cannot be shown to be over)', () => {
    const t = built([WALLET], [lockupIx([STAKE, WALLET], Buffer.concat([u32(6), some(i64(1)), none, none]))]);
    expect(stakeAuthorityChangesOf(WALLET, t)).toHaveLength(1);
  });
});

describe('Step Finance 01-15 shape: a SetLockup that resets the lockup to all zeros is not a hand-over (box run e134aa42)', () => {
  const ZERO = '11111111111111111111111111111111';
  it('unix 0 and the all-zero custodian, with or without epoch 0: nothing', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(0)), none, some(keyBytes(ZERO))])))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(0)), some(Buffer.alloc(8)), some(keyBytes(ZERO))])))).toEqual([]);
  });
  it('controls: the all-zero custodian with a future lock freezes the stake and fires; a real custodian with a past lock fires', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), LOCK, none, some(keyBytes(ZERO))]))).map((e) => e.fields.to)).toEqual([ZERO]);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(0)), none, some(keyBytes(THIEF))])))).toHaveLength(1);
  });
});
