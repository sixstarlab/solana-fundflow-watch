// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// A Squads v3 multisig typed in directly. Reached through a program, a v3 multisig reads as a multisig; typed in
// directly it fell through to "controlled by another program" (pda_other), because only a Squads v4 owner was read
// at that step. The address is Meteora's real v3 multisig; the account BYTES here are made by the fixture, in the
// v3 `Ms` layout this file's parser reads (squads-mpl state.rs), with the threshold and member count the chain shows
// (4 of 7, read by the box on 2026-12-16). No real member key is used.
import { describe, expect, it } from 'vitest';
import { checkPrograms } from '../src/commands/program';
import { isOnCurve } from '../src/curve';
import { SQUADS_V3, squadsV3Ms } from './fixtures/accounts';
import { accountInfo, fakeRpc, key } from './helpers';

const METEORA_V3_MULTISIG = 'CoEsykatDegLB7pcMJia79JSriDdi71nPnjgeSfw623k';
const MEMBERS: string[] = [];
for (let i = 0; MEMBERS.length < 7; i += 1) if (isOnCurve(key(`v3-direct-member-${i}`)) === true) MEMBERS.push(key(`v3-direct-member-${i}`));

const check = async (owner: string) => {
  const out: string[] = [];
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => (a === METEORA_V3_MULTISIG ? accountInfo(owner, squadsV3Ms(4, MEMBERS)) : { context: { slot: 1 }, value: null }),
    getSignaturesForAddress: () => [],
  });
  const code = await checkPrograms([METEORA_V3_MULTISIG], { rpc, say: (l) => out.push(l) });
  return { code, out, control: out.find((l) => l.startsWith('CONTROL ')) ?? '' };
};

describe('check program: a Squads v3 multisig typed in directly', () => {
  it('the address is off the curve, so it is never a key', () => {
    expect(isOnCurve(METEORA_V3_MULTISIG)).toBe(false);
  });

  it('reads as a multisig, 4 of 7, no time lock, with its members', async () => {
    const r = await check(SQUADS_V3);
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe(`PROGRAM ${METEORA_V3_MULTISIG} kind=multisig programdata=none upgrade-authority=none`);
    expect(r.control).toMatch(/grade=council_no_window keys-to-take=4 window=0s unproven=no/);
    expect(r.out.filter((l) => l.startsWith('PATH role=member ')).length).toBe(7);
    expect(r.out.some((l) => l.includes('pda_other'))).toBe(false);
  });

  it('the same bytes owned by another program are not read as a Squads multisig', async () => {
    const r = await check('dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf');
    expect(r.out[0]).not.toContain('kind=multisig');
    expect(r.out.some((l) => l.startsWith('PATH role=member '))).toBe(false);
  });
});
