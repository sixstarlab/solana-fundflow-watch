// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// --stake: name the stake accounts that belong to a watched wallet, so a program address wallet (a Squads vault, a DAO
// treasury) that may have signed through its program still raises SA-617 / SA-618 for THOSE stake accounts. Without it a
// program address wallet raises nothing from an inner instruction, because anyone can list it on his own stake account.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode } from '../src/base58';
import { run } from '../src/cli';
import { type IncidentCase, alertsOf } from '../src/commands/incident';
import { isOnCurve } from '../src/curve';
import { PROGRAMS } from '../src/decode';
import type { SolTransaction } from '../src/tx';

const k = (seed: string): string => base58Encode(createHash('sha256').update(seed).digest());
const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const PDA = [...Array(40).keys()].map((i) => k(`stake flag pda ${i}`)).find((a) => isOnCurve(a) === false)!;
const STAKE = k('stake flag stake');
const NEW = k('stake flag new');
const inc = { id: 'T', slug: 't', name: 't', watch: { wallets: [PDA], programs: [], mints: [], multisigs: [], councilKeys: [] } } as unknown as IncidentCase;
const tx = {
  signature: 'stakeFlagSig',
  slot: 1,
  success: true,
  signers: [k('stake flag payer')],
  inner: [false, true],
  instructions: [
    { programId: k('stake flag program'), accounts: [], data: new Uint8Array() },
    { programId: PROGRAMS.stake, accounts: [STAKE, PDA], data: Uint8Array.from([...u32(1), ...createHash('sha256').update('stake flag new').digest(), ...u32(1)]) },
  ],
} as unknown as SolTransaction;
const cli = async (args: string[]) => {
  const out: string[] = [];
  const code = await run(args, { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '' });
  return { code, out };
};

describe('--stake', () => {
  it('a named stake account lets a program address wallet raise SA-617 from an inner instruction', () => {
    expect(alertsOf(inc, {}, tx)).toEqual([]);
    const lines = alertsOf(inc, {}, tx, new Set([STAKE])).map((a) => a.line);
    expect(lines).toEqual([`SA-617 WALLET_STAKE_AUTHORITY_CHANGE sig=stakeFlagSig role=withdrawer signed=unproven stake=${STAKE} to=${NEW} wallet=${PDA}`]);
  });

  it('works with replay incident only, and takes 1 to 20 addresses', async () => {
    const w = await cli(['replay', 'window', '--program', 'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z', '--stake', STAKE, '--rpc', 'https://node.invalid']);
    expect([w.code, w.out[0]]).toEqual([2, 'error: --stake works with replay incident only']);
    const bad = await cli(['replay', 'incident', 'drift', '--stake', 'notanaddress', '--rpc', 'https://node.invalid']);
    expect([bad.code, bad.out[0]]).toEqual([2, 'error: --stake takes 1 to 20 stake account addresses, comma separated']);
  });
});
