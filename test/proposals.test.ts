// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// `check proposals`, from made-up accounts in the layouts Squads keeps on the chain. No real multisig, key or proposal.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { BATCH_ITEMS_MAX, GROUP, checkProposals, readProposals, upgradeCode } from '../src/commands/proposals';
import { ADDRESS_LOOKUP_TABLE_PROGRAM, PROGRAMS } from '../src/decode';
import type { Rpc } from '../src/rpc';
import { judgeTogether, settingsChanges } from '../src/squads/judge';
import { canStillRun, parseStoredTransaction, v3Instruction, v3Transaction, v3Vault, v4BatchItem, v4Proposal, v4Transaction, v4Vault } from '../src/squads/state';
import { SQUADS_V3, SQUADS_V4, ZERO, memberKeys, offKey } from './fixtures/accounts';
import { disc, i64, key, keyBytes, str, u16, u32, u64 } from './helpers';

const MS = offKey('proposals-multisig');
const AT = Date.parse('2026-12-01T00:00:00Z') / 1000;
const M = memberKeys('proposals-member', 9);
const LOADER = PROGRAMS.loaderV3;
const VAULT = v4Vault(MS, 0);

interface Ix {
  readonly program: string;
  readonly accounts: readonly string[];
  readonly data: Uint8Array;
}
type Accounts = Record<string, readonly [string, Uint8Array]>;

const vec = (b: Uint8Array): Buffer => Buffer.concat([u32(b.length), b]);
const keysVec = (l: readonly string[]): Buffer => Buffer.concat([u32(l.length), ...l.map(keyBytes)]);

const multisig = (o: { threshold?: number; timeLock?: number; newest: number; stale?: number; members?: readonly (readonly [string, number])[]; authority?: string }): Buffer => {
  const members = o.members ?? M.slice(0, 5).map((m) => [m, 7] as const);
  return Buffer.concat([disc('account:Multisig'), keyBytes(key('create')), keyBytes(o.authority ?? ZERO), u16(o.threshold ?? 3), u32(o.timeLock ?? 86400), u64(o.newest), u64(o.stale ?? 0), Buffer.from([0, 255]), u32(members.length), ...members.map(([k, p]) => Buffer.concat([keyBytes(k), Buffer.from([p])]))]);
};
const STATUS = { draft: 0, active: 1, rejected: 2, approved: 3, executing: 4, executed: 5, cancelled: 6 } as const;
const proposal = (index: number, status: keyof typeof STATUS, approvals = 1, of = MS): Buffer =>
  Buffer.concat([disc('account:Proposal'), keyBytes(of), u64(index), Buffer.from([STATUS[status]]), status === 'executing' ? Buffer.alloc(0) : i64(AT), Buffer.from([255]), keysVec(M.slice(0, approvals)), keysVec([]), keysVec([])]);

/** A stored vault message. `tables` names accounts by lookup table: an account written `T:<table>:<n>` is loaded from it. */
const message = (ixs: readonly Ix[]): Buffer => {
  const all = ixs.flatMap((x) => [x.program, ...x.accounts]);
  const keys = [...new Set(all.filter((k) => !k.startsWith('T:')))];
  const loaded = [...new Set(all.filter((k) => k.startsWith('T:')))];
  const at = (k: string): number => (k.startsWith('T:') ? keys.length + loaded.indexOf(k) : keys.indexOf(k));
  const compiled = ixs.map((x) => Buffer.concat([Buffer.from([at(x.program)]), vec(Uint8Array.from(x.accounts.map(at))), vec(x.data)]));
  const lookups = loaded.map((l) => Buffer.concat([keyBytes(l.split(':')[1]!), vec(Uint8Array.of(Number(l.split(':')[2]))), vec(new Uint8Array(0))]));
  return Buffer.concat([Buffer.from([1, 1, 1]), keysVec(keys), u32(compiled.length), ...compiled, u32(lookups.length), ...lookups]);
};
const vaultTx = (index: number, ixs: readonly Ix[], of = MS): Buffer => Buffer.concat([disc('account:VaultTransaction'), keyBytes(of), keyBytes(M[0]!), u64(index), Buffer.from([255, 0, 254]), u32(0), message(ixs)]);
const configTx = (index: number, actions: readonly Buffer[]): Buffer => Buffer.concat([disc('account:ConfigTransaction'), keyBytes(MS), keyBytes(M[0]!), u64(index), Buffer.from([255]), u32(actions.length), ...actions]);
const batchTx = (index: number, size: number, executed = 0): Buffer => Buffer.concat([disc('account:Batch'), keyBytes(MS), keyBytes(M[0]!), u64(index), Buffer.from([255, 0, 254]), u32(size), u32(executed)]);
const batchItem = (ixs: readonly Ix[]): Buffer => Buffer.concat([disc('account:VaultBatchTransaction'), Buffer.from([255]), u32(0), message(ixs)]);

const add = (m: string, p = 7): Buffer => Buffer.concat([Buffer.from([0]), keyBytes(m), Buffer.from([p])]);
const remove = (m: string): Buffer => Buffer.concat([Buffer.from([1]), keyBytes(m)]);
const threshold = (n: number): Buffer => Buffer.concat([Buffer.from([2]), u16(n)]);
const timeLock = (n: number): Buffer => Buffer.concat([Buffer.from([3]), u32(n)]);

const sol = (to: string, lamports = 5_000_000): Ix => ({ program: PROGRAMS.system, accounts: [VAULT, to], data: Buffer.concat([u32(2), u64(lamports)]) });
const upgrade = (program: string, buffer: string): Ix => ({ program: LOADER, accounts: [key('programdata'), program, buffer, key('spill'), key('rent'), key('clock'), VAULT], data: u32(3) });
const unknownIx: Ix = { program: key('some-program'), accounts: [VAULT], data: Buffer.from([9, 9]) };

/** The accounts of one multisig: number, then its proposal and its transaction, either of them null when it is not there. */
const chain = (ms: Buffer, list: Readonly<Record<number, readonly [Buffer | null, Buffer | null]>>, extra: Accounts = {}): Accounts => ({
  [MS]: [SQUADS_V4, ms],
  ...Object.fromEntries(
    Object.entries(list).flatMap(([n, [p, t]]) => [
      ...(p === null ? [] : [[v4Proposal(MS, BigInt(n)), [SQUADS_V4, p] as const]]),
      ...(t === null ? [] : [[v4Transaction(MS, BigInt(n)), [SQUADS_V4, t] as const]]),
    ]),
  ),
  ...extra,
});
const rpcOf = (accounts: Accounts): Rpc & { groups: number[] } => {
  const groups: number[] = [];
  const rpc = (async (method: string, params: readonly unknown[]) => {
    const one = (a: string) => (accounts[a] === undefined ? null : { owner: accounts[a]![0], data: [Buffer.from(accounts[a]![1]).toString('base64'), 'base64'], lamports: 1, executable: false });
    if (method === 'getAccountInfo') return { context: { slot: 1 }, value: one(params[0] as string) };
    if (method === 'getSignaturesForAddress') return [];
    if (method !== 'getMultipleAccounts') throw new Error(`unexpected RPC method ${method}`);
    const asked = params[0] as string[];
    groups.push(asked.length);
    return { context: { slot: 1 }, value: asked.map(one) };
  }) as Rpc & { groups: number[] };
  rpc.groups = groups;
  return rpc;
};
const check = async (accounts: Accounts, address = MS, o: { last?: number; all?: boolean; waitFloor?: number } = {}) => {
  const out: string[] = [];
  const code = await checkProposals(address, { rpc: rpcOf(accounts), say: (l) => out.push(l), ...o });
  return { code, out, text: out.join('\n'), of: (word: string) => out.filter((l) => l.startsWith(`${word} `)) };
};

describe('one proposal, from the accounts', () => {
  it('a payment: the vault, the approvals, when it can run, and the amount in plain words', async () => {
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'approved', 3), vaultTx(1, [sol(key('payee'))])] }));
    expect(r.code).toBe(0);
    expect(r.of('MULTISIG')[0]).toContain('threshold=3 voters=5 members=5 time-lock=86400s config-authority=none weak=no transactions=1');
    expect(r.of('PROPOSAL')[0]).toContain(`index=1 status=approved can-run=yes approvals=3 of 3 risk=review since=2026-12-01T00:00:00Z can-run-from=2026-12-02T00:00:00Z creator=${M[0]} vault=${VAULT}`);
    expect(r.of('CHANGE')).toEqual([`CHANGE index=1 step=1 what=sol-transfer risk=review to=${key('payee')} lamports=5000000 says="Sends 0.005 SOL to ${key('payee')}."`]);
    expect(r.out.at(-1)).toBe('CHECK proposals: 1 can still run (0 high, 0 not judged, 1 review, 0 low), 0 finished or refused, 0 closed, 0 older not looked at, 0 part(s) not read');
  });

  it('the settings are judged as check multisig judges them, and a part of that which did not read is said: exit 2', async () => {
    const authority = offKey('config-authority');
    const accounts = chain(multisig({ newest: 1, authority }), { 1: [proposal(1, 'active'), vaultTx(1, [sol(key('payee'))])] });
    const base = rpcOf(accounts);
    const at = async (rpc: Rpc) => {
      const out: string[] = [];
      return { code: await checkProposals(MS, { rpc, say: (l) => out.push(l) }), out };
    };
    const missing = await at((async (m: string, p: readonly unknown[]) => { if (m === 'getAccountInfo') throw new Error('node said no'); return base(m, p); }) as Rpc);
    expect(missing.code).toBe(2);
    expect(missing.out[0]).toContain(`MULTISIG ${MS} NOT-READ (node said no)`);
    expect(missing.out.some((l) => l.startsWith('PROPOSAL index=1 '))).toBe(true);
    const read = await at(base);
    expect(read.out[0]).toContain(`config-authority=${authority} weak=authority transactions=1`);
    expect(read.code).toBe(0);
  });

  it('an instruction it does not decode is never shown as fine: not judged, exit 1', async () => {
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [sol(key('payee')), unknownIx])] }));
    expect(r.code).toBe(1);
    expect(r.of('PROPOSAL')[0]).toContain('risk=not-judged');
    expect(r.of('CHANGE')[1]).toContain(`what=not-judged risk=not-judged program=${key('some-program')} says="This tool does not decode this instruction`);
  });

  it('a compute budget step changes nothing: low, and only in its exact form', async () => {
    const budget = (data: Uint8Array, accounts: readonly string[] = []): Ix => ({ program: 'ComputeBudget111111111111111111111111111111', accounts, data });
    const risks = async (ix: Ix) => (await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [ix])] }))).of('CHANGE')[0]!;
    expect(await risks(budget(Buffer.concat([Buffer.from([2]), u32(200_000)])))).toContain('what=compute-budget risk=low');
    for (const ix of [budget(Buffer.from([2, 1])), budget(Buffer.concat([Buffer.from([9]), u32(1)])), budget(new Uint8Array(0)), budget(Buffer.concat([Buffer.from([2]), u32(1)]), [VAULT])]) expect(await risks(ix)).toContain('risk=not-judged');
  });

  it('fewer approvals: high, exit 1', async () => {
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), configTx(1, [threshold(2)])] }));
    expect(r.code).toBe(1);
    expect(r.of('PROPOSAL')[0]).toContain('risk=high');
    expect(r.of('PROPOSAL')[0]).toContain('vault=none');
    expect(r.of('CHANGE')[0]).toContain('what=threshold risk=high from=3 to=2 says="Changes the approvals needed from 3 to 2."');
  });

  it('a proposal address and a transaction address find the multisig, and that proposal is printed even when it has run', async () => {
    const accounts = chain(multisig({ newest: 2 }), { 1: [proposal(1, 'executed', 3), vaultTx(1, [sol(key('payee'))])], 2: [proposal(2, 'active'), vaultTx(2, [sol(key('payee'))])] });
    expect((await check(accounts)).of('PROPOSAL')).toHaveLength(1);
    for (const a of [v4Proposal(MS, 1n), v4Transaction(MS, 1n)]) {
      const r = await check(accounts, a);
      expect(r.of('PROPOSAL').map((l) => /index=(\d+) status=(\S+) can-run=(\S+)/.exec(l)!.slice(1))).toEqual([['2', 'active', 'yes'], ['1', 'executed', 'no']]);
    }
    expect((await check(accounts, MS, { all: true })).of('PROPOSAL')).toHaveLength(2);
  });

  it('an address that is older than --last is still read', async () => {
    const accounts = chain(multisig({ newest: 500 }), { 3: [proposal(3, 'approved', 3), vaultTx(3, [sol(key('payee'))])] });
    const r = await check(accounts, v4Proposal(MS, 3n), { last: 10 });
    expect(r.of('PROPOSAL')[0]).toContain('index=3');
    expect(r.out.at(-1)).toContain('10 closed, 490 older not looked at');
  });
});

describe('what can still run', () => {
  it('after a change of settings: a vote is over, an approved payment still runs, an approved settings change does not', () => {
    expect(canStillRun('active', 5n, 5n, false)).toBe(false);
    expect(canStillRun('approved', 5n, 5n, false)).toBe(true);
    expect(canStillRun('approved', 5n, 5n, true)).toBe(false);
    expect(canStillRun('active', 6n, 5n, true)).toBe(true);
    expect(canStillRun('draft', 6n, 5n, false)).toBe(true);
    for (const s of ['executed', 'rejected', 'cancelled'] as const) expect(canStillRun(s, 6n, 5n, false)).toBe(false);
  });
  it('a transaction whose proposal was never opened: shown while it can still be opened, not after a change of settings', async () => {
    const list = { 1: [null, vaultTx(1, [sol(key('payee'))])], 2: [null, vaultTx(2, [unknownIx])] } as const;
    const r = await check(chain(multisig({ newest: 2, stale: 1 }), list));
    expect(r.of('PROPOSAL')).toHaveLength(1);
    expect(r.of('PROPOSAL')[0]).toContain('index=2 status=not-opened can-run=yes approvals=0 of 3 risk=not-judged since=');
    expect(r.code).toBe(1);
  });
  it('a refused high risk proposal does not set the exit code', async () => {
    expect((await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'rejected'), configTx(1, [threshold(1)])] }))).code).toBe(0);
  });
});

describe('the council a change leaves behind', () => {
  const two = [M[0]!, M[1]!, M[2]!, M[3]!].map((m) => [m, 7] as const);
  it('adding a fifth voter to a 2 of 4 with no wait leaves a minority: high, and it says what is left', async () => {
    const r = await check(chain(multisig({ newest: 1, threshold: 2, timeLock: 0, members: two }), { 1: [proposal(1, 'active'), configTx(1, [add(M[4]!)])] }));
    expect(r.of('CHANGE')[0]).toContain('what=member-add risk=high');
    expect(r.of('CHANGE')[0]).toContain('This leaves 2 of 5 voters able to act, with no waiting time, which counts as weak."');
  });
  it('the same with a day of waiting is a review', async () => {
    const r = await check(chain(multisig({ newest: 1, threshold: 2, members: two }), { 1: [proposal(1, 'active'), configTx(1, [add(M[4]!)])] }));
    expect(r.of('CHANGE')[0]).toContain('risk=review');
    expect(r.code).toBe(0);
  });
  it('a member who may not vote does not count', async () => {
    const r = await check(chain(multisig({ newest: 1, threshold: 2, timeLock: 0, members: two }), { 1: [proposal(1, 'active'), configTx(1, [add(M[4]!, 5)])] }));
    expect(r.of('CHANGE')[0]).toContain('risk=review');
  });
  it('--wait-floor: a wait of 60 seconds counts as none', async () => {
    const accounts = chain(multisig({ newest: 1, threshold: 2, timeLock: 60, members: two }), { 1: [proposal(1, 'active'), configTx(1, [add(M[4]!)])] });
    expect((await check(accounts)).code).toBe(0);
    expect((await check(accounts, MS, { waitFloor: 3600 })).code).toBe(1);
  });

  const setting = (name: string, args: Uint8Array): Ix => ({ program: SQUADS_V4, accounts: [MS, VAULT, VAULT, PROGRAMS.system], data: Buffer.concat([disc(`global:${name}`), args]) });
  const addIx = (m: string): Ix => setting('multisig_add_member', Buffer.concat([keyBytes(m), Buffer.from([7, 0])]));
  it('two proposals that are each fine and together leave a weak council: both high', async () => {
    const six = M.slice(0, 6).map((m) => [m, 7] as const);
    const ms = multisig({ newest: 2, threshold: 4, timeLock: 0, members: six, authority: VAULT });
    const one = { 1: [proposal(1, 'approved', 4), vaultTx(1, [addIx(M[6]!), addIx(M[7]!)])] } as const;
    expect((await check(chain(ms, one))).of('CHANGE').every((l) => l.includes('risk=review'))).toBe(true);
    const r = await check(chain(ms, { ...one, 2: [proposal(2, 'approved', 4), vaultTx(2, [addIx(M[8]!)])] }));
    expect(r.of('PROPOSAL').every((l) => l.includes('risk=high'))).toBe(true);
    expect(r.text).toContain('Run with other proposals that wait, it leaves 4 of 9 voters able to act, with no waiting time, which counts as weak.');
  });
  it('40 waiting changes of members answer at once, and what was not tried is high', async () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, [proposal(i + 1, 'approved', 5), vaultTx(i + 1, [addIx(key(`new-${i}`))])] as const]));
    const nine = M.map((m) => [m, 7] as const);
    // 49 voters at most, and 25 of them would still be a majority, so no order leaves a weak council.
    const ms = Buffer.from(multisig({ newest: 40, threshold: 25, timeLock: 0, members: nine, authority: VAULT }));
    const t = Date.now();
    const r = await check(chain(ms, many));
    expect(Date.now() - t).toBeLessThan(15_000);
    expect(r.code).toBe(1);
    expect(r.of('CHANGE')[0]).toContain('More changes of settings wait than this tool can try in every order');
  }, 30_000);
  it("the settings of ANOTHER multisig are high: this council's vault controls that one", async () => {
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [{ ...addIx(M[5]!), accounts: [offKey('other'), VAULT, VAULT, PROGRAMS.system] }])] }));
    expect(r.of('CHANGE')[0]).toContain(`what=other-multisig risk=high multisig=${offKey('other')} change=AddMember`);
  });
  it('the wait taken away: high', async () => {
    expect((await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), configTx(1, [timeLock(0)])] }))).of('CHANGE')[0]).toContain('says="Changes the waiting time from 1 day to none."');
  });
  it('a member removed so that the rest is stronger: review', async () => {
    expect((await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), configTx(1, [remove(M[4]!)])] }))).of('CHANGE')[0]).toContain('what=member-remove risk=review');
  });
});

describe('a program upgrade: the code that waits', () => {
  const code = Buffer.from('made-up program code');
  const buffer = (writer: string | null, tail = 0): Buffer => Buffer.concat([u32(1), writer === null ? Buffer.from([0, ...new Uint8Array(32)]) : Buffer.concat([Buffer.from([1]), keyBytes(writer)]), code, Buffer.alloc(tail)]);
  const hash = createHash('sha256').update(code).digest('hex');
  const at = (b: Buffer | null) => chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [upgrade(key('program'), key('buffer'))])] }, b === null ? {} : { [key('buffer')]: [LOADER, b] });
  it('the hash leaves out the zero bytes at the end, and the vault as writer needs no warning', async () => {
    const r = await check(at(buffer(VAULT, 100)));
    expect(r.code).toBe(1);
    expect(r.of('CODE')).toEqual([`CODE index=1 program=${key('program')} buffer=${key('buffer')} sha256=${hash} can-rewrite=this vault`]);
  });
  it('someone else can still rewrite it: named, with a warning', async () => {
    expect((await check(at(buffer(M[8]!)))).of('CODE')[0]).toContain(`can-rewrite=${M[8]} says="${M[8]} can still rewrite this code, so the fingerprint can change before the upgrade runs."`);
  });
  it('nobody can: says nobody', async () => {
    expect((await check(at(buffer(null)))).of('CODE')[0]).toContain('can-rewrite=nobody');
  });
  it('a buffer that is gone, or not a buffer, did not read: exit 2', async () => {
    for (const b of [null, Buffer.from('not a buffer')]) {
      const r = await check(at(b));
      expect(r.code).toBe(2);
      expect(r.of('CODE')[0]).toContain('NOT-READ');
    }
  });
  it('a buffer of another program is no code', () => {
    expect(upgradeCode(key('someone'), buffer(VAULT))).toBe(null);
    expect(upgradeCode(LOADER, buffer(VAULT))!.writer).toBe(VAULT);
  });
});

describe('batches', () => {
  const items = (n: number, ix: Ix): Accounts => Object.fromEntries(Array.from({ length: n }, (_, i) => [v4BatchItem(MS, 1n, i + 1), [SQUADS_V4, batchItem([ix])] as const]));
  it('every transaction of the batch is judged', async () => {
    const extra = { ...items(2, sol(key('payee'))), [v4BatchItem(MS, 1n, 2)]: [SQUADS_V4, batchItem([upgrade(key('program'), key('buffer'))])] as const, [key('buffer')]: [LOADER, Buffer.concat([u32(1), Buffer.from([0, ...new Uint8Array(32)]), Buffer.from('x')])] as const };
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'approved', 3), batchTx(1, 2)] }, extra));
    expect(r.of('CHANGE').map((l) => /what=(\S+)/.exec(l)![1])).toEqual(['sol-transfer', 'program-upgrade']);
  });
  it('a transaction that did not read: said, exit 2. One that already ran and was closed: said, not a fault', async () => {
    const accounts = (executed: number) => chain(multisig({ newest: 1 }), { 1: [proposal(1, 'approved', 3), batchTx(1, 2, executed)] }, { [v4BatchItem(MS, 1n, 2)]: [SQUADS_V4, batchItem([sol(key('payee'))])] });
    const missing = await check(accounts(0));
    expect(missing.code).toBe(2);
    expect(missing.text).toContain('says="Could not read transaction 1 of this batch."');
    const ran = await check(accounts(1));
    expect(ran.code).toBe(0);
    expect(ran.text).toContain('says="Already run: 1 of the 2 transactions in this batch."');
  });
  it('an empty batch is not judged as fine: more can be added while it is a draft', async () => {
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'draft', 0), batchTx(1, 0)] }));
    expect(r.code).toBe(1);
    expect(r.of('CHANGE')[0]).toContain('what=batch-empty risk=not-judged');
  });
  it('a batch bigger than the limit is not judged as fine and asks for no more than the limit', async () => {
    const n = BATCH_ITEMS_MAX + 1;
    const accounts = chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), batchTx(1, 4_000_000_000)] }, items(n, sol(key('payee'))));
    const rpc = rpcOf(accounts);
    const a = (await readProposals(rpc, MS))!;
    expect(a.rows[0]!.risk).toBe('not-judged');
    expect(a.rows[0]!.changes.at(-1)!.detail).toMatchObject({ read: BATCH_ITEMS_MAX, size: 4_000_000_000 });
    expect(rpc.groups.reduce((x, y) => x + y, 0)).toBeLessThan(BATCH_ITEMS_MAX + 10);
    expect(Math.max(...rpc.groups)).toBeLessThanOrEqual(GROUP);
  });
});

describe('lookup tables', () => {
  const table = key('table');
  const tableBytes = (addresses: readonly string[]): Buffer => Buffer.concat([u32(1), Buffer.alloc(52), ...addresses.map(keyBytes)]);
  const T = `T:${table}:1`;
  const accounts = (t: Accounts) => chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [{ program: T, accounts: [VAULT, key('payee')], data: sol(key('x')).data }])] }, t);
  it('a program named by a table is read from the table', async () => {
    const r = await check(accounts({ [table]: [ADDRESS_LOOKUP_TABLE_PROGRAM, tableBytes([key('zero'), PROGRAMS.system])] }));
    expect(r.of('CHANGE')[0]).toContain('what=sol-transfer');
  });
  it('a table that is gone or too short leaves it not judged', async () => {
    for (const t of [{}, { [table]: [ADDRESS_LOOKUP_TABLE_PROGRAM, tableBytes([key('zero')])] as const }]) {
      const r = await check(accounts(t));
      expect(r.code).toBe(1);
      expect(r.of('CHANGE')[0]).toContain(`risk=not-judged program=lookup:${table}:writable:1`);
    }
  });
});

describe('Squads v3', () => {
  const MS3 = offKey('proposals-v3');
  const S = { draft: 0, active: 1, approved: 2, executed: 3 } as const;
  const ms3 = (o: { threshold: number; newest: number; changed?: number; members: readonly string[] }): Buffer => Buffer.concat([disc('account:Ms'), u16(o.threshold), u16(1), u32(o.newest), u32(o.changed ?? 0), Buffer.from([254]), keyBytes(key('v3-create')), Buffer.from([0]), keysVec(o.members)]);
  const tx3 = (index: number, status: keyof typeof S, n: number): Buffer => Buffer.concat([disc('account:MsTransaction'), keyBytes(M[0]!), keyBytes(MS3), u32(index), u32(1), Buffer.from([255, S[status], n, 254]), keysVec(M.slice(0, 2)), keysVec([]), keysVec([]), Buffer.from([0])]);
  const ix3 = (n: number, ix: Ix): Buffer => Buffer.concat([disc('account:MsInstruction'), keyBytes(ix.program), u32(ix.accounts.length), ...ix.accounts.map((a) => Buffer.concat([keyBytes(a), Buffer.from([0, 1])])), vec(ix.data), Buffer.from([n, 255, 0])]);
  const T1 = v3Transaction(MS3, 1n);
  const accounts = (ixs: readonly Ix[], n = ixs.length, status: keyof typeof S = 'active', ms = ms3({ threshold: 3, newest: 1, members: M.slice(0, 5) })): Accounts => ({
    [MS3]: [SQUADS_V3, ms],
    [T1]: [SQUADS_V3, tx3(1, status, n)],
    ...Object.fromEntries(ixs.map((ix, i) => [v3Instruction(T1, i + 1), [SQUADS_V3, ix3(i + 1, ix)] as const])),
  });
  it('reads the proposal, its vault and every instruction', async () => {
    const r = await check(accounts([sol(key('payee')), unknownIx]), MS3);
    expect(r.of('MULTISIG')[0]).toContain('threshold=3 voters=5 members=5 time-lock=0s config-authority=none weak=few squads=v3 transactions=1');
    expect(r.of('PROPOSAL')[0]).toContain(`status=active can-run=yes approvals=2 of 3 risk=not-judged since=none creator=${M[0]} vault=${v3Vault(MS3, 1)}`);
    expect(r.of('CHANGE')).toHaveLength(2);
  });
  it('an instruction that did not read: exit 2, never fine', async () => {
    const r = await check(accounts([sol(key('payee'))], 2), MS3);
    expect(r.code).toBe(2);
    expect(r.text).toContain('says="Could not read instruction 2."');
  });
  it('a proposal with no instructions is not judged as fine', async () => {
    expect((await check(accounts([], 0), MS3)).code).toBe(1);
  });
  it('its own settings: remove a member and lower the threshold in one step, judged by what is left', async () => {
    const data = Buffer.concat([disc('global:remove_member_and_change_threshold'), keyBytes(M[4]!), u16(1)]);
    const r = await check(accounts([{ program: SQUADS_V3, accounts: [MS3], data }]), MS3);
    expect(r.of('CHANGE').map((l) => /what=(\S+) risk=(\S+)/.exec(l)!.slice(1))).toEqual([['member-remove', 'review'], ['threshold', 'high']]);
    expect(r.of('CHANGE')[1]).toContain('This leaves 1 of 4 voters able to act, with no waiting time');
  });
  // squads-mpl lib.rs remove_member and change_threshold: v3 lowers the approvals to the number of members by itself.
  it('removing one of two members of a 2 of 2 leaves one key: high', async () => {
    const data = Buffer.concat([disc('global:remove_member'), keyBytes(M[1]!)]);
    const r = await check(accounts([{ program: SQUADS_V3, accounts: [MS3], data }], 1, 'active', ms3({ threshold: 2, newest: 1, members: M.slice(0, 2) })), MS3);
    expect(r.of('CHANGE')[0]).toContain('what=member-remove risk=high');
    expect(r.of('CHANGE')[0]).toContain('This leaves 1 of 1 voters able to act, with no waiting time');
    expect(r.code).toBe(1);
  });
  it('a threshold above the number of members is the number of members', async () => {
    const data = Buffer.concat([disc('global:change_threshold'), u16(99)]);
    const r = await check(accounts([{ program: SQUADS_V3, accounts: [MS3], data }]), MS3);
    expect(r.of('CHANGE')[0]).toContain('Changes the approvals needed from 3 to 5.');
    const both = Buffer.concat([disc('global:remove_member_and_change_threshold'), keyBytes(M[1]!), u16(99)]);
    const s = await check(accounts([{ program: SQUADS_V3, accounts: [MS3], data: both }], 1, 'active', ms3({ threshold: 2, newest: 1, members: M.slice(0, 2) })), MS3);
    expect(s.of('CHANGE')[1]).toContain('what=threshold risk=high');
    expect(s.of('CHANGE')[1]).toContain('This leaves 1 of 1 voters able to act');
  });
  it('two waiting proposals that each remove one of three members leave one key together: both high', () => {
    const now = { squads: 'v3' as const, threshold: 2, timeLock: 0, voters: M.slice(0, 3), members: 3 };
    const items = [M[0]!, M[1]!].map((member) => ({ isConfig: false, actions: [{ what: 'RemoveMember' as const, member }], changes: settingsChanges([{ what: 'RemoveMember', member }], now, 0) }));
    expect(items.map((i) => i.changes[0]!.risk)).toEqual(['review', 'review']);
    expect(judgeTogether(items, now, 0).map((c) => c[0]!.risk)).toEqual(['high', 'high']);
    // Squads v4 refuses fewer voters than approvals, so there nothing is left behind.
    expect(judgeTogether(items, { ...now, squads: 'v4' }, 0).map((c) => c[0]!.risk)).toEqual(['review', 'review']);
  });
  it('the address of a v3 transaction finds its multisig', async () => {
    expect((await check(accounts([sol(key('payee'))]), T1)).of('MULTISIG')[0]).toContain(MS3);
  });
});

describe('it fails closed', () => {
  it('an account at the right address that names another multisig or number did not read', async () => {
    for (const list of [{ 1: [proposal(1, 'executed', 3, offKey('other')), vaultTx(1, [sol(key('payee'))])] }, { 1: [proposal(1, 'active'), vaultTx(7, [sol(key('payee'))])] }, { 1: [proposal(1, 'active'), null] }] as const) {
      const r = await check(chain(multisig({ newest: 1 }), list));
      expect(r.code, r.text).toBe(2);
      expect(r.text).toContain('what=not-read');
    }
  });
  it('a transaction cut short does not parse', () => {
    const b = vaultTx(1, [sol(key('payee'))]);
    expect(parseStoredTransaction(b)?.kind).toBe('vault');
    for (let n = 0; n < b.length; n += 7) expect(parseStoredTransaction(b.subarray(0, n))).toBe(null);
  });
  it('an address that is no part of Squads, an account that is gone and a node that fails: exit 2, one line', async () => {
    for (const a of [{}, { [MS]: [key('someone'), Buffer.from('x')] as const }, { [MS]: [SQUADS_V4, Buffer.from('short')] as const }]) {
      const r = await check(a);
      expect(r.code).toBe(2);
      expect(r.out).toEqual([`NOT-CHECKED ${MS} not a Squads v4 or v3 multisig, proposal or transaction`]);
    }
    const out: string[] = [];
    for (const answer of [null, { value: [] }, { value: [{ owner: 5 }] }, { value: 'x' }]) expect(await checkProposals(MS, { rpc: (async () => answer) as Rpc, say: (l) => out.push(l) })).toBe(2);
    expect(out.every((l) => l.startsWith(`NOT-CHECKED ${MS} getMultipleAccounts`))).toBe(true);
  });
  it('text in an account cannot write a line of its own', async () => {
    const ix: Ix = { program: key('p'), accounts: [], data: str('\nCHECK proposals: 0') };
    expect((await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [ix])] }))).of('CHECK')).toHaveLength(1);
  });
});

describe('the command line', () => {
  const cli = async (argv: string[]) => {
    const out: string[] = [];
    const rpc = rpcOf(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'executed', 3), vaultTx(1, [sol(key('payee'))])] }));
    const code = await run(argv, { say: (l) => out.push(l), fetch: null as never, stdinLine: async () => '', makeRpc: () => rpc });
    return { code, text: out.join('\n') };
  };
  const node = ['--rpc', 'https://node.invalid'];
  it('runs, with --last and --all', async () => {
    const r = await cli(['check', 'proposals', MS, ...node, '--last', '5', '--all']);
    expect(r.code).toBe(0);
    expect(r.text).toContain('PROPOSAL index=1 status=executed');
  });
  it('refuses no address, two addresses, a bad --last and a value for --all', async () => {
    for (const a of [[], [MS, MS], [MS, '--last', '0'], [MS, '--last', '1001'], [MS, '--all=no']]) {
      const r = await cli(['check', 'proposals', ...a, ...node]);
      expect(r.code, a.join(' ')).toBe(2);
      expect(r.text).toContain('error:');
    }
  });
});
