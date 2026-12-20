// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// AG CC439 (2026-12-20). Two findings, each red on v0.1.8:
// (1) `check program` and `check multisig` disagreed on the same settings: a 4 of 9 council with no wait was "council,
//     not weak" in one and weak=few in the other, and one key behind a time lock was weak in check program only. Both
//     commands now flag exactly the settings the other flags.
// (2) `check program` printed a member line for a Squads v4 member that cannot vote (Drift's 7qipz: 7 member lines under
//     voters=6), as if that key could approve. Member lines now say voter=yes or voter=no.
// The account BYTES here are made by the fixtures; no real member key is used.
import { describe, expect, it } from 'vitest';
import { checkMultisigs } from '../src/commands/check';
import { parseMultisig } from '../src/commands/drift';
import { checkPrograms } from '../src/commands/program';
import { isOnCurve } from '../src/curve';
import { gradeOf, isWeakControl } from '../src/keySafety';
import { LOADER, SQUADS_V4, offKey, programAccount, programDataAccount, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key } from './helpers';

const KEYS: string[] = [];
for (let i = 0; KEYS.length < 14; i += 1) if (isOnCurve(key(`cc439-member-${i}`)) === true) KEYS.push(key(`cc439-member-${i}`));
const voter = (n: number): [string, number] => [KEYS[n]!, 7];
const executeOnly = (n: number): [string, number] => [KEYS[n]!, 4];

const MS = key('cc439 multisig');
const multisigCheck = async (threshold: number, voters: number, timeLock: number, waitFloor = 0) => {
  const out: string[] = [];
  const bytes = squadsV4Multisig({ threshold, timeLock, members: Array.from({ length: voters }, (_, i) => voter(i)) });
  const code = await checkMultisigs([MS], { rpc: fakeRpc({ getAccountInfo: () => accountInfo(SQUADS_V4, bytes) }), say: (l) => out.push(l), waitFloor });
  return { code, line: out[0]! };
};

const program = offKey('cc439 program');
const programData = offKey('cc439 programdata');
const programCheck = async (ms: string, msBytes: Buffer, waitFloor = 0) => {
  const out: string[] = [];
  const accounts: Record<string, readonly [string, Buffer, boolean?]> = { [program]: [LOADER, programAccount(programData), true], [programData]: [LOADER, programDataAccount(ms)], [ms]: [SQUADS_V4, msBytes] };
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      const acc = accounts[a as string];
      return acc ? { context: { slot: 1 }, value: { ...accountInfo(acc[0], acc[1]).value, executable: acc[2] === true } } : { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: () => [],
    getTransaction: () => null,
  });
  const code = await checkPrograms([program], { rpc, say: (l) => out.push(l), failOnWeak: true, waitFloor });
  return { code, out };
};

describe('AG CC439 (1): one weak rule for check program and check multisig', () => {
  it('a 4 of 9 council with no wait is weak in both commands', async () => {
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 4, voters: 9, timeLockSeconds: 0 }))).toBe(true);
    const m = await multisigCheck(4, 9, 0);
    expect(m.line).toMatch(/weak=few$/);
    expect(m.code).toBe(1);
    const ms = offKey('cc439 4 of 9');
    const p = await programCheck(ms, squadsV4Multisig({ threshold: 4, timeLock: 0, members: Array.from({ length: 9 }, (_, i) => voter(i)) }));
    expect(p.code).toBe(1);
    expect(p.out.find((l) => l.startsWith('CONTROL '))).toMatch(/grade=council_no_window .*Fewer than half of its voters can approve, so it counts as weak\."$/);
  });
  it('a 4 of 6 council with no wait is weak in neither (half or more of the voters must act)', async () => {
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 4, voters: 6, timeLockSeconds: 0 }))).toBe(false);
    expect((await multisigCheck(4, 6, 0)).code).toBe(0);
  });
  it('a 4 of 9 council with an hour wait: not weak at floor 0, weak at a one day floor, in both', async () => {
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 4, voters: 9, timeLockSeconds: 3600 }))).toBe(false);
    expect((await multisigCheck(4, 9, 3600)).code).toBe(0);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 4, voters: 9, timeLockSeconds: 3600 }), 86400)).toBe(true);
    expect((await multisigCheck(4, 9, 3600, 86400)).code).toBe(1);
  });
  it('one key behind a time lock, and 2 of 3 with no wait, are weak in check multisig as in check program', async () => {
    expect((await multisigCheck(1, 3, 86400)).line).toMatch(/weak=few$/);
    expect((await multisigCheck(2, 3, 0)).line).toMatch(/weak=few$/);
  });
  it('every threshold, voter count, wait and floor: check multisig flags few exactly when check program calls it weak', async () => {
    let n = 0;
    for (let v = 1; v <= 10; v += 1)
      for (let t = 1; t <= v; t += 1)
        for (const lock of [0, 1, 3599, 3600, 86400])
          for (const floor of [0, 3600, 86400]) {
            const program = isWeakControl(gradeOf({ kind: 'multisig', threshold: t, voters: v, timeLockSeconds: lock }), floor);
            const m = await multisigCheck(t, v, lock, floor);
            expect([t, v, lock, floor, /weak=few/.test(m.line)]).toEqual([t, v, lock, floor, program]);
            n += 1;
          }
    expect(n).toBe(825);
  });
});

describe('AG CC439 (2): a member that cannot vote is printed as one', () => {
  it('parseMultisig reads the vote permission of each member', () => {
    const r = parseMultisig(squadsV4Multisig({ threshold: 2, timeLock: 0, members: [voter(0), executeOnly(1), [KEYS[2]!, 2]] }));
    expect(r?.votes).toEqual([true, false, true]);
  });
  it('check program prints voter=no on the execute-only member and voter=yes on the others', async () => {
    const ms = offKey('cc439 relayer');
    const { out } = await programCheck(ms, squadsV4Multisig({ threshold: 4, timeLock: 3600, members: [voter(0), voter(1), voter(2), voter(3), voter(4), voter(5), executeOnly(6)] }));
    const members = out.filter((l) => l.startsWith('PATH role=member '));
    expect(members).toHaveLength(7);
    expect(members.filter((l) => l.endsWith(' voter=yes'))).toHaveLength(6);
    expect(members.filter((l) => l.endsWith(' voter=no'))).toEqual([expect.stringContaining(`address=${KEYS[6]}`)]);
    expect(out).toContain(`PATH role=multisig address=${ms} kind=multisig keys-to-take=4 window=3600s grade=council_with_window unproven=no threshold=4 voters=6 time-lock=3600s`);
  });
});
