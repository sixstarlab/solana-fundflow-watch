// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { NODE_BEHIND, NODE_SLOTS_TRIED, checkNode } from '../src/commands/node';
import { type FetchLike, MAX_TX_VERSION, RpcError, post, readOnlyRpc, refusedTxVersion } from '../src/rpc';
import { key } from './helpers';

/*
 * A node that refuses a transaction for its version (-32015) must never read as "nothing happened", and it must say so in
 * plain words. Mainnet has carried version 1 transactions since 2026-09-15; 45 percent of 8,559 transactions sampled on
 * 2026-12-18 were version 1. Version 2 below stands for the next format, which does not exist yet.
 */

const noWait = async (): Promise<void> => {};
const WORDS = (v: number): string => `Transaction version (${v}) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": ${v}`;

type Answer = { result: unknown } | { error: { code: number; message: string } };
/** A node that answers each call from `answer(method, params)`, and counts the calls. */
function node(answer: (method: string, params: unknown[]) => Answer): { fetch: FetchLike; calls: { method: string; params: unknown[] }[] } {
  const calls: { method: string; params: unknown[] }[] = [];
  const fetch: FetchLike = async (_u, init) => {
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    calls.push(body);
    const a = answer(body.method, body.params);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, ...a }), text: async () => '' };
  };
  return { fetch, calls };
}
const rpcOf = (f: FetchLike) => readOnlyRpc('https://node.invalid', f, 0, 5, noWait);
const block = (versions: unknown[]) => ({ blockTime: 1, transactions: versions.map((v) => (v === undefined ? { meta: null } : { version: v, meta: null })) });
const lines = (): { out: string[]; say: (l: string) => void } => {
  const out: string[] = [];
  return { out, say: (l) => out.push(l) };
};

describe('a refusal for the transaction version (rpc)', () => {
  it('r1: names the refused version in plain words and says the tool must be updated', async () => {
    const n = node(() => ({ error: { code: -32015, message: WORDS(2) } }));
    const e = (await post('https://node.invalid', n.fetch, 'getTransaction', []).catch((x: unknown) => x)) as RpcError;
    expect(e).toBeInstanceOf(RpcError);
    expect(e.txVersion).toBe(2);
    expect(e.code).toBe(-32015);
    expect(e.message).toBe(`getTransaction was refused a version 2 transaction: this tool reads up to version ${MAX_TX_VERSION}, so it cannot read it until solana-fundflow-watch is updated (node code -32015)`);
  });

  it('r2: the code without the words still counts, as the next version', () => {
    expect(refusedTxVersion(-32015, 'something else')).toBe(MAX_TX_VERSION + 1);
    expect(refusedTxVersion(-32015, undefined)).toBe(MAX_TX_VERSION + 1);
  });

  it('r3: the words under any other code are not a version refusal (no spoof from an ordinary error)', async () => {
    expect(refusedTxVersion(-32602, WORDS(2))).toBeNull();
    expect(refusedTxVersion('-32015', WORDS(2))).toBeNull();
    const n = node(() => ({ error: { code: -32602, message: WORDS(2) } }));
    const e = (await post('https://node.invalid', n.fetch, 'getTransaction', []).catch((x: unknown) => x)) as RpcError;
    expect(e.txVersion).toBeNull();
    expect(e.code).toBe(-32602);
  });

  it('r4: is asked once, never retried (waiting does not mend it)', async () => {
    const n = node(() => ({ error: { code: -32015, message: WORDS(2) } }));
    await expect(rpcOf(n.fetch)('getTransaction', ['x'])).rejects.toThrow(/version 2/);
    expect(n.calls).toHaveLength(1);
  });

  it('r5: an ordinary refusal is still retried as before', async () => {
    const n = node(() => ({ error: { code: -32602, message: 'bad' } }));
    await expect(readOnlyRpc('https://node.invalid', n.fetch, 0, 3, noWait)('getTransaction', ['x'])).rejects.toThrow(/-32602/);
    expect(n.calls).toHaveLength(3);
  });
});

describe('check node', () => {
  const NEWEST = 400_000_000;

  it('n1: a block this tool reads whole: exit 0, the version counts, and what an older reader would miss', async () => {
    const n = node((m) => (m === 'getSlot' ? { result: NEWEST } : { result: block(['legacy', 'legacy', 0, 1, 1]) }));
    const { out, say } = lines();
    expect(await checkNode({ rpc: rpcOf(n.fetch), say })).toBe(0);
    expect(out).toEqual([
      `NODE slot=${NEWEST - NODE_BEHIND} transactions=5 legacy=2 version-0=1 version-1=2 reads-up-to=version-1`,
      'NODE a reader that asks for up to version 0 is refused this block (2 of 5 transactions are newer)',
      'NODE a reader that asks for no version is refused this block (3 of 5 transactions are not legacy)',
      'CHECK node: read, every transaction in the block is version 1 or older',
    ]);
  });

  it('n2: asks finalized, accounts detail, at this tool\'s own version, with no rewards', async () => {
    const n = node((m) => (m === 'getSlot' ? { result: NEWEST } : { result: block(['legacy']) }));
    await checkNode({ rpc: rpcOf(n.fetch), say: () => {} });
    expect(n.calls[0]).toMatchObject({ method: 'getSlot', params: [{ commitment: 'finalized' }] });
    expect(n.calls[1]).toMatchObject({ method: 'getBlock', params: [NEWEST - NODE_BEHIND, { encoding: 'json', transactionDetails: 'accounts', rewards: false, maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'finalized' }] });
  });

  it('n3: a block refused for a newer version: exit 2, never a pass', async () => {
    const n = node((m) => (m === 'getSlot' ? { result: NEWEST } : { error: { code: -32015, message: WORDS(2) } }));
    const { out, say } = lines();
    expect(await checkNode({ rpc: rpcOf(n.fetch), say })).toBe(2);
    expect(out).toEqual([
      `NODE slot=${NEWEST - NODE_BEHIND} REFUSED: the block holds a version 2 transaction and this tool reads up to version 1`,
      'NODE every command of this tool would miss such transactions; update solana-fundflow-watch',
      'CHECK node: not read (a newer transaction version)',
    ]);
    expect(n.calls).toHaveLength(2);
  });

  it('n4: skipped slots are passed over, one slot back at a time', async () => {
    const skipped = new Set([NEWEST - NODE_BEHIND, NEWEST - NODE_BEHIND - 1]);
    const n = node((m, p) => {
      if (m === 'getSlot') return { result: NEWEST };
      return skipped.has(p[0] as number) ? { error: { code: -32007, message: 'Slot was skipped' } } : { result: block([0]) };
    });
    const { out, say } = lines();
    expect(await checkNode({ rpc: rpcOf(n.fetch), say })).toBe(0);
    expect(out[0]).toContain(`slot=${NEWEST - NODE_BEHIND - 2} `);
  });

  it('n5: no block in every slot tried: exit 2', async () => {
    const n = node((m) => (m === 'getSlot' ? { result: NEWEST } : { error: { code: -32009, message: 'missing' } }));
    const { out, say } = lines();
    expect(await checkNode({ rpc: rpcOf(n.fetch), say })).toBe(2);
    expect(out).toEqual([`CHECK node: not read (no block in ${NODE_SLOTS_TRIED} slots from ${NEWEST - NODE_BEHIND})`]);
  });

  it('n6: a node that hands over a newer version anyway, or one with no version, is not a pass', async () => {
    for (const vs of [['legacy', 2], ['legacy', undefined]]) {
      const n = node((m) => (m === 'getSlot' ? { result: NEWEST } : { result: block(vs) }));
      const { out, say } = lines();
      expect(await checkNode({ rpc: rpcOf(n.fetch), say })).toBe(2);
      expect(out.at(-1)).toBe('CHECK node: not read (1 of 2 transactions this tool cannot place)');
    }
  });

  it('n7: any other refusal of the block stops the check (exit 2 at the CLI), it is not passed over', async () => {
    const n = node((m) => (m === 'getSlot' ? { result: NEWEST } : { error: { code: -32602, message: 'bad' } }));
    await expect(checkNode({ rpc: rpcOf(n.fetch), say: () => {} })).rejects.toThrow(/-32602/);
  });
});

describe('the CLI', () => {
  const cli = async (argv: string[], f: FetchLike): Promise<{ code: number; out: string[] }> => {
    const { out, say } = lines();
    const code = await run(argv, { say, fetch: f, stdinLine: async () => '', makeRpc: (u, ff) => readOnlyRpc(u, ff, 0, 5, noWait) });
    return { code, out };
  };

  it('c1: check node runs and returns its exit code; it takes no address and no other option', async () => {
    const ok = node((m) => (m === 'getSlot' ? { result: 1000 } : { result: block([1]) }));
    expect((await cli(['check', 'node', '--rpc', 'https://node.invalid'], ok.fetch)).code).toBe(0);
    const bad = node((m) => (m === 'getSlot' ? { result: 1000 } : { error: { code: -32015, message: WORDS(2) } }));
    expect((await cli(['check', 'node', '--rpc', 'https://node.invalid'], bad.fetch)).code).toBe(2);
    const r = await cli(['check', 'node', key('a'), '--rpc', 'https://node.invalid'], ok.fetch);
    expect(r.code).toBe(2);
    expect(r.out[0]).toBe('error: check node takes no address');
    expect((await cli(['check', 'node', '--rpc', 'https://node.invalid', '--wait-floor', '60'], ok.fetch)).out[0]).toBe('error: --wait-floor does not work with check node');
  });

  it('c2: the sibling sweep: a version refusal reaches every command\'s own line in plain words, and the exit is not 0', async () => {
    const refusing = node(() => ({ error: { code: -32015, message: WORDS(2) } }));
    const prog = await cli(['check', 'program', key('p'), '--rpc', 'https://node.invalid'], refusing.fetch);
    expect(prog.code).toBe(2);
    expect(prog.out.join('\n')).toMatch(/NOT-CHECKED \S+ getAccountInfo was refused a version 2 transaction: .*updated/);
    const ms = await cli(['check', 'multisig', key('m'), '--rpc', 'https://node.invalid'], refusing.fetch);
    expect(ms.code).toBe(2);
    expect(ms.out.join('\n')).toMatch(/NOT-READ \(getAccountInfo was refused a version 2 transaction/);
    const win = await cli(['replay', 'window', '--program', key('w'), '--from', '2026-01-01T00:00:00Z', '--to', '2026-01-02T00:00:00Z', '--rpc', 'https://node.invalid'], refusing.fetch);
    expect(win.code).toBe(2);
    expect(win.out.join('\n')).toMatch(/error: .*was refused a version 2 transaction/);
    const inc = await cli(['replay', 'incident', 'wormhole', '--rpc', 'https://node.invalid'], refusing.fetch);
    expect(inc.code).toBe(1);
    expect(inc.out.join('\n')).toMatch(/stopped: .*was refused a version 2 transaction/);
    const cctp = await cli(['replay', 'cctp', '--recent', '--limit', '1', '--rpc', 'https://node.invalid'], refusing.fetch);
    expect(cctp.code).toBe(2);
    expect(cctp.out.join('\n')).toMatch(/was refused a version 2 transaction/);
  });
});
