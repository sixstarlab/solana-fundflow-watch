// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The builder's sibling sweep after the grant thread's break pass on d1736707 (2026-12-18): every other place where a count,
// a status or an exit code decides "read whole", each tried the same way the grant thread tried its seven cases.
import { describe, expect, it } from 'vitest';
import { TMM_V2 } from '../src/cctp';
import { replayCctp } from '../src/commands/cctp';
import { signaturesToRead } from '../src/commands/program';
import { accountBytes, type FetchLike, scrubFor, windowOf } from '../src/rpc';
import { disc, key, sig, txJson, u32, u64 } from './helpers';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const rpcOf = (h: Record<string, (p: any[]) => unknown>) => async (m: string, p: readonly unknown[]) => h[m]!(p as any[]);

describe('g3 siblings: an answer not in the shape did not read', () => {
  it('accountBytes: value null is "no account"; no value, or a value not in the shape, throws', async () => {
    await expect(accountBytes(rpcOf({ getAccountInfo: () => ({ context: { slot: 1 }, value: null }) }), key('a'))).resolves.toBeNull();
    await expect(accountBytes(rpcOf({ getAccountInfo: () => null }), key('a'))).rejects.toThrow(/answered no value/);
    await expect(accountBytes(rpcOf({ getAccountInfo: () => ({ oops: 1 }) }), key('a'))).rejects.toThrow(/answered no value/);
    await expect(accountBytes(rpcOf({ getAccountInfo: () => ({ context: { slot: 1 }, value: { owner: 5 } }) }), key('a'))).rejects.toThrow(/not in the expected shape/);
  });

  it('windowOf: a second page that is not a list is not ENDED', async () => {
    let n = 0;
    const page = Array.from({ length: 1000 }, (_, i) => ({ signature: sig(`p${i}`), slot: 10, blockTime: 2000, err: null }));
    const rpc = rpcOf({ getSignaturesForAddress: () => (n++ === 0 ? page : { oops: true }) });
    await expect(windowOf(rpc, key('a'), 1000, 3000, 10)).rejects.toThrow(/answered no list/);
  });

  it('check program: a signature list with a row not in the shape is not a shorter list', () => {
    expect(() => signaturesToRead([{ signature: sig('a'), err: null }, { nope: 1 }])).toThrow(/not in the expected shape/);
    expect(signaturesToRead([{ signature: sig('a'), err: null }])).toEqual([sig('a')]);
  });
});

describe('g1, g2 siblings: replay cctp --state', () => {
  const burnData = Buffer.concat([disc('global:deposit_for_burn'), u64(2_000_000_000_000n), u32(0), Buffer.alloc(12), Buffer.alloc(20, 0xcd), Buffer.alloc(32), u64(0), u32(2000)]);
  const shortBurn = Buffer.concat([disc('global:deposit_for_burn'), u64(2_000_000_000_000n)]);
  const v2Accounts = Array.from({ length: 18 }, (_, i) => (i === 10 ? USDC_MINT : key(`acct${i}`)));
  const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
  const h = {
    getFirstAvailableBlock: () => 0,
    getSlot: () => 100,
    getBlockTime: ([slot]: any[]) => Date.parse('2026-04-01T15:00:00Z') / 1000 + slot * 100,
    getBlock: () => ({ signatures: [sig('block-first')], blockTime: 1 }),
    getSignaturesForAddress: ([addr]: any[]) => (addr === TMM_V2 ? [{ signature: sig('one'), slot: 50, blockTime: T, err: null }, { signature: sig('old'), slot: 1, blockTime: T - 99999, err: null }] : [{ signature: sig('old1'), slot: 1, blockTime: T - 99999, err: null }]),
    // One good burn and one that does not decode, in the same transaction.
    getTransaction: () => txJson({ blockTime: T, instructions: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }, { program: TMM_V2, accounts: v2Accounts, data: shortBurn }] }),
  };
  const a = { mode: 'window' as const, from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', minUsdc: 1000000, maxTx: 12000, limit: 100, iris: 0, sigs: [] };

  it('a transaction with one good burn and one malformed: not read on every run, its burn printed once, malformed not counted twice', async () => {
    let saved: string | null = null;
    const state = { load: () => saved, save: (x: string) => void (saved = x) };
    const first: string[] = [];
    const r1 = await replayCctp(a, { rpc: rpcOf(h), fetch: null as unknown as FetchLike, say: (l) => first.push(l), state });
    expect(r1.notRead).toBe(1);
    expect(first.filter((l) => l.startsWith('BURN '))).toHaveLength(1);
    expect(first.find((l) => l.startsWith('READ '))).toMatch(/not-read=1, window NOT complete/);
    const second: string[] = [];
    const r2 = await replayCctp(a, { rpc: rpcOf(h), fetch: null as unknown as FetchLike, say: (l) => second.push(l), state });
    expect(r2.notRead).toBe(1);
    expect(r2).toHaveLength(1);
    expect(second.filter((l) => l.startsWith('BURN '))).toHaveLength(1);
    expect(second.find((l) => l.startsWith('MEASURE '))).toMatch(/ malformed=1 /);
  });
});

describe('scrubFor: a short key in the URL', () => {
  it('a 3 to 5 character path part or query value standing alone is scrubbed; ordinary words are not', () => {
    const url = 'https://node.example/k9Z?token=ab12';
    const line = scrubFor(url, 'getSlot failed at https://node.example/k9Z?token=ab12 (k9Z, ab12) for the node');
    expect(line).not.toMatch(/k9Z|ab12|node\.example/);
    expect(line).toMatch(/ for the node$/);
  });
});

describe('F1: an incident window starts at its own end, and that start must read', () => {
  const wallet = key('start-wallet');
  const at = Date.parse('2025-04-26T10:00:00Z') / 1000;
  const inc = (before: string) => ({ id: 'S1', slug: 's1', name: 'start', kind: 'rules' as const, attack: 'a', signatures: [], watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] }, windows: [{ address: wallet, from: '2025-04-26T00:00:00Z', to: '2025-04-26T16:00:00Z', before }] });
  const run = async (before: string, beforeTime: number | null) => {
    const { replayIncident } = await import('../src/commands/incident');
    const asked: unknown[] = [];
    const out: string[] = [];
    const ok = await replayIncident(inc(before) as never, {
      rpc: rpcOf({
        getTransaction: ([s]) => (s === before ? (beforeTime === null ? null : txJson({ blockTime: beforeTime, instructions: [] })) : txJson({ blockTime: at, instructions: [] })),
        getSignaturesForAddress: ([, o]) => (asked.push(o), [{ signature: sig('in'), slot: 2, blockTime: at, err: null }, { signature: sig('older'), slot: 1, blockTime: at - 999999, err: null }]),
      }),
      say: (l) => out.push(l),
      maxTx: 10,
    });
    return { ok, out, asked };
  };
  it('the start reads and is after the window: the listing starts from it, and the incident is done', async () => {
    const r = await run(sig('start'), Date.parse('2025-04-26T16:00:01Z') / 1000);
    expect(r.out).toContain(`START S1 ${wallet} before=${sig('start')} time=2025-04-26T16:00:01Z`);
    expect((r.asked[0] as { before?: string }).before).toBe(sig('start'));
    expect(r.ok).toBe(true);
  });
  it('the start does not read: not read, no listing', async () => {
    const r = await run(sig('start'), null);
    expect(r.out).toContain(`START S1 ${wallet} before=${sig('start')} not read`);
    expect(r.asked).toHaveLength(0);
    expect(r.ok).toBe(false);
  });
  it('the start is inside the window: not read', async () => {
    const r = await run(sig('start'), Date.parse('2025-04-26T15:00:00Z') / 1000);
    expect(r.out.some((l) => l.startsWith(`START S1 ${wallet} before=${sig('start')} not read (its block time 2025-04-26T15:00:00Z is not after`))).toBe(true);
    expect(r.ok).toBe(false);
  });
});

describe('g8 sibling: the listing check only bites on a listed transaction that names the window address inside the window', () => {
  it('a listed transaction that does not name the address, or is outside the window, does not make the listing not read', async () => {
    const { replayIncident } = await import('../src/commands/incident');
    const wallet = key('g8-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const inc = { id: 'G8', slug: 'g8', name: 'g8', kind: 'rules' as const, attack: 'a', signatures: [{ label: 'a', sig: sig('a') }, { label: 'b', sig: sig('b') }], watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] }, windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z', before: sig('start') }] };
    const out: string[] = [];
    const ok = await replayIncident(inc as never, {
      rpc: rpcOf({
        getSignaturesForAddress: () => [],
        getTransaction: ([s]) => (s === sig('start') ? txJson({ blockTime: at + 999999, instructions: [] }) : s === sig('a') ? txJson({ blockTime: at, instructions: [{ program: key('p'), accounts: [key('other')], data: Buffer.from([1]) }] }) : txJson({ blockTime: at - 999999, signer: wallet, instructions: [{ program: key('p'), accounts: [wallet], data: Buffer.from([1]) }] })),
      }),
      say: (l) => out.push(l),
      maxTx: 10,
    });
    expect(out.some((l) => l.startsWith('LISTING '))).toBe(false);
    expect(ok).toBe(true);
  });
});

describe('g9 sibling: a resumed run prints a restored burn once and still counts a repeat in a new transaction', () => {
  it('state holds one burn of a transaction that was not read whole; the re-read prints nothing new for it', async () => {
    const burnData = Buffer.concat([disc('global:deposit_for_burn'), u64(2_000_000_000_000n), u32(0), Buffer.alloc(12), Buffer.alloc(20, 0xcd), Buffer.alloc(32), u64(0), u32(2000)]);
    const v2Accounts = Array.from({ length: 18 }, (_, i) => (i === 10 ? USDC_MINT : key(`acct${i}`)));
    const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
    const one = { program: TMM_V2, accounts: v2Accounts, data: burnData };
    const raw = txJson({ blockTime: T, instructions: [one, one] });
    (raw.meta as any).innerInstructions = null;
    const h = {
      getFirstAvailableBlock: () => 0,
      getSlot: () => 100,
      getBlockTime: ([slot]: any[]) => Date.parse('2026-04-01T15:00:00Z') / 1000 + slot * 100,
      getBlock: () => ({ signatures: [sig('block-first')], blockTime: 1 }),
      getSignaturesForAddress: ([addr]: any[]) => (addr === TMM_V2 ? [{ signature: sig('two'), slot: 50, blockTime: T, err: null }, { signature: sig('old'), slot: 1, blockTime: T - 99999, err: null }] : [{ signature: sig('old1'), slot: 1, blockTime: T - 99999, err: null }]),
      getTransaction: () => raw,
    };
    const a = { mode: 'window' as const, from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', minUsdc: 1000000, maxTx: 12000, limit: 100, iris: 0, sigs: [] };
    let saved: string | null = null;
    const state = { load: () => saved, save: (x: string) => void (saved = x) };
    const r1 = await replayCctp(a, { rpc: rpcOf(h), fetch: null as unknown as FetchLike, say: () => {}, state });
    expect(r1).toHaveLength(2);
    const second: string[] = [];
    const r2 = await replayCctp(a, { rpc: rpcOf(h), fetch: null as unknown as FetchLike, say: (l) => second.push(l), state });
    expect(r2).toHaveLength(2);
    expect(second.filter((l) => l.startsWith('BURN '))).toHaveLength(2);
    expect(r2.notRead).toBe(1);
  });
});
