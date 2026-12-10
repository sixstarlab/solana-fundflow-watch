// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { type FetchLike, READ_METHODS, post, readOnlyRpc, rpcUrl, scrub, utcSeconds, windowOf } from '../src/rpc';
import { fakeRpc } from './helpers';

const noWait = async (): Promise<void> => {};

describe('read-only RPC', () => {
  it('holds read methods only', () => {
    for (const m of READ_METHODS) expect(m).toMatch(/^get[A-Z]/);
    for (const m of ['sendTransaction', 'simulateTransaction', 'requestAirdrop', 'sendRawTransaction']) expect(READ_METHODS).not.toContain(m);
  });

  it('refuses a sending method before any request leaves', async () => {
    let called = 0;
    const f: FetchLike = async () => {
      called += 1;
      throw new Error('must not be called');
    };
    await expect(post('https://node.invalid', f, 'sendTransaction', ['x'])).rejects.toThrow(/refused: sendTransaction is not a read method/);
    await expect(readOnlyRpc('https://node.invalid', f, 0, 3, noWait)('simulateTransaction', [])).rejects.toThrow(/refused/);
    expect(called).toBe(0);
  });

  it('never prints the node URL in an error, which may carry a key', async () => {
    const url = 'https://node.invalid/?k=abc123';
    const f: FetchLike = async (u) => {
      throw new Error(`connect failed to ${u}`);
    };
    const err = await readOnlyRpc(url, f, 0, 1, noWait)('getSlot', []).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain('abc123');
    expect(scrub(`x ${url} y`)).toBe('x [url] y');
  });

  it('passes the node error code through', async () => {
    const f: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ error: { code: -32015, message: 'Transaction version (1) is not supported' } }), text: async () => '' });
    await expect(post('https://node.invalid', f, 'getTransaction', [])).rejects.toThrow(/-32015/);
  });

  it('takes https URLs only', () => {
    expect(rpcUrl('https://api.mainnet-beta.solana.com')).toBe('https://api.mainnet-beta.solana.com');
    expect(() => rpcUrl('http://api.mainnet-beta.solana.com')).toThrow();
    expect(() => rpcUrl('api.mainnet-beta.solana.com')).toThrow();
  });

  it('takes whole UTC seconds only', () => {
    expect(utcSeconds('2026-04-01T16:00:00Z', '--from')).toBe(1775059200);
    expect(() => utcSeconds('2026-04-01 16:00', '--from')).toThrow();
    expect(() => utcSeconds('2026-04-01T16:00:00.5Z', '--from')).toThrow();
  });
});

describe('windowOf', () => {
  const row = (s: string, t: number) => ({ signature: s, slot: t, blockTime: t, err: null });
  it('is complete once the listing passes the window start', async () => {
    const rpc = fakeRpc({ getSignaturesForAddress: () => [row('c', 300), row('b', 200), row('a', 50)] });
    const w = await windowOf(rpc, 'x', 100, 250, 10);
    expect(w.status).toBe('complete');
    expect(w.rows.map((r) => r.signature)).toEqual(['b']);
  });
  it('says ENDED when history runs out before the window start, never complete', async () => {
    const rpc = fakeRpc({ getSignaturesForAddress: () => [row('b', 200)] });
    expect((await windowOf(rpc, 'x', 100, 250, 10)).status).toBe('ENDED');
  });
  it('says EMPTY when there is no history at all', async () => {
    const rpc = fakeRpc({ getSignaturesForAddress: () => [] });
    expect((await windowOf(rpc, 'x', 100, 250, 10)).status).toBe('EMPTY');
  });
  it('says PARTIAL when it stops at the page cap', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => row(`s${i}`, 240));
    const rpc = fakeRpc({ getSignaturesForAddress: () => page });
    expect((await windowOf(rpc, 'x', 100, 250, 2)).status).toBe('PARTIAL');
  });
});
