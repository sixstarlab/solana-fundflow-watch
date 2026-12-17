// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// `check multisig` on a Squads v3 multisig. `check program` already reads v3 (parseSquadsV3Ms); `check multisig` read
// only a Squads v4 owner and answered NOT-READ, exit 2, for a v3 council such as Meteora's. The account BYTES here are
// made by the fixture in the v3 `Ms` layout; no real member key is used. A v3 multisig has no time lock and no config
// authority: its settings change only through its own approved transactions.
import { describe, expect, it } from 'vitest';
import { checkMultisigs } from '../src/commands/check';
import { SQUADS_V3, squadsV3Ms } from './fixtures/accounts';
import { accountInfo, fakeRpc, key } from './helpers';

const MS = 'CoEsykatDegLB7pcMJia79JSriDdi71nPnjgeSfw623k';
const members = (n: number) => Array.from({ length: n }, (_, i) => key(`check-v3-member-${i}`));

const go = async (owner: string, bytes: Buffer) => {
  const out: string[] = [];
  const code = await checkMultisigs([MS], { rpc: fakeRpc({ getAccountInfo: () => accountInfo(owner, bytes) }), say: (l) => out.push(l) });
  return { code, out };
};

describe('check multisig: Squads v3', () => {
  it('reads a v3 council of 4 of 7 as healthy-by-count, with no time lock and no config authority', async () => {
    const { code, out } = await go(SQUADS_V3, squadsV3Ms(4, members(7)));
    expect(out[0]).toBe(`MULTISIG ${MS} threshold=4 voters=7 members=7 time-lock=0s config-authority=none weak=no squads=v3`);
    expect(out[1]).toBe('CHECK multisig: 1 asked, 1 read, 0 weak, 0 not read');
    expect(code).toBe(0);
  });

  it('a v3 council of 2 of 5 is weak (few), exit 1', async () => {
    const { code, out } = await go(SQUADS_V3, squadsV3Ms(2, members(5)));
    expect(out[0]).toContain('weak=few squads=v3');
    expect(code).toBe(1);
  });

  it('the same bytes under another owner are still not read, exit 2', async () => {
    const { code, out } = await go(key('another program'), squadsV3Ms(4, members(7)));
    expect(out[0]).toContain('NOT-READ');
    expect(code).toBe(2);
  });
});
