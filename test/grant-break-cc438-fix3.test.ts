// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The grant thread's break pass 3 on f3f27722 (2026-12-19): the same proposal reached by BOTH paths
// (listed on the multisig AND found by the nonce scan) must be judged once, not twice and not zero times.
import { describe, expect, it } from 'vitest';
import { base58Decode } from '../src/base58';
import { ADDRESS_LOOKUP_TABLE_PROGRAM } from '../src/decode';
import { type DriftCase, replayDrift } from '../src/commands/drift';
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
function vaultCreate(table: string, n: number): Buffer {
  const msg = Buffer.concat([
    Buffer.from([1, 1, 0]),
    Buffer.from([1]), kb(key('i-vault')),
    Buffer.from([1]), Buffer.from([1]), Buffer.from([1, 0]), u16(1), Buffer.from([7]),
    Buffer.from([1]), kb(table), Buffer.from([1, n]), Buffer.from([0]),
  ]);
  return Buffer.concat([disc('global:vault_transaction_create'), Buffer.from([0, 0]), u32(msg.length), msg, Buffer.from([0])]);
}

async function run(o: { n: number; tableGone: boolean; paths: 'both' | 'nonce' }) {
  const PROGRAM = key('i-prog');
  const PD = key('i-pd');
  const MS = key('i-ms');
  const TABLE = key('i-table');
  const M1 = key('i-m1');
  const NONCE = key('i-nonce');
  const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
  const s = sig('i-tx');
  const cfg: DriftCase = {
    id: 'I', slug: 'i', name: 'i', kind: 'program-control', program: PROGRAM,
    from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', maxPagesPerAddress: 2,
    adminAccounts: [], extraAddresses: [], multisigs: [MS], councilKeys: [], mints: [],
  };
  const old = (label: string) => ({ signature: sig(label), slot: 1, blockTime: T - 99999, err: null });
  let tableReads = 0;
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      if (a === PROGRAM) return accountInfo(LOADER, programAccount(PD));
      if (a === PD) return accountInfo(LOADER, programDataAccount(MS));
      if (a === MS) return accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[M1, 7]] }));
      if (a === TABLE) {
        tableReads++;
        if (!o.tableGone) return accountInfo(ADDRESS_LOOKUP_TABLE_PROGRAM, tableBytes([key('i-named')]));
      }
      return { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: ([a]) => {
      const hit = a === NONCE || (o.paths === 'both' && a === MS);
      if (hit) return [{ signature: s, slot: 10, blockTime: T, err: null }, old(`i-old-${a}`)];
      return [old(`i-empty-${a}`)];
    },
    getTransaction: ([x]) =>
      x === s
        ? txJson({ slot: 10, blockTime: T, signer: M1, instructions: [{ program: SQUADS_V4, accounts: [MS, key('i-vtx'), M1], data: vaultCreate(TABLE, o.n) }] })
        : txJson({ slot: 1, blockTime: T - 99999, instructions: [] }),
    getProgramAccounts: ([, opts]) => {
      const f = (opts as { filters?: { memcmp?: { bytes?: string } }[] }).filters?.find((x) => x.memcmp)?.memcmp?.bytes;
      return f === M1 ? [{ pubkey: NONCE }] : [];
    },
  });
  const out: string[] = [];
  const res = await replayDrift(cfg, { rpc, say: (l) => out.push(l) });
  return { res, out, tableReads };
}

describe('pass 3 on f3f27722: one proposal, two paths', () => {
  it('i0 control: nonce path only, index in range -> nothing counted', async () => {
    const { res, out } = await run({ n: 0, tableGone: false, paths: 'nonce' });
    expect(out.join('\n')).not.toMatch(/NOT-READ/);
    expect(res.notRead).toBe(0);
  });
  it('i1 both paths, table gone -> one table line, counted once', async () => {
    const { res, out, tableReads } = await run({ n: 0, tableGone: true, paths: 'both' });
    expect(out.filter((l) => /^LOOKUP-TABLE .* NOT-READ/.test(l.trim())).length).toBe(1);
    expect(res.notRead).toBe(1);
    expect(tableReads).toBe(1);
  });
  it('i2 both paths, index past the end -> one W87 line, counted once', async () => {
    const { res, out } = await run({ n: 3, tableGone: false, paths: 'both' });
    expect(out.filter((l) => / entry writable 3 NOT-READ /.test(l)).length).toBe(1);
    expect(res.notRead).toBe(1);
  });
  it('i3 both paths, index in range -> nothing counted', async () => {
    const { res, out } = await run({ n: 0, tableGone: false, paths: 'both' });
    expect(out.join('\n')).not.toMatch(/NOT-READ/);
    expect(res.notRead).toBe(0);
  });
});
