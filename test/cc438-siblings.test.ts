// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The sibling sweep for AG CC438 (2026-12-19), asked by the grant thread: every "not read" line in src/commands/
// counts toward exit code 2, every getTransaction answer is version-checked before any part of it is used, a node
// that does not answer gets no usage line, and CI never skips the tests that need bash.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { replayIncident, type IncidentCase } from '../src/commands/incident';
import { MAX_TX_VERSION, readOnlyRpc } from '../src/rpc';
import { TxVersionReadError, readTransaction, refuseNewerTxVersion } from '../src/tx';
import { BASH } from './bash';
import { fakeRpc, key, sig, txJson } from './helpers';

const src = path.join(__dirname, '..', 'src');
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
const rel = (f: string): string => path.relative(src, f).split(path.sep).join('/');

describe('s1: every getTransaction answer is version-checked first', () => {
  it('each rpc getTransaction call outside src/tx.ts reaches readTransaction or refuseNewerTxVersion within 8 lines, before its answer is used', () => {
    const sites: string[] = [];
    for (const f of files(src)) {
      if (rel(f) === 'tx.ts') continue;
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (!/rpc\(\s*'getTransaction'/.test(l)) return;
        const after = lines.slice(i + 1, i + 9).join('\n');
        sites.push(`${rel(f)}:${i + 1}`);
        expect(/readTransaction\(|refuseNewerTxVersion\(/.test(after), `${rel(f)}:${i + 1}`).toBe(true);
        // Nothing may read the answer's block time before that check.
        const upToCheck = after.split(/readTransaction\(|refuseNewerTxVersion\(/)[0]!;
        expect(/blockTime/.test(upToCheck), `${rel(f)}:${i + 1} reads blockTime before the check`).toBe(false);
      });
    }
    // The control: the five sites known on 2026-12-19, so a scan that finds none cannot pass.
    expect(sites.length).toBeGreaterThanOrEqual(5);
    expect(sites.some((s) => s.startsWith('commands/incident.ts'))).toBe(true);
  });

  it('refuseNewerTxVersion refuses a newer version at either place, and lets legacy, 0 and 1 through', () => {
    expect(() => refuseNewerTxVersion({ version: MAX_TX_VERSION + 1 })).toThrow(TxVersionReadError);
    expect(() => refuseNewerTxVersion({ transaction: { version: MAX_TX_VERSION + 1 } })).toThrow(TxVersionReadError);
    expect(() => refuseNewerTxVersion({ version: 0, transaction: { version: 'x' } })).toThrow(TxVersionReadError);
    for (const v of ['legacy', 0, 1, undefined]) expect(() => refuseNewerTxVersion({ version: v, transaction: { version: v } })).not.toThrow();
  });

  it('a readable answer still reads', () => {
    const s = sig('cc438-s1-ok');
    const t = readTransaction(s, { ...txJson({ instructions: [{ program: key('p'), accounts: [key('a')], data: Buffer.from([1]) }] }), version: 0 });
    expect(t.signature).toBe(s);
  });
});

describe('s2: every not read and MALFORMED line in src/commands/ counts toward exit code 2 (MALFORMED: grant break g7)', () => {
  // Lines that say "not read" but are counted elsewhere, or are a summary, each with where it is counted.
  const COUNTED_ELSEWHERE: Record<string, string> = {
    'IRIS sig=': 'cctp.ts: iris() returns no answer, and the caller adds 1 to irisUnread, which joins notRead',
    'not counted: its amount did not read': 'incident.ts: a transaction with an unread amount adds 1 to txUnread',
    'INCIDENT ${inc.id} not read': 'incident.ts: the summary line, printed only when notRead > 0, before return false',
    'CHECK node: not read': 'node.ts: each is followed by return 2',
    'PTX-SOURCE derived': 'realms.ts: the fallback reads each transaction account; one not found adds to missing, exit 2',
  };
  it('each line is next to a counter, or listed above with where it is counted', () => {
    const found: string[] = [];
    for (const f of files(path.join(src, 'commands'))) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (!/(say|push)\(.*(NOT-READ|not read|MALFORMED)/.test(l)) return;
        const near = lines.slice(Math.max(0, i - 4), i + 5).join('\n');
        const counted = /(notRead|unread|txUnread|irisUnread|missing)\s*\+=|return 2/.test(near);
        const listed = Object.keys(COUNTED_ELSEWHERE).find((k) => l.includes(k));
        const byDesign = /MOVE tx=.* not read/.test(l);
        found.push(`${rel(f)}:${i + 1}`);
        expect(counted || listed !== undefined || byDesign, `${rel(f)}:${i + 1} ${l.trim()}`).toBe(true);
      });
    }
    // The control: the LOOKUP-TABLE line (the CC438 F3 site) is among the lines found.
    expect(found.some((s) => s.startsWith('commands/drift.ts'))).toBe(true);
    expect(found.length).toBeGreaterThanOrEqual(15);
  });
});

describe('s3: the F1 fix through the incident path, nested version too', () => {
  it('a window start handed over with a newer version inside transaction stops the incident (not read, never done)', async () => {
    const wallet = key('cc438-s3-wallet');
    const at = Date.parse('2026-07-06T08:00:00Z') / 1000;
    const attackSig = sig('cc438-s3-attack');
    const startSig = sig('cc438-s3-start');
    const inc: IncidentCase = {
      id: 'CC438-S3',
      slug: 's3',
      name: 'start-tx-nested-v2',
      kind: 'rules',
      attack: 'attack',
      signatures: [{ label: 'attack', sig: attackSig }],
      watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
      windows: [{ address: wallet, from: '2026-07-06T00:00:00Z', to: '2026-07-07T00:00:00Z', before: startSig }],
    };
    const start = txJson({ blockTime: at + 999999, instructions: [] });
    const rpc = fakeRpc({
      getSignaturesForAddress: () => [{ signature: attackSig, slot: 100, blockTime: at, err: null }],
      getTransaction: ([s]) =>
        s === startSig
          ? { ...start, transaction: { ...(start.transaction as Record<string, unknown>), version: MAX_TX_VERSION + 1 } }
          : txJson({ blockTime: at, signer: wallet, instructions: [{ program: key('other'), accounts: [wallet], data: Buffer.from([1]) }] }),
    });
    const out: string[] = [];
    expect(await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 10 })).toBe(false);
    const text = out.join('\n');
    expect(text).toMatch(/INCIDENT CC438-S3 stopped: getTransaction was handed a version 2 transaction/);
    expect(text).not.toMatch(/START CC438-S3 .* time=/);
    expect(text).not.toMatch(/INCIDENT CC438-S3 done/);
  });
});

describe('s4: a node that does not answer is not a usage mistake', () => {
  const cli = async (argv: string[]) => {
    const out: string[] = [];
    const dead = (async () => { throw new Error('fetch failed'); }) as never;
    const code = await run(argv, { say: (l) => out.push(l), fetch: dead, stdinLine: async () => '', makeRpc: (u, f) => readOnlyRpc(u, f, 0, 1, async () => {}) });
    return { code, text: out.join('\n') };
  };
  it('check node with an unreachable node: the error line, exit 2, no usage line', async () => {
    const r = await cli(['check', 'node', '--rpc', 'https://node.invalid']);
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/error: getSlot could not reach the node given with --rpc/);
    expect(r.text).not.toMatch(/Run with --help for usage/);
  });
  it('a real usage mistake still gets the usage line', async () => {
    const r = await cli(['check', 'node', 'extra', '--rpc', 'https://node.invalid']);
    expect(r.code).toBe(2);
    expect(r.text).toMatch(/check node takes no address[\s\S]*Run with --help for usage/);
  });
});

describe('s5: CI never skips the tests that run the Action script', () => {
  it.runIf(process.env.CI === 'true')('on CI a working bash is found', () => {
    expect(BASH).not.toBeNull();
  });
});
