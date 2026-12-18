// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// A node that does NOT refuse a newer transaction (code -32015) but hands it over anyway, ignoring
// maxSupportedTransactionVersion. The grant thread's break pass (o1, 2026-12-18) found readTransaction decoded such an
// answer as if its layout were known. Now it is never decoded, and the sibling sweep below proves no command passes it
// over as one malformed transaction: each one stops with a non-zero exit and says why, as it does on a refusal.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { checkPrograms } from '../src/commands/program';
import { type FetchLike, MAX_TX_VERSION, readOnlyRpc, unreadableTxVersion } from '../src/rpc';
import { TxReadError, TxVersionReadError, readTransaction } from '../src/tx';
import { LOADER, SQUADS_V4, offKey, programAccount, programDataAccount, squadsV4Multisig, v4Vault } from './fixtures/accounts';
import { accountInfo, fakeRpc, key, sig, txJson } from './helpers';

const HANDED = /getTransaction was handed a version 2 transaction it did not ask for: this tool reads up to version 1, so it cannot read it until solana-fundflow-watch is updated \(the node did not refuse it\)/;
const V1 = (JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'mainnet', 'tx-v1-slot462975747.json'), 'utf8')) as { result: Record<string, unknown> & { slot: number; transaction: { signatures: string[] } } }).result;
const newer = (t: Record<string, unknown>): Record<string, unknown> => ({ ...t, version: MAX_TX_VERSION + 1 });

describe('the version an answer names', () => {
  it('h1: legacy, 0 to MAX_TX_VERSION and no field are read; anything else is not, and an odd value counts as the next version', () => {
    for (const v of [undefined, 'legacy', 0, 1]) expect(unreadableTxVersion(v)).toBeNull();
    expect(unreadableTxVersion(2)).toBe(2);
    expect(unreadableTxVersion(7)).toBe(7);
    for (const v of [null, '1', '2', -1, 1.5, Number.NaN, 'v0', {}, []]) expect(unreadableTxVersion(v)).toBe(MAX_TX_VERSION + 1);
  });

  it('h2: readTransaction refuses before decoding, with its own error that is still a TxReadError', () => {
    const sg = V1.transaction.signatures[0]!;
    let err: unknown;
    try {
      readTransaction(sg, { version: 3 }); // no shape at all: the version is judged first, so it is not "shape"
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(TxVersionReadError);
    expect(err).toBeInstanceOf(TxReadError);
    expect((err as TxVersionReadError).txVersion).toBe(3);
    expect(() => readTransaction(sg, newer(V1))).toThrow(HANDED);
  });
});

describe('the sibling sweep: every command that reads a transaction stops on a handed-over newer version', () => {
  it('h3: check program (the signer search) says NOT-CHECKED with the words and exits 2', async () => {
    const ms = offKey('handed-ms');
    const vault = v4Vault(ms, 0);
    const t = sig('handed-vault-tx');
    const txs: Record<string, Record<string, unknown>> = { [t]: newer(txJson({ instructions: [{ program: SQUADS_V4, accounts: [ms, vault, key('payer')], data: Buffer.alloc(8) }] })) };
    const accounts: Record<string, readonly [string, Buffer]> = { [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[key('m1'), 7], [key('m2'), 7], [key('m3'), 7]] })] };
    const out: string[] = [];
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => (accounts[a as string] ? accountInfo(accounts[a as string]![0], accounts[a as string]![1]) : { context: { slot: 1 }, value: null }),
      getSignaturesForAddress: ([a]) => (a === vault ? [t] : []).map((s) => ({ signature: s, err: null })),
      getTransaction: ([s]) => txs[s as string] ?? null,
    });
    expect(await checkPrograms([vault], { rpc, say: (l) => out.push(l) })).toBe(2);
    expect(out.join('\n')).toMatch(HANDED);
    expect(out.some((l) => l.startsWith('NOT-CHECKED '))).toBe(true);
  });

  it('h4: replay window stops, exit not 0, and never prints the run as done', async () => {
    const PROGRAM = key('handed-program');
    const PD = key('handed-programdata');
    const AUTH = key('handed-authority');
    const T = Date.parse('2026-04-01T16:05:18Z') / 1000;
    const s = sig('handed-w');
    const TXS: Record<string, Record<string, unknown>> = { [s]: newer(txJson({ slot: 10, blockTime: T, signer: AUTH, instructions: [{ program: key('any'), accounts: [AUTH], data: Buffer.from([1]) }] })) };
    const chain = fakeRpc({
      getAccountInfo: ([a]) => (a === PROGRAM ? accountInfo(LOADER, programAccount(PD)) : a === PD ? accountInfo(LOADER, programDataAccount(AUTH)) : { context: { slot: 1 }, value: null }),
      getSignaturesForAddress: ([a]) => (a === AUTH ? [{ signature: s, slot: 10, blockTime: T, err: null }] : []),
      getTransaction: ([x]) => TXS[x as string] ?? null,
      getProgramAccounts: () => [],
    });
    const out: string[] = [];
    const code = await run(['replay', 'window', '--rpc', 'https://node.invalid', '--program', PROGRAM, '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'], { say: (l) => out.push(l), fetch: async () => { throw new Error('no fetch'); }, stdinLine: async () => '', makeRpc: () => chain });
    expect(code).not.toBe(0);
    expect(out.join('\n')).toMatch(HANDED);
    expect(out.some((l) => l.startsWith('MISSING '))).toBe(false);
    expect(out).not.toContain('RUN replay window done');
  });

  // A node that answers every transaction with the real version 1 mainnet answer, marked version 2.
  const handing: FetchLike = async (_u, init) => {
    const m = (JSON.parse(String(init?.body)) as { method: string }).method;
    const sg = V1.transaction.signatures[0]!;
    const T0 = 1767225700;
    const result =
      m === 'getTransaction' ? newer(V1)
      : m === 'getSignaturesForAddress' ? [{ signature: sg, slot: V1.slot, err: null, blockTime: T0 }]
      : m === 'getSlot' ? V1.slot
      : m === 'getBlock' ? { signatures: [sg], blockTime: T0 }
      : m === 'getFirstAvailableBlock' ? 0
      : m === 'getBlockTime' ? T0
      : m === 'getAccountInfo' ? { context: { slot: 1 }, value: null }
      : null;
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }), text: async () => '' };
  };
  const cli = async (argv: string[]): Promise<{ code: number; out: string[] }> => {
    const out: string[] = [];
    const code = await run([...argv, '--rpc', 'https://node.invalid'], { say: (l) => out.push(l), fetch: handing, stdinLine: async () => '', makeRpc: (u, f) => readOnlyRpc(u, f, 0, 1, async () => {}) });
    return { code, out };
  };

  it('h5: replay incident stops (exit 2, as on a refusal) and never says SKIP for it', async () => {
    const r = await cli(['replay', 'incident', 'wormhole']);
    expect(r.code).toBe(2);
    expect(r.out.join('\n')).toMatch(HANDED);
    expect(r.out.some((l) => l.startsWith('SKIP ') && /version/.test(l))).toBe(false);
  });

  it('h6: replay cctp stops (exit 2) and never counts it as MALFORMED', async () => {
    const r = await cli(['replay', 'cctp', '--recent', '--limit', '1']);
    expect(r.code).toBe(2);
    expect(r.out.join('\n')).toMatch(HANDED);
    expect(r.out.some((l) => l.startsWith('MALFORMED '))).toBe(false);
  });

  it('h7: in the source, every catch of TxReadError in a command lets TxVersionReadError through or stops the check', () => {
    const dir = path.join(__dirname, '..', 'src', 'commands');
    for (const f of ['incident.ts', 'drift.ts', 'cctp.ts', 'program.ts']) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      const catches = src.split('\n').filter((l) => /instanceof TxReadError/.test(l));
      expect(catches.length, f).toBeGreaterThan(0);
      for (const l of catches) expect(/TxVersionReadError\) throw e|throw new ReadFailed/.test(l), `${f}: ${l.trim()}`).toBe(true);
    }
  });
});
