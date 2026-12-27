// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { WORST_CASE_READS, checkPrograms, durationWords, parseGovernanceTimes, reasonOf, signaturesToRead } from '../src/commands/program';
import { isOnCurve } from '../src/curve';
import { classifyAuthorityAddress, gradeOf, isWeakControl } from '../src/keySafety';
import { GOV, LOADER, SQUADS_V3, SQUADS_V4, ZERO, governanceAccount, governanceProgram, nativeTreasury, offKey, programAccount, programDataAccount, squadsV3Ms, squadsV4Multisig, v3Authority, v4Vault } from './fixtures/accounts';
import { accountInfo, fakeRpc, key, sig, txJson } from './helpers';

// A real one-key upgrade authority and a real program derived address, used only for the curve test (no grading of a
// real protocol happens in this file).
const ON_CURVE = '21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT';
const DRIFT_FORK = 'dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf';

// Made-up members that are on the curve, found by trying labels (a real member is a wallet key).
const ON_CURVE_KEYS: string[] = [];
for (let i = 0; ON_CURVE_KEYS.length < 10; i += 1) if (isOnCurve(key(`member-${i}`)) === true) ON_CURVE_KEYS.push(key(`member-${i}`));
const member = (n: number): [string, number] => [ON_CURVE_KEYS[n]!, 7];

describe('grades', () => {
  it('reads the zero key as no authority, never as one key', () => {
    expect(classifyAuthorityAddress(ZERO)).toEqual({ kind: 'immutable' });
    expect(gradeOf({ kind: 'one_key', address: ZERO }).grade).toBe('immutable');
  });
  it('never grades a derived address as a key', () => {
    expect(gradeOf({ kind: 'one_key', address: v4Vault(key('ms'), 0) }).grade).toBe('pda_other');
    expect(classifyAuthorityAddress(ON_CURVE)).toEqual({ kind: 'one_key', address: ON_CURVE });
  });
  it('grades by keys and window', () => {
    expect(gradeOf({ kind: 'multisig', threshold: 2, voters: 5, timeLockSeconds: 0 }).grade).toBe('few_keys_no_window');
    expect(gradeOf({ kind: 'multisig', threshold: 5, voters: 10, timeLockSeconds: 86400 }).grade).toBe('council_with_window');
    expect(gradeOf({ kind: 'multisig', threshold: 1, voters: 3, timeLockSeconds: 3600 }).grade).toBe('one_key');
    expect(gradeOf({ kind: 'multisig', threshold: 7, voters: 14, timeLockSeconds: 0 }).grade).toBe('council_no_window');
  });
  it('takes the weaker path when one key can change the multisig settings', () => {
    const r = gradeOf({ kind: 'multisig', threshold: 4, voters: 6, timeLockSeconds: 3600, configAuthority: { kind: 'one_key', address: ON_CURVE } });
    expect(r).toEqual({ keysToTake: 1, windowSeconds: 0, grade: 'one_key_no_window', unproven: false, paths: [{ keys: 4, windowSeconds: 3600, voters: 6 }, { keys: 1, windowSeconds: 0 }] });
  });
  it('marks a multisig unproven when an unproven address can change its settings, and keeps its grade', () => {
    const r = gradeOf({ kind: 'multisig', threshold: 4, voters: 6, timeLockSeconds: 3600, configAuthority: { kind: 'pda_other', address: v4Vault(key('x'), 0) } });
    expect(r).toEqual({ keysToTake: 4, windowSeconds: 3600, grade: 'council_with_window', unproven: true, paths: [{ keys: 4, windowSeconds: 3600, voters: 6 }] });
  });
  it('does not mark a multisig unproven when a proven DAO can change its settings', () => {
    expect(gradeOf({ kind: 'multisig', threshold: 2, voters: 5, timeLockSeconds: 0, configAuthority: { kind: 'dao_pda', address: 'x', holdUpSeconds: 86400 } }).unproven).toBe(false);
  });
  it('flags weak grades and unproven paths in isWeakControl', () => {
    expect(isWeakControl(gradeOf({ kind: 'immutable' }))).toBe(false);
    expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: 'x', holdUpSeconds: 86400 }))).toBe(false);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 4, voters: 6, timeLockSeconds: 3600 }))).toBe(false);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 2, voters: 5, timeLockSeconds: 86400 }))).toBe(false);
    expect(isWeakControl(gradeOf({ kind: 'one_key', address: ON_CURVE }))).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 1, voters: 3, timeLockSeconds: 3600 }))).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 2, voters: 5, timeLockSeconds: 0 }))).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'pda_other', address: v4Vault(key('x'), 0) }))).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'unknown' }))).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 4, voters: 6, timeLockSeconds: 3600, configAuthority: { kind: 'pda_other', address: v4Vault(key('x'), 0) } }))).toBe(true);
  });
});

describe('words', () => {
  it('prints waits in whole units', () => {
    expect(durationWords(86400)).toBe('1 day');
    expect(durationWords(3600 * 3)).toBe('3 hours');
    expect(durationWords(90)).toBe('90 seconds');
  });
  it('says unknown plainly, as signed (TO-3122)', () => {
    expect(reasonOf('unknown', null, null, false)).toBe('Its control did not read. Treat it as unknown.');
    expect(reasonOf('few_keys_no_window', 2, 0, true)).toMatch(/^2 keys can take control, with no waiting time\. Its settings can be changed/);
  });
});

describe('signaturesToRead', () => {
  it('reads the two oldest first, then the newest', () => {
    expect(signaturesToRead([{ signature: 'c', err: null }, { signature: 'b', err: null }, { signature: 'a', err: null }])).toEqual(['a', 'b', 'c']);
    const ten = 'jihgfedcba'.split('').map((signature) => ({ signature, err: null }));
    expect(signaturesToRead(ten)).toEqual(['a', 'b', 'j', 'i', 'h', 'g']);
  });
  it('does not read failed transactions', () => {
    expect(signaturesToRead([{ signature: 'c', err: {} }, { signature: 'b', err: null }])).toEqual(['b']);
  });
});

describe('parseGovernanceTimes', () => {
  it('reads hold-up and voting time, and refuses other account types', () => {
    expect(parseGovernanceTimes(governanceAccount(86400, 345600))).toEqual({ holdUpSeconds: 86400, votingSeconds: 345600 });
    expect(parseGovernanceTimes(Buffer.from([14]))).toBeNull();
  });
});

describe('check program', () => {
  const program = key('program');
  const programData = key('programdata');
  const run = async (accounts: Record<string, readonly [string, Buffer, boolean?]>, txs: Record<string, Record<string, unknown>> = {}, sigsBy: Record<string, string[]> = {}, failOnWeak = false) => {
    const out: string[] = [];
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => {
        const acc = accounts[a as string];
        return acc ? { context: { slot: 1 }, value: { ...accountInfo(acc[0], acc[1]).value, executable: acc[2] === true } } : { context: { slot: 1 }, value: null };
      },
      getSignaturesForAddress: ([a, o]) => {
        // Lists are given newest first, as a node answers. Honours limit and before, so paging is tested as a node pages.
        const all = sigsBy[a as string] ?? [];
        const opt = (o ?? {}) as { limit?: number; before?: string };
        const from = opt.before === undefined ? 0 : all.indexOf(opt.before) + 1;
        return all.slice(from, from + (opt.limit ?? 1000)).map((s) => ({ signature: s, err: null }));
      },
      getTransaction: ([s]) => txs[s as string] ?? null,
    });
    const code = await checkPrograms([program], { rpc, say: (l) => out.push(l), ...(failOnWeak ? { failOnWeak: true } : {}) });
    return { code, out, calls: rpc.calls };
  };
  const prog = (authority: string | null): Record<string, readonly [string, Buffer, boolean?]> => ({ [program]: [LOADER, programAccount(programData), true], [programData]: [LOADER, programDataAccount(authority)] });
  const control = (out: string[]): string => out.find((l) => l.startsWith('CONTROL '))!;

  it('grades a program with no upgrade authority as immutable', async () => {
    const { code, out } = await run(prog(null));
    expect(code).toBe(0);
    expect(control(out)).toMatch(/grade=immutable keys-to-take=none window=none unproven=no reason="Nobody can change it/);
  });

  it('grades one key as one_key_no_window', async () => {
    const { out } = await run(prog(ON_CURVE));
    expect(out).toContain(`PATH role=upgrade-authority address=${ON_CURVE} kind=one_key keys-to-take=1 window=0s grade=one_key_no_window unproven=no`);
    expect(control(out)).toMatch(/grade=one_key_no_window .* reason="One key can take control, with no waiting time\."/);
  });

  it('follows a Squads v4 multisig that holds the authority directly', async () => {
    const ms = offKey('ms-direct');
    const { out } = await run({ ...prog(ms), [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [member(0), member(1), member(2), member(3), member(4)] })] });
    expect(control(out)).toMatch(/grade=few_keys_no_window keys-to-take=2 window=0s unproven=no/);
    expect(out.filter((l) => l.startsWith('PATH role=member'))).toHaveLength(5);
  });

  it('counts only voting members in Squads v4 multisigs, matching check multisig', async () => {
    const ms = offKey('ms-nonvoter');
    const nonVoter: [string, number] = [ON_CURVE_KEYS[5]!, 1];
    const { out } = await run({ ...prog(ms), [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 3600, members: [member(0), member(1), member(2), member(3), member(4), nonVoter] })] });
    expect(out).toContain(`PATH role=multisig address=${ms} kind=multisig keys-to-take=4 window=3600s grade=council_with_window unproven=no threshold=4 voters=5 time-lock=3600s`);
  });

  it('finds the multisig behind a Squads v4 vault by its seeds', async () => {
    const ms = offKey('ms-behind-vault');
    const vault = v4Vault(ms, 0);
    const t = sig('vault-tx');
    const { out } = await run(
      { ...prog(vault), [vault]: [ZERO, Buffer.alloc(0)], [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 5, timeLock: 86400, members: Array.from({ length: 10 }, (_, i) => member(i)) })] },
      { [t]: txJson({ instructions: [{ program: SQUADS_V4, accounts: [ms, vault, key('payer')], data: Buffer.alloc(8) }] }) },
      { [vault]: [t] },
    );
    expect(control(out)).toMatch(/grade=council_with_window keys-to-take=5 window=86400s unproven=no reason="5 keys are needed to take control, after a wait of 1 day\."/);
  });

  const direct = async (address: string, accounts: Record<string, readonly [string, Buffer]>, txs: Record<string, Record<string, unknown>>, sigsBy: Record<string, string[]>) => {
    const out: string[] = [];
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => (accounts[a as string] ? accountInfo(accounts[a as string]![0], accounts[a as string]![1]) : { context: { slot: 1 }, value: null }),
      getSignaturesForAddress: ([a]) => (sigsBy[a as string] ?? []).map((s) => ({ signature: s, err: null })),
      getTransaction: ([s]) => txs[s as string] ?? null,
    });
    const code = await checkPrograms([address], { rpc, say: (l) => out.push(l) });
    return { code, out };
  };

  it('finds the multisig behind an EMPTY Squads v4 vault typed in directly (no account, 0 lamports)', async () => {
    const ms = offKey('ms-behind-empty-vault');
    const vault = v4Vault(ms, 0);
    const t = sig('empty-vault-tx');
    const { code, out } = await direct(
      vault,
      { [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 5, timeLock: 86400, members: Array.from({ length: 10 }, (_, i) => member(i)) })] },
      { [t]: txJson({ instructions: [{ program: SQUADS_V4, accounts: [ms, vault, key('payer')], data: Buffer.alloc(8) }] }) },
      { [vault]: [t] },
    );
    expect(code).toBe(0);
    expect(out[0]).toBe(`PROGRAM ${vault} kind=pda programdata=none upgrade-authority=none`);
    expect(control(out)).toMatch(/grade=council_with_window keys-to-take=5 window=86400s unproven=no/);
  });

  it('an empty off-curve address with no history is still "no account", exit 2', async () => {
    const vault = v4Vault(offKey('never-used'), 0);
    const { code, out } = await direct(vault, {}, {}, {});
    expect(code).toBe(2);
    expect(out[0]).toBe(`NOT-CHECKED ${vault} no account`);
  });

  it('proves a DAO treasury on an allow-listed governance program, with its hold-up time', async () => {
    const governance = key('governance');
    const treasury = nativeTreasury(governance, GOV);
    const t = sig('dao-tx');
    const { out } = await run(
      { ...prog(treasury), ...governanceProgram(GOV), [treasury]: [ZERO, Buffer.alloc(0)], [governance]: [GOV, governanceAccount(86400, 345600)] },
      { [t]: txJson({ instructions: [{ program: GOV, accounts: [governance, treasury], data: Buffer.alloc(1) }] }) },
      { [treasury]: [t] },
    );
    expect(out).toContain(`PATH role=governance address=${governance} kind=dao_pda keys-to-take=none window=86400s grade=dao_pda unproven=no voting=345600s`);
    expect(control(out)).toMatch(/grade=dao_pda .* reason="A DAO vote controls it, then a wait of 1 day before the change runs\. Who can vote and how many votes it needs were not read\."/);
  });

  it('accepts the dgov7 deployment too', async () => {
    const governance = key('governance-2');
    const treasury = nativeTreasury(governance, DRIFT_FORK);
    const t = sig('dao-tx-2');
    const { out } = await run(
      { ...prog(treasury), ...governanceProgram(DRIFT_FORK), [treasury]: [ZERO, Buffer.alloc(0)], [governance]: [DRIFT_FORK, governanceAccount(86400, 345600)] },
      { [t]: txJson({ instructions: [{ program: DRIFT_FORK, accounts: [governance, treasury], data: Buffer.alloc(1) }] }) },
      { [treasury]: [t] },
    );
    expect(control(out)).toMatch(/grade=dao_pda/);
  });

  it('does NOT trust a treasury-shaped address under a program off the allow-list', async () => {
    const fake = key('one-key-program');
    const governance = key('governance-3');
    const treasury = nativeTreasury(governance, fake);
    const t = sig('fake-dao');
    const { out } = await run(
      { ...prog(treasury), [treasury]: [ZERO, Buffer.alloc(0)], [governance]: [fake, governanceAccount(0, 1)] },
      { [t]: txJson({ instructions: [{ program: fake, accounts: [governance, treasury], data: Buffer.alloc(1) }] }) },
      { [treasury]: [t] },
    );
    expect(control(out)).toMatch(/grade=pda_other .* unproven=yes reason="Another program controls it, and this check could not prove which one\. Treat it as unknown\."/);
  });

  it('marks a multisig unproven when its config authority cannot be proven, and keeps the threshold', async () => {
    const ms = offKey('ms-cfg');
    const cfg = v4Vault(key('unrelated'), 3);
    const { out } = await run({ ...prog(ms), [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 3600, configAuthority: cfg, members: Array.from({ length: 6 }, (_, i) => member(i)) })], [cfg]: [ZERO, Buffer.alloc(0)] });
    expect(control(out)).toMatch(/grade=council_with_window keys-to-take=4 window=3600s unproven=yes/);
    expect(out).toContain(`PATH role=config-authority address=${cfg} kind=pda_other keys-to-take=none window=none grade=pda_other unproven=yes`);
  });

  it('takes the weaker path when one key is the config authority', async () => {
    const ms = offKey('ms-onekey-cfg');
    const { out } = await run({ ...prog(ms), [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 3600, configAuthority: ON_CURVE, members: Array.from({ length: 6 }, (_, i) => member(i)) })] });
    expect(control(out)).toMatch(/grade=one_key_no_window keys-to-take=1 window=0s/);
  });

  it('reads a Squads v3 authority as a multisig with no time lock', async () => {
    const ms = offKey('v3-ms');
    const auth = v3Authority(ms, 1);
    const t = sig('v3-tx');
    const { out } = await run(
      { ...prog(auth), [auth]: [ZERO, Buffer.alloc(0)], [ms]: [SQUADS_V3, squadsV3Ms(2, [ON_CURVE_KEYS[0]!, ON_CURVE_KEYS[1]!, ON_CURVE_KEYS[2]!])] },
      { [t]: txJson({ instructions: [{ program: SQUADS_V3, accounts: [ms, auth], data: Buffer.alloc(8) }] }) },
      { [auth]: [t] },
    );
    expect(control(out)).toMatch(/grade=few_keys_no_window keys-to-take=2 window=0s/);
  });

  it('says NOT-CHECKED, exit 2, when the programdata does not read', async () => {
    const { code, out } = await run({ [program]: [LOADER, programAccount(programData), true] });
    expect(code).toBe(2);
    expect(out[0]).toBe(`NOT-CHECKED ${program} the programdata account is missing`);
  });

  it('exits 1 when --fail-on-weak is set and control is weak, and 0 when control is immutable or council with window', async () => {
    const weak = await run(prog(ON_CURVE), {}, {}, true);
    expect(weak.code).toBe(1);
    expect(weak.out.at(-1)).toBe('CHECK program: 1 asked, 1 checked, 1 weak, 0 not checked');

    const imm = await run(prog(null), {}, {}, true);
    expect(imm.code).toBe(0);
    expect(imm.out.at(-1)).toBe('CHECK program: 1 asked, 1 checked, 0 weak, 0 not checked');

    const unread = await run({ [program]: [LOADER, programAccount(programData), true] }, {}, {}, true);
    expect(unread.code).toBe(2);
  });

  it('stays within the worst-case read count', async () => {
    const ms = offKey('ms-deep');
    const cfg = v4Vault(key('unrelated-2'), 1);
    const sigs = ['a', 'b', 'c', 'd'].map((s) => sig(s));
    const { calls } = await run(
      { ...prog(v4Vault(ms, 0)), [v4Vault(ms, 0)]: [ZERO, Buffer.alloc(0)], [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, configAuthority: cfg, members: [member(0), member(1)] })], [cfg]: [ZERO, Buffer.alloc(0)] },
      {
        [sigs[0]!]: txJson({ instructions: [{ program: key('noise'), accounts: [], data: Buffer.alloc(0) }] }),
        [sigs[3]!]: txJson({ instructions: [{ program: SQUADS_V4, accounts: [ms, v4Vault(ms, 0)], data: Buffer.alloc(0) }] }),
      },
      { [v4Vault(ms, 0)]: [sigs[0]!, sigs[1]!, sigs[3]!], [cfg]: [sigs[0]!, sigs[1]!, sigs[2]!] },
    );
    expect(calls.length).toBeLessThanOrEqual(WORST_CASE_READS);
    expect(WORST_CASE_READS).toBe(41);
  });
});

describe('check program, accounts that are not upgradeable programs', () => {
  const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const BPF1 = 'BPFLoader1111111111111111111111111111111111';
  const BPF2 = 'BPFLoader2111111111111111111111111111111111';
  const NATIVE = 'NativeLoader1111111111111111111111111111111';
  const LOADER_V4 = 'LoaderV411111111111111111111111111111111111';
  // On the curve on purpose: the defect graded an on-curve address owned by another program as one key.
  const addr = ON_CURVE_KEYS[9]!;
  const check = async (owner: string, executable: boolean, failOnWeak = false) => {
    const out: string[] = [];
    const rpc = fakeRpc({ getAccountInfo: ([a]) => (a === addr ? { context: { slot: 1 }, value: { ...accountInfo(owner, Buffer.alloc(36)).value, executable } } : { context: { slot: 1 }, value: null }) });
    const code = await checkPrograms([addr], { rpc, say: (l) => out.push(l), ...(failOnWeak ? { failOnWeak: true } : {}) });
    return { code, out, control: out.find((l) => l.startsWith('CONTROL ')) ?? '', calls: rpc.calls.length };
  };

  it('grades a program on the first and second BPF loaders as immutable: those loaders cannot upgrade', async () => {
    for (const loader of [BPF1, BPF2]) {
      const r = await check(loader, true);
      expect(r.code).toBe(0);
      expect(r.out[0]).toBe(`PROGRAM ${addr} kind=program programdata=none upgrade-authority=none`);
      expect(r.out).toContain('PATH role=upgrade-authority address=none kind=immutable keys-to-take=none window=none grade=immutable unproven=no');
      expect(r.control).toMatch(/grade=immutable keys-to-take=none window=none unproven=no reason="Nobody can change it: there is no upgrade authority\."/);
      expect(r.calls).toBe(1);
    }
  });

  it('grades a native program as immutable, changed only by a validator upgrade', async () => {
    const r = await check(NATIVE, true);
    expect(r.out[0]).toBe(`PROGRAM ${addr} kind=program programdata=none upgrade-authority=none`);
    expect(r.control).toMatch(/grade=immutable .* reason="Built into Solana itself: only a network-wide upgrade of the validator software can change it\."/);
  });

  it('does not judge a program on a loader it does not read, and never as one key', async () => {
    const r = await check(LOADER_V4, true, true);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PATH role=program address=${addr} kind=unknown keys-to-take=none window=none grade=unknown unproven=no`);
    expect(r.control).toMatch(/grade=unknown .* reason="It is a program on a loader this check does not read\. Treat it as unknown\."/);
  });

  it('does not judge an on-curve account owned by another program (a token mint), and never as one key', async () => {
    const r = await check(TOKEN, false, true);
    expect(r.code).toBe(1);
    expect(r.out[0]).toBe(`PROGRAM ${addr} kind=account programdata=none upgrade-authority=none`);
    expect(r.out).toContain(`PATH role=account address=${addr} kind=unknown keys-to-take=none window=none grade=unknown unproven=no`);
    expect(r.control).toMatch(/grade=unknown .* reason="It is a data account of another program, not a wallet or a program, so this check cannot judge it\. Treat it as unknown\."/);
    expect(r.control).not.toMatch(/one_key/);
  });

  it('still grades an on-curve account owned by the System program as one key (a wallet)', async () => {
    const r = await check(ZERO, false);
    expect(r.out[0]).toBe(`PROGRAM ${addr} kind=wallet programdata=none upgrade-authority=none`);
    expect(r.control).toMatch(/grade=one_key_no_window /);
  });
});

describe('check program, busy authorities (Control Map depth)', () => {
  const program = key('program');
  const programData = key('programdata');
  const ms = offKey('ms-busy');
  const vault = v4Vault(ms, 0);
  // n signatures on the vault, newest first; only the oldest (the vault's first use) names the multisig.
  const busy = (n: number) => {
    const sigs = Array.from({ length: n }, (_, i) => sig(`busy-${n - 1 - i}`));
    const txs: Record<string, Record<string, unknown>> = {};
    for (const s of sigs) txs[s] = txJson({ instructions: [{ program: key('token-drop'), accounts: [vault], data: Buffer.alloc(0) }] });
    txs[sigs[n - 1]!] = txJson({ instructions: [{ program: SQUADS_V4, accounts: [ms, vault], data: Buffer.alloc(0) }] });
    return { sigs, txs };
  };
  const runBusy = async (n: number) => {
    const { sigs, txs } = busy(n);
    const out: string[] = [];
    const accounts: Record<string, readonly [string, Buffer, boolean?]> = {
      [program]: [LOADER, programAccount(programData), true],
      [programData]: [LOADER, programDataAccount(vault)],
      [vault]: [ZERO, Buffer.alloc(0)],
      [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, members: [member(0), member(1), member(2), member(3), member(4), member(5)] })],
    };
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => {
        const acc = accounts[a as string];
        return acc ? { context: { slot: 1 }, value: { ...accountInfo(acc[0], acc[1]).value, executable: acc[2] === true } } : { context: { slot: 1 }, value: null };
      },
      getSignaturesForAddress: ([a, o]) => {
        const all = a === vault ? sigs : [];
        const opt = (o ?? {}) as { limit?: number; before?: string };
        const from = opt.before === undefined ? 0 : all.indexOf(opt.before) + 1;
        return all.slice(from, from + (opt.limit ?? 1000)).map((s) => ({ signature: s, err: null }));
      },
      getTransaction: ([s]) => txs[s as string] ?? null,
    });
    await checkPrograms([program], { rpc, say: (l) => out.push(l) });
    return { out, control: out.find((l) => l.startsWith('CONTROL '))!, calls: rpc.calls.length };
  };

  it('reaches the first use of a vault with 25 signatures and finds its multisig', async () => {
    const r = await runBusy(25);
    expect(r.control).toMatch(/grade=council_with_window keys-to-take=4 window=86400s unproven=no/);
  });

  it('pages back past 1,000 signatures to the first use', async () => {
    const r = await runBusy(1500);
    expect(r.control).toMatch(/grade=council_with_window keys-to-take=4 window=86400s unproven=no/);
    expect(r.calls).toBeLessThanOrEqual(WORST_CASE_READS);
  });

  it('says how far it searched when it could not prove the controller', async () => {
    const r = await runBusy(12000);
    expect(r.control).toMatch(/grade=pda_other /);
    expect(r.out).toContain(`SEARCH address=${vault} signatures=10000 complete=no transactions=6 found=none`);
    expect(r.calls).toBeLessThanOrEqual(WORST_CASE_READS);
  });
});
