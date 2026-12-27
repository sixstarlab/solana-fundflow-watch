// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
// Break pass on the Serum multisig decode, 2026-12-23, by someone other than its builder. The two cases of owners that are
// program addresses were red until countProgramVoters (src/keySafety.ts).
// Layout read from coral-xyz/multisig master programs/multisig/src/lib.rs (Multisig: owners Vec<Pubkey>, threshold u64,
// nonce u8, owner_set_seqno u32; no proposal_seqno) and checked by hand against a real account on mainnet.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode } from '../src/base58';
import { SERUM_MULTISIG_PROGRAM, checkPrograms, controllerIn, isSerumMultisigSigner, parseSerumMultisig } from '../src/commands/program';
import { isOnCurve } from '../src/curve';
import { LOADER, offKey, programAccount, programDataAccount } from './fixtures/accounts';
import { accountInfo, disc, fakeRpc, key, keyBytes, sig, txJson, u32, u64 } from './helpers';

const KEYS: string[] = [];
for (let i = 0; KEYS.length < 8; i += 1) if (isOnCurve(key(`r4-${i}`)) === true) KEYS.push(key(`r4-${i}`));

type Accounts = Record<string, readonly [string, Buffer, boolean?]>;
const PROGRAM = key('r4-program');
const PD = key('r4-programdata');
const prog = (authority: string | null): Accounts => ({ [PROGRAM]: [LOADER, programAccount(PD), true], [PD]: [LOADER, programDataAccount(authority)] });

async function check(address: string, accounts: Accounts, txs: Record<string, Record<string, unknown>> = {}, sigsBy: Record<string, string[]> = {}) {
  const out: string[] = [];
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      const acc = accounts[a as string];
      return acc ? { context: { slot: 1 }, value: { ...accountInfo(acc[0], acc[1]).value, executable: acc[2] === true } } : { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: ([a]) => (sigsBy[a as string] ?? []).map((s) => ({ signature: s, err: null })),
    getTransaction: ([s]) => txs[s as string] ?? null,
  });
  const code = await checkPrograms([address], { rpc, say: (l) => out.push(l), failOnWeak: true });
  return { code, out, control: out.find((l) => l.startsWith('CONTROL ')) ?? '' };
}

function serumSigner(multisig: string, nonce: number): string | null {
  const h = createHash('sha256').update(keyBytes(multisig)).update(Uint8Array.of(nonce)).update(Buffer.from(base58Decode(SERUM_MULTISIG_PROGRAM)!)).update('ProgramDerivedAddress').digest();
  const a = base58Encode(new Uint8Array(h));
  return isOnCurve(a) === false ? a : null;
}
const serum = (threshold: number | bigint, owners: readonly string[], nonce: number, tail = 40): Buffer =>
  Buffer.concat([disc('account:Multisig'), u32(owners.length), ...owners.map(keyBytes), u64(threshold), Buffer.from([nonce]), u32(1), Buffer.alloc(tail)]);
function serumCase(threshold: number, owners: readonly string[], label = 'r4-ms') {
  const ms = key(label);
  const nonce = Array.from({ length: 256 }, (_, i) => 255 - i).find((n) => serumSigner(ms, n) !== null)!;
  const signer = serumSigner(ms, nonce)!;
  const t = sig(`${label}-tx`);
  return { ms, nonce, signer, t, txs: { [t]: txJson({ instructions: [{ program: SERUM_MULTISIG_PROGRAM, accounts: [ms, signer], data: Buffer.alloc(8) }] }) }, sigsBy: { [signer]: [t] }, accounts: { ...prog(signer), [ms]: [SERUM_MULTISIG_PROGRAM, serum(threshold, owners, nonce)] } as Accounts };
}

describe('held: the decode against the program source and a planted look-alike', () => {
  it('a Transaction account of the same program is not a multisig, typed in or reached from a program', async () => {
    const c = serumCase(4, KEYS.slice(0, 6));
    // Same owner program, the Transaction discriminator, and bytes that would parse as 4 of 6 if the discriminator were not checked.
    const asTx = Buffer.concat([disc('account:Transaction'), serum(4, KEYS.slice(0, 6), c.nonce).subarray(8)]);
    expect(parseSerumMultisig(asTx)).toBeNull();
    const typed = await check(c.ms, { [c.ms]: [SERUM_MULTISIG_PROGRAM, asTx] });
    expect(typed.control).not.toMatch(/council|grade=multisig/);
    const reached = await check(PROGRAM, { ...c.accounts, [c.ms]: [SERUM_MULTISIG_PROGRAM, asTx] }, c.txs, c.sigsBy);
    expect(reached.control).toMatch(/grade=pda_other/);
  });

  it('a planted transaction naming another multisig of the real program cannot stand in for the real one', () => {
    const real = serumCase(4, KEYS.slice(0, 6));
    const fake = key('r4-attacker-ms');
    // The attacker's own multisig (1 of 1) is named beside the victim's signer: its signers never derive to that address.
    expect(controllerIn([{ programId: SERUM_MULTISIG_PROGRAM, accounts: [fake, real.signer] }], real.signer)).toBeNull();
    expect(isSerumMultisigSigner(real.signer, fake)).toBe(false);
    // And the same account list under another program id proves nothing.
    expect(controllerIn([{ programId: key('r4-attacker-program'), accounts: [real.ms, real.signer] }], real.signer)).toBeNull();
    expect(controllerIn([{ programId: SERUM_MULTISIG_PROGRAM, accounts: [real.ms, real.signer] }], real.signer)).toEqual({ kind: 'serum', multisig: real.ms });
  });

  it('a threshold past u32, and one past the owners, never reads as a small council', async () => {
    expect(parseSerumMultisig(serum(1n << 40n, KEYS.slice(0, 3), 255))).toBeNull();
    const c = serumCase(7, KEYS.slice(0, 6));
    expect((await check(PROGRAM, c.accounts, c.txs, c.sigsBy)).control).toMatch(/grade=unknown/);
  });

  it('spare space after the fields (the real account has 384 zero bytes) and non-zero bytes there change nothing', () => {
    const a = parseSerumMultisig(serum(2, KEYS.slice(0, 3), 255, 384));
    const dirty = serum(2, KEYS.slice(0, 3), 255, 384);
    dirty.fill(0xff, dirty.length - 384);
    expect(parseSerumMultisig(dirty)).toEqual(a);
    expect(a).toEqual({ threshold: 2, members: KEYS.slice(0, 3), nonce: 255 });
  });
});

describe('owners that are not people', () => {
  // Four of the six owners are derived addresses. Only a program can sign for them, so "4 keys are needed" is not what the
  // account says: whoever controls that program holds four approvals at once.
  const derived = [offKey('r4-pda-0'), offKey('r4-pda-1'), offKey('r4-pda-2'), offKey('r4-pda-3')];

  it('control: six real keys, 4 of 6, is a council that needs 4 keys', async () => {
    const c = serumCase(4, KEYS.slice(0, 6));
    expect((await check(PROGRAM, c.accounts, c.txs, c.sigsBy)).control).toMatch(/grade=council_no_window keys-to-take=4 window=0s unproven=no/);
  });

  it('fixed (was a defect): 4 of 6 where four owners are derived addresses is not "4 keys, proven"', async () => {
    const c = serumCase(4, [...derived, KEYS[0]!, KEYS[1]!], 'r4-ms-derived');
    const r = await check(PROGRAM, c.accounts, c.txs, c.sigsBy);
    // The member rows do say what each owner is.
    expect(r.out.filter((l) => l.startsWith('PATH role=member') && !l.includes('kind=one_key'))).toHaveLength(4);
    // But the verdict must not count them as four separate keys with nothing unproven.
    expect(r.control).not.toMatch(/keys-to-take=4 window=0s unproven=no/);
  });

  it('fixed (was a defect): the same when the multisig is typed in directly', async () => {
    const c = serumCase(4, [...derived, KEYS[0]!, KEYS[1]!], 'r4-ms-derived');
    const r = await check(c.ms, { [c.ms]: c.accounts[c.ms]! });
    expect(r.control).not.toMatch(/keys-to-take=4 window=0s unproven=no/);
  });
});
