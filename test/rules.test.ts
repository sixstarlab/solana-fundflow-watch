// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { checkMultisigs } from '../src/commands/check';
import { RULES_AS_BUILT, RULES_BASE, type SolWatched, evaluateSolana, weakCouncilReasons } from '../src/rules';
import { readTransaction } from '../src/tx';
import { outflowsOf, unitsWords, walletEvents } from '../src/wallet';
import { LOADER, SQUADS_V4, ZERO, offKey, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key, keyBytes, sig, txJson, u32, u64 } from './helpers';

const ON_CURVE = '21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT';
const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const watched = (o: Partial<SolWatched>): SolWatched => ({ programs: [], mints: [], multisigs: [], councilKeys: [], ...o });
const run = (w: SolWatched, tx: Record<string, unknown>, options = RULES_AS_BUILT) =>
  evaluateSolana({ watched: w, seen: new Set(), firedNonces: new Set(), transactions: [readTransaction(sig('rules'), tx)], options }).events;

describe('weak council rule', () => {
  const cfg = (threshold: number, voters: number, timeLock: number, configAuthority: string | null = null) => ({ threshold, voters, members: voters, timeLock, configAuthority });
  it('flags no time lock with fewer than half of the voters, or one', () => {
    expect(weakCouncilReasons(cfg(2, 5, 0))).toEqual(['few']);
    expect(weakCouncilReasons(cfg(1, 1, 0))).toEqual(['few']);
    expect(weakCouncilReasons(cfg(3, 5, 0))).toEqual([]);
    expect(weakCouncilReasons(cfg(7, 14, 0))).toEqual([]);
  });
  it('does not flag a short threshold behind a time lock', () => {
    expect(weakCouncilReasons(cfg(2, 5, 86400))).toEqual([]);
  });
  it('flags one real key as config authority, never a derived address', () => {
    expect(weakCouncilReasons(cfg(3, 5, 0, ON_CURVE))).toEqual(['authority']);
    expect(weakCouncilReasons(cfg(3, 5, 0, offKey('dao')))).toEqual([]);
  });
});

describe('program and nonce rules', () => {
  const program = key('watched-program');
  const programData = key('watched-programdata');
  it('SA-202 on an upgrade of a watched program', () => {
    const ix = { program: LOADER, accounts: [programData, program, key('buffer'), key('spill'), key('rent'), key('clock'), key('auth')], data: u32(3) };
    const ev = run(watched({ programs: [{ program, programData }] }), txJson({ instructions: [ix] }));
    expect(ev.map((e) => [e.alertId, e.kind, e.fields.program])).toEqual([['SA-202', 'SOL_PROGRAM_UPGRADED', program]]);
  });
  it('SA-201 on an upgrade authority change, and nothing for an unwatched program', () => {
    const ix = { program: LOADER, accounts: [programData, key('old'), key('new')], data: u32(4) };
    expect(run(watched({ programs: [{ program, programData }] }), txJson({ instructions: [ix] })).map((e) => e.alertId)).toEqual(['SA-201']);
    expect(run(watched({}), txJson({ instructions: [ix] }))).toEqual([]);
  });
  it('SA-205 when a council key becomes a durable nonce authority, once per nonce account', () => {
    const council = key('council-member');
    const nonce = key('nonce-account');
    const ix = { program: SYSTEM, accounts: [nonce, key('recent-blockhashes'), key('rent')], data: Buffer.concat([u32(6), keyBytes(council)]) };
    const ev = run(watched({ councilKeys: [council] }), txJson({ instructions: [ix, ix] }), RULES_BASE);
    expect(ev.map((e) => [e.alertId, e.fields.nonceAccount, e.fields.authority])).toEqual([['SA-205', nonce, council]]);
  });
  describe('SA-596 scope: a program counts only when the nonce transaction changes it', () => {
    const advance = (authority: string) => ({ program: SYSTEM, accounts: [key('third-party-nonce'), key('recent-blockhashes'), authority], data: u32(4) });
    const w = watched({ programs: [{ program, programData }], multisigs: [key('watched-multisig')] });
    it('Jupiter shape: a third party advances its own nonce in a swap that only calls the watched program, and nothing fires', () => {
      const swap = { program, accounts: [key('trader'), programData, key('pool')], data: Buffer.from([7, 7]) };
      expect(run(w, txJson({ instructions: [advance(key('bot')), swap] }))).toEqual([]);
    });
    it('fires when the same transaction upgrades the watched program', () => {
      const upgrade = { program: LOADER, accounts: [programData, program, key('buffer'), key('spill'), key('rent'), key('clock'), key('auth')], data: u32(3) };
      const ev = run(w, txJson({ instructions: [advance(key('bot')), upgrade] }));
      expect(ev.map((e) => [e.alertId, e.fields.target ?? e.fields.program])).toEqual([['SA-202', program], ['SA-596', programData]]);
    });
    it('a watched multisig named anywhere in a nonce transaction still fires (the Drift takeover shape)', () => {
      const ms = key('watched-multisig');
      const call = { program: SQUADS_V4, accounts: [ms, key('member')], data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) };
      const ev = run(w, txJson({ instructions: [advance(key('council-member')), call] }));
      expect(ev.filter((e) => e.alertId === 'SA-596').map((e) => e.fields.target)).toEqual([ms]);
    });
    it('names the multisig even when the watched program comes first in the transaction', () => {
      const ms = key('watched-multisig');
      const swap = { program, accounts: [key('trader'), key('pool')], data: Buffer.from([7]) };
      const touch = { program: key('some-program'), accounts: [ms], data: Buffer.from([1]) };
      const ev = run(w, txJson({ instructions: [advance(key('bot')), swap, touch] }));
      expect(ev.map((e) => [e.alertId, e.fields.target])).toEqual([['SA-596', ms]]);
    });
  });
  it('a failed transaction raises nothing', () => {
    const ix = { program: LOADER, accounts: [programData, program, key('b'), key('s'), key('r'), key('c'), key('a')], data: u32(3) };
    expect(run(watched({ programs: [{ program, programData }] }), txJson({ err: { InstructionError: [0, 'x'] }, instructions: [ix] }))).toEqual([]);
  });
});

describe('wallet rules', () => {
  const wallet = key('wallet');
  const balances = (pre: number[], post: number[], tokens: { pre: bigint; post: bigint } | null = null) => ({
    fee: 5000,
    preBalances: pre,
    postBalances: post,
    preTokenBalances: tokens ? [{ accountIndex: 1, mint: key('mint'), owner: wallet, uiTokenAmount: { amount: String(tokens.pre), decimals: 6 } }] : [],
    postTokenBalances: tokens ? [{ accountIndex: 1, mint: key('mint'), owner: wallet, uiTokenAmount: { amount: String(tokens.post), decimals: 6 } }] : [],
  });
  it('SA-210 for SOL leaving the wallet, net of the fee it paid', () => {
    const tx = readTransaction(sig('w1'), txJson({ signer: wallet, instructions: [{ program: SYSTEM, accounts: [wallet, key('to')], data: Buffer.concat([u32(2), u64(1500000000)]) }], meta: balances([3000005000, 0, 1], [1500000000, 1500000000, 1]) }));
    expect(outflowsOf(wallet, tx).map((e) => e.fields)).toEqual([{ wallet, asset: 'SOL', amount: '1.5' }]);
  });
  it('SA-210 for tokens leaving, by owner', () => {
    const tx = readTransaction(sig('w2'), txJson({ signer: key('payer'), instructions: [{ program: TOKEN, accounts: [key('src'), key('dst'), wallet], data: Buffer.concat([Buffer.from([3]), u64(250000)]) }], meta: balances([10, 10, 10, 10, 10], [10, 10, 10, 10, 10], { pre: 1000000n, post: 750000n }) }));
    expect(walletEvents(wallet, tx).map((e) => [e.alertId, e.fields.amount])).toEqual([['SA-210', '0.25']]);
  });
  it('prints units without trailing zeros', () => {
    expect(unitsWords(1500000000n, 9)).toBe('1.5');
    expect(unitsWords(442610445030596600n, 5)).toBe('4426104450305.966');
  });
});

describe('check multisig', () => {
  const ms = offKey('check-ms');
  const go = async (bytes: Buffer | null, owner = SQUADS_V4) => {
    const out: string[] = [];
    const code = await checkMultisigs([ms], { rpc: fakeRpc({ getAccountInfo: () => (bytes ? accountInfo(owner, bytes) : { context: { slot: 1 }, value: null }) }), say: (l) => out.push(l) });
    return { code, out };
  };
  const members = (n: number) => Array.from({ length: n }, (_, i) => [key(`m${i}`), 7] as const);
  it('exits 1 and names the reason for a weak council', async () => {
    const { code, out } = await go(squadsV4Multisig({ threshold: 2, timeLock: 0, members: members(5) }));
    expect(code).toBe(1);
    expect(out[0]).toBe(`MULTISIG ${ms} threshold=2 voters=5 members=5 time-lock=0s config-authority=none weak=few`);
    expect(out[1]).toBe('CHECK multisig: 1 asked, 1 read, 1 weak, 0 not read');
  });
  it('exits 0 for a council with a time lock', async () => {
    expect((await go(squadsV4Multisig({ threshold: 2, timeLock: 86400, members: members(5) }))).code).toBe(0);
  });
  it('counts only members who can vote', async () => {
    const { out } = await go(squadsV4Multisig({ threshold: 2, timeLock: 0, members: [...members(3), [key('proposer'), 1]] }));
    expect(out[0]).toContain('voters=3 members=4');
  });
  it('exits 2, never 0, when the account is not a Squads v4 multisig or does not exist', async () => {
    expect((await go(squadsV4Multisig({ threshold: 2, timeLock: 0, members: members(5) }), key('other-program'))).code).toBe(2);
    expect((await go(null)).code).toBe(2);
  });
  it('reads the zero key as no config authority', async () => {
    // 0.1.9 (AG CC439): 3 keys with no wait is weak in check multisig as in check program, so this case reads 3 of 5 with a day's lock.
    const { out } = await go(squadsV4Multisig({ threshold: 3, timeLock: 86400, configAuthority: ZERO, members: members(5) }));
    expect(out[0]).toContain('config-authority=none weak=no');
  });
});
