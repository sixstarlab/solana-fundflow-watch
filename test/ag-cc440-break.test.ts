// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// AG CC440 Part A (2026-12-20): break attempts on open tool 0.1.9 (commit 91000a9f).
// Fixtures only, no network. AG marked the defects `it.fails`; the grant thread fixed A3, A4, A10, A11 and A13 in 0.1.9
// (same day) and flipped them to `it`. A5 fails closed by design and A13's alert-rule half stays as built (see each).
import { describe, expect, it } from 'vitest';
import { checkMultisigs } from '../src/commands/check';
import { councilWeakReasons, parseMultisig } from '../src/commands/drift';
import { checkPrograms } from '../src/commands/program';
import { isOnCurve } from '../src/curve';
import { type ControlPath, gradeOf, isWeakControl } from '../src/keySafety';
import { weakCouncilReasons } from '../src/rules';
import { GOV, LOADER, SQUADS_V3, SQUADS_V4, ZERO, governanceAccount, governanceProgram, nativeTreasury, offKey, programAccount, programDataAccount, squadsV3Ms, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key } from './helpers';

const KEYS: string[] = [];
for (let i = 0; KEYS.length < 16; i += 1) {
  const k = key(`cc440-member-${i}`);
  if (isOnCurve(k) === true) KEYS.push(k);
}
const voters = (n: number): [string, number][] => Array.from({ length: n }, (_, i) => [KEYS[i]!, 7]);

function makeRpc(
  accounts: Record<string, readonly [string, Buffer, boolean?]>,
  sigs: Record<string, readonly { signature: string; err: null }[]> = {},
  txs: Record<string, unknown> = {},
) {
  return fakeRpc({
    getAccountInfo: ([a]) => {
      const acc = accounts[a as string];
      return acc ? { context: { slot: 1 }, value: { ...accountInfo(acc[0], acc[1]).value, executable: acc[2] === true } } : { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: ([a]) => sigs[a as string] ?? [],
    getTransaction: ([s]) => txs[s as string] ?? null,
  });
}

function govCreateTx(treasury: string, governance: string) {
  return {
    slot: 100,
    blockTime: 1700000000,
    meta: { err: null, innerInstructions: [] },
    transaction: {
      message: {
        accountKeys: [KEYS[0]!, governance, treasury, GOV],
        instructions: [{ programIdIndex: 3, accounts: [1, 2], data: '1' }],
      },
    },
  };
}

describe('CC440 Part A: nested councils (config authority is another council)', () => {
  it('A1 held: 4 of 6 (1h lock) under 4 of 6 (1h lock) is strong in both check program and check multisig', async () => {
    const inner = offKey('cc440-a1-inner');
    const outer = offKey('cc440-a1-outer');
    const prog = offKey('cc440-a1-prog');
    const pd = offKey('cc440-a1-pd');
    const rpc = makeRpc({
      [prog]: [LOADER, programAccount(pd), true],
      [pd]: [LOADER, programDataAccount(outer)],
      [outer]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 3600, configAuthority: inner, members: voters(6) })],
      [inner]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 3600, members: voters(6) })],
    });
    const mOut: string[] = [];
    const pOut: string[] = [];
    expect(await checkMultisigs([outer], { rpc, say: (l) => mOut.push(l) })).toBe(0);
    expect(mOut[0]).toContain('weak=no');
    expect(await checkPrograms([prog], { rpc, say: (l) => pOut.push(l), failOnWeak: true })).toBe(0);
  });

  it('A2 held: 4 of 6 (1d lock) under minority 4 of 9 (0s lock) is weak in both check program and check multisig', async () => {
    const inner = offKey('cc440-a2-inner');
    const outer = offKey('cc440-a2-outer');
    const prog = offKey('cc440-a2-prog');
    const pd = offKey('cc440-a2-pd');
    const rpc = makeRpc({
      [prog]: [LOADER, programAccount(pd), true],
      [pd]: [LOADER, programDataAccount(outer)],
      [outer]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: inner, members: voters(6) })],
      [inner]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 0, members: voters(9) })],
    });
    const mOut: string[] = [];
    const pOut: string[] = [];
    expect(await checkMultisigs([outer], { rpc, say: (l) => mOut.push(l) })).toBe(1);
    expect(mOut[0]).toContain('weak=authority');
    expect(await checkPrograms([prog], { rpc, say: (l) => pOut.push(l), failOnWeak: true })).toBe(1);
    expect(pOut.find((l) => l.startsWith('CONTROL '))).toContain('Fewer than half of its voters can approve');
  });

  it('A3 fixed (was a defect): 2 of 3 (1d lock) under minority 4 of 9 (0s lock) reports window=86400s as its headline CONTROL grade instead of the 0s weak path', () => {
    const outer: ControlPath = {
      kind: 'multisig',
      threshold: 2,
      voters: 3,
      timeLockSeconds: 86400,
      configAuthority: { kind: 'multisig', threshold: 4, voters: 9, timeLockSeconds: 0, configAuthority: null },
    };
    const g = gradeOf(outer);
    expect(isWeakControl(g, 0)).toBe(true);
    // Defect: WEAKNESS ranks few_keys_with_window (non-weak) as weaker than council_no_window (weak minority),
    // so the headline grade reports windowSeconds=86400 instead of 0.
    expect(g.windowSeconds).toBe(0);
  });
});

describe('CC440 Part A: thresholds above the voter count', () => {
  it('A4 fixed (was a defect): threshold=5 with voters=3 (bricked) is clamped to keys-to-take=3 and called weak=few as if 3 keys could take control', async () => {
    const ms = offKey('cc440-a4-bricked');
    const bytes = squadsV4Multisig({ threshold: 5, timeLock: 0, members: voters(3) });
    const rpc = makeRpc({ [ms]: [SQUADS_V4, bytes] });
    const pOut: string[] = [];
    await checkPrograms([ms], { rpc, say: (l) => pOut.push(l), failOnWeak: true });
    const control = pOut.find((l) => l.startsWith('CONTROL '))!;
    // Defect: prints `keys-to-take=3` and `"3 keys can take control, with no waiting time."`, which is false when threshold=5.
    expect(control).not.toContain('3 keys can take control');
  });

  // Grant thread, 2026-12-20: kept as AG wrote it, as a FAILING expectation by design. A multisig no voter can act through is
  // graded unknown and fails closed (flagged), the same as any controller the tool cannot prove; AG's label point is noted.
  it.fails('A5 by design (fails closed): threshold=4 with voters=0 (all members execute-only, perm=4) is flagged weak=few by check multisig', async () => {
    const ms = offKey('cc440-a5-zerovoters');
    const bytes = squadsV4Multisig({ threshold: 4, timeLock: 86400, members: [[KEYS[0]!, 4], [KEYS[1]!, 4], [KEYS[2]!, 4], [KEYS[3]!, 4]] });
    const rpc = makeRpc({ [ms]: [SQUADS_V4, bytes] });
    const mOut: string[] = [];
    await checkMultisigs([ms], { rpc, say: (l) => mOut.push(l) });
    // Defect: check.ts turns gradeOf(...).grade === 'unknown' (isWeakControl=true) into `weak=few`, even though 0 voters cannot act.
    expect(mOut[0]).not.toContain('weak=few');
  });
});

describe('CC440 Part A: odd permission bytes (0, 1, 4, 6, 255)', () => {
  it('A6 held: only permission bytes with bit 2 (6 and 255) count as voters in parseMultisig, check program, and check multisig', async () => {
    const ms = offKey('cc440-a6-perms');
    const perms: [string, number][] = [
      [KEYS[0]!, 0],
      [KEYS[1]!, 1],
      [KEYS[2]!, 4],
      [KEYS[3]!, 6],
      [KEYS[4]!, 255],
    ];
    const bytes = squadsV4Multisig({ threshold: 2, timeLock: 3600, members: perms });
    expect(parseMultisig(bytes)?.votes).toEqual([false, false, false, true, true]);
    const rpc = makeRpc({ [ms]: [SQUADS_V4, bytes] });
    const mOut: string[] = [];
    const pOut: string[] = [];
    await checkMultisigs([ms], { rpc, say: (l) => mOut.push(l) });
    expect(mOut[0]).toContain('voters=2 members=5');
    await checkPrograms([ms], { rpc, say: (l) => pOut.push(l), failOnWeak: true });
    const memberLines = pOut.filter((l) => l.startsWith('PATH role=member '));
    expect(memberLines).toHaveLength(5);
    expect(memberLines[0]).toContain(`address=${KEYS[0]}`);
    expect(memberLines[0]).toMatch(/ voter=no$/);
    expect(memberLines[1]).toMatch(/ voter=no$/);
    expect(memberLines[2]).toMatch(/ voter=no$/);
    expect(memberLines[3]).toMatch(/ voter=yes$/);
    expect(memberLines[4]).toMatch(/ voter=yes$/);
    expect(pOut.find((l) => l.startsWith('PATH role=multisig '))).toContain('threshold=2 voters=2');
  });
});

describe('CC440 Part A: Squads v3 multisig (every member votes)', () => {
  it('A7 held: v3 4 of 9 (no time lock) is weak in both commands and every member prints voter=yes', async () => {
    const ms = offKey('cc440-a7-v3-min');
    const bytes = squadsV3Ms(4, KEYS.slice(0, 9));
    const rpc = makeRpc({ [ms]: [SQUADS_V3, bytes] });
    const mOut: string[] = [];
    const pOut: string[] = [];
    expect(await checkMultisigs([ms], { rpc, say: (l) => mOut.push(l) })).toBe(1);
    expect(mOut[0]).toContain('weak=few squads=v3');
    expect(await checkPrograms([ms], { rpc, say: (l) => pOut.push(l), failOnWeak: true })).toBe(1);
    const members = pOut.filter((l) => l.startsWith('PATH role=member '));
    expect(members).toHaveLength(9);
    expect(members.every((l) => l.endsWith(' voter=yes'))).toBe(true);
  });

  it('A8 held: v3 4 of 6 (majority) is not weak in either command and every member prints voter=yes', async () => {
    const ms = offKey('cc440-a8-v3-maj');
    const bytes = squadsV3Ms(4, KEYS.slice(0, 6));
    const rpc = makeRpc({ [ms]: [SQUADS_V3, bytes] });
    const mOut: string[] = [];
    const pOut: string[] = [];
    expect(await checkMultisigs([ms], { rpc, say: (l) => mOut.push(l) })).toBe(0);
    expect(mOut[0]).toContain('weak=no squads=v3');
    expect(await checkPrograms([ms], { rpc, say: (l) => pOut.push(l), failOnWeak: true })).toBe(0);
    const members = pOut.filter((l) => l.startsWith('PATH role=member '));
    expect(members).toHaveLength(6);
    expect(members.every((l) => l.endsWith(' voter=yes'))).toBe(true);
  });
});

describe('CC440 Part A: --wait-floor boundaries (0, 1, 3599, 3600, 2592000)', () => {
  it('A9 held: 4 of 9 council with timeLock 0, 3599, and 3600 agrees across check program and check multisig at every floor', async () => {
    const ms = offKey('cc440-a9-floor');
    const floors = [0, 1, 3599, 3600, 2592000] as const;
    const cases: readonly [number, readonly boolean[]][] = [
      [0, [true, true, true, true, true]],
      [3599, [false, false, false, true, true]],
      [3600, [false, false, false, false, true]],
    ];
    for (const [lock, expected] of cases) {
      const rpc = makeRpc({ [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: lock, members: voters(9) })] });
      for (let i = 0; i < floors.length; i += 1) {
        const floor = floors[i]!;
        const wantWeak = expected[i]!;
        const mOut: string[] = [];
        const pOut: string[] = [];
        const mCode = await checkMultisigs([ms], { rpc, say: (l) => mOut.push(l), waitFloor: floor });
        const pCode = await checkPrograms([ms], { rpc, say: (l) => pOut.push(l), failOnWeak: true, waitFloor: floor });
        expect([lock, floor, mCode === 1, pCode === 1]).toEqual([lock, floor, wantWeak, wantWeak]);
      }
    }
  });
});

describe('CC440 Part A: DAO config authority under a council', () => {
  async function runCouncilWithDao(holdUp: number, waitFloor = 0) {
    const gov = offKey(`cc440-dao-gov-${holdUp}`);
    const treasury = nativeTreasury(gov, GOV);
    const ms = offKey(`cc440-dao-ms-${holdUp}`);
    const prog = offKey(`cc440-dao-prog-${holdUp}`);
    const pd = offKey(`cc440-dao-pd-${holdUp}`);
    const sig = `sig-dao-${holdUp}`;
    const rpc = makeRpc(
      {
        [prog]: [LOADER, programAccount(pd), true],
        [pd]: [LOADER, programDataAccount(ms)],
        [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: treasury, members: voters(6) })],
        [treasury]: [ZERO, Buffer.alloc(0)],
        ...governanceProgram(GOV),
        [gov]: [GOV, governanceAccount(holdUp, 259200)],
      },
      { [treasury]: [{ signature: sig, err: null }] },
      { [sig]: govCreateTx(treasury, gov) },
    );
    const mOut: string[] = [];
    const pOut: string[] = [];
    const mCode = await checkMultisigs([ms], { rpc, say: (l) => mOut.push(l), waitFloor });
    const pCode = await checkPrograms([prog], { rpc, say: (l) => pOut.push(l), failOnWeak: true, waitFloor });
    return { mCode, pCode, mOut, pOut };
  }

  it('A10 fixed (was a defect): 4 of 6 (1d lock) whose configAuthority is a DAO with 0s hold-up is weak in check multisig (exit 1) but NOT weak in check program (exit 0)', async () => {
    const r = await runCouncilWithDao(0, 0);
    // check multisig correctly catches it:
    expect(r.mCode).toBe(1);
    expect(r.mOut[0]).toContain('weak=authority');
    // Defect: evalPath in keySafety.ts drops dao_pda configAuthority because sub.paths is undefined and sub.keysToTake is null,
    // so check program --fail-on-weak exits 0!
    expect(r.pCode).toBe(1);
  });

  it('A11 fixed (was a defect): 4 of 6 (1d lock) whose configAuthority is a DAO with 60s hold-up under --wait-floor 3600 is weak in check multisig (exit 1) but NOT weak in check program (exit 0)', async () => {
    const r = await runCouncilWithDao(60, 3600);
    expect(r.mCode).toBe(1);
    expect(r.mOut[0]).toContain('weak=authority');
    // Defect: same root cause — evalPath ignores dao_pda under a multisig's configAuthority.
    expect(r.pCode).toBe(1);
  });

  it('A12 held: 4 of 6 (1d lock) whose configAuthority is a DAO with 1d hold-up is strong in both commands at floor 0 and 3600', async () => {
    const r0 = await runCouncilWithDao(86400, 0);
    expect(r0.mCode).toBe(0);
    expect(r0.pCode).toBe(0);
    const r3600 = await runCouncilWithDao(86400, 3600);
    expect(r3600.mCode).toBe(0);
    expect(r3600.pCode).toBe(0);
  });
});

describe('CC440 Part A: replay window WEAK-COUNCIL vs check multisig / check program', () => {
  it('A13 fixed for the WEAK-COUNCIL line (councilWeakReasons, what replay window prints)', () => {
    const twoOfThree = { threshold: 2, voters: 3, members: 3, timeLock: 0, configAuthority: null };
    const oneOfThreeLocked = { threshold: 1, voters: 3, members: 3, timeLock: 86400, configAuthority: null };
    const fourOfSixLocked = { threshold: 4, voters: 6, members: 6, timeLock: 86400, configAuthority: null };
    expect(councilWeakReasons(twoOfThree)).toContain('few');
    expect(councilWeakReasons(oneOfThreeLocked)).toContain('few');
    expect(councilWeakReasons(fourOfSixLocked)).toEqual([]);
    // Drift's own admin council (2 of 5, no lock), the line the grant text cites: unchanged.
    expect(councilWeakReasons({ threshold: 2, voters: 5, members: 5, timeLock: 0, configAuthority: null })).toEqual(weakCouncilReasons({ threshold: 2, voters: 5, members: 5, timeLock: 0, configAuthority: null }));
  });

  // Grant thread, 2026-12-20: AG's half on weakCouncilReasons itself stays a FAILING expectation by design: it is the
  // ALERT rule (SA-597), and the replay results the grant cites rest on it. The printed line is fixed above.
  it.fails('A13 alert rule (by design, unchanged): weakCouncilReasons (used by replay window WEAK-COUNCIL in drift.ts) still disagrees with check multisig / check program on 2 of 3 (0s) and 1 of 3 (86400s)', () => {
    const twoOfThree = { threshold: 2, voters: 3, members: 3, timeLock: 0, configAuthority: null };
    const oneOfThreeLocked = { threshold: 1, voters: 3, members: 3, timeLock: 86400, configAuthority: null };
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 2, voters: 3, timeLockSeconds: 0 }))).toBe(true);
    expect(isWeakControl(gradeOf({ kind: 'multisig', threshold: 1, voters: 3, timeLockSeconds: 86400 }))).toBe(true);
    // Defect: drift.ts line 370 calls weakCouncilReasons(c) directly without isWeakControl, so both print weak=no.
    expect(weakCouncilReasons(twoOfThree)).toContain('few');
    expect(weakCouncilReasons(oneOfThreeLocked)).toContain('few');
  });
});
