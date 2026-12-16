// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// A value that is not an address is named as such, before any read. A wrong count and a wrong value
// get different lines, so a stranger who mistypes one address is not told to change how many they gave.
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { key } from './helpers';

const RPC = ['--rpc', 'https://node.invalid'];
const cli = async (argv: string[]) => {
  const out: string[] = [];
  let reads = 0;
  const code = await run(argv, {
    say: (l) => out.push(l),
    fetch: async () => {
      reads += 1;
      throw new Error('no fetch');
    },
    stdinLine: async () => '',
  });
  return { code, out, reads };
};

describe('an argument that is not an address', () => {
  it('check program says which value is not an address', async () => {
    const { code, out, reads } = await cli(['check', 'program', 'notanaddress', ...RPC]);
    expect(code).toBe(2);
    expect(out[0]).toBe('error: check program: "notanaddress" is not a Solana address');
    expect(reads).toBe(0);
  });

  it('check program names the first bad value among good ones', async () => {
    const { out } = await cli(['check', 'program', key('good-one'), '0xabc', ...RPC]);
    expect(out[0]).toBe('error: check program: "0xabc" is not a Solana address');
  });

  it('check multisig says which value is not an address', async () => {
    const { code, out } = await cli(['check', 'multisig', 'notanaddress', ...RPC]);
    expect(code).toBe(2);
    expect(out[0]).toBe('error: check multisig: "notanaddress" is not a Solana address');
  });

  it('realms proposal says the value is not an address', async () => {
    const { out } = await cli(['realms', 'proposal', 'notanaddress', ...RPC]);
    expect(out[0]).toBe('error: realms proposal: "notanaddress" is not a Solana address');
  });

  it('a long bad value is cut to 20 characters', async () => {
    const { out } = await cli(['check', 'program', 'x'.repeat(60), ...RPC]);
    expect(out[0]).toBe(`error: check program: "${'x'.repeat(20)}" is not a Solana address`);
  });

  it('the count lines stay for a wrong count', async () => {
    expect((await cli(['check', 'program', ...RPC])).out[0]).toBe('error: check program takes 1 to 20 addresses');
    const many = Array.from({ length: 21 }, (_, i) => key(`p${i}`));
    expect((await cli(['check', 'program', ...many, ...RPC])).out[0]).toBe('error: check program takes 1 to 20 addresses');
  });
});
