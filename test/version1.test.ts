// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// VERSION 1 TRANSACTIONS. Mainnet now carries version 1 transactions, and a node refuses one with -32015 when the
// request allows only version 0. The two fixtures in test/fixtures/mainnet are real mainnet getTransaction answers,
// captured on 2026-10-29 at slot 462975747 (json encoding, maxSupportedTransactionVersion 1) and filed unedited: a
// version 1 Jupiter route, and a version 0 transaction from the same slot as the control. A version 1 message has no
// addressTableLookups and carries a transactionConfig key; accountKeys, instructions and meta.loadedAddresses keep the
// version 0 shape. The fake node below refuses a transaction above the asked version, as a real node does.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { type IncidentCase, replayIncident } from '../src/commands/incident';
import { type FetchLike, MAX_TX_VERSION, readOnlyRpc } from '../src/rpc';
import { readTransaction } from '../src/tx';

type Answer = { result: { version: number; slot: number; transaction: { signatures: string[] } } };
const load = (name: string): Answer => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'mainnet', name), 'utf8')) as Answer;
const V1 = load('tx-v1-slot462975747.json');
const V0 = load('tx-v0-slot462975747.json');
const V1_SIG = V1.result.transaction.signatures[0]!;

function node(answers: readonly Answer[]): { fetch: FetchLike; asked: (number | undefined)[] } {
  const asked: (number | undefined)[] = [];
  const bySig = new Map(answers.map((a) => [a.result.transaction.signatures[0]!, a]));
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(init?.body ?? '{}') as { method: string; params: [string, { maxSupportedTransactionVersion?: number }] };
    const reply = (o: unknown) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o), headers: { get: () => null } });
    if (body.method !== 'getTransaction') return reply({ jsonrpc: '2.0', id: 1, result: body.method === 'getSignaturesForAddress' ? [] : { value: null } });
    const max = body.params[1]?.maxSupportedTransactionVersion;
    asked.push(max);
    const a = bySig.get(body.params[0]);
    if (!a) return reply({ jsonrpc: '2.0', id: 1, result: null });
    if (typeof max !== 'number' || a.result.version > max) return reply({ jsonrpc: '2.0', id: 1, error: { code: -32015, message: `Transaction version (${a.result.version}) is not supported by the requesting client.` } });
    return reply({ jsonrpc: '2.0', id: 1, ...a });
  };
  return { fetch, asked };
}

describe('version 1 transactions (real mainnet fixtures)', () => {
  it('reads a version 1 transaction: 5 top-level and 16 inner instructions, every account resolved', () => {
    const tx = readTransaction(V1_SIG, V1.result);
    expect(V1.result.version).toBe(1);
    expect(tx.slot).toBe(462975747);
    expect(tx.success).toBe(true);
    expect(tx.instructions).toHaveLength(21);
    expect(tx.instructions.some((i) => i.programId === 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')).toBe(true);
    for (const i of tx.instructions) expect(i.accounts.every((a) => typeof a === 'string' && a.length >= 32)).toBe(true);
    expect(readTransaction(V0.result.transaction.signatures[0]!, V0.result).slot).toBe(462975747);
  });

  it('replay incident asks for version 1 and reads a version 1 transaction instead of skipping it', async () => {
    const n = node([V1, V0]);
    const inc: IncidentCase = { id: 'V1', slug: 'v1', name: 'Version 1 read', kind: 'rules', attack: 'v1', signatures: [{ label: 'v1', sig: V1_SIG }], watch: { wallets: [], programs: [], mints: [], multisigs: [], councilKeys: [] }, windows: [] };
    const out: string[] = [];
    expect(await replayIncident(inc, { rpc: readOnlyRpc('https://node.invalid', n.fetch, 0, 1, async () => {}), say: (l) => out.push(l), maxTx: 10 })).toBe(true);
    expect(out.filter((l) => l.startsWith('SKIP') || l.includes('stopped'))).toEqual([]);
    expect(n.asked).toEqual([1]);
  });

  it('replay cctp --sigs asks for version 1 and reads a version 1 transaction', async () => {
    const n = node([V1]);
    const out: string[] = [];
    const code = await run(['replay', 'cctp', '--rpc', 'https://node.invalid', '--sigs', V1_SIG], { say: (l) => out.push(l), fetch: n.fetch, stdinLine: async () => '', makeRpc: (u, f) => readOnlyRpc(u, f, 0, 1, async () => {}) });
    expect(out.filter((l) => /error|stopped|-32015/.test(l))).toEqual([]);
    expect(code).toBe(0);
    expect(n.asked).toEqual([1]);
  });

  it('no source file asks a node for a fixed transaction version: every read uses MAX_TX_VERSION, which is 1', () => {
    expect(MAX_TX_VERSION).toBe(1);
    const src = path.join(__dirname, '..', 'src');
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []));
    const fixed: string[] = [];
    for (const f of files(src))
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/maxSupportedTransactionVersion:\s*\d/.test(line)) fixed.push(`${path.relative(src, f)}:${i + 1}`);
        });
    expect(fixed).toEqual([]);
  });
});
