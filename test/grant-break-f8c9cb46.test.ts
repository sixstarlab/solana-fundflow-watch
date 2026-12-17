// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Break pass by the grant checks thread (not the builder) on head f8c9cb46. It starts from a table of every instruction
// and signer path in solana-program/stake program/src/processor.rs at 8fd8e404:
//   decode: bincode::deserialize(data) (trailing bytes are accepted by the program)
//   Authorize (1), AuthorizeChecked (10), SetLockup (6), SetLockupChecked (12): collect_signers over EVERY account
//   AuthorizeWithSeed (8), AuthorizeCheckedWithSeed (11): the custodian slot (and for 11 the new authority) plus the
//     seed address when the base signed
//   Withdraw (4): the withdraw authority slot and the optional custodian slot
// Each row is a dodge or a spoof attempt kept as a test.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { checkMultisigs } from '../src/commands/check';
import { PROGRAMS } from '../src/decode';
import { readTransaction } from '../src/tx';
import { stakeAuthorityChangesOf, stakeWithdrawalsOf } from '../src/wallet';
import { SQUADS_V4, offKey, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, i64, key, keyBytes, u32, u64 } from './helpers';

const WALLET = key('gb wallet');
const THIEF = key('gb thief');
const DECOY = key('gb decoy');
const STAKE = key('gb stake');
const BASE = key('gb base');
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const JUNK = Buffer.from([9, 9, 9, 9, 9]);
const some = (b: Buffer): Buffer => Buffer.concat([Buffer.from([1]), b]);
const none = Buffer.from([0]);
const LOCK = some(i64(4102444800));
// bincode writes a String as a u64 length and the bytes (AuthorizeWithSeedArgs.authority_seed).
const seedStr = (t: string): Buffer => Buffer.concat([u64(BigInt(Buffer.byteLength(t))), Buffer.from(t, 'utf8')]);

const tx = (signers: string[], accounts: string[], data: Buffer, err: unknown = null) => {
  const keys = [...signers, ...accounts.filter((a, i, all) => !signers.includes(a) && all.indexOf(a) === i), PROGRAMS.stake];
  return readTransaction('gbSig', {
    slot: 1,
    blockTime: 1775059200,
    transaction: {
      message: { header: { numRequiredSignatures: signers.length, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }, accountKeys: keys, instructions: [{ programIdIndex: keys.length - 1, accounts: accounts.map((a) => keys.indexOf(a)), data: base58Encode(data) }] },
      signatures: signers.map((_, i) => `s${i}`),
    },
    meta: { err, fee: 5000, preBalances: keys.map(() => 1), postBalances: keys.map(() => 1), innerInstructions: [] },
  });
};
const roles = (t: ReturnType<typeof tx>) => stakeAuthorityChangesOf(WALLET, t).map((e) => [e.fields.role, e.fields.to]);

describe('grant break pass: bytes after the instruction (the program accepts them)', () => {
  it('gb1 Authorize (1) withdrawer with trailing bytes still fires', () => {
    expect(roles(tx([WALLET], [STAKE, CLOCK, WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(1), JUNK])))).toEqual([['withdrawer', THIEF]]);
  });
  it('gb2 AuthorizeChecked (10) withdrawer with trailing bytes still fires', () => {
    expect(roles(tx([WALLET, THIEF], [STAKE, CLOCK, WALLET, THIEF], Buffer.concat([u32(10), u32(1), JUNK])))).toEqual([['withdrawer', THIEF]]);
  });
  it('gb3 SetLockup (6) and SetLockupChecked (12) with trailing bytes still fire', () => {
    expect(roles(tx([WALLET], [STAKE, WALLET], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF)), JUNK])))).toEqual([['custodian', THIEF]]);
    expect(roles(tx([WALLET, THIEF], [STAKE, WALLET, THIEF], Buffer.concat([u32(12), LOCK, none, JUNK])))).toEqual([['custodian', THIEF]]);
  });
  it('gb4 AuthorizeWithSeed (8) and AuthorizeCheckedWithSeed (11) with trailing bytes still fire (wallet is the base)', () => {
    const owner = key('gb owner');
    expect(roles(tx([WALLET], [STAKE, WALLET, CLOCK], Buffer.concat([u32(8), keyBytes(THIEF), u32(1), seedStr('seed'), keyBytes(owner), JUNK])))).toEqual([['withdrawer', THIEF]]);
    expect(roles(tx([WALLET, THIEF], [STAKE, WALLET, CLOCK, THIEF], Buffer.concat([u32(11), u32(1), seedStr('seed'), keyBytes(owner), JUNK])))).toEqual([['withdrawer', THIEF]]);
  });
  it('gb5 Withdraw (4) with trailing bytes still raises the withdraw event', () => {
    const t = tx([WALLET], [STAKE, THIEF, CLOCK, DECOY, WALLET], Buffer.concat([u32(4), u64(5_000_000_000n), JUNK]));
    expect(stakeWithdrawalsOf(WALLET, t)).toHaveLength(1);
  });
});

describe('grant break pass: where the wallet signs', () => {
  it('gb6 Authorize (1): a decoy signs at the authority slot, the wallet signs from slot 6: fires', () => {
    expect(roles(tx([DECOY, WALLET], [STAKE, DECOY, key('gb a'), key('gb b'), key('gb c'), key('gb d'), WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(1)])))).toEqual([['withdrawer', THIEF]]);
  });
  it('gb7 AuthorizeCheckedWithSeed (11), no Clock: a real short seed on a decoy base, the wallet signs at the custodian slot: fires', () => {
    const t = tx([THIEF, WALLET], [STAKE, BASE, THIEF, WALLET], Buffer.concat([u32(11), u32(1), seedStr('short seed'), keyBytes(key('gb owner'))]));
    expect(roles(t)).toEqual([['withdrawer', THIEF]]);
  });
  it('gb8 AuthorizeWithSeed (8), Clock at slot 2: the wallet signs at the custodian slot 3 behind a real short seed: fires', () => {
    const t = tx([WALLET], [STAKE, BASE, CLOCK, WALLET], Buffer.concat([u32(8), keyBytes(THIEF), u32(1), seedStr('short seed'), keyBytes(key('gb owner'))]));
    expect(roles(t)).toEqual([['withdrawer', THIEF]]);
  });
  it('gb9 SetLockup (6) on a stake account that is its own withdrawer (the wallet is account 0 and nothing else): fires', () => {
    expect(stakeAuthorityChangesOf(WALLET, tx([WALLET], [WALLET], Buffer.concat([u32(6), LOCK, none, some(keyBytes(THIEF))]))).map((e) => e.fields.to)).toEqual([THIEF]);
  });
  it('gb10 the wallet is the seed address of a base that signed (seed of exactly 32 bytes): fires with via', () => {
    const owner = key('gb owner');
    const seed = 'x'.repeat(32);
    const derived = base58Encode(createHash('sha256').update(keyBytes(BASE)).update(Buffer.from(seed)).update(keyBytes(owner)).digest());
    const t = tx([BASE], [STAKE, BASE, CLOCK], Buffer.concat([u32(8), keyBytes(THIEF), u32(1), seedStr(seed), keyBytes(owner)]));
    expect(stakeAuthorityChangesOf(derived, t).map((e) => [e.fields.role, e.fields.to])).toEqual([['withdrawer', THIEF]]);
  });
});

describe('grant break pass: spoofs', () => {
  it('gb11 a FAILED transaction with a real signed hand-over raises nothing', () => {
    expect(roles(tx([WALLET], [STAKE, CLOCK, WALLET], Buffer.concat([u32(1), keyBytes(THIEF), u32(1)]), { InstructionError: [0, 'Custom'] }))).toEqual([]);
    expect(stakeWithdrawalsOf(WALLET, tx([WALLET], [STAKE, THIEF, WALLET], Buffer.concat([u32(4), u64(1n)]), { InstructionError: [0, 'Custom'] }))).toEqual([]);
  });
  it('gb12 a stranger lists the unsigned wallet at every slot of every decoded stake instruction: nothing', () => {
    const owner = key('gb owner');
    const all = [
      tx([THIEF], [STAKE, THIEF, WALLET, WALLET], Buffer.concat([u32(1), keyBytes(DECOY), u32(1)])),
      tx([THIEF, DECOY], [STAKE, THIEF, DECOY, WALLET], Buffer.concat([u32(10), u32(1)])),
      tx([THIEF], [STAKE, WALLET, CLOCK], Buffer.concat([u32(8), keyBytes(DECOY), u32(1), seedStr('s'), keyBytes(owner)])),
      tx([THIEF], [STAKE, WALLET], Buffer.concat([u32(6), LOCK, none, some(keyBytes(DECOY))])),
      tx([THIEF, DECOY], [STAKE, WALLET, DECOY, WALLET], Buffer.concat([u32(12), LOCK, none])),
    ];
    for (const t of all) expect(roles(t)).toEqual([]);
    expect(stakeWithdrawalsOf(WALLET, tx([THIEF], [STAKE, DECOY, THIEF, WALLET], Buffer.concat([u32(4), u64(1n)])))).toEqual([]);
  });
});

describe('grant break pass: check multisig, config authority two steps away', () => {
  const MS = key('gb v4 multisig');
  const members = (tag: string) => Array.from({ length: 7 }, (_, i) => [key(`gb ${tag} member ${i}`), 7] as const);
  const MID = offKey('gb strong looking middle');
  const run = async (midConfigAuthority: string, extra: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const accounts: Record<string, unknown> = {
      [MS]: accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: MID, members: members('top') })),
      [MID]: accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: midConfigAuthority, members: members('mid') })),
      ...extra,
    };
    const rpc = fakeRpc({ getAccountInfo: ([a]) => accounts[a as string] ?? { context: { slot: 1 }, value: null }, getSignaturesForAddress: () => [] });
    const code = await checkMultisigs([MS], { rpc, say: (l) => out.push(l) });
    return { code, out };
  };
  it('gb13 dodge: a 4 of 7 whose config authority is a 4 of 7 whose config authority is ONE KEY is weak (authority)', async () => {
    const { code, out } = await run(key('gb lone key two steps away'));
    expect(out[0]).toContain('weak=authority');
    expect(code).toBe(1);
  });
  it('gb14 dodge: the same chain ending in a 1 of 1 multisig is weak (authority)', async () => {
    const end = offKey('gb one of one at the end');
    const { code, out } = await run(end, { [end]: accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 1, timeLock: 0, members: [[key('gb lone member'), 7]] })) });
    expect(out[0]).toContain('weak=authority');
    expect(code).toBe(1);
  });
  it('gb15 a config authority chain that loops back to the first multisig ends, and is never called not weak by silence', async () => {
    const { code, out } = await run(MS);
    expect(out.join(' | ')).not.toContain('weak=no');
    expect([1, 2]).toContain(code);
  });
});
