// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// A Serum multisig is read (with a break pass on owner slots), and a DAO counts
// only while its governance program is held by the authority the list pins it to (a list made from a public registry alone can
// hold a program that one key can upgrade, and that key would pass as a DAO).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode } from '../src/base58';
import { GOVERNANCE_AUTHORITIES, GOVERNANCE_PROGRAMS, SERUM_MULTISIG_PROGRAM, checkPrograms, isSerumMultisigSigner, parseGovernanceTimes, parseSerumMultisig } from '../src/commands/program';
import { isOnCurve } from '../src/curve';
import { GOV, LOADER, ZERO, governanceAccount, governanceProgram, nativeTreasury, offKey, programAccount, programDataAccount, squadsV4Multisig, SQUADS_V4 } from './fixtures/accounts';
import { accountInfo, disc, fakeRpc, key, keyBytes, sig, txJson, u32, u64 } from './helpers';
import { SERUM_MULTISIG } from './fixtures/serum-multisig';

const KEYS: string[] = [];
for (let i = 0; KEYS.length < 13; i += 1) if (isOnCurve(key(`controller-${i}`)) === true) KEYS.push(key(`controller-${i}`));

type Accounts = Record<string, readonly [string, Buffer, boolean?]>;
const PROGRAM = key('controllers-program');
const PD = key('controllers-programdata');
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

/** The signer of a Serum multisig for one nonce, or null when that nonce gives a point on the curve. */
function serumSigner(multisig: string, nonce: number): string | null {
  const h = createHash('sha256').update(keyBytes(multisig)).update(Uint8Array.of(nonce)).update(Buffer.from(base58Decode(SERUM_MULTISIG_PROGRAM)!)).update('ProgramDerivedAddress').digest();
  const a = base58Encode(new Uint8Array(h));
  return isOnCurve(a) === false ? a : null;
}
const serum = (threshold: number, owners: readonly string[], nonce: number): Buffer => Buffer.concat([disc('account:Multisig'), u32(owners.length), ...owners.map(keyBytes), u64(threshold), Buffer.from([nonce]), u32(1), Buffer.alloc(40)]);
function serumCase(threshold: number, owners: readonly string[], pick = 0) {
  const ms = key('serum-ms');
  const nonces = Array.from({ length: 256 }, (_, i) => 255 - i).filter((n) => serumSigner(ms, n) !== null);
  const nonce = nonces[pick]!;
  const signer = serumSigner(ms, nonce)!;
  const t = sig('serum-tx');
  return { ms, nonce, signer, txs: { [t]: txJson({ instructions: [{ program: SERUM_MULTISIG_PROGRAM, accounts: [ms, signer], data: Buffer.alloc(8) }] }) }, sigsBy: { [signer]: [t] }, accounts: { ...prog(signer), [ms]: [SERUM_MULTISIG_PROGRAM, serum(threshold, owners, nonce)] } as Accounts };
}

describe('a Serum multisig as the controller', () => {
  it("reads a real multisig account: 6 of 13, with no wait", async () => {
    const t = sig('serum-upgrade');
    const { code, out, control } = await check(PROGRAM, { ...prog(SERUM_MULTISIG.signer), [SERUM_MULTISIG.multisig]: [SERUM_MULTISIG_PROGRAM, Buffer.from(SERUM_MULTISIG.base64, 'base64')] }, { [t]: txJson({ instructions: [{ program: SERUM_MULTISIG_PROGRAM, accounts: [SERUM_MULTISIG.multisig, SERUM_MULTISIG.signer], data: Buffer.alloc(8) }] }) }, { [SERUM_MULTISIG.signer]: [t] });
    expect(control).toMatch(/grade=council_no_window keys-to-take=6 window=0s unproven=no/);
    expect(out).toContain(`PATH role=multisig address=${SERUM_MULTISIG.multisig} kind=multisig keys-to-take=6 window=0s grade=council_no_window unproven=no threshold=6 voters=13 time-lock=0s`);
    expect(out.filter((l) => l.startsWith('PATH role=member'))).toHaveLength(13);
    expect(code).toBe(1);
  });
  it('counts different owners, not slots, and never the all-zero key', () => {
    const ms = parseSerumMultisig(serum(3, [KEYS[0]!, KEYS[0]!, KEYS[1]!, ZERO, ZERO, KEYS[2]!], 255));
    expect(ms).toEqual({ threshold: 3, members: [KEYS[0], KEYS[1], KEYS[2]], nonce: 255 });
  });
  it('a threshold above the different owners is unknown, never "2 keys can take control"', async () => {
    const c = serumCase(2, [KEYS[0]!, KEYS[0]!, ZERO]);
    const { code, control } = await check(PROGRAM, c.accounts, c.txs, c.sigsBy);
    expect(control).toMatch(/grade=unknown keys-to-take=none/);
    expect(code).toBe(1);
  });
  it('a threshold of 0, which any owner passes, is unknown, never a council', async () => {
    const c = serumCase(0, KEYS.slice(0, 5));
    expect((await check(PROGRAM, c.accounts, c.txs, c.sigsBy)).control).toMatch(/grade=unknown/);
  });
  it('proves a signer made with a nonce that is not the highest one that works', async () => {
    const c = serumCase(4, KEYS.slice(0, 6), 1);
    expect((await check(PROGRAM, c.accounts, c.txs, c.sigsBy)).control).toMatch(/grade=council_no_window keys-to-take=4/);
  });
  it('refuses a signer whose nonce is not the one the account stores', async () => {
    const c = serumCase(4, KEYS.slice(0, 6), 1);
    const wrong = { ...c.accounts, [c.ms]: [SERUM_MULTISIG_PROGRAM, serum(4, KEYS.slice(0, 6), c.nonce + 1)] } as Accounts;
    expect((await check(PROGRAM, wrong, c.txs, c.sigsBy)).control).toMatch(/grade=pda_other/);
  });
  it('refuses a look-alike account owned by another program', async () => {
    const c = serumCase(4, KEYS.slice(0, 6));
    const spoof = { ...c.accounts, [c.ms]: [key('attacker-program'), serum(4, KEYS.slice(0, 6), c.nonce)] } as Accounts;
    expect((await check(PROGRAM, spoof, c.txs, c.sigsBy)).control).toMatch(/grade=pda_other/);
  });
  it('refuses a cut account and an owner count past the end', () => {
    const whole = serum(2, KEYS.slice(0, 3), 255);
    expect(parseSerumMultisig(whole.subarray(0, 12 + 3 * 32 + 12))).toBeNull();
    const lied = Buffer.from(whole);
    lied.writeUInt32LE(900, 8);
    expect(parseSerumMultisig(lied)).toBeNull();
    expect(isSerumMultisigSigner(KEYS[0]!, key('serum-ms'))).toBe(false);
  });
  it('a Serum multisig typed in directly is graded the same way', async () => {
    const c = serumCase(4, KEYS.slice(0, 6));
    const { out, control } = await check(c.ms, { [c.ms]: c.accounts[c.ms]! });
    expect(out[0]).toBe(`PROGRAM ${c.ms} kind=multisig programdata=none upgrade-authority=none`);
    expect(control).toMatch(/grade=council_no_window keys-to-take=4/);
  });
});

describe('a DAO counts only while its governance program is held as the list says', () => {
  const governance = key('controllers-governance');
  const treasury = nativeTreasury(governance, GOV);
  const t = sig('controllers-dao');
  const dao = (program: Record<string, readonly [string, Buffer]>, holdUp = 86400): Promise<{ code: number; out: string[]; control: string }> =>
    check(PROGRAM, { ...prog(treasury), ...program, [treasury]: [ZERO, Buffer.alloc(0)], [governance]: [GOV, governanceAccount(holdUp, 259200)] }, { [t]: txJson({ instructions: [{ program: GOV, accounts: [governance, treasury], data: Buffer.alloc(1) }] }) }, { [treasury]: [t] });

  it('the pinned authority, or no authority at all: a DAO', async () => {
    expect((await dao(governanceProgram(GOV))).control).toMatch(/grade=dao_pda keys-to-take=none window=86400s/);
    expect((await dao(governanceProgram(GOV, null))).control).toMatch(/grade=dao_pda/);
  });
  it('one key took the governance program over: not a DAO any more, exit 1', async () => {
    const r = await dao(governanceProgram(GOV, KEYS[0]!));
    expect(r.control).toMatch(/grade=pda_other/);
    expect(r.code).toBe(1);
  });
  it('the governance program did not read: not a DAO', async () => {
    expect((await dao({})).control).toMatch(/grade=pda_other/);
  });
  it('lists no program that one key, or three keys with no wait, can upgrade, and none that is gone', () => {
    const left = ['DcG2PZTn', 'AVoAYTs3', 'gSF1T5Pd', 'smfjietF', 'HT19EcD6', 'ALLGnZik', 'A7kmu2kU', 'hgovkRU6', 'AEauWRrp', 'MGovW65t', 'Di9ZVJeJ', 'bqTjmeob', 'GovRp7ua', 'G41fmJzd'];
    for (const p of left) expect(GOVERNANCE_PROGRAMS.some((g) => g.startsWith(p)), p).toBe(false);
    expect(GOVERNANCE_PROGRAMS).toHaveLength(19);
    // Every pin is a program derived address: a pin that is a key would be the hole this list closes.
    for (const [p, a] of GOVERNANCE_AUTHORITIES) expect(isOnCurve(a), p).toBe(false);
  });
});

describe('a governance account that holds the authority itself (the older program governance)', () => {
  const MNDE = 'GovMaiHfpVPw8BAM1mbdzgmSZYDw2tdP32J2fapoQoYs';
  const gov = offKey('program-governance');
  const typed = (type: number, holdUp = 86400): Buffer => {
    const b = Buffer.from(governanceAccount(holdUp, 259200));
    b[0] = type;
    return b;
  };
  it.each([3, 4, 9, 10, 18, 19, 20, 21])('type %i on a listed program is a DAO', async (type) => {
    const { out, control } = await check(PROGRAM, { ...prog(gov), ...governanceProgram(MNDE), [gov]: [MNDE, typed(type)] });
    expect(control).toMatch(/grade=dao_pda keys-to-take=none window=86400s/);
    expect(out).toContain(`PATH role=governance address=${gov} kind=dao_pda keys-to-take=none window=86400s grade=dao_pda unproven=no voting=259200s`);
  });
  it.each([0, 1, 2, 5, 14, 16, 17, 22, 255])('type %i is not a governance account', async (type) => {
    expect(parseGovernanceTimes(typed(type))).toBeNull();
    expect((await check(PROGRAM, { ...prog(gov), ...governanceProgram(MNDE), [gov]: [MNDE, typed(type)] })).control).toMatch(/grade=pda_other/);
  });
  it('the same bytes under a program off the list prove nothing', async () => {
    expect((await check(PROGRAM, { ...prog(gov), [gov]: [key('attacker-governance'), typed(19)] })).control).toMatch(/grade=pda_other/);
  });
  it('no hold-up: still weak', async () => {
    expect((await check(PROGRAM, { ...prog(gov), ...governanceProgram(MNDE), [gov]: [MNDE, typed(19, 0)] })).code).toBe(1);
  });
  it('as the config authority of a Squads multisig it is proven, so the council is not marked unproven', async () => {
    const ms = offKey('controllers-ms');
    const members = KEYS.slice(0, 6).map((k): [string, number] => [k, 7]);
    const r = await check(PROGRAM, { ...prog(ms), ...governanceProgram(MNDE), [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: gov, members })], [gov]: [MNDE, typed(19)] });
    expect(r.control).toMatch(/grade=council_with_window keys-to-take=4 window=86400s unproven=no/);
    expect(r.code).toBe(0);
  });
});
