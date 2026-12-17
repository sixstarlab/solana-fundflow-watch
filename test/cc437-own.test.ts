// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// CC437 follow-ups beyond AG's own tests, read against solana-program/stake at 8fd8e404 (processor.rs md5 027700cc):
// - SetLockup (6) and SetLockupChecked (12) collect EVERY signer of the instruction (collect_signers), and when no lockup is
//   in force the withdrawer may set a lockup and a new custodian (state.rs Meta::set_lockup). From then on the withdrawer
//   cannot withdraw or move the withdraw authority without that custodian. So a lockup the wallet signs that gives the
//   custodian role to another address, or that locks the stake with the custodian left as it is, is a hand-over of control.
// - A staker can delegate and deactivate but never withdraw or change the withdrawer (state.rs Authorized::authorize), so
//   a staker-only change is not a hand-over of the funds.
// - The Realms proposal reader is a sibling of the wallet rules: it must count the custodian slot of a Withdraw (D1) and
//   read a lockup change.
// - check multisig must judge a Squads v4 config authority that is a program address the same way check program does.
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { checkMultisigs } from '../src/commands/check';
import { PROGRAMS, decodeInstruction } from '../src/decode';
import { movesOf } from '../src/realms/moves';
import { readTransaction } from '../src/tx';
import { stakeAuthorityChangesOf } from '../src/wallet';
import { SQUADS_V4, offKey, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, i64, key, keyBytes, u32, u64 } from './helpers';

const WALLET = key('own wallet');
const THIEF = key('own thief');
const STRANGER = key('own stranger');
const STAKE = key('own stake');
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const some = (b: Buffer): Buffer => Buffer.concat([Buffer.from([1]), b]);
const none = Buffer.from([0]);

const tx = (signers: string[], accounts: string[], data: Buffer) => {
  const keys = [...signers, ...accounts.filter((a, i, all) => !signers.includes(a) && all.indexOf(a) === i), PROGRAMS.stake];
  return readTransaction('ownSig', {
    slot: 1,
    blockTime: 1775059200,
    transaction: {
      message: { header: { numRequiredSignatures: signers.length, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }, accountKeys: keys, instructions: [{ programIdIndex: keys.length - 1, accounts: accounts.map((a) => keys.indexOf(a)), data: base58Encode(Uint8Array.from(data)) }] },
      signatures: signers.map((_, i) => `s${i}`),
    },
    meta: { err: null, fee: 5000, preBalances: keys.map(() => 1), postBalances: keys.map(() => 1), innerInstructions: [] },
  });
};

describe('SetLockup and SetLockupChecked hand the custodian role over', () => {
  it('SetLockupChecked (12): the new custodian at slot 2, wallet signed as withdrawer', () => {
    const t = tx([WALLET, THIEF], [STAKE, WALLET, THIEF], Buffer.concat([u32(12), some(i64(4102444800)), none]));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => e.fields)).toEqual([{ wallet: WALLET, stake: STAKE, role: 'custodian', to: THIEF, until: '2100-01-01T00:00:00Z', signed: 'yes' }]);
  });
  it('SetLockup (6) that only sets a lock time, with the custodian left as it was', () => {
    const t = tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(4102444800)), none, none]));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => [e.fields.role, e.fields.to, e.fields.until])).toEqual([['custodian', 'unchanged', '2100-01-01T00:00:00Z']]);
  });
  it('SetLockup (6) by epoch only', () => {
    const t = tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), none, some(u64(999999)), some(keyBytes(THIEF))]));
    expect(stakeAuthorityChangesOf(WALLET, t).map((e) => [e.fields.to, e.fields.until])).toEqual([[THIEF, 'epoch 999999']]);
  });
  it('spoof: a stranger naming the unsigned wallet raises nothing', () => {
    const t = tx([STRANGER], [STAKE, STRANGER, WALLET], Buffer.concat([u32(6), some(i64(4102444800)), none, some(keyBytes(THIEF))]));
    expect(stakeAuthorityChangesOf(WALLET, t)).toEqual([]);
  });
  it('the wallet making itself the custodian, or setting nothing, raises nothing', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), some(i64(4102444800)), none, some(keyBytes(WALLET))])))).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), none, none, none])))).toEqual([]);
  });
  it('decodes both, and a short lockup is MALFORMED, never skipped', () => {
    expect(decodeInstruction({ programId: PROGRAMS.stake, accounts: [STAKE, WALLET], data: Uint8Array.from(Buffer.concat([u32(6), none, none, some(keyBytes(THIEF))])) })).toMatchObject({ kind: 'StakeSetLockup', stakeAccount: STAKE, custodian: THIEF, unixTimestamp: null, epoch: null });
    expect(() => decodeInstruction({ programId: PROGRAMS.stake, accounts: [STAKE, WALLET], data: Uint8Array.from(Buffer.concat([u32(6), Buffer.from([1, 2])])) })).toThrow(/MALFORMED|ended/);
  });
});

describe('a staker-only change is not a hand-over of the funds', () => {
  it('Authorize and AuthorizeChecked to a new staker raise nothing; the withdrawer still does (control)', () => {
    const staker = tx([WALLET], [STAKE, CLOCK, WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(0)]));
    const stakerChecked = tx([WALLET, THIEF], [STAKE, CLOCK, WALLET, THIEF], Buffer.concat([u32(10), u32(0)]));
    const withdrawer = tx([WALLET], [STAKE, CLOCK, WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(1)]));
    expect(stakeAuthorityChangesOf(WALLET, staker)).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, stakerChecked)).toEqual([]);
    expect(stakeAuthorityChangesOf(WALLET, withdrawer).map((e) => e.fields.role)).toEqual(['withdrawer']);
  });
});

describe('Realms proposal reader, same stake reading as the wallet rules', () => {
  const ix = (accounts: [string, boolean][], data: Buffer) => ({ programId: PROGRAMS.stake, accounts: accounts.map(([pubkey, isSigner]) => ({ pubkey, isSigner, isWritable: true })), data: Uint8Array.from(data) });
  it('a Withdraw signed only at the custodian slot is a SOL move', () => {
    const r = movesOf([ix([[STAKE, false], [THIEF, false], [STRANGER, false], [WALLET, true]], Buffer.concat([u32(4), u64(5)]))]);
    expect(r.moves).toEqual([{ kind: 'sol', from: STAKE, to: THIEF, lamports: 5n }]);
  });
  it('a signed SetLockup is a control move of the stake lockup custodian', () => {
    const r = movesOf([ix([[STAKE, false], [WALLET, true]], Buffer.concat([u32(6), some(i64(4102444800)), none, some(keyBytes(THIEF))]))]);
    expect(r.moves).toEqual([{ kind: 'control', what: 'stake lockup custodian', account: STAKE, to: THIEF }]);
  });
});

describe('check multisig judges a program-address config authority as check program does', () => {
  const MS = key('own v4 multisig');
  const members = Array.from({ length: 7 }, (_, i) => [key(`own member ${i}`), 7] as const);
  const run = async (cfg: string, cfgAccount: unknown) => {
    const out: string[] = [];
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => (a === MS ? accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: cfg, members })) : a === cfg ? cfgAccount : { context: { slot: 1 }, value: null }),
      getSignaturesForAddress: () => [],
    });
    const code = await checkMultisigs([MS], { rpc, say: (l) => out.push(l) });
    return { code, out };
  };
  it('a 4 of 7 with a one-day lock whose config authority is a program address no read can prove is weak (authority), exit 1', async () => {
    const { code, out } = await run(offKey('own unknown wrapper'), { context: { slot: 1 }, value: null });
    expect(out[0]).toContain('weak=authority');
    expect(code).toBe(1);
  });
  it('control: the same multisig whose config authority is another healthy Squads v4 multisig is not weak', async () => {
    const inner = offKey('own inner council');
    const { code, out } = await run(inner, accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, members })));
    expect(out[0]).toContain('weak=no');
    expect(code).toBe(0);
  });
});
