// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { type DriftCase, MULTISIG_CREATE_V2, nonceSetup, parseMultisig, parseMultisigCreate, parseProgramData, replayDrift } from '../src/commands/drift';
import { loadIncidents } from '../src/cli';
import { programDataAccount, squadsV4Multisig } from './fixtures/accounts';
import { fakeRpc, key, keyBytes, u16, u32 } from './helpers';

describe('Drift replay helpers', () => {
  it('reads programdata with and without an upgrade authority', () => {
    expect(parseProgramData(programDataAccount(key('auth')))).toEqual({ slot: 123, authority: key('auth') });
    expect(parseProgramData(programDataAccount(null))).toEqual({ slot: 123, authority: null });
    expect(parseProgramData(Buffer.alloc(13))).toBeNull();
  });

  it('reads a multisig account and a multisig_create_v2 at birth', () => {
    expect(parseMultisig(squadsV4Multisig({ threshold: 2, timeLock: 0, members: [[key('a'), 7], [key('b'), 7]] }))).toEqual({ threshold: 2, timeLock: 0, members: [key('a'), key('b')], votes: [true, true] });
    const create = Buffer.concat([MULTISIG_CREATE_V2, Buffer.from([0]), u16(2), u32(5), ...Array.from({ length: 5 }, (_, i) => Buffer.concat([keyBytes(key(`m${i}`)), Buffer.from([7])])), u32(0)]);
    expect(parseMultisigCreate(create)).toEqual({ threshold: 2, timeLock: 0, voters: 5, members: 5, configAuthority: null });
  });

  it('reads a durable nonce set-up and its authority', () => {
    const data = Buffer.concat([u32(6), keyBytes(key('council'))]);
    expect(nonceSetup({ programId: '11111111111111111111111111111111', accounts: [key('nonce')], data })).toEqual({ event: 'initialize', nonce: key('nonce'), authority: key('council') });
    expect(nonceSetup({ programId: key('other'), accounts: [], data })).toBeNull();
  });

  it('the shipped Drift case names the program and the State account', () => {
    const d = loadIncidents().incidents.find((i) => i.slug === 'drift') as DriftCase;
    expect(d.program).toBe('dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH');
    expect(d.adminAccounts.map((a) => a.account)).toEqual(['State']);
  });

  it('stops with a reason, not a clean result, when the program does not read', async () => {
    const d = loadIncidents().incidents.find((i) => i.slug === 'drift') as DriftCase;
    const out: string[] = [];
    const rpc = fakeRpc({ getAccountInfo: () => ({ context: { slot: 1 }, value: null }), getSignaturesForAddress: () => [], getTransaction: () => null, getProgramAccounts: () => [] });
    await expect(replayDrift(d, { rpc, say: (l) => out.push(l) })).rejects.toThrow('dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH is not an upgradeable program');
    expect(out).toEqual(['WINDOW 2026-03-20T00:00:00Z to 2026-04-03T00:00:00Z']);
  });
});
