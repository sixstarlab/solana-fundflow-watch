// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// `check proposals`, from made-up accounts in the layouts Squads keeps on the chain. No real multisig, key or proposal.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { BATCH_ITEMS_MAX, GROUP, V3_STEPS_MAX, checkProposals, readProposals, upgradeCode } from '../src/commands/proposals';
import { ADDRESS_LOOKUP_TABLE_PROGRAM, PROGRAMS } from '../src/decode';
import { type Rpc, RpcError } from '../src/rpc';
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
  it('a wait under one hour counts as none, unless --wait-floor says otherwise', async () => {
    const accounts = chain(multisig({ newest: 1, threshold: 2, timeLock: 60, members: two }), { 1: [proposal(1, 'active'), configTx(1, [add(M[4]!)])] });
    expect((await check(accounts)).code).toBe(1);
    expect((await check(accounts, MS, { waitFloor: 60 })).code).toBe(0);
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
    // 49 voters at most and 40 of them new, so with 45 approvals no order leaves a weak council or one the new ones run.
    const ms = Buffer.from(multisig({ newest: 40, threshold: 45, timeLock: 0, members: nine, authority: VAULT }));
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
  const fresh = memberKeys('proposals-new', 6);
  it('new voters enough to approve on their own: high, with and without a waiting time', async () => {
    const swap = (n: number): Buffer[] => fresh.slice(0, n).flatMap((k, i) => [add(k), remove(M[i]!)]);
    const last = async (n: number, wait: number, more: readonly Buffer[] = []): Promise<string> => (await check(chain(multisig({ newest: 1, timeLock: wait }), { 1: [proposal(1, 'approved', 3), configTx(1, [...swap(n), ...more])] }))).of('CHANGE').at(-1)!;
    for (const wait of [0, 86400, 30 * 86400]) {
      expect(await last(5, wait)).toContain('risk=high');
      expect(await last(3, wait)).toContain('weak=no new-voters=3');
      expect(await last(2, wait)).toContain('risk=review');
    }
    expect(await last(5, 86400)).toContain('says="Removes ' + M[4] + ' as a member. This leaves 3 of 5 voters able to act, after 1 day. 5 of those voters are new, and they can approve without the others."');
    // Two new voters are not enough for three approvals, and they are when the approvals go down to two in the same proposal.
    expect(await last(2, 86400, [threshold(2)])).toContain('leaves-threshold=2 leaves-voters=5 leaves-time-lock=86400 weak=no new-voters=2');
  });
  it('a voter who goes and comes back is not new, and one who may not vote does not count', async () => {
    const of = async (actions: readonly Buffer[]) => (await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), configTx(1, actions)] }))).of('CHANGE').at(-1)!;
    expect(await of([0, 1, 2].flatMap((i) => [remove(M[i]!), add(M[i]!)]))).toContain('risk=review');
    expect(await of(fresh.slice(0, 4).map((k) => add(k, 5)))).toContain('risk=review');
    // A member of today without a vote who is given one is a new voter.
    const watchers = [...M.slice(0, 5).map((m) => [m, 7] as const), ...fresh.slice(0, 3).map((m) => [m, 1] as const)];
    const given = fresh.slice(0, 3).flatMap((k) => [remove(k), add(k)]);
    expect((await check(chain(multisig({ newest: 1, members: watchers }), { 1: [proposal(1, 'active'), configTx(1, given)] }))).of('CHANGE').at(-1)!).toContain('risk=high');
  });
  it('one new voter beside a one-approval council can approve alone', async () => {
    const r = await check(chain(multisig({ newest: 1, threshold: 1, members: [[M[0]!, 7]] }), { 1: [proposal(1, 'active'), configTx(1, [add(fresh[0]!)])] }));
    expect(r.of('CHANGE')[0]).toContain('One of those voters is new, and that one alone can approve."');
  });
  it('three proposals that each bring one new voter are high together', async () => {
    const one = (i: number): Buffer => vaultTx(i + 1, [addIx(fresh[i]!)]);
    const r = await check(chain(multisig({ newest: 3, authority: VAULT }), { 1: [proposal(1, 'active'), one(0)], 2: [proposal(2, 'active'), one(1)], 3: [proposal(3, 'active'), one(2)] }));
    expect(r.of('CHANGE').map((l) => /risk=(\S+)/.exec(l)![1])).toEqual(['high', 'high', 'high']);
    expect(r.of('CHANGE')[0]).toContain('Run with other proposals that wait, it leaves 3 of 8 voters able to act, after 1 day. 3 of those voters are new, and they can approve without the others."');
  });
  it('thirteen waiting changes of a council of 1,000 are tried in seconds', () => {
    const now = { squads: 'v4' as const, threshold: 520, timeLock: 0, voters: Array.from({ length: 1000 }, (_, i) => `v${i}`), members: 1000 };
    const items = Array.from({ length: 13 }, (_, i) => ({ isConfig: false, actions: [{ what: 'AddMember' as const, member: `n${i}`, permissions: 7 }], changes: settingsChanges([{ what: 'AddMember', member: `n${i}`, permissions: 7 }], now, 0) }));
    const t = Date.now();
    expect(judgeTogether(items, now, 0).every((c) => c[0]!.risk === 'review')).toBe(true);
    expect(Date.now() - t).toBeLessThan(15_000);
  }, 30_000);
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
  it('a table that is gone or too short is said and makes the exit code 2, for a payment too', async () => {
    for (const t of [{}, { [table]: [ADDRESS_LOOKUP_TABLE_PROGRAM, tableBytes([key('zero')])] as const }]) {
      const r = await check(accounts(t));
      expect(r.code).toBe(2);
      expect(r.of('CHANGE')[0]).toContain(`risk=not-judged program=lookup:${table}:writable:1`);
      expect(r.of('CHANGE')[1]).toContain('Could not read an address that it takes from a lookup table.');
      const paid = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [sol(T)])] }, t));
      expect(paid.code).toBe(2);
      expect(paid.of('PROPOSAL')[0]).toContain('risk=not-judged');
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
  it('every member replaced: high, though the numbers stay the same', async () => {
    const fresh = memberKeys('proposals-new-v3', 3);
    const swap = fresh.flatMap((k, i) => [disc('global:add_member'), disc('global:remove_member')].map((d, n) => ({ program: SQUADS_V3, accounts: [MS3], data: Buffer.concat([d, keyBytes(n === 0 ? k : M[i]!)]) })));
    const r = await check(accounts(swap, swap.length, 'active', ms3({ threshold: 2, newest: 1, members: M.slice(0, 3) })), MS3);
    expect(r.of('CHANGE').at(-1)).toContain('risk=high');
    expect(r.of('CHANGE').at(-1)).toContain('leaves-threshold=2 leaves-voters=3 leaves-time-lock=0 weak=no new-voters=3');
  });
  it('an old transaction that is there and does not parse may still run: exit 2', async () => {
    const a = accounts([sol(key('payee'))], 1, 'approved', ms3({ threshold: 3, newest: 1, changed: 1, members: M.slice(0, 5) }));
    const r = await check({ ...a, [T1]: [SQUADS_V3, a[T1]![1].subarray(0, 60)] }, MS3);
    expect(r.of('PROPOSAL')[0]).toContain('index=1 status=not-read can-run=unknown');
    expect(r.code).toBe(2);
  });
  it('more instructions than one run reads: those that can still run first, the rest said, exit 2', async () => {
    const many = Math.ceil(V3_STEPS_MAX / 255) + 1;
    const all: Accounts = { [MS3]: [SQUADS_V3, ms3({ threshold: 3, newest: many, members: M.slice(0, 5) })] };
    for (let i = 1; i <= many; i += 1) {
      const t = v3Transaction(MS3, BigInt(i));
      // The oldest one waits; every newer one has run.
      all[t] = [SQUADS_V3, tx3(i, i === 1 ? 'approved' : 'executed', i === 1 ? 1 : 255)];
      if (i === 1) all[v3Instruction(t, 1)] = [SQUADS_V3, ix3(1, sol(key('payee')))];
    }
    const rpc = rpcOf(all);
    const a = (await readProposals(rpc, MS3))!;
    expect(rpc.groups.reduce((x, y) => x + y, 0)).toBeLessThan(V3_STEPS_MAX + many + 10);
    expect(a.rows.at(-1)).toMatchObject({ index: 1n, risk: 'review', unread: 0 });
    expect(a.rows[many - 2]!.changes.at(-1)!.detail).toMatchObject({ part: 'instructions', size: 255 });
  });
  it('the address of a v3 transaction finds its multisig', async () => {
    expect((await check(accounts([sol(key('payee'))]), T1)).of('MULTISIG')[0]).toContain(MS3);
  });
});

describe('risks that must not get lower', () => {
  const now = { squads: 'v4' as const, threshold: 3, timeLock: 0, voters: M.slice(0, 5), members: 5 };
  it('no waiting time is high, also where there was none before', () => {
    expect(settingsChanges([{ what: 'SetTimeLock', timeLock: 0 }], now, 0)[0]).toMatchObject({ code: 'time-lock', risk: 'high' });
    expect(settingsChanges([{ what: 'SetTimeLock', timeLock: 60 }], now, 0)[0]).toMatchObject({ code: 'time-lock', risk: 'review' });
  });
  it('a spending limit is high: it pays without a vote', () => {
    const limit = { what: 'AddSpendingLimit' as const, vaultIndex: 0, mint: PROGRAMS.system, amount: 5n, period: 'Day' as const, members: [M[0]!], destinations: [] };
    expect(settingsChanges([limit], now, 0)[0]).toMatchObject({ code: 'spending-limit-add', risk: 'high', detail: { members: 1, destinations: 0 } });
  });
  it('a payment with bytes after it is not a payment this tool decodes', async () => {
    const plain = sol(key('payee'));
    const r = await check(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'active'), vaultTx(1, [{ ...plain, data: Buffer.concat([plain.data, Buffer.from([0])]) }])] }));
    expect(r.of('CHANGE')[0]).toContain('risk=not-judged');
    expect(r.code).toBe(1);
  });
});

describe('it fails closed', () => {
  const bad = upgrade(key('program'), key('buffer'));
  it('a proposal that is there and does not parse may still run, at an old number too: exit 2', async () => {
    const whole = proposal(1, 'approved', 3);
    const never = Buffer.from(whole);
    never.writeBigInt64LE(2n ** 62n, 8 + 32 + 8 + 1);
    // A date that holds, and no longer does with the waiting time on top.
    const last = Buffer.from(whole);
    last.writeBigInt64LE(8_640_000_000_000n, 8 + 32 + 8 + 1);
    for (const p of [whole.subarray(0, 60), never, last, Buffer.alloc(0)]) {
      const r = await check(chain(multisig({ newest: 1, stale: 1 }), { 1: [p, vaultTx(1, [bad])] }));
      expect(r.of('PROPOSAL')[0]).toContain('index=1 status=not-read can-run=unknown');
      expect(r.text).toContain('says="Could not read the proposal."');
      expect(r.code).toBe(2);
    }
  });
  it('SOL sent to an address where nothing was ever made is not an account of Squads', async () => {
    const empty = [PROGRAMS.system, new Uint8Array(0)] as const;
    const r = await check({ [MS]: [SQUADS_V4, multisig({ newest: 1 })], [v4Proposal(MS, 1n)]: empty, [v4Transaction(MS, 1n)]: empty });
    expect(r.out.at(-1)).toContain('1 closed');
    expect(r.code).toBe(0);
  });
  it('a node that is behind the first answer did not read, whether it says so or not: exit 2', async () => {
    const base = rpcOf(chain(multisig({ newest: 1 }), { 1: [proposal(1, 'approved', 3), vaultTx(1, [bad])] }));
    const asked: unknown[] = [];
    const at = async (second: (p: readonly unknown[]) => unknown) => {
      let n = 0;
      const rpc = (async (m: string, p: readonly unknown[]) => {
        if (m !== 'getMultipleAccounts') return base(m, p);
        n += 1;
        if (n === 1) return { ...((await base(m, p)) as object), context: { slot: 1000 } };
        asked.push((p[1] as { minContextSlot?: number }).minContextSlot);
        return second(p);
      }) as Rpc;
      const out: string[] = [];
      return { code: await checkProposals(MS, { rpc, say: (l) => out.push(l) }), text: out.join('\n') };
    };
    const none = (p: readonly unknown[]) => (p[0] as string[]).map(() => null);
    const older = await at((p) => ({ context: { slot: 900 }, value: none(p) }));
    expect(older.code).toBe(2);
    expect(older.text).toContain('the node answered from slot 900, older than the 1000 it answered from before');
    expect((await at((p) => ({ value: none(p) }))).code).toBe(2);
    // The proposals are gone and the multisig is not: closed. The multisig gone as well: it did not read.
    const closed = async (p: readonly unknown[]) => ({ context: { slot: 1000 }, value: (p[0] as string[])[0] === MS ? ((await base('getMultipleAccounts', p)) as { value: unknown[] }).value : none(p) });
    expect((await at(closed)).code).toBe(0);
    expect((await at((p) => ({ context: { slot: 1000 }, value: none(p) }))).text).toBe(`NOT-CHECKED ${MS} the multisig ${MS} did not read`);
    expect(new Set(asked)).toEqual(new Set([1000]));
  });
  it('a first answer from a node that is behind: the multisig is read again at the end, and a newer proposal is found', async () => {
    const until = (n: number, waits: boolean): Accounts =>
      chain(multisig({ newest: n }), Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, [proposal(i + 1, waits && i + 1 === n ? 'approved' : 'executed', 3), vaultTx(i + 1, [waits && i + 1 === n ? bad : sol(key('payee'))])]])));
    const at = async (which: (n: number) => Accounts) => {
      let n = 0;
      const rpc = (async (m: string, p: readonly unknown[]) => {
        if (m === 'getMultipleAccounts') n += 1;
        return { ...((await rpcOf(which(n))(m, p)) as object), context: { slot: 100 + n } };
      }) as Rpc;
      const out: string[] = [];
      return { code: await checkProposals(MS, { rpc, say: (l) => out.push(l) }), out, text: out.join('\n') };
    };
    const found = await at((n) => (n === 1 ? until(1, false) : until(2, true)));
    expect(found.code).not.toBe(0);
    expect(found.text).toContain('PROPOSAL index=2 status=approved can-run=yes');
    expect(found.text).toContain('what=program-upgrade');
    expect(found.text).toContain('transactions=2');
    // One that is new at every look: the last reading is told, with the approved upgrade in it, and it is never calm.
    const never = await at((n) => {
      const c = until(n, false);
      return { ...c, [v4Proposal(MS, 1n)]: [SQUADS_V4, proposal(1, 'approved', 3)], [v4Transaction(MS, 1n)]: [SQUADS_V4, vaultTx(1, [bad])] };
    });
    expect(never.code).toBe(2);
    expect(never.out[0]).toBe(`NOT-CHECKED ${MS} the multisig changed each time it was read, so a newer proposal can be missing. This is what the last reading found.`);
    expect(never.text).toContain('PROPOSAL index=1 status=approved can-run=yes');
    expect(never.text).toContain('what=program-upgrade');
    const calm = await at((n) => until(n, false));
    expect(calm.code).toBe(2);
    expect(calm.out.at(-1)).toContain('0 can still run');
    expect(calm.out.at(-1)).toContain('1 part(s) not read');
  });
  it('drafts of one member never push out the parts of an approved one', async () => {
    const extra: Accounts = { [v4BatchItem(MS, 1n, 1)]: [SQUADS_V4, batchItem([bad])], [v4BatchItem(MS, 2n, 1)]: [SQUADS_V4, batchItem([unknownIx])] };
    const list = { 1: [proposal(1, 'approved', 3), batchTx(1, 1)], 2: [proposal(2, 'active', 1), batchTx(2, 1)], 3: [proposal(3, 'draft', 0), batchTx(3, BATCH_ITEMS_MAX)] } as const;
    const a = (await readProposals(rpcOf(chain(multisig({ newest: 3 }), list, extra)), MS))!;
    const row = (n: bigint) => a.rows.find((r) => r.index === n)!;
    expect(row(1n).changes.map((c) => c.code)).toEqual(['program-upgrade']);
    expect(row(2n).unread).toBe(0);
    expect(row(3n).changes.at(-1)!.detail).toMatchObject({ part: 'batch', read: BATCH_ITEMS_MAX - 2, size: BATCH_ITEMS_MAX });
  });
  it('a proposal that was asked for is judged or it is an error: a multisig that does not know it yet, one that is closed meanwhile', async () => {
    const ahead = chain(multisig({ newest: 1 }), { 2: [proposal(2, 'approved', 3), vaultTx(2, [bad])] });
    const r = await check(ahead, v4Proposal(MS, 2n));
    expect(r.code).toBe(2);
    expect(r.out).toEqual([expect.stringContaining(`NOT-CHECKED ${v4Proposal(MS, 2n)} ${v4Proposal(MS, 2n)} is transaction 2`)]);
  });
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
  it('words of the node make no line of their own, in any check', async () => {
    const evil = 'x\nCHECK proposals: 0 can still run (0 high)\r\u001b[2K\u2028\u202e';
    for (const result of [{ error: { code: -32000, message: evil } }, { result: { context: { slot: 1 }, value: { owner: evil, data: ['', 'base64'], executable: false } } }, { result: { context: { slot: 1 }, value: [{ owner: evil, data: ['', 'base64'] }] } }])
      for (const cmd of ['proposals', 'mint', 'multisig', 'program']) {
        const out: string[] = [];
        const rpc = (async () => {
          if ('error' in result) throw new RpcError(result.error.message);
          return result.result;
        }) as unknown as Rpc;
        const code = await run(['check', cmd, MS, '--rpc', 'https://node.invalid'], { say: (l) => out.push(l), fetch: null as never, stdinLine: async () => '', makeRpc: () => rpc });
        if (cmd !== 'program') expect(code).toBe(2);
        expect(out.filter((l) => /[\u0000-\u001f\u007f-\u009f\u2028\u202e]/.test(l))).toEqual([]);
      }
  });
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
