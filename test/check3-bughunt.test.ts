// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The grant thread's bug hunt on 0.1.7 (2026-12-18, public main 91b2911): 4 high, 6 medium and 12 low findings, each
// confirmed offline with a stub node. Every case here is one of its scripts, kept as a test. Each one failed on 91b2911
// and passes on the fix; the ids (H1 to H4, M1 to M6, L1 to L12, I1) are the hunt's.
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEPOSIT_FOR_BURN_DISC, TMM_V1, TMM_V2, burnLine, burnsIn, decodeBurn } from '../src/cctp';
import { run } from '../src/cli';
import { replayCctp } from '../src/commands/cctp';
import { checkNode } from '../src/commands/node';
import { PROGRAMS } from '../src/decode';
import { findProgramAddress } from '../src/curve';
import { gradeOf, isWeakControl } from '../src/keySafety';
import { verifyPack, writePack } from '../src/pack';
import { type FetchLike, readOnlyRpc, utcSeconds, windowOf } from '../src/rpc';
import { RULES_AS_BUILT, evaluateSolana } from '../src/rules';
import { readTransaction } from '../src/tx';
import { walletEvents } from '../src/wallet';
import { GOV, LOADER, governanceProgram } from './fixtures/accounts';
import { disc, i64, key, keyBytes, sig, str, txJson, u16, u32, u64 } from './helpers';

const u8 = (n: number): Buffer => Buffer.from([n]);
/** Circle's USDC mint on Solana, written out so the same inputs reach the tree before the fix (red first). */
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const none = { context: { slot: 1 }, value: null };
const accountInfo = (owner: string, bytes: Uint8Array, executable = false) => ({ context: { slot: 1 }, value: { owner, executable, lamports: 1, data: [Buffer.from(bytes).toString('base64'), 'base64'] } });
type Handlers = Record<string, (params: any[]) => unknown>;

/** A stub node answering JSON-RPC from a table; `{ __raw }` sends that body as it is. */
function fakeFetch(handlers: Handlers): FetchLike {
  return async (_url, init) => {
    const asked = JSON.parse(String(init?.body)) as { method: string; params: any[] };
    const h = handlers[asked.method];
    if (!h) throw new Error(`stub has no handler for ${asked.method}`);
    const out = h(asked.params) as { __raw?: unknown } | null;
    const body = out && typeof out === 'object' && '__raw' in out ? out.__raw : { jsonrpc: '2.0', id: 1, result: out };
    const text = JSON.stringify(body);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => JSON.parse(text), text: async () => text };
  };
}

async function cli(argv: string[], handlers: Handlers, url = 'https://stub.invalid/SECRETKEY'): Promise<{ code: number; out: string[] }> {
  const out: string[] = [];
  const code = await run([...argv, '--rpc', url], { say: (l) => out.push(l), fetch: fakeFetch(handlers), stdinLine: async () => url, makeRpc: (u, f) => readOnlyRpc(u, f, 0, 1, async () => {}) });
  return { code, out };
}

const burnData = Buffer.concat([disc('global:deposit_for_burn'), u64(2_000_000_000_000n), u32(0), Buffer.alloc(12), Buffer.alloc(20, 0xcd), Buffer.alloc(32), u64(0), u32(2000)]);
const v2Accounts = Array.from({ length: 18 }, (_, i) => (i === 10 ? USDC_MINT : key(`acct${i}`)));
const T = Date.parse('2026-04-01T16:30:00Z') / 1000;

/** A window chain: one signature listed in the window for V2, the node answers getTransaction with `tx`. */
const windowChain = (tx: () => unknown, listed = sig('one')): Handlers => ({
  getFirstAvailableBlock: () => 0,
  getSlot: () => 100,
  getBlockTime: ([slot]) => Date.parse('2026-04-01T15:00:00Z') / 1000 + slot * 100,
  getBlock: () => ({ signatures: [sig('block-first')], blockTime: 1 }),
  getSignaturesForAddress: ([addr]) => (addr === TMM_V2 ? [{ signature: listed, slot: 50, blockTime: T, err: null }, { signature: sig('old'), slot: 1, blockTime: T - 99999, err: null }] : [{ signature: sig('old1'), slot: 1, blockTime: T - 99999, err: null }]),
  getTransaction: () => tx(),
});

describe('H1: replay incident never ends "done" when a transaction was not read', () => {
  it('every listed transaction answers null: not read, exit 2', async () => {
    const r = await cli(['replay', 'incident', 'wormhole'], { getAccountInfo: () => none, getTransaction: () => null });
    expect(r.out.filter((l) => l.startsWith('SKIP '))).toHaveLength(3);
    expect(r.out).not.toContain('INCIDENT R2 done');
    expect(r.out.some((l) => /^INCIDENT R2 not read: 3 of 3 transactions/.test(l))).toBe(true);
    expect(r.out.find((l) => l.startsWith('FIRST R2'))).toMatch(/ not-read=\d+$/);
    expect(r.out).toContain('RULES-REPLAY incidents: 0 of 1 read');
    expect(r.code).toBe(2);
  });
});

describe('H2, M1, L10, I1: replay cctp counts what it did not read and exits 2', () => {
  it('M1: --sigs, the node holds no copy: no "holds no CCTP burn", exit 2', async () => {
    const r = await cli(['replay', 'cctp', '--sigs', sig('one')], { getTransaction: () => null });
    expect(r.out).toContain(`TX sig=${sig('one')} not found`);
    expect(r.out.some((l) => l.endsWith('holds no CCTP burn'))).toBe(false);
    expect(r.out.at(-1)).toBe('MEASURE cctp: mode=sigs burns=0 malformed=0 not-read=1');
    expect(r.code).toBe(2);
  });

  it('M1: --sigs, a transaction that does not read: MALFORMED, never "holds no CCTP burn", exit 2', async () => {
    const r = await cli(['replay', 'cctp', '--sigs', sig('one')], { getTransaction: () => ({ slot: 5, transaction: { message: {} } }) });
    expect(r.out.some((l) => l.startsWith('MALFORMED '))).toBe(true);
    expect(r.out.some((l) => l.endsWith('holds no CCTP burn'))).toBe(false);
    expect(r.code).toBe(2);
  });

  it('H2: window, listed but not handed over: not complete, not-read=1, exit 2', async () => {
    const r = await cli(['replay', 'cctp', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'], windowChain(() => null));
    expect(r.out.find((l) => l.startsWith('READ '))).toMatch(/ not-read=1, window NOT complete /);
    expect(r.out.at(-1)).toMatch(/not-read=1$/);
    expect(r.code).toBe(2);
  });

  it('H2: --state keeps a not-read signature out of done, so the next run reads it', async () => {
    let saved: string | null = null;
    const h = windowChain(() => null);
    const rpc = async (m: string, p: readonly unknown[]) => h[m]!(p as any[]);
    const a = { mode: 'window' as const, from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', minUsdc: 1000000, maxTx: 12000, limit: 100, iris: 0, sigs: [] };
    const state = { load: () => saved, save: (x: string) => void (saved = x) };
    const first = await replayCctp(a, { rpc, fetch: null as unknown as FetchLike, say: () => {}, state });
    expect(first.notRead).toBe(1);
    expect((JSON.parse(saved!) as { done: string[] }).done).not.toContain(sig('one'));
    let asked = 0;
    h.getTransaction = () => {
      asked += 1;
      return txJson({ blockTime: T, instructions: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }] });
    };
    const out: string[] = [];
    const second = await replayCctp(a, { rpc, fetch: null as unknown as FetchLike, say: (l) => out.push(l), state });
    expect(asked).toBe(1);
    expect(second.notRead).toBe(0);
    expect(out.find((l) => l.startsWith('READ '))).toMatch(/burns-at-or-above-1000000-USDC=1$/);
  });

  it('L10: --recent, an answer that is not a list stops the run, exit 2', async () => {
    const r = await cli(['replay', 'cctp', '--recent'], { getSignaturesForAddress: () => ({ oops: true }) });
    expect(r.out.some((l) => l.startsWith('COVERAGE '))).toBe(false);
    expect(r.code).toBe(2);
  });

  it('I1: --iris that did not read counts as not read, exit 2', async () => {
    const out: string[] = [];
    const fetchNode = fakeFetch({ getTransaction: () => txJson({ blockTime: T, instructions: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }] }) });
    const fetch: FetchLike = async (u, init) => {
      if (String(u).startsWith('https://iris-api.circle.com')) throw new Error('offline');
      return fetchNode(u, init);
    };
    const code = await run(['replay', 'cctp', '--sigs', sig('one'), '--iris', '1', '--rpc', 'https://stub.invalid'], { say: (l) => out.push(l), fetch, stdinLine: async () => '', makeRpc: (u, f) => readOnlyRpc(u, f, 0, 1, async () => {}) });
    expect(out.some((l) => l.startsWith(`IRIS sig=${sig('one')} not read`))).toBe(true);
    expect(out.at(-1)).toMatch(/ iris-not-read=1$/);
    expect(code).toBe(2);
  });
});

describe('H3: CCTP V1 deposit_for_burn_with_caller and replace_deposit_for_burn are read', () => {
  const accounts17 = Array.from({ length: 17 }, (_, i) => (i === 9 ? USDC_MINT : key(`a${i}`)));
  const v1caller = Buffer.concat([disc('global:deposit_for_burn_with_caller'), u64(5_000_000_000_000n), u32(0), Buffer.alloc(12), Buffer.alloc(20, 0xab), Buffer.alloc(32, 7)]);

  it('decodes the with-caller burn: amount, domain, recipient, a named caller', () => {
    const b = decodeBurn({ programId: TMM_V1, accounts: accounts17, data: v1caller });
    expect(b).toMatchObject({ version: 'v1', amount: 5_000_000_000_000n, domain: 0, recipient: `0x${'ab'.repeat(20)}`, anyoneMayRelay: false, mint: USDC_MINT });
    expect(burnsIn(readTransaction('s', txJson({ instructions: [{ program: TMM_V1, accounts: accounts17, data: v1caller }] }))).burns).toHaveLength(1);
  });

  it('a with-caller burn one byte short is MALFORMED, never "not a burn"', () => {
    expect(() => decodeBurn({ programId: TMM_V1, accounts: accounts17, data: v1caller.subarray(0, v1caller.length - 1) })).toThrow(/deposit_for_burn_with_caller too short/);
  });

  it('--sigs prints the BURN and never "holds no CCTP burn"', async () => {
    const r = await cli(['replay', 'cctp', '--sigs', sig('one')], { getTransaction: () => txJson({ instructions: [{ program: TMM_V1, accounts: accounts17, data: v1caller }] }) });
    expect(r.out.some((l) => /^BURN .* v1 .* amount=5000000 /.test(l))).toBe(true);
    expect(r.out.some((l) => l.endsWith('holds no CCTP burn'))).toBe(false);
    expect(r.code).toBe(0);
  });

  it('replace_deposit_for_burn prints a REPLACE line with the new recipient', async () => {
    const newRecipient = Buffer.concat([Buffer.alloc(12), Buffer.alloc(20, 0xee)]);
    const data = Buffer.concat([disc('global:replace_deposit_for_burn'), u32(3), Buffer.from([1, 2, 3]), u32(2), Buffer.from([4, 5]), Buffer.alloc(32, 9), newRecipient]);
    const r = await cli(['replay', 'cctp', '--sigs', sig('one')], { getTransaction: () => txJson({ instructions: [{ program: TMM_V1, accounts: [key('owner'), key('payer')], data }] }) });
    expect(r.out).toContainEqual(expect.stringMatching(new RegExp(`^REPLACE .* v1 sig=${sig('one')} owner=${key('owner')} new-recipient=0x${'ee'.repeat(20)} `)));
  });
});

describe('H4: bytes after a Squads v4 vault message are left, as the program leaves them', () => {
  const multisig = key('multisig');
  const program = key('program');
  const programData = key('programdata');
  const vault = key('vault');
  const mk = (extra: Buffer): Buffer => {
    const keys = [vault, programData, program, key('buffer'), key('spill'), key('rent'), key('clock'), PROGRAMS.loaderV3];
    const upgrade = Buffer.concat([u8(7), u8(7), Buffer.from([1, 2, 3, 4, 5, 6, 0]), u16(4), u32(3)]);
    const message = Buffer.concat([u8(1), u8(1), u8(3), u8(keys.length), ...keys.map(keyBytes), u8(1), upgrade, u8(0), extra]);
    return Buffer.concat([disc('global:vault_transaction_create'), u8(0), u8(0), u32(message.length), message, u8(0)]);
  };
  const judge = (data: Buffer) => {
    const t = readTransaction(sig('p'), txJson({ instructions: [{ program: PROGRAMS.squadsV4, accounts: [multisig, key('transaction'), key('creator'), key('payer'), PROGRAMS.system], data }] }));
    return evaluateSolana({ watched: { programs: [{ program, programData }], mints: [], multisigs: [multisig], councilKeys: [] }, seen: new Set(), firedNonces: new Set(), transactions: [t], options: RULES_AS_BUILT });
  };
  it('one trailing byte: SA-204 still fires, nothing MALFORMED', () => {
    for (const extra of [Buffer.alloc(0), Buffer.from([0]), Buffer.from([1, 2, 3])]) {
      const out = judge(mk(extra));
      expect(out.events.map((e) => e.alertId)).toContain('SA-204');
      expect(out.malformed).toEqual([]);
    }
  });
});

describe('M2: replay window never prints an unread programdata as no authority, and counts what it did not read', () => {
  const program = key('some-program');
  const pd = key('its-programdata');
  const programBytes = Buffer.concat([u32(2), keyBytes(pd)]);
  const args = ['replay', 'window', '--program', program, '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'];

  it('programdata in another shape: stops, exit not 0, never upgrade-authority-NOW=none', async () => {
    const r = await cli(args, {
      getAccountInfo: ([a]) => (a === program ? accountInfo(LOADER, programBytes, true) : { context: { slot: 1 }, value: { owner: LOADER, data: 'not-a-base64-pair' } }),
      getSignaturesForAddress: () => [],
    });
    expect(r.out.some((l) => l.includes('upgrade-authority-NOW=none'))).toBe(false);
    expect(r.out).not.toContain('RUN replay window done');
    expect(r.code).not.toBe(0);
  });

  it('a listed transaction the node does not hand over: MISSING, not-read=1, exit 2', async () => {
    const auth = key('authority');
    const s = sig('missing');
    const r = await cli(args, {
      getAccountInfo: ([a]) => (a === program ? accountInfo(LOADER, programBytes, true) : a === pd ? accountInfo(LOADER, Buffer.concat([u32(3), u64(123), u8(1), keyBytes(auth)])) : none),
      getSignaturesForAddress: ([a]) => (a === pd ? [{ signature: s, slot: 5, blockTime: T, err: null }, { signature: sig('older'), slot: 1, blockTime: 1, err: null }] : []),
      getTransaction: () => null,
      getProgramAccounts: () => [],
    });
    expect(r.out).toContain(`MISSING ${s} (the node holds no copy; not judged)`);
    expect(r.out.find((l) => l.startsWith('REPLAY '))).toMatch(/ not-read=1$/);
    expect(r.out).toContain('RUN replay window not read: 1 part(s) not read (see the MISSING, NOT-READ, COVERAGE and DISCOVERY lines)');
    expect(r.code).toBe(2);
  });
});

describe('M3, L5: realms proposal compares the list with what the proposal says, and a failed read exits 2', () => {
  const proposal = key('proposal');
  const option = Buffer.concat([str('Approve'), u64(0), u8(0), u16(0), u16(2), u16(2)]);
  const proposalBytes = Buffer.concat([
    u8(14), keyBytes(key('governance')), keyBytes(key('mint')), u8(2), keyBytes(key('tor')), u8(1), u8(1), u8(0),
    u32(1), option, u8(0), u8(0), u8(0), u8(0), i64(1775000000), u8(0), u8(0), u8(0), u8(0), u8(0), u8(0), u8(0), u8(0), u8(0), u8(0),
    Buffer.alloc(64), str('Send the treasury away'), str(''), u64(0),
  ]);

  it('M3: an empty list for a proposal holding 2 transactions is not trusted: derived, missing=2, exit 2', async () => {
    const r = await cli(['realms', 'proposal', proposal], { getAccountInfo: ([a]) => (a === proposal ? accountInfo(GOV, proposalBytes) : none), getProgramAccounts: () => [] });
    expect(r.out.some((l) => /^PTX-SOURCE derived \(the filtered list did not read: the list holds 0 transaction\(s\) for option 0, the proposal says 2\)$/.test(l))).toBe(true);
    expect(r.out.at(-1)).toBe(`REALMS proposal=${proposal} transactions=0 instructions=0 moves-read=0 not-read=0 missing=2`);
    expect(r.code).toBe(2);
  });

  it('L5: the node refuses the proposal read: stopped, exit 2 (as check multisig)', async () => {
    const r = await cli(['realms', 'proposal', proposal], { getAccountInfo: () => ({ __raw: { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'node is behind' } } }) });
    expect(r.out.at(-1)).toMatch(/^REALMS stopped: /);
    expect(r.code).toBe(2);
  });
});

describe('M4: a DAO is weak under --wait-floor when its hold-up is shorter or did not read', () => {
  it('grades', () => {
    for (const hold of [0, 1, 3599]) expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: key('treasury'), holdUpSeconds: hold, votingSeconds: 1 }), 3600)).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: key('treasury'), holdUpSeconds: null }), 3600)).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: key('treasury'), holdUpSeconds: 3600 }), 3600)).toBe(false);
    // No floor: a DAO with a wait is not weak by itself; with no wait, or a wait that did not read, it is (grant break g4).
    expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: key('treasury'), holdUpSeconds: 1 }), 0)).toBe(false);
    expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: key('treasury'), holdUpSeconds: 0 }), 0)).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'dao_pda', address: key('treasury'), holdUpSeconds: null }), 0)).toBe(true);
  });

  it('check program --fail-on-weak --wait-floor 3600 on a one-member realm with no hold-up: weak, exit 1', async () => {
    const governance = key('one-person-governance');
    const treasury = findProgramAddress([Buffer.from('native-treasury'), keyBytes(governance)], GOV).address;
    const prog = key('dao-program');
    const pd = key('dao-programdata');
    const govBytes = Buffer.concat([u8(18), keyBytes(key('realm')), keyBytes(key('seed')), u32(0), u8(0), u8(1), u64(1), u32(0), u32(1)]);
    const r = await cli(['check', 'program', prog, '--fail-on-weak', '--wait-floor', '3600'], {
      getAccountInfo: ([a]) => (a === prog ? accountInfo(LOADER, Buffer.concat([u32(2), keyBytes(pd)]), true) : a === pd ? accountInfo(LOADER, Buffer.concat([u32(3), u64(123), u8(1), keyBytes(treasury)])) : a === governance ? accountInfo(GOV, govBytes) : a in governanceProgram(GOV) ? accountInfo(...governanceProgram(GOV)[a]!) : none),
      getSignaturesForAddress: () => [{ signature: sig('create-treasury'), slot: 5, blockTime: 1, err: null }],
      getTransaction: () => txJson({ instructions: [{ program: GOV, accounts: [key('realm'), governance, treasury], data: Buffer.from([25]) }] }),
    });
    expect(r.out.find((l) => l.startsWith('CONTROL '))).toMatch(/Who can vote and how many votes it needs were not read, so it counts as weak\./);
    expect(r.out.find((l) => l.startsWith('CHECK program'))).toMatch(/1 weak/);
    expect(r.code).toBe(1);
  });
});

describe('M5, L6: pack verify checks pack.json against the signed files, and its edges', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });
  const { privateKey } = generateKeyPairSync('ed25519');
  const operator = createPublicKey(privateKey);
  const snapshots = [
    { method: 'getTransaction', params: ['SIG-A', { encoding: 'json' }], readUtc: '2026-12-18T10:00:00Z', body: '{"jsonrpc":"2.0","result":{"slot":1},"id":1}' },
    { method: 'getAccountInfo', params: ['ADDR-B'], readUtc: '2026-12-18T10:00:01Z', body: '{"jsonrpc":"2.0","result":{"value":null},"id":1}' },
  ];
  const fresh = (): string => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'ffw-check3-'));
    dirs.push(base);
    const dir = path.join(base, 'pack');
    writePack({ dir, snapshots: snapshots as never, lines: ['INCIDENT X done'], key: privateKey, nodeLabel: 'node', toolVersion: '0.1.7', now: () => new Date('2026-12-18T10:00:00Z') });
    return dir;
  };
  const edit = (dir: string, f: (doc: any) => void): void => {
    const pj = path.join(dir, 'pack.json');
    const doc = JSON.parse(readFileSync(pj, 'utf8'));
    f(doc);
    writeFileSync(pj, JSON.stringify(doc, null, 2));
  };

  it('M5: an untouched pack passes and names the unsigned fields', () => {
    const v = verifyPack(fresh(), operator);
    expect(v.ok).toBe(true);
    expect(v.lines).toContain('UNSIGNED pack.json pack.createdUtc, pack.tool, custody.signedUtc and incident (the signature covers MANIFEST.sha256 and the files it names)');
  });

  it('M5: a made-up transfer, a relabelled snapshot, a dropped snapshot: each fails', () => {
    const cases: ((d: any) => void)[] = [
      (d) => void (d.transfers = [{ burn: { status: 'read', burner: 'SOMEONE-ELSE' } }]),
      (d) => void (d.rpcSnapshots[0].method = 'getAccountInfo'),
      (d) => void (d.rpcSnapshots[0].params = ['ANOTHER-ADDRESS']),
      (d) => void (d.rpcSnapshots[0].readUtc = '2020-01-01T00:00:00Z'),
      (d) => void (d.rpcSnapshots[0].nodeLabel = 'another node'),
      (d) => void d.rpcSnapshots.pop(),
    ];
    for (const c of cases) {
      const dir = fresh();
      edit(dir, c);
      const v = verifyPack(dir, operator);
      expect(v.ok, String(c)).toBe(false);
      expect(v.lines.at(-1)).toMatch(/^VERIFY FAILED/);
    }
  });

  it('L6a: a manifest line naming a folder is a problem (exit 1), never a thrown error', () => {
    const dir = fresh();
    appendFileSync(path.join(dir, 'MANIFEST.sha256'), `${'0'.repeat(64)}  rpc\n`);
    const v = verifyPack(dir, operator);
    expect(v.lines).toContain('NOT-A-FILE rpc');
    expect(v.ok).toBe(false);
  });

  it('L6b: an added empty folder is EXTRA', () => {
    const dir = fresh();
    mkdirSync(path.join(dir, 'added-folder'));
    const v = verifyPack(dir, operator);
    expect(v.lines).toContain('EXTRA added-folder/');
    expect(v.ok).toBe(false);
  });

  it('L6c: without --public-key, a pack re-signed by a stranger says the key was not checked', () => {
    const dir = fresh();
    const stranger = generateKeyPairSync('ed25519').privateKey;
    writeFileSync(path.join(dir, 'output.txt'), 'INCIDENT X done\nALERT made up\n');
    const names = ['output.txt', 'rpc/0001-getTransaction.json', 'rpc/0002-getAccountInfo.json', 'rpc/index.json'];
    const entries = names.map((p) => ({ path: p, sha256: createHash('sha256').update(readFileSync(path.join(dir, p))).digest('hex'), bytes: statSync(path.join(dir, p)).size }));
    const manifest = Buffer.from(entries.map((e) => `${e.sha256}  ${e.path}\n`).join(''));
    writeFileSync(path.join(dir, 'MANIFEST.sha256'), manifest);
    edit(dir, (d) => {
      d.manifest.files = entries;
      d.custody.publicKey = createPublicKey(stranger).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
      d.custody.signature = sign(null, manifest, stranger).toString('base64');
    });
    expect(verifyPack(dir, null).lines.at(-1)).toBe('VERIFY ok files=4 (the key was not checked: it came from the pack)');
    expect(verifyPack(dir, operator).ok).toBe(false);
  });
});

describe('M6: one balance at or above 2^53 lamports no longer switches the outflow rule off', () => {
  const wallet = key('wallet');
  const thief = key('thief');
  const whale = key('whale');
  const drain = (whaleLamports: number, walletPre = 2_000_000_000_000) => {
    const raw = txJson({ signers: [wallet], instructions: [{ program: PROGRAMS.system, accounts: [wallet, thief], data: Buffer.concat([u32(2), u64(1_000_000_000_000n)]) }, { program: key('noop'), accounts: [whale], data: Buffer.from([0]) }] });
    const keys = (raw.transaction as any).message.accountKeys as string[];
    (raw.meta as any) = { ...(raw.meta as object), fee: 5000, preBalances: keys.map((k) => (k === wallet ? walletPre : k === whale ? whaleLamports : 1)), postBalances: keys.map((k) => (k === wallet ? walletPre - 1_000_000_005_000 : k === thief ? 1_000_000_000_001 : k === whale ? whaleLamports : 1)), preTokenBalances: [], postTokenBalances: [] };
    return readTransaction(sig('drain'), JSON.parse(JSON.stringify(raw)));
  };
  it('a whale at 2^53 lamports elsewhere in the transaction: SA-210 still fires with the amount', () => {
    expect(walletEvents(wallet, drain(9007199254740992)).map((e) => `${e.alertId} ${e.fields.asset} ${e.fields.amount}`)).toEqual(['SA-210 SOL 1000']);
  });
  it('the wallet itself at 2^53 lamports or more: SA-210 with amount not-read, never silence', () => {
    expect(walletEvents(wallet, drain(1, 9007199254740994)).map((e) => `${e.alertId} ${e.fields.asset} ${e.fields.amount}`)).toEqual(['SA-210 SOL not-read']);
  });
  it('balances the node sent in another shape: SA-210 with amount not-read for a wallet the transaction names', () => {
    const raw = txJson({ signers: [wallet], instructions: [{ program: PROGRAMS.system, accounts: [wallet, thief], data: Buffer.concat([u32(2), u64(5n)]) }], meta: { fee: 5000, preBalances: 'oops', postBalances: [] } });
    expect(walletEvents(wallet, readTransaction(sig('odd'), raw)).map((e) => `${e.alertId} ${e.fields.asset} ${e.fields.amount}`)).toEqual(['SA-210 balances not-read']);
  });
});

describe('L1 to L4, L7, L8, L12', () => {
  it('L1: replay cctp includes the second named by --to, as replay window does', async () => {
    const base = Date.parse('2026-04-01T16:00:00Z') / 1000;
    const timeOf = (slot: number) => base + Math.floor(slot / 2);
    const first = (slot: number) => sig(`first-of-${slot}`);
    const slotOfFirst = new Map<string, number>();
    for (let s = 0; s <= 7200; s += 1) slotOfFirst.set(first(s), s);
    const burns = [3598, 3600, 3601].map((slot) => ({ signature: sig(`burn-${slot}`), slot, blockTime: timeOf(slot), err: null }));
    const bySig = new Map(burns.map((b) => [b.signature, b]));
    const r = await cli(['replay', 'cctp', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T16:30:00Z'], {
      getFirstAvailableBlock: () => 0,
      getSlot: () => 7200,
      getBlockTime: ([slot]) => timeOf(slot),
      getBlock: ([slot]) => ({ signatures: [first(slot)], blockTime: timeOf(slot) }),
      getSignaturesForAddress: ([addr, o]) => {
        if (addr !== TMM_V2) return [{ signature: sig('v1-old'), slot: 0, blockTime: base - 5, err: null }];
        const cut = o.before === undefined ? Infinity : slotOfFirst.get(o.before)!;
        return [...burns.filter((b) => b.slot < cut).reverse(), { signature: sig('v2-old'), slot: 0, blockTime: base - 5, err: null }];
      },
      getTransaction: ([s]) => txJson({ slot: bySig.get(s)!.slot, blockTime: bySig.get(s)!.blockTime, instructions: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }] }),
    });
    expect(r.out.filter((l) => l.startsWith('BURN '))).toHaveLength(3);
    expect(r.code).toBe(0);
  });

  it('L2: a listed row with no block time makes the window UNTIMED, never complete', async () => {
    const rows = [{ signature: sig('a'), slot: 9, blockTime: null, err: null }, { signature: sig('b'), slot: 8, blockTime: 150, err: null }, { signature: sig('c'), slot: 1, blockTime: 50, err: null }];
    const w = await windowOf(async () => rows, key('addr'), 100, 200, 5);
    expect(w.rows).toHaveLength(1);
    expect(w.status).toBe('UNTIMED');
  });

  it('L3: dates that do not exist are refused', () => {
    for (const v of ['2026-02-30T00:00:00Z', '2026-04-31T00:00:00Z', '2026-04-01T24:00:00Z', '2026-13-01T00:00:00Z', '2026-04-01T12:60:00Z']) expect(() => utcSeconds(v, '--from')).toThrow(/takes a UTC time/);
    expect(utcSeconds('2028-02-29T00:00:00Z', '--from')).toBe(Date.parse('2028-02-29T00:00:00Z') / 1000);
  });

  it('L4: check node does not pass on an empty block', async () => {
    const out: string[] = [];
    const code = await checkNode({ rpc: async (m) => (m === 'getSlot' ? 1000 : { transactions: [] }), say: (l) => out.push(l) });
    expect(out.some((l) => l.startsWith('CHECK node: read'))).toBe(false);
    expect(code).toBe(2);
  });

  it('L7: a node error that repeats the URL path without the scheme is scrubbed', async () => {
    const r = await cli(['check', 'multisig', key('proposal')], { getAccountInfo: () => ({ __raw: { jsonrpc: '2.0', id: 1, error: { code: -32052, message: 'API key SECRETKEY is not allowed to access method (stub.invalid/SECRETKEY)' } } }) });
    expect(r.out.join('\n')).not.toMatch(/SECRETKEY|stub\.invalid/);
    expect(r.code).toBe(2);
  });

  it('L8: inner instructions the node did not record are said and counted as not read', async () => {
    const outer = { program: key('router-program'), accounts: [key('user')], data: Buffer.from([1]) };
    const raw = txJson({ instructions: [outer], inner: { 0: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }] } });
    (raw.meta as any).innerInstructions = null;
    expect(readTransaction('s', raw).innerUnread).toBe(true);
    const r = await cli(['replay', 'cctp', '--sigs', sig('one')], { getTransaction: () => raw });
    expect(r.out).toContain(`INNER-NOT-READ sig=${sig('one')} the node did not record this transaction's inner instructions, so what other programs did in it is not judged`);
    expect(r.code).toBe(2);
  });

  it('L11: a burn of a mint that is not USDC prints the mint', () => {
    const accounts = Array.from({ length: 18 }, (_, i) => (i === 10 ? key('other-mint') : key(`acct${i}`)));
    const b = decodeBurn({ programId: TMM_V2, accounts, data: Buffer.concat([DEPOSIT_FOR_BURN_DISC, burnData.subarray(8)]) })!;
    expect(burnLine('t', 's', b)).toMatch(new RegExp(` mint=${key('other-mint')} \\(not USDC; `));
  });

  it('L12: --also= with nothing after it is refused', async () => {
    const r = await cli(['replay', 'window', '--program', key('p'), '--also=', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'], { getAccountInfo: () => none });
    expect(r.out[0]).toBe('error: --also takes 1 to 20 addresses, comma separated');
    expect(r.code).toBe(2);
  });
});

describe('L9: replay incident prints what the rules could not read, never drops it', () => {
  it('a watched multisig proposal that does not decode is a MALFORMED line', async () => {
    const { replayIncident } = await import('../src/commands/incident');
    const multisig = key('l9-multisig');
    const bad = Buffer.concat([disc('global:vault_transaction_create'), u8(0), u8(0), u32(200), Buffer.alloc(3)]);
    const s = sig('l9');
    const out: string[] = [];
    const ok = await replayIncident(
      { id: 'L9', slug: 'l9', name: 'l9', kind: 'rules', attack: 'a', signatures: [{ label: 'a', sig: s }], watch: { wallets: [], programs: [], mints: [], multisigs: [multisig], councilKeys: [] }, windows: [] },
      { rpc: async (m) => (m === 'getTransaction' ? txJson({ instructions: [{ program: PROGRAMS.squadsV4, accounts: [multisig, key('t'), key('c'), key('p'), PROGRAMS.system], data: bad }] }) : null), say: (l) => out.push(l), maxTx: 10 },
    );
    expect(out.some((l) => l.startsWith(`MALFORMED L9 sig=${s} program=${PROGRAMS.squadsV4} `))).toBe(true);
    // ... and the transaction is then not read whole (grant break g2 sibling).
    expect(ok).toBe(false);
  });
});
