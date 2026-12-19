// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The grant thread's break pass 2 on 67a7bf3c (2026-12-19), kept as tests: siblings of g2. h3 and h4 were red on it.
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
/** vault_transaction_create; the inner program is the first loaded account, from the writable or readonly list. */
function vaultCreate(table: string, n: number, list: 'writable' | 'readonly'): Buffer {
  const lookup = list === 'writable' ? [Buffer.from([1, n]), Buffer.from([0])] : [Buffer.from([0]), Buffer.from([1, n])];
  const msg = Buffer.concat([
    Buffer.from([1, 1, 0]),
    Buffer.from([1]), kb(key('h-vault')),
    Buffer.from([1]), Buffer.from([1]), Buffer.from([1, 0]), u16(1), Buffer.from([7]),
    Buffer.from([1]), kb(table), ...lookup,
  ]);
  return Buffer.concat([disc('global:vault_transaction_create'), Buffer.from([0, 0]), u32(msg.length), msg, Buffer.from([0])]);
}

async function run(o: { list: 'writable' | 'readonly'; n: number; viaNonceScan: boolean; tableGone: boolean }) {
  const PROGRAM = key('h-prog');
  const PD = key('h-pd');
  const MS = key('h-ms');
  const TABLE = key('h-table');
  const M1 = key('h-m1');
  const NONCE = key('h-nonce');
  const T = Date.parse('2026-04-01T16:30:00Z') / 1000;
  const s = sig('h-tx');
  const cfg: DriftCase = {
    id: 'H', slug: 'h', name: 'h', kind: 'program-control', program: PROGRAM,
    from: '2026-04-01T16:00:00Z', to: '2026-04-01T17:00:00Z', maxPagesPerAddress: 2,
    adminAccounts: [], extraAddresses: [], multisigs: [MS], councilKeys: [], mints: [],
  };
  const old = (label: string) => ({ signature: sig(label), slot: 1, blockTime: T - 99999, err: null });
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      if (a === PROGRAM) return accountInfo(LOADER, programAccount(PD));
      if (a === PD) return accountInfo(LOADER, programDataAccount(MS));
      if (a === MS) return accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[M1, 7]] }));
      if (a === TABLE && !o.tableGone) return accountInfo(ADDRESS_LOOKUP_TABLE_PROGRAM, tableBytes([key('h-named')]));
      return { context: { slot: 1 }, value: null };
    },
    // The proposal is listed on the multisig itself, or (viaNonceScan) only on a nonce account a council key holds.
    getSignaturesForAddress: ([a]) => {
      if (a === (o.viaNonceScan ? NONCE : MS)) return [{ signature: s, slot: 10, blockTime: T, err: null }, old(`h-old-${a}`)];
      return [old(`h-empty-${a}`)];
    },
    getTransaction: ([x]) =>
      x === s
        ? txJson({ slot: 10, blockTime: T, signer: M1, instructions: [{ program: SQUADS_V4, accounts: [MS, key('h-vtx'), M1], data: vaultCreate(TABLE, o.n, o.list) }] })
        : txJson({ slot: 1, blockTime: T - 99999, instructions: [] }),
    getProgramAccounts: ([, opts]) => {
      const f = (opts as { filters?: { memcmp?: { bytes?: string } }[] }).filters?.find((x) => x.memcmp)?.memcmp?.bytes;
      return o.viaNonceScan && f === M1 ? [{ pubkey: NONCE }] : [];
    },
  });
  const out: string[] = [];
  const res = await replayDrift(cfg, { rpc, say: (l) => out.push(l) });
  return { res, out };
}

describe('g2 siblings on 67a7bf3c', () => {
  it('h0 control: writable index past the end, listed on the multisig -> counted (the fix)', async () => {
    const { res } = await run({ list: 'writable', n: 3, viaNonceScan: false, tableGone: false });
    expect(res.notRead).toBeGreaterThan(0);
  });
  it('h1 control: writable index in range -> nothing counted', async () => {
    const { res, out } = await run({ list: 'writable', n: 0, viaNonceScan: false, tableGone: false });
    expect(out.join('\n')).not.toMatch(/NOT-READ/);
    expect(res.notRead).toBe(0);
  });
  it('h2 dodge: the same, from the READONLY list -> counted', async () => {
    const { res, out } = await run({ list: 'readonly', n: 3, viaNonceScan: false, tableGone: false });
    expect(out.some((l) => / entry readonly 3 NOT-READ /.test(l))).toBe(true);
    expect(res.notRead).toBeGreaterThan(0);
  });
  it('h3 dodge: the proposal is reached only through the nonce scan and its table is gone -> counted', async () => {
    const { res, out } = await run({ list: 'writable', n: 0, viaNonceScan: true, tableGone: true });
    expect(res.notRead).toBeGreaterThan(0);
  });
  it('h4 dodge: the proposal is reached only through the nonce scan, table reads, index past the end -> counted', async () => {
    const { res } = await run({ list: 'writable', n: 3, viaNonceScan: true, tableGone: false });
    expect(res.notRead).toBeGreaterThan(0);
  });
});
