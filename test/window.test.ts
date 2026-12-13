// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// `replay window`: the Drift control replay for any program and window, so the durable nonce windows measured on the
// box (a busy program's third-party nonce swaps, a multisig takeover) can be re-run from this repository alone.
import { describe, expect, it } from 'vitest';
import { run, windowCase, parseArgs } from '../src/cli';
import { LOADER, SQUADS_V4, programAccount, programDataAccount, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key, sig, txJson, u32 } from './helpers';

const SYSTEM = '11111111111111111111111111111111';
const PROGRAM = key('window-program');
const PD = key('window-programdata');
const AUTH = key('window-upgrade-authority');
const MS = key('window-multisig');
const ALSO = key('window-admin');
const T = Date.parse('2026-04-01T16:05:18Z') / 1000;

const advance = (authority: string) => ({ program: SYSTEM, accounts: [key('a-nonce'), key('recent-blockhashes'), authority], data: u32(4) });
const squadsCall = { program: SQUADS_V4, accounts: [MS, AUTH], data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) };
const TXS: Record<string, Record<string, unknown>> = {
  [sig('w-auth')]: txJson({ slot: 10, blockTime: T - 60, signer: AUTH, instructions: [squadsCall] }),
  [sig('w-takeover')]: txJson({ slot: 20, blockTime: T, signer: key('council-member'), instructions: [advance(key('council-member')), squadsCall] }),
  [sig('w-swap')]: txJson({ slot: 30, blockTime: T + 60, signer: key('bot'), instructions: [advance(key('bot')), { program: PROGRAM, accounts: [key('trader'), PD, key('pool')], data: Buffer.from([7, 7]) }] }),
};
const LISTS: Record<string, string[]> = { [AUTH]: [sig('w-auth')], [MS]: [sig('w-takeover')], [ALSO]: [sig('w-swap')] };

function chain() {
  return fakeRpc({
    getAccountInfo: ([a]) => {
      if (a === PROGRAM) return accountInfo(LOADER, programAccount(PD));
      if (a === PD) return accountInfo(LOADER, programDataAccount(AUTH));
      if (a === MS) return accountInfo(SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[key('m1'), 7], [key('m2'), 7], [key('m3'), 7]] }));
      return { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: ([a]) => (LISTS[a as string] ?? []).map((s) => ({ signature: s, slot: (TXS[s]!.slot as number), blockTime: TXS[s]!.blockTime, err: null })),
    getTransaction: ([s]) => TXS[s as string] ?? null,
    getProgramAccounts: () => [],
  });
}

const base = ['replay', 'window', '--rpc', 'https://node.invalid', '--program', PROGRAM, '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z'];
const cli = async (argv: string[]) => {
  const out: string[] = [];
  const code = await run(argv, { say: (l) => out.push(l), fetch: async () => { throw new Error('no fetch'); }, stdinLine: async () => '', makeRpc: () => chain() });
  return { code, out };
};

describe('replay window', () => {
  it('finds the multisig on the chain and fires SA-596 for the takeover shape only, not for a third-party nonce swap', async () => {
    const { code, out } = await cli([...base, '--also', ALSO]);
    expect(code).toBe(0);
    expect(out[0]).toBe(`RUN replay window program=${PROGRAM}`);
    expect(out).toContain(`FOUND multisig=${MS} threshold-NOW=2 of 3 time-lock-NOW=0s`);
    const on596 = out.filter((l) => l.startsWith('ALERT on ') && l.includes(' SA-596 '));
    expect(on596).toHaveLength(1);
    expect(on596[0]).toContain(`sig=${sig('w-takeover')}`);
    expect(on596[0]).toContain(`target=${MS}`);
    expect(on596[0]).toContain('2026-04-01T16:05:18Z');
    expect(out.some((l) => l.includes(sig('w-swap')) && l.startsWith('ALERT'))).toBe(false);
    expect(out.some((l) => l.startsWith('NONCE-FIRST ') && l.includes(sig('w-swap')))).toBe(true);
    expect(out.find((l) => l.startsWith('REPLAY window: '))).toMatch(/^REPLAY window: transactions=3 failed=0 multisigs=1 /);
    expect(out.at(-1)).toBe('RUN replay window done');
  });

  it('without --also the swap is never read, so nothing about it is printed', async () => {
    const { code, out } = await cli(base);
    expect(code).toBe(0);
    expect(out.some((l) => l.includes(sig('w-swap')))).toBe(false);
    expect(out.find((l) => l.startsWith('REPLAY window: '))).toMatch(/transactions=2 /);
  });

  it('refuses bad input before any read', async () => {
    const bad = async (argv: string[], msg: string) => {
      const { code, out } = await cli(argv);
      expect(code).toBe(2);
      expect(out[0]).toBe(`error: ${msg}`);
    };
    await bad(base.filter((_, i) => i !== 4 && i !== 5), 'replay window needs --program <address>');
    await bad([...base, '--also', 'not-an-address'], '--also takes 1 to 20 addresses, comma separated');
    await bad([...base, '--max-pages', '201'], '--max-pages takes a whole number up to 200');
    await bad([...base.slice(0, 9), '2026-04-01T15:00:00Z'], '--to must be after --from');
    await bad(['replay', 'cctp', '--rpc', 'https://node.invalid', '--recent', '--program', PROGRAM], '--program works with replay window only');
    await bad([...base, PROGRAM], 'replay window takes no address; give the program with --program');
  });

  it('builds the same case shape as the shipped Drift case, with nothing named in advance', () => {
    const w = windowCase(parseArgs([...base, '--also', `${ALSO},${AUTH}`, '--max-pages', '5']).opts);
    expect(w).toMatchObject({ slug: 'window', kind: 'program-control', program: PROGRAM, maxPagesPerAddress: 5, adminAccounts: [], extraAddresses: [ALSO, AUTH], multisigs: [], councilKeys: [], mints: [] });
  });
});
