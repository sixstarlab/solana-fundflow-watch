// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// replay cctp runs one of three ways: --sigs, --recent, or a --from/--to window. Before this, giving two of them ran the
// first in that order and silently dropped the other, and an option the chosen way never reads (--limit outside --recent,
// --min-usdc and --max-tx outside a window) was accepted and ignored. Both are refused now, before any read.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { run } from '../src/cli';

const SIG = base58Encode(createHash('sha512').update('cctp modes sig').digest());
const FROM = '2026-04-01T16:00:00Z';
const TO = '2026-04-01T17:00:00Z';
const NODE = 'https://node.invalid';
const cli = async (args: string[]) => {
  const out: string[] = [];
  const code = await run(['replay', 'cctp', '--rpc', NODE, ...args], { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { throw new Error('dead node'); }) as never });
  return { code, out };
};

describe('replay cctp takes one way to run', () => {
  const two = 'error: replay cctp runs one way at a time: give --sigs, --recent, or --from with --to';
  const cases: string[][] = [
    ['--recent', '--from', FROM, '--to', TO],
    ['--sigs', SIG, '--from', FROM, '--to', TO],
    ['--sigs', SIG, '--recent'],
    ['--sigs', SIG, '--from', FROM],
    ['--recent', '--to', TO],
  ];
  for (const c of cases) {
    it(c.filter((a) => a.startsWith('--')).join(' '), async () => {
      const r = await cli(c);
      expect([r.code, r.out[0]]).toEqual([2, two]);
    });
  }
});

describe('an option the chosen way does not read is refused', () => {
  const cases: [string[], string][] = [
    [['--sigs', SIG, '--limit', '5'], 'error: --limit does not work with replay cctp --sigs'],
    [['--from', FROM, '--to', TO, '--limit', '5'], 'error: --limit does not work with replay cctp --from/--to'],
    [['--sigs', SIG, '--min-usdc', '5'], 'error: --min-usdc does not work with replay cctp --sigs'],
    [['--recent', '--min-usdc', '5'], 'error: --min-usdc does not work with replay cctp --recent'],
    [['--sigs', SIG, '--max-tx', '5'], 'error: --max-tx does not work with replay cctp --sigs'],
    [['--recent', '--max-tx', '5'], 'error: --max-tx does not work with replay cctp --recent'],
  ];
  for (const [args, line] of cases) {
    it(line.slice(7), async () => {
      const r = await cli(args);
      expect([r.code, r.out[0]]).toEqual([2, line]);
    });
  }

  it('--recent with a value and --sigs with none are refused, not run another way', async () => {
    expect((await cli(['--recent', '5'])).out[0]).toBe('error: --recent takes no value');
    expect((await cli(['--sigs'])).out[0]).toBe('error: --sigs takes 1 to 10 signatures');
  });

  it('each way still runs with the options it reads (control: refused only by the dead node, not by the arguments)', async () => {
    for (const args of [['--sigs', SIG, '--iris', '1'], ['--recent', '--limit', '5', '--iris', '1'], ['--from', FROM, '--to', TO, '--min-usdc', '5', '--max-tx', '5', '--iris', '1']]) {
      const r = await cli(args);
      expect(r.out.some((l) => l.startsWith('MODE '))).toBe(true);
    }
  });
});
