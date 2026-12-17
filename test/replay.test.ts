// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { TMM_V1, TMM_V2 } from '../src/cctp';
import { HELP, cctpArgs, loadIncidents, parseArgs, run } from '../src/cli';
import { type IncidentCase, firstOf, replayIncident } from '../src/commands/incident';
import { type FetchLike, type Rpc, readOnlyRpc } from '../src/rpc';
import { v2Accounts, v2Burn } from './cctp.test';
import { BIP76_PROPOSAL, SPL_GOVERNANCE_PROGRAM } from './fixtures/bip76';
import { accountInfo, fakeRpc, key, sig, txJson } from './helpers';

const FROM = Date.parse('2026-04-01T16:00:00Z') / 1000;
const TO = Date.parse('2026-04-01T17:00:00Z') / 1000;
const EVM_A = '0x00000000000000000000000000000000000000aa';
const evm = (last: number): Buffer => Buffer.concat([Buffer.alloc(31), Buffer.from([last])]);
const noFetch: FetchLike = async () => {
  throw new Error('no network in tests');
};

function cctpChain(): Rpc {
  const burner = key('burner');
  const burnTx = (amount: bigint, domain: number, last: number, t: number) => txJson({ signer: burner, blockTime: t, instructions: [{ program: TMM_V2, accounts: v2Accounts(burner), data: v2Burn({ amount, domain, minFinality: 2000, recipient: evm(last) }) }] });
  const txs: Record<string, Record<string, unknown>> = {
    [sig('b1')]: burnTx(2000000000000n, 0, 0xaa, FROM + 100),
    [sig('b2')]: burnTx(3000000000000n, 0, 0xaa, FROM + 200),
    [sig('b3')]: burnTx(500000000000n, 6, 0xbb, FROM + 300),
  };
  return fakeRpc({
    getFirstAvailableBlock: () => 0,
    getSlot: () => 1000,
    getBlockTime: ([s]) => FROM - 3600 + (s as number) * 10,
    getBlock: () => ({ signatures: [sig('end')], blockTime: TO }),
    getSignaturesForAddress: ([a]) =>
      a === TMM_V1
        ? []
        : [
            { signature: sig('b3'), slot: 3, blockTime: FROM + 300, err: null },
            { signature: sig('failed'), slot: 2, blockTime: FROM + 250, err: { InstructionError: [0, 'x'] } },
            { signature: sig('b2'), slot: 2, blockTime: FROM + 200, err: null },
            { signature: sig('b1'), slot: 1, blockTime: FROM + 100, err: null },
            { signature: sig('old'), slot: 0, blockTime: FROM - 10, err: null },
          ],
    getTransaction: ([s]) => txs[s as string] ?? null,
  });
}

describe('replay cctp through the CLI', () => {
  it('prints each burn at or above the floor, totals by recipient, and the measure line', async () => {
    const out: string[] = [];
    const code = await run(['replay', 'cctp', '--rpc', 'https://node.invalid/secret-path', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'], {
      say: (l) => out.push(l),
      fetch: noFetch,
      stdinLine: async () => '',
      makeRpc: () => cctpChain(),
    });
    expect(code).toBe(0);
    expect(out.filter((l) => l.startsWith('BURN '))).toHaveLength(2);
    expect(out).toContain('COVERAGE v1 CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3 pages=1 in-window=0 EMPTY');
    expect(out).toContain('COVERAGE v2 CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe pages=1 in-window=3 complete');
    expect(out).toContain(`TOTAL recipient=0:${EVM_A} burns=2 amount=5000000`);
    expect(out).toContain('READ transactions=3 of cap 12000 burns-all=3 burns-at-or-above-1000000-USDC=2');
    expect(out.at(-1)).toBe('MEASURE cctp: mode=window burns=2 malformed=0');
    expect(out.join('\n')).not.toContain('secret-path');
  });

  it('compares a burn with an Iris message when asked', async () => {
    const out: string[] = [];
    const iris: FetchLike = async (url) => {
      expect(url.startsWith('https://iris-api.circle.com/v2/messages/5?transactionHash=')).toBe(true);
      const body = { messages: [{ status: 'complete', decodedMessage: { destinationDomain: '0', decodedMessageBody: { mintRecipient: `0x000000000000000000000000${EVM_A.slice(2)}`, amount: '2000000000000' } } }] };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    };
    await run(['replay', 'cctp', '--rpc', 'https://node.invalid', '--sigs', sig('b1'), '--iris', '1'], { say: (l) => out.push(l), fetch: iris, stdinLine: async () => '', makeRpc: () => cctpChain() });
    expect(out.find((l) => l.startsWith('IRIS-AGREE'))).toMatch(/domain=yes recipient=yes amount=yes .*verdict=AGREE$/);
  });
});

describe('replay cctp resume', () => {
  const args = ['replay', 'cctp', '--rpc', 'https://node.invalid', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z', '--state', 'progress.json'];
  it('saves progress when a read keeps failing, then goes on with the same totals and no read twice', async () => {
    const files = new Map<string, string>();
    const stateStore = (f: string) => ({ load: () => files.get(f) ?? null, save: (t: string) => void files.set(f, t) });
    const chain = cctpChain();
    const failing: Rpc = async (m, p) => {
      if (m === 'getTransaction' && p[0] === sig('b2')) throw new Error('getTransaction refused (HTTP 429)');
      return chain(m, p);
    };
    const first: string[] = [];
    expect(await run(args, { say: (l) => first.push(l), fetch: noFetch, stdinLine: async () => '', makeRpc: () => failing, stateStore })).toBe(2);
    expect(first).toContain('STOPPED after 1 transactions; the progress is saved, run the same command again to go on');
    const read: string[] = [];
    const counting: Rpc = async (m, p) => {
      if (m === 'getTransaction') read.push(p[0] as string);
      return chain(m, p);
    };
    const second: string[] = [];
    expect(await run(args, { say: (l) => second.push(l), fetch: noFetch, stdinLine: async () => '', makeRpc: () => counting, stateStore })).toBe(0);
    expect(read).toEqual([sig('b2'), sig('b3')]);
    expect(second.some((l) => l.startsWith('RESUME state read=1 burns-at-or-above-1000000-USDC=1 '))).toBe(true);
    expect(second.filter((l) => l.startsWith('BURN '))).toHaveLength(2);
    expect(second).toContain(`TOTAL recipient=0:${EVM_A} burns=2 amount=5000000`);
    expect(second).toContain('READ transactions=3 of cap 12000 burns-all=3 burns-at-or-above-1000000-USDC=2');
  });
  it('refuses a state file made for another window', async () => {
    const files = new Map([['progress.json', JSON.stringify({ kind: 'solana-fundflow-watch/cctp-state', version: 1, from: 'x', to: 'y', minUsdc: 1, before: 's', done: [], all: 0, bad: 0, printed: [] })]]);
    const out: string[] = [];
    const code = await run(args, { say: (l) => out.push(l), fetch: noFetch, stdinLine: async () => '', makeRpc: () => cctpChain(), stateStore: (f) => ({ load: () => files.get(f) ?? null, save: () => {} }) });
    expect(code).toBe(2);
    expect(out.join(' ')).toMatch(/not this window/);
  });
  it('takes --state with a window only', async () => {
    expect(await run(['replay', 'cctp', '--rpc', 'https://n.invalid', '--recent', '--state', 'p.json'], { say: () => {}, fetch: noFetch, stdinLine: async () => '', makeRpc: () => cctpChain() })).toBe(2);
  });
});

describe('CLI arguments', () => {
  const io = { say: () => {}, fetch: noFetch, stdinLine: async () => '' };
  it('requires --rpc, with no default node', async () => {
    const out: string[] = [];
    expect(await run(['check', 'multisig', key('x')], { ...io, say: (l) => out.push(l) })).toBe(2);
    expect(out[0]).toMatch(/--rpc <url> is required/);
  });
  it('reads the node URL from standard input with --rpc -', async () => {
    let seen = '';
    await run(['check', 'multisig', key('x'), '--rpc', '-'], {
      ...io,
      stdinLine: async () => 'https://node.invalid/from-stdin\n',
      makeRpc: (url: string, f: FetchLike) => {
        seen = url;
        return readOnlyRpc(url, f, 0, 1, async () => {});
      },
    });
    expect(seen).toBe('https://node.invalid/from-stdin');
  });
  it('refuses unknown options, commands and http URLs', async () => {
    expect(await run(['replay', 'cctp', '--rpc', 'https://n.invalid', '--bogus'], io)).toBe(2);
    expect(await run(['send', 'tx', '--rpc', 'https://n.invalid'], io)).toBe(2);
    expect(await run(['check', 'multisig', key('x'), '--rpc', 'http://n.invalid'], io)).toBe(2);
    expect(await run(['check', 'multisig', key('x'), '--rpc', 'https://n.invalid', '--fail-on-weak'], io)).toBe(2);
  });
  it('checks --sigs and the window', () => {
    expect(() => cctpArgs(parseArgs(['--sigs', 'nope']).opts)).toThrow(/not a signature/);
    expect(() => cctpArgs(parseArgs(['--from', '2026-04-02T00:00:00Z', '--to', '2026-04-01T00:00:00Z']).opts)).toThrow(/after --from/);
    expect(cctpArgs(parseArgs(['--recent']).opts).mode).toBe('recent');
  });
  it('the help names every command and says it never sends a transaction', () => {
    for (const c of ['replay cctp', 'replay incident', 'realms proposal', 'check multisig', 'check program']) expect(HELP).toContain(c);
    expect(HELP).toContain('It never signs or sends a transaction.');
  });
  it('ships six incidents, each with a slug the help names', () => {
    const { incidents } = loadIncidents();
    expect(incidents.map((i) => i.slug)).toEqual(['drift', 'bonkdao-bip76', 'wormhole', 'raydium', 'loopscale', 'mango']);
    for (const i of incidents) expect(HELP).toContain(i.slug);
  });
});

describe('replay incident', () => {
  const wallet = key('treasury');
  const attack = sig('attack');
  const inc: IncidentCase = {
    id: 'T1',
    slug: 'test',
    name: 'Made-up incident',
    kind: 'rules',
    attack: 'attack',
    signatures: [{ label: 'attack', sig: attack }],
    watch: { wallets: [wallet], programs: [], mints: [], multisigs: [], councilKeys: [] },
    windows: [{ address: wallet, from: '2026-07-01T00:00:00Z', to: '2026-07-07T00:00:00Z' }],
    realmsProposal: '6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj',
    note: 'A made-up case.',
  };
  const t0 = Date.parse('2026-07-06T08:26:28Z') / 1000;
  const outflow = (t: number) =>
    txJson({
      signer: key('payer'),
      blockTime: t,
      instructions: [{ program: TMM_V2, accounts: v2Accounts(wallet), data: v2Burn({ amount: 9000000n, domain: 0, minFinality: 2000, recipient: evm(0xaa) }) }],
      meta: { fee: 5000, preBalances: Array(20).fill(10), postBalances: Array(20).fill(10), preTokenBalances: [{ accountIndex: 1, mint: key('usdc-mint'), owner: wallet, uiTokenAmount: { amount: '9000000', decimals: 6 } }], postTokenBalances: [{ accountIndex: 1, mint: key('usdc-mint'), owner: wallet, uiTokenAmount: { amount: '0', decimals: 6 } }] },
    });

  it('prints alerts, the burn they followed, the DAO draft time and the lead', async () => {
    const out: string[] = [];
    const rpc = fakeRpc({
      getSignaturesForAddress: () => [
        { signature: attack, slot: 2, blockTime: t0, err: null },
        { signature: sig('earlier'), slot: 1, blockTime: t0 - 60, err: null },
        { signature: sig('before-window'), slot: 0, blockTime: Date.parse('2026-06-01T00:00:00Z') / 1000, err: null },
      ],
      getTransaction: ([s]) => (s === attack ? outflow(t0) : s === sig('earlier') ? outflow(t0 - 60) : null),
      getAccountInfo: () => accountInfo(SPL_GOVERNANCE_PROGRAM, BIP76_PROPOSAL),
    });
    expect(await replayIncident(inc, { rpc, say: (l) => out.push(l), maxTx: 100 })).toBe(true);
    expect(out).toContain(`READ T1 ${wallet} txs=2 complete`);
    expect(out.filter((l) => l.startsWith('ALERT T1 ') && l.includes('SA-210 WALLET_OUTFLOW'))).toHaveLength(2);
    expect(out.filter((l) => l.startsWith('FOLLOW T1 BURN '))).toHaveLength(2);
    expect(out).toContain(`DAO T1 proposal=6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj drafted=2026-06-30T08:25:24Z lead-to-attack=${t0 - Date.parse('2026-06-30T08:25:24Z') / 1000}`);
    expect(out).toContain('FIRST T1 attack=2026-07-06T08:26:28Z first-alert=2026-07-06T08:25:28Z lead=60 alerts=2 before-attack=1');
    expect(out.at(-1)).toBe('INCIDENT T1 done');
  });

  it('keeps a "no warning" result: no alert means lead=none, not a failure', async () => {
    const out: string[] = [];
    const quiet: IncidentCase = { ...inc, watch: { ...inc.watch, wallets: [key('someone-else')] }, windows: [], realmsProposal: undefined };
    const rpc = fakeRpc({ getTransaction: () => outflow(t0) });
    expect(await replayIncident(quiet, { rpc, say: (l) => out.push(l), maxTx: 100 })).toBe(true);
    expect(out).toContain('FIRST T1 attack=2026-07-06T08:26:28Z first-alert=none lead=none alerts=0 before-attack=0');
  });

  it('computes lead as attack minus first alert', () => {
    expect(firstOf([100, 50, null], 100)).toEqual({ first: 50, lead: 50, count: 3, before: 1 });
    expect(firstOf([100], 100).lead).toBe(0);
    expect(firstOf([], 100).lead).toBeNull();
  });
});

describe('replay cctp --recent says when it stops', () => {
  const recent = async (extra: string[]) => {
    const out: string[] = [];
    await run(['replay', 'cctp', '--rpc', 'https://node.invalid', '--recent', ...extra], { say: (l) => out.push(l), fetch: (async () => { throw new Error('no fetch'); }) as never, stdinLine: async () => '', makeRpc: () => cctpChain() });
    return out;
  };
  it('prints a STOP line once 3 burns are shown and signatures are left unread', async () => {
    const out = await recent(['--limit', '100']);
    expect(out.filter((l) => l.startsWith('BURN ')).length).toBe(3);
    expect(out).toContain('STOP --recent shows at most 3 burns: 3 shown after reading 3 of 4 signatures');
  });
  it('help and README say what --limit counts', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    expect(HELP).toContain('--limit <n>        With --recent: how many of the newest signatures to read, 1 to 1000 (default 100).\n                     It is not the number of burns shown.');
    expect(readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')).toContain('`--recent` reads the newest `--limit` signatures (default 100) and shows at most the first 3 burns among them.');
  });
});

describe('replay cctp --recent stops at the third burn, inside a transaction too', () => {
  it('three transactions of two burns each give 3 BURN lines, 3 in MEASURE, and a STOP line', async () => {
    const burner = key('two-burns burner');
    const ix = (n: number) => ({ program: TMM_V2, accounts: v2Accounts(burner), data: v2Burn({ amount: BigInt(n) * 1000000n, domain: 0, minFinality: 2000, recipient: evm(0xaa) }) });
    const t = (i: number) => txJson({ signer: burner, blockTime: FROM + i, instructions: [ix(10 + i), ix(20 + i)] });
    const txs: Record<string, Record<string, unknown>> = { [sig('d1')]: t(1), [sig('d2')]: t(2), [sig('d3')]: t(3) };
    const rpc = fakeRpc({
      getSignaturesForAddress: () => ['d3', 'd2', 'd1'].map((s, i) => ({ signature: sig(s), slot: 3 - i, blockTime: FROM, err: null })),
      getTransaction: ([s]) => txs[s as string] ?? null,
    });
    const out: string[] = [];
    await run(['replay', 'cctp', '--rpc', 'https://node.invalid', '--recent'], { say: (l) => out.push(l), fetch: (async () => { throw new Error('no fetch'); }) as never, stdinLine: async () => '', makeRpc: () => rpc });
    expect(out.filter((l) => l.startsWith('BURN ')).length).toBe(3);
    expect(out.some((l) => l.startsWith('MEASURE cctp: mode=recent burns=3 '))).toBe(true);
    expect(out).toContain('STOP --recent shows at most 3 burns: 3 shown after reading 2 of 3 signatures');
  });
});
