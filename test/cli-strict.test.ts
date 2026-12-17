// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Nothing a user types is dropped without a word: an option given twice is refused (before, the last one won), a count
// of 0 that would read nothing is refused (before, --limit 0 ran and --max-pages 0 became 1), and a usage error is
// found before the first line of a run is printed.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { run } from '../src/cli';

const SIG = base58Encode(createHash('sha512').update('strict sig a').digest());
const SIG2 = base58Encode(createHash('sha512').update('strict sig b').digest());
const KEY = base58Encode(createHash('sha256').update('strict key').digest());
const FROM = '2026-04-01T16:00:00Z';
const TO = '2026-04-01T17:00:00Z';
const NODE = 'https://node.invalid';
const cli = async (args: string[]) => {
  const out: string[] = [];
  const code = await run(args, { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { throw new Error('dead node'); }) as never });
  return { code, out };
};

describe('an option given twice is refused, on every command', () => {
  const cases: [string[], string][] = [
    [['replay', 'cctp', '--sigs', SIG, '--sigs', SIG2, '--rpc', NODE], 'sigs'],
    [['replay', 'cctp', '--rpc', NODE, '--rpc', NODE, '--recent'], 'rpc'],
    [['replay', 'cctp', '--from', FROM, '--from', FROM, '--to', TO, '--rpc', NODE], 'from'],
    [['replay', 'incident', 'raydium', '--stake', KEY, '--stake=' + KEY, '--rpc', NODE], 'stake'],
    [['replay', 'window', '--program', KEY, '--program', KEY, '--from', FROM, '--to', TO, '--rpc', NODE], 'program'],
    [['pack', 'verify', 'x', '--quiet', '--quiet'], 'quiet'],
    [['check', 'program', KEY, '--fail-on-weak', '--fail-on-weak', '--rpc', NODE], 'fail-on-weak'],
    [['check', 'multisig', KEY, '--rpc', NODE, '--rpc', NODE], 'rpc'],
    [['realms', 'proposal', KEY, '--rpc', NODE, '--rpc=' + NODE], 'rpc'],
  ];
  for (const [args, opt] of cases) {
    it(`${args.slice(0, 2).join(' ')} --${opt} twice`, async () => {
      const r = await cli(args);
      expect([r.code, r.out[0]]).toEqual([2, `error: --${opt} is given twice`]);
    });
  }
});

describe('a count that would read nothing is refused', () => {
  const cases: [string[], string][] = [
    [['replay', 'cctp', '--recent', '--limit', '0', '--rpc', NODE], 'error: --limit takes a whole number from 1 to 1000'],
    [['replay', 'cctp', '--from', FROM, '--to', TO, '--max-tx', '0', '--rpc', NODE], 'error: --max-tx takes a whole number from 1 to 50000'],
    [['replay', 'window', '--program', KEY, '--from', FROM, '--to', TO, '--max-pages', '0', '--rpc', NODE], 'error: --max-pages takes a whole number from 1 to 200'],
  ];
  for (const [args, line] of cases) {
    it(line.slice(7), async () => {
      const r = await cli(args);
      expect([r.code, r.out[0]]).toEqual([2, line]);
    });
  }
  it('0 still works where it means something (control): --min-usdc 0 shows every burn, --iris 0 asks Circle nothing', async () => {
    const r = await cli(['replay', 'cctp', '--from', FROM, '--to', TO, '--min-usdc', '0', '--iris', '0', '--rpc', NODE]);
    expect(r.out[0]).toBe(`MODE window WINDOW ${FROM} to ${TO} min-usdc=0`);
  });
});

describe('a usage error comes before the first line of a run', () => {
  it('replay cctp --sigs with --state prints only the error', async () => {
    const r = await cli(['replay', 'cctp', '--sigs', SIG, '--state', 'f.json', '--rpc', NODE]);
    expect([r.code, r.out[0]]).toEqual([2, 'error: --state <file> works with replay cctp --from and --to only']);
  });
  it('replay cctp --recent with --state prints only the error', async () => {
    const r = await cli(['replay', 'cctp', '--recent', '--state', 'f.json', '--rpc', NODE]);
    expect([r.code, r.out[0]]).toEqual([2, 'error: --state <file> works with replay cctp --from and --to only']);
  });
});
