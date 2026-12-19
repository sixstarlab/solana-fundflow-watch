// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The grant thread's break pass on the CC438 fix head 0e5f965f (2026-12-19), kept as tests. g2 and g7 were red on it.
import { describe, expect, it } from 'vitest';
import { base58Decode } from '../src/base58';
import { ADDRESS_LOOKUP_TABLE_PROGRAM } from '../src/decode';
import { type DriftCase, replayDrift } from '../src/commands/drift';
import { type IncidentCase, replayIncident } from '../src/commands/incident';
import { MAX_TX_VERSION } from '../src/rpc';
import { refuseNewerTxVersion } from '../src/tx';
import { LOADER, SQUADS_V4, programAccount, programDataAccount, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, disc, fakeRpc, key, sig, txJson, u32 } from './helpers';

const kb = (k: string): Buffer => Buffer.from(base58Decode(k)!);
const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const tableBytes = (keys: readonly string[]): Buffer => {
  const meta = Buffer.alloc(56);
  meta.writeUInt32LE(1, 0);
  return Buffer.concat([meta, ...keys.map(kb)]);
};

/** A Squads v4 vault_transaction_create whose one inner instruction takes its program from TABLE writable index n. */
function vaultCreate(table: string, n: number, withMemo = true): Buffer {
  const msg = Buffer.concat([
    Buffer.from([1, 1, 0]),
    Buffer.from([1]), kb(key('g-vault')),
    Buffer.from([1]), Buffer.from([1]), Buffer.from([1, 0]), u16(1), Buffer.from([7]),
    Buffer.from([1]), kb(table), Buffer.from([1, n]), Buffer.from([0]),
  ]);
  return Buffer.concat([disc('global:vault_transaction_create'), Buffer.from([0, 0]), u32(msg.length), msg, ...(withMemo ? [Buffer.from([0])] : [])]);
}

async function windowWith(tableAnswer: 'gone' | readonly string[], n: number, withMemo = true) {
  const PROGRAM = key('g-prog');
  const PD = key('g-pd');
  const MS = key('g-ms');
  const TABLE = key('g-table');
  const M1 = key('g-m1');
  const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
  const s = sig('g-tx');
  const cfg: DriftCase = {
    id: 'G', slug: 'g', name: 'g', kind: 'program-control', program: PROGRAM,
    from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', maxPagesPerAddress: 2,
    adminAccounts: [], extraAddresses: [], multisigs: [MS], councilKeys: [], mints: [],
  };
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      if (a === PROGRAM) return accountInfo(LOADER, programAccount(PD));
      if (a === PD) return accountInfo(LOADER, programDataAccount(MS));
      if (a === MS) return accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[M1, 7]] }));
      if (a === TABLE && tableAnswer !== 'gone') return accountInfo(ADDRESS_LOOKUP_TABLE_PROGRAM, tableBytes(tableAnswer));
      return { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: ([a]) =>
      a === MS
        ? [{ signature: s, slot: 10, blockTime: T, err: null }, { signature: sig('g-old'), slot: 1, blockTime: T - 99999, err: null }]
        : [{ signature: sig('g-empty-old'), slot: 1, blockTime: T - 99999, err: null }],
    getTransaction: ([x]) =>
      x === s
        ? txJson({ slot: 10, blockTime: T, signer: M1, instructions: [{ program: SQUADS_V4, accounts: [MS, key('g-vtx'), M1], data: vaultCreate(TABLE, n, withMemo) }] })
        : txJson({ slot: 1, blockTime: T - 99999, instructions: [] }),
    getProgramAccounts: () => [],
  });
  const out: string[] = [];
  const res = await replayDrift(cfg, { rpc, say: (l) => out.push(l) });
  return { res, out, TABLE };
}

describe('F3 siblings: a program named through a lookup table', () => {
  it('g0 control: the table is gone -> not read (the fix)', async () => {
    const { res, out, TABLE } = await windowWith('gone', 0);
    expect(out.some((l) => l.startsWith(`LOOKUP-TABLE ${TABLE} NOT-READ`))).toBe(true);
    expect(res.notRead).toBeGreaterThan(0);
  });
  it('g1 control: the table reads and holds the index -> named, nothing counted as not read', async () => {
    const { res, out, TABLE } = await windowWith([key('g-named-program')], 0);
    expect(out.some((l) => l.startsWith(`LOOKUP-TABLE ${TABLE} addresses=1`))).toBe(true);
    console.log(out.join('\n'));
    expect(out.join('\n')).not.toMatch(/lookup:/);
    expect(res.notRead).toBe(0);
  });
  it('g2 dodge: the table reads but the index is past its end (entry added later) -> must count as not read', async () => {
    const { res, out, TABLE } = await windowWith([key('g-named-program')], 3);
    expect(res.notRead).toBeGreaterThan(0);
    expect(out).toContain(`LOOKUP-TABLE ${TABLE} entry writable 3 NOT-READ sig=${sig('g-tx')} (the table holds 1 addresses, not that one yet; the account stays labelled)`);
  });
  it('g7 dodge: a Squads proposal the rules cannot decode (MALFORMED) on the watched council -> must count as not read (replay incident already does, grant break g2 12-18)', async () => {
    const { res, out } = await windowWith([key('g-named-program')], 0, false);
    expect(out.some((l) => l.startsWith('MALFORMED on '))).toBe(true);
    expect(res.notRead).toBeGreaterThan(0);
  });
});

describe('F1/F2 siblings: the version check refuses newer only', () => {
  const incident = (startVersion: unknown, nested?: unknown) => {
    const wallet = key('g-inc-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const attackSig = sig('g-inc-attack');
    const startSig = sig('g-inc-start');
    const inc: IncidentCase = {
      id: 'G-INC', slug: 'gi', name: 'gi', kind: 'rules', attack: 'attack',
      signatures: [{ label: 'attack', sig: attackSig }],
      watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
      windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z', before: startSig }],
    };
    const rpc = fakeRpc({
      getSignaturesForAddress: () => [{ signature: attackSig, slot: 100, blockTime: at, err: null }],
      getTransaction: ([s]) => {
        if (s !== startSig) return txJson({ blockTime: at, signer: wallet, instructions: [{ program: key('other'), accounts: [wallet], data: Buffer.from([1]) }] });
        const t = txJson({ blockTime: at + 999999, instructions: [] }) as Record<string, unknown>;
        if (startVersion !== undefined) t.version = startVersion;
        if (nested !== undefined) t.transaction = { ...(t.transaction as object), version: nested };
        return t;
      },
    });
    return { inc, rpc };
  };
  for (const v of ['legacy', 0, 1, undefined] as const) {
    it(`g3 control: a start at version ${String(v)} is still read and the incident completes`, async () => {
      const { inc, rpc } = incident(v);
      const out: string[] = [];
      const ok = await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 10 });
      expect(out.join('\n')).toMatch(/START G-INC .* time=/);
      expect(ok).toBe(true);
    });
  }
  it('g4 spoof: a start at version 2 written as the string "2" is refused too', async () => {
    const { inc, rpc } = incident('2');
    const out: string[] = [];
    const ok = await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 10 });
    expect(ok).toBe(false);
    expect(out.join('\n')).not.toMatch(/START G-INC .* time=/);
  });
  it('g5 spoof: top level legacy, nested 2 -> refused before the block time is used', async () => {
    const { inc, rpc } = incident('legacy', MAX_TX_VERSION + 1);
    const out: string[] = [];
    const ok = await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 10 });
    expect(ok).toBe(false);
    expect(out.join('\n')).not.toMatch(/START G-INC .* time=/);
  });
  it('g6 control: refuseNewerTxVersion leaves a null answer (not found) and a normal answer alone', () => {
    expect(() => refuseNewerTxVersion(null)).not.toThrow();
    expect(() => refuseNewerTxVersion({ version: 0, transaction: { message: {}, signatures: [] } })).not.toThrow();
    expect(() => refuseNewerTxVersion({ version: 'legacy', transaction: { message: {} } })).not.toThrow();
  });
});
