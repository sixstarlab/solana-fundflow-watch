// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The grant thread's break pass on the bug hunt fix (head d1736707, 2026-12-18). Each case is one attempt to make the
// fixed tool end as if it had read something it did not. A case that is red here is a hole left open.
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TMM_V2 } from '../src/cctp';
import { run } from '../src/cli';
import { replayCctp } from '../src/commands/cctp';
import { PROGRAMS } from '../src/decode';
import { findProgramAddress } from '../src/curve';
import { verifyPack, writePack } from '../src/pack';
import { type FetchLike, readOnlyRpc } from '../src/rpc';
import { GOV, LOADER } from './fixtures/accounts';
import { disc, key, keyBytes, sig, txJson, u32, u64 } from './helpers';

const u8 = (n: number): Buffer => Buffer.from([n]);
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const none = { context: { slot: 1 }, value: null };
const accountInfo = (owner: string, bytes: Uint8Array, executable = false) => ({ context: { slot: 1 }, value: { owner, executable, lamports: 1, data: [Buffer.from(bytes).toString('base64'), 'base64'] } });
type Handlers = Record<string, (params: any[]) => unknown>;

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
const windowChain = (tx: () => unknown, listed = sig('one')): Handlers => ({
  getFirstAvailableBlock: () => 0,
  getSlot: () => 100,
  getBlockTime: ([slot]) => Date.parse('2026-04-01T15:00:00Z') / 1000 + slot * 100,
  getBlock: () => ({ signatures: [sig('block-first')], blockTime: 1 }),
  getSignaturesForAddress: ([addr]) => (addr === TMM_V2 ? [{ signature: listed, slot: 50, blockTime: T, err: null }, { signature: sig('old'), slot: 1, blockTime: T - 99999, err: null }] : [{ signature: sig('old1'), slot: 1, blockTime: T - 99999, err: null }]),
  getTransaction: () => tx(),
});
const WINDOW = ['replay', 'cctp', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'];

describe('g1: a transaction counted as not read is not kept as done in --state', () => {
  it('inner instructions not recorded: the next run with the same state must not end clean', async () => {
    const outer = { program: key('router-program'), accounts: [key('user')], data: Buffer.from([1]) };
    const raw = txJson({ blockTime: T, instructions: [outer], inner: { 0: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }] } });
    (raw.meta as any).innerInstructions = null;
    let saved: string | null = null;
    const h = windowChain(() => raw);
    const rpc = async (m: string, p: readonly unknown[]) => h[m]!(p as any[]);
    const a = { mode: 'window' as const, from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', minUsdc: 1000000, maxTx: 12000, limit: 100, iris: 0, sigs: [] };
    const state = { load: () => saved, save: (x: string) => void (saved = x) };
    const first = await replayCctp(a, { rpc, fetch: null as unknown as FetchLike, say: () => {}, state });
    expect(first.notRead).toBe(1);
    const out: string[] = [];
    const second = await replayCctp(a, { rpc, fetch: null as unknown as FetchLike, say: (l) => out.push(l), state });
    // The same node, the same answer: the window is still not read whole.
    expect(second.notRead).toBeGreaterThan(0);
    expect(out.find((l) => l.startsWith('READ '))).toMatch(/NOT complete/);
  });
});

describe('g2: a burn in the window that does not decode leaves the window not complete', () => {
  it('a V2 burn too short to read: MALFORMED, and the run does not exit 0', async () => {
    const short = Buffer.concat([disc('global:deposit_for_burn'), u64(2_000_000_000_000n)]);
    const r = await cli(WINDOW, windowChain(() => txJson({ blockTime: T, instructions: [{ program: TMM_V2, accounts: v2Accounts, data: short }] })));
    expect(r.out.some((l) => l.startsWith('MALFORMED '))).toBe(true);
    expect(r.code).not.toBe(0);
  });
});

describe('g3: a listing answer that is not a list is not an empty window', () => {
  it('replay cctp window: getSignaturesForAddress answers an object: the run does not exit 0', async () => {
    const h = windowChain(() => null);
    h.getSignaturesForAddress = () => ({ oops: true });
    const r = await cli(WINDOW, h);
    expect(r.code).not.toBe(0);
  });
});

describe('g4: a one-member DAO with no hold-up, at the default floor', () => {
  it('check program --fail-on-weak with no --wait-floor: the voters were not read and there is no wait, so it is weak', async () => {
    const governance = key('one-person-governance');
    const treasury = findProgramAddress([Buffer.from('native-treasury'), keyBytes(governance)], GOV).address;
    const prog = key('dao-program');
    const pd = key('dao-programdata');
    const govBytes = Buffer.concat([u8(18), keyBytes(key('realm')), keyBytes(key('seed')), u32(0), u8(0), u8(1), u64(1), u32(0), u32(1)]);
    const r = await cli(['check', 'program', prog, '--fail-on-weak'], {
      getAccountInfo: ([a]) => (a === prog ? accountInfo(LOADER, Buffer.concat([u32(2), keyBytes(pd)]), true) : a === pd ? accountInfo(LOADER, Buffer.concat([u32(3), u64(123), u8(1), keyBytes(treasury)])) : a === governance ? accountInfo(GOV, govBytes) : none),
      getSignaturesForAddress: () => [{ signature: sig('create-treasury'), slot: 5, blockTime: 1, err: null }],
      getTransaction: () => txJson({ instructions: [{ program: GOV, accounts: [key('realm'), governance, treasury], data: Buffer.from([25]) }] }),
    });
    expect(r.out.find((l) => l.startsWith('CHECK program'))).toMatch(/1 weak/);
    expect(r.code).toBe(1);
  });
});

describe('g5: pack.json fields that nothing names', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });
  it('a made-up top-level field ("conclusion") is a problem, or is named as unsigned', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const operator = createPublicKey(privateKey);
    const base = mkdtempSync(path.join(os.tmpdir(), 'ffw-grant-break-'));
    dirs.push(base);
    const dir = path.join(base, 'pack');
    const snapshots = [{ method: 'getTransaction', params: ['SIG-A', { encoding: 'json' }], readUtc: '2026-12-18T10:00:00Z', body: '{"jsonrpc":"2.0","result":{"slot":1},"id":1}' }];
    writePack({ dir, snapshots: snapshots as never, lines: ['INCIDENT X done'], key: privateKey, nodeLabel: 'node', toolVersion: '0.1.7', now: () => new Date('2026-12-18T10:00:00Z') });
    const pj = path.join(dir, 'pack.json');
    const doc = JSON.parse(readFileSync(pj, 'utf8'));
    doc.conclusion = 'The funds went to the address of an innocent third party.';
    writeFileSync(pj, JSON.stringify(doc, null, 2));
    const lines: string[] = [];
    const v = verifyPack(dir, { publicKey: operator, say: (l: string) => lines.push(l) } as never) as unknown as { ok: boolean };
    const named = lines.some((l) => /conclusion/.test(l));
    expect(v.ok === false || named).toBe(true);
  });
});

describe('g7: an incident window cut at the transaction cap is not read whole', () => {
  it('three transactions in the window, a cap of one: READ says CAP, so the incident must not end "done"', async () => {
    const { replayIncident } = await import('../src/commands/incident');
    const wallet = key('capped-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const inc = {
      id: 'T7',
      slug: 'capped',
      name: 'A made-up case',
      kind: 'rules' as const,
      attack: 'attack',
      signatures: [],
      watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
      windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z' }],
    };
    const h: Handlers = {
      getSignaturesForAddress: () => [
        { signature: sig('c3'), slot: 3, blockTime: at + 2, err: null },
        { signature: sig('c2'), slot: 2, blockTime: at + 1, err: null },
        { signature: sig('c1'), slot: 1, blockTime: at, err: null },
        { signature: sig('before'), slot: 0, blockTime: at - 999999, err: null },
      ],
      getTransaction: () => txJson({ blockTime: at, instructions: [{ program: key('some-program'), accounts: [key('x')], data: Buffer.from([1]) }] }),
    };
    const out: string[] = [];
    const ok = await replayIncident(inc as never, { rpc: async (m: string, p: readonly unknown[]) => h[m]!(p as any[]), say: (l) => out.push(l), maxTx: 1 });
    expect(out.some((l) => l.startsWith('READ T7 ') && l.endsWith(' CAP'))).toBe(true);
    expect(ok).toBe(false);
    expect(out).not.toContain('INCIDENT T7 done');
  });
});

describe('g6: balances that did not read earn no alert time in an incident replay', () => {
  it('replay incident loopscale, every listed transaction with balances in another shape: not "done"', async () => {
    const wallet = '3uxNepDbmkDNq6JhRja5Z8QwbTrfmkKP8AKZV5chYDGG';
    const prog = '1oopBoJG58DgkUVKkEzKgyG9dvRmpgeEm1AVjoHkF78';
    const when = Date.parse('2025-04-26T10:00:00Z') / 1000;
    const r = await cli(['replay', 'incident', 'loopscale'], {
      getAccountInfo: ([a]) => (a === prog ? accountInfo(LOADER, Buffer.concat([u32(2), keyBytes(key('pd'))]), true) : none),
      getSignaturesForAddress: () => [{ signature: sig('old'), slot: 1, blockTime: 1, err: null }],
      getTransaction: () => txJson({ blockTime: when, signers: [wallet], instructions: [{ program: PROGRAMS.system, accounts: [wallet, key('thief')], data: Buffer.concat([u32(2), u64(5n)]) }], meta: { fee: 5000, preBalances: 'oops', postBalances: [] } }),
    });
    const first = r.out.find((l) => l.startsWith('FIRST R4')) ?? '';
    // Either no alert is credited, or the incident says it was not read.
    expect(/ alerts=0 /.test(first) || !r.out.includes('INCIDENT R4 done')).toBe(true);
  });
});
