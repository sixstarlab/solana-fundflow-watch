// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// CC438 Part B: 12 offline attempts to break open tool v0.1.7 (tag 10a9e17d):
//   Target 1 (B1-B4): transaction version refusal (src/tx.ts, commits eb8ba19, c09679d)
//   Target 2 (B5-B8): check node (src/commands/node.ts)
//   Target 3 (B9-B12): nothing not read whole ends clean (commits d173670, 6cb52c9, d14f412)
import { describe, expect, it } from 'vitest';
import { TMM_V2 } from '../src/cctp';
import { replayCctp, type StateStore } from '../src/commands/cctp';
import { type DriftCase, replayDrift } from '../src/commands/drift';
import { type IncidentCase, replayIncident } from '../src/commands/incident';
import { checkNode } from '../src/commands/node';
import { type FetchLike, MAX_TX_VERSION, RpcError, readOnlyRpc } from '../src/rpc';
import { TxVersionReadError, readTransaction } from '../src/tx';
import { LOADER, SQUADS_V4, programAccount, programDataAccount, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, disc, fakeRpc, key, sig, txJson, u32, u64 } from './helpers';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const burnData = Buffer.concat([
  disc('global:deposit_for_burn'),
  u64(2_000_000_000_000n),
  u32(0),
  Buffer.alloc(12),
  Buffer.alloc(20, 0xcd),
  Buffer.alloc(32),
  u64(0),
  u32(2000),
]);
const v2Accounts = Array.from({ length: 18 }, (_, i) => (i === 10 ? USDC_MINT : key(`cc438-acct-${i}`)));

const cctpWindowArgs = {
  mode: 'window' as const,
  from: '2026-04-01T16:00:00Z',
  to: '2026-04-01T17:00:00Z',
  minUsdc: 1_000_000,
  maxTx: 100,
  limit: 100,
  iris: 0,
  sigs: [],
};

const memState = (): StateStore & { saved: string | null } => {
  const store = {
    saved: null as string | null,
    load: () => store.saved,
    save: (text: string) => {
      store.saved = text;
    },
  };
  return store;
};

const noFetch: FetchLike = async () => {
  throw new Error('unexpected fetch');
};

describe('Target 1: transaction version refusal', () => {
  it('B1: replay cctp window stops when signatureAt getBlock refuses a newer transaction version (-32015)', async () => {
    const fetchImpl: FetchLike = async (_u, init) => {
      const m = (JSON.parse(String(init?.body)) as { method: string }).method;
      if (m === 'getBlock') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32015, message: 'Transaction version (2) is not supported by the requesting client.' },
          }),
          text: async () => '',
        };
      }
      const result = m === 'getFirstAvailableBlock' ? 0 : m === 'getSlot' ? 100 : m === 'getBlockTime' ? Date.parse('2026-04-01T16:30:00Z') / 1000 : null;
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }), text: async () => '' };
    };
    const rpc = readOnlyRpc('https://rpc.invalid', fetchImpl, 0, 3, async () => {});
    const out: string[] = [];
    await expect(replayCctp(cctpWindowArgs, { rpc, fetch: noFetch, say: (l) => out.push(l) })).rejects.toThrow(/version 2/);
    expect(out.some((l) => l.startsWith('READ '))).toBe(false);
    expect(out.some((l) => l.startsWith('MEASURE '))).toBe(false);
  });

  it('B2: replay cctp sigs stops without decoding when getTransaction hands over version 2', async () => {
    const s = sig('cc438-v2-burn');
    const raw = {
      ...txJson({
        blockTime: Date.parse('2026-04-01T16:30:00Z') / 1000,
        instructions: [{ program: TMM_V2, accounts: v2Accounts, data: burnData }],
      }),
      version: MAX_TX_VERSION + 1,
    };
    const rpc = fakeRpc({ getTransaction: () => raw });
    const out: string[] = [];
    await expect(
      replayCctp(
        { ...cctpWindowArgs, mode: 'sigs', sigs: [s] },
        { rpc, fetch: noFetch, say: (l) => out.push(l) },
      ),
    ).rejects.toBeInstanceOf(TxVersionReadError);
    expect(out.some((l) => l.startsWith('BURN '))).toBe(false);
    expect(out.some((l) => l.startsWith('MALFORMED '))).toBe(false);
    expect(out.some((l) => l.includes('holds no CCTP burn'))).toBe(false);
  });

  it.fails('F1 (B3): replay incident must not accept a win.before start transaction handed over at version 2', async () => {
    const wallet = key('cc438-inc-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const attackSig = sig('cc438-inc-attack');
    const startSig = sig('cc438-inc-start');
    const inc: IncidentCase = {
      id: 'CC438-B3',
      slug: 'b3',
      name: 'start-tx-v2',
      kind: 'rules',
      attack: 'attack',
      signatures: [{ label: 'attack', sig: attackSig }],
      watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
      windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z', before: startSig }],
    };
    const rpc = fakeRpc({
      getSignaturesForAddress: () => [{ signature: attackSig, slot: 100, blockTime: at, err: null }],
      getTransaction: ([s]) =>
        s === startSig
          ? { ...txJson({ blockTime: at + 999999, instructions: [] }), version: MAX_TX_VERSION + 1 }
          : txJson({ blockTime: at, signer: wallet, instructions: [{ program: key('other'), accounts: [wallet], data: Buffer.from([1]) }] }),
    });
    const out: string[] = [];
    const ok = await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 10 });
    expect(ok).toBe(false);
    expect(out.join('\n')).toMatch(/version 2/);
  });

  it.fails('F2 (B4): readTransaction refuses when version 2 is nested inside transaction.version', () => {
    const s = sig('cc438-nested-v2');
    const base = txJson({ instructions: [{ program: key('p'), accounts: [key('a')], data: Buffer.from([1]) }] });
    const nested = {
      ...base,
      transaction: { ...(base.transaction as Record<string, unknown>), version: MAX_TX_VERSION + 1 },
    };
    expect(() => readTransaction(s, nested)).toThrow(TxVersionReadError);
  });
});

describe('Target 2: check node', () => {
  it('B5: check node refuses a block holding a version 2 transaction', async () => {
    const rpc = fakeRpc({
      getSlot: () => 200,
      getBlock: () => ({ transactions: [{ version: 0 }, { version: 2 }] }),
    });
    const out: string[] = [];
    const code = await checkNode({ rpc, say: (l) => out.push(l) });
    expect(code).toBe(2);
    expect(out.some((l) => l.startsWith('CHECK node: read'))).toBe(false);
    expect(out.join('\n')).toMatch(/CHECK node: not read/);
  });

  it('B6: check node never reports read when all tried blocks are empty', async () => {
    const rpc = fakeRpc({
      getSlot: () => 200,
      getBlock: () => ({ transactions: [] }),
    });
    const out: string[] = [];
    const code = await checkNode({ rpc, say: (l) => out.push(l) });
    expect(code).toBe(2);
    expect(out.some((l) => l.startsWith('CHECK node: read'))).toBe(false);
    expect(out.join('\n')).toMatch(/CHECK node: not read/);
  });

  it('B7: check node treats a null/truncated entry in transactions as unread (exit 2)', async () => {
    const rpc = fakeRpc({
      getSlot: () => 200,
      getBlock: () => ({ transactions: [{ version: 0 }, null] }),
    });
    const out: string[] = [];
    const code = await checkNode({ rpc, say: (l) => out.push(l) });
    expect(code).toBe(2);
    expect(out.join('\n')).toMatch(/no-version=1/);
    expect(out.some((l) => l.startsWith('CHECK node: read'))).toBe(false);
  });

  it('B8: check node throws on an unexpected block read error instead of skipping or passing', async () => {
    const rpc = fakeRpc({
      getSlot: () => 200,
      getBlock: () => {
        const e = new RpcError('getBlock refused (HTTP 500): -32000 internal');
        e.code = -32000;
        throw e;
      },
    });
    const out: string[] = [];
    await expect(checkNode({ rpc, say: (l) => out.push(l) })).rejects.toThrow(/internal/);
    expect(out.some((l) => l.startsWith('CHECK node: read'))).toBe(false);
  });
});

describe('Target 3: nothing not read whole ends clean', () => {
  it.fails('F3 (B9): replay window counts a NOT-READ Squads lookup table in notRead', async () => {
    const PROGRAM = key('cc438-drift-prog');
    const PD = key('cc438-drift-pd');
    const MS = key('cc438-drift-ms');
    const TABLE = key('cc438-missing-lut');
    const M1 = key('cc438-m1');
    const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
    const s = sig('cc438-lut-tx');
    // Build a Squads v4 vault_transaction_create instruction whose message references TABLE as an address lookup table.
    // Layout: disc(8) + vault_index(1) + ephemeral_signers(1) + message_len(4) + message bytes:
    //   num_signers(1) + num_writable_signers(1) + num_writable_non_signers(1) + account_keys_len(1) +
    //   instructions_len(1) + address_table_lookups_len(1) + table pubkey(32) + writable_idx_len(1) + readonly_idx_len(1)
    const msg = Buffer.concat([
      Buffer.from([0, 0, 0, 0, 0, 1]),
      Buffer.alloc(32, 0),
    ]);
    // Write the actual TABLE pubkey bytes using helper via base58Decode indirectly:
    // Simpler: use base58Decode from src/base58.
    const { base58Decode } = await import('../src/base58');
    Buffer.from(base58Decode(TABLE)!).copy(msg, 6);
    const fullMsg = Buffer.concat([msg, Buffer.from([0, 0])]);
    const ixData = Buffer.concat([disc('global:vault_transaction_create'), Buffer.from([0, 0]), u32(fullMsg.length), fullMsg]);

    const cfg: DriftCase = {
      id: 'CC438-B9',
      slug: 'b9-lut',
      name: 'missing-lut',
      kind: 'program-control',
      program: PROGRAM,
      from: '2026-04-01T16:00:00Z',
      to: '2026-04-01T17:00:00Z',
      maxPagesPerAddress: 2,
      adminAccounts: [],
      extraAddresses: [],
      multisigs: [MS],
      councilKeys: [],
      mints: [],
    };
    const msBytes = squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[M1, 7]] });
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => {
        if (a === PROGRAM) return accountInfo(LOADER, programAccount(PD));
        if (a === PD) return accountInfo(LOADER, programDataAccount(MS));
        if (a === MS) return accountInfo(SQUADS_V4, msBytes);
        return { context: { slot: 1 }, value: null };
      },
      getSignaturesForAddress: ([a]) =>
        a === MS
          ? [
              { signature: s, slot: 10, blockTime: T, err: null },
              { signature: sig('cc438-old'), slot: 1, blockTime: T - 99999, err: null },
            ]
          : [{ signature: sig('cc438-empty-old'), slot: 1, blockTime: T - 99999, err: null }],
      getTransaction: ([x]) =>
        x === s
          ? txJson({
              slot: 10,
              blockTime: T,
              signer: M1,
              instructions: [{ program: SQUADS_V4, accounts: [MS, key('vtx'), M1], data: ixData }],
            })
          : txJson({ slot: 1, blockTime: T - 99999, instructions: [] }),
      getProgramAccounts: () => [],
    });
    const out: string[] = [];
    const res = await replayDrift(cfg, { rpc, say: (l) => out.push(l) });
    expect(out.some((l) => l.startsWith(`LOOKUP-TABLE ${TABLE} NOT-READ`))).toBe(true);
    expect(res.notRead).toBeGreaterThan(0);
  });

  it('B10: replay cctp window counts a null getTransaction as not-read and leaves it out of --state done', async () => {
    const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
    const missingSig = sig('cc438-null-tx');
    const oldSig = sig('cc438-old-tx');
    const store = memState();
    const rpc = fakeRpc({
      getFirstAvailableBlock: () => 0,
      getSlot: () => 100,
      getBlockTime: ([slot]) => Date.parse('2026-04-01T15:00:00Z') / 1000 + Number(slot) * 100,
      getBlock: () => ({ signatures: [sig('cc438-before')], blockTime: T + 10000 }),
      getSignaturesForAddress: ([addr]) =>
        addr === TMM_V2
          ? [
              { signature: missingSig, slot: 50, blockTime: T, err: null },
              { signature: oldSig, slot: 1, blockTime: T - 99999, err: null },
            ]
          : [{ signature: oldSig, slot: 1, blockTime: T - 99999, err: null }],
      getTransaction: () => null,
    });
    const out: string[] = [];
    const got = await replayCctp(cctpWindowArgs, { rpc, fetch: noFetch, say: (l) => out.push(l), state: store });
    expect(got.notRead).toBeGreaterThanOrEqual(1);
    expect(out.some((l) => l.startsWith('MEASURE ') && l.includes('not-read=1'))).toBe(true);
    const saved = JSON.parse(store.saved!) as { done: string[] };
    expect(saved.done).not.toContain(missingSig);
  });

  it('B11: replay cctp window throws and saves state when getSignaturesForAddress hits HTTP 429', async () => {
    const store = memState();
    const fetchImpl: FetchLike = async (_u, init) => {
      const m = (JSON.parse(String(init?.body)) as { method: string }).method;
      if (m === 'getSignaturesForAddress') {
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: { code: 429, message: 'Too many requests' } }),
          text: async () => 'Too many requests',
          headers: { get: () => '0' },
        };
      }
      const result =
        m === 'getFirstAvailableBlock'
          ? 0
          : m === 'getSlot'
            ? 100
            : m === 'getBlockTime'
              ? Date.parse('2026-04-01T16:30:00Z') / 1000
              : m === 'getBlock'
                ? { signatures: [sig('cc438-b11-before')], blockTime: Date.parse('2026-04-01T17:01:00Z') / 1000 }
                : null;
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }), text: async () => '' };
    };
    const rpc = readOnlyRpc('https://rpc.invalid', fetchImpl, 0, 1, async () => {});
    const out: string[] = [];
    await expect(replayCctp(cctpWindowArgs, { rpc, fetch: noFetch, say: (l) => out.push(l), state: store })).rejects.toThrow(/429|rate limit/i);
    expect(store.saved).not.toBeNull();
    expect(out.some((l) => l.startsWith('STOPPED '))).toBe(true);
    expect(out.some((l) => l.startsWith('MEASURE '))).toBe(false);
  });

  it('B12: replay incident ends not read when a window listing holds a row with no blockTime (UNTIMED)', async () => {
    const wallet = key('cc438-untimed-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const attackSig = sig('cc438-untimed-attack');
    const inc: IncidentCase = {
      id: 'CC438-B12',
      slug: 'b12-untimed',
      name: 'untimed-row',
      kind: 'rules',
      attack: 'attack',
      signatures: [{ label: 'attack', sig: attackSig }],
      watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
      windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z' }],
    };
    const rpc = fakeRpc({
      getSignaturesForAddress: () => [
        { signature: attackSig, slot: 10, blockTime: at, err: null },
        { signature: sig('cc438-no-time'), slot: 9, blockTime: null, err: null },
        { signature: sig('cc438-old'), slot: 1, blockTime: at - 99999, err: null },
      ],
      getTransaction: () =>
        txJson({ blockTime: at, signer: wallet, instructions: [{ program: key('p'), accounts: [wallet], data: Buffer.from([1]) }] }),
    });
    const out: string[] = [];
    const ok = await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 10 });
    expect(ok).toBe(false);
    expect(out.some((l) => l.startsWith('READ CC438-B12 ') && l.endsWith(' UNTIMED'))).toBe(true);
    expect(out.some((l) => l.startsWith('INCIDENT CC438-B12 not read:'))).toBe(true);
  });
});
