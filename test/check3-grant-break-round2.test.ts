// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The grant thread's second break pass (head 6cb52c9b, 2026-12-18): attacks on the fix of the first break pass.
import { describe, expect, it } from 'vitest';
import { TMM_V2 } from '../src/cctp';
import { replayCctp } from '../src/commands/cctp';
import { replayIncident } from '../src/commands/incident';
import type { FetchLike } from '../src/rpc';
import { disc, key, sig, txJson, u32, u64 } from './helpers';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
type Handlers = Record<string, (params: any[]) => unknown>;
const burnData = Buffer.concat([disc('global:deposit_for_burn'), u64(2_000_000_000_000n), u32(0), Buffer.alloc(12), Buffer.alloc(20, 0xcd), Buffer.alloc(32), u64(0), u32(2000)]);
const v2Accounts = Array.from({ length: 18 }, (_, i) => (i === 10 ? USDC_MINT : key(`acct${i}`)));
const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
const windowChain = (tx: () => unknown): Handlers => ({
  getFirstAvailableBlock: () => 0,
  getSlot: () => 100,
  getBlockTime: ([slot]) => Date.parse('2026-04-01T15:00:00Z') / 1000 + slot * 100,
  getBlock: () => ({ signatures: [sig('block-first')], blockTime: 1 }),
  getSignaturesForAddress: ([addr]) => (addr === TMM_V2 ? [{ signature: sig('one'), slot: 50, blockTime: T, err: null }, { signature: sig('old'), slot: 1, blockTime: T - 99999, err: null }] : [{ signature: sig('old1'), slot: 1, blockTime: T - 99999, err: null }]),
  getTransaction: () => tx(),
});
const args = { mode: 'window' as const, from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', minUsdc: 1000000, maxTx: 12000, limit: 100, iris: 0, sigs: [] };

describe('g9: two burns in one transaction that print the same line are two burns', () => {
  it('a transaction with two identical deposit_for_burn instructions: both are counted', async () => {
    const one = { program: TMM_V2, accounts: v2Accounts, data: burnData };
    const h = windowChain(() => txJson({ blockTime: T, instructions: [one, one] }));
    const out: string[] = [];
    const got = await replayCctp(args, { rpc: async (m: string, p: readonly unknown[]) => h[m]!(p as any[]), fetch: null as unknown as FetchLike, say: (l) => out.push(l) });
    expect(out.filter((l) => l.startsWith('BURN '))).toHaveLength(2);
    expect(got).toHaveLength(2);
  });
});

describe('g8 (note): a window whose start reads but whose listing comes back empty', () => {
  it('the wallet has listed transactions in the window, yet the listing from the start point is empty: not "done"', async () => {
    const wallet = key('quiet-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const inc = {
      id: 'T8',
      slug: 'empty',
      name: 'A made-up case',
      kind: 'rules' as const,
      attack: 'attack',
      signatures: [{ label: 'attack', sig: sig('attack') }],
      watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
      windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z', before: sig('start') }],
    };
    const h: Handlers = {
      getSignaturesForAddress: () => [],
      // The listed attack transaction is signed by the wallet inside the window, so a listing of the wallet that holds
      // nothing in that window contradicts what the run itself just read.
      getTransaction: ([s]) => (s === sig('start') ? txJson({ blockTime: at + 999999, instructions: [] }) : txJson({ blockTime: at, signer: wallet, instructions: [{ program: key('some-program'), accounts: [wallet], data: Buffer.from([1]) }] })),
    };
    const out: string[] = [];
    const ok = await replayIncident(inc as never, { rpc: async (m: string, p: readonly unknown[]) => h[m]!(p as any[]), say: (l) => out.push(l), maxTx: 10 });
    expect(out.some((l) => l.startsWith('READ T8 ') && l.endsWith(' EMPTY'))).toBe(true);
    expect(ok).toBe(false);
  });
});
