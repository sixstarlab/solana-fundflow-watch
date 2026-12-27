// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
// A voter that is a program address is not a separate key: one program can hold several seats. Break pass round 4 found it
// on the Serum multisig (S4-1, 2026-12-23); the same path was built for Squads v3 and v4 and for a config authority, and
// `check multisig` judges the same settings. Written red first: before countProgramVoters every "unproven" case said no.
import { describe, expect, it } from 'vitest';
import { checkMultisigs } from '../src/commands/check';
import { checkPrograms, programVotersWords } from '../src/commands/program';
import { countProgramVoters, gradeOf, isWeakControl } from '../src/keySafety';
import { SQUADS_V3, SQUADS_V4, memberKeys, offKey, squadsV3Ms, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key } from './helpers';

const MS = key('program-voters-ms');
const PEOPLE = memberKeys('program-voters-person', 6);
const SEATS = [0, 1, 2, 3].map((i) => offKey(`program-voters-seat-${i}`));

async function both(accounts: Record<string, readonly [string, Buffer]>, address = MS) {
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      const acc = accounts[a as string];
      return acc ? accountInfo(acc[0], acc[1]) : { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: () => [],
  });
  const program: string[] = [];
  const multisig: string[] = [];
  const programCode = await checkPrograms([address], { rpc, say: (l) => program.push(l), failOnWeak: true });
  const multisigCode = await checkMultisigs([address], { rpc, say: (l) => multisig.push(l) });
  return { program, control: program.find((l) => l.startsWith('CONTROL ')) ?? '', multisig: multisig[0] ?? '', codes: [programCode, multisigCode] };
}
const v4 = (threshold: number, members: readonly (readonly [string, number])[], configAuthority?: string): readonly [string, Buffer] => [
  SQUADS_V4,
  Buffer.from(squadsV4Multisig({ threshold, timeLock: 86400, members, ...(configAuthority ? { configAuthority } : {}) })),
];
const vote = (ks: readonly string[]) => ks.map((k) => [k, 7] as const);

describe('voters that are program addresses', () => {
  it('Squads v4: 4 of 6 with four such seats is unproven in check program and flagged in check multisig', async () => {
    const r = await both({ [MS]: v4(4, vote([...SEATS, PEOPLE[0]!, PEOPLE[1]!])) });
    expect(r.control).toContain('keys-to-take=4 window=86400s unproven=yes');
    expect(r.control).toContain('4 of its voters are program addresses, not keys. Who controls them was not read, so it may take fewer keys.');
    expect(r.control).not.toContain('Its settings can be changed');
    expect(r.multisig).toContain('weak=program-voters');
    expect(r.codes).toEqual([1, 1]);
  });

  it('Squads v3: the same', async () => {
    const r = await both({ [MS]: [SQUADS_V3, Buffer.from(squadsV3Ms(4, [...SEATS, PEOPLE[0]!, PEOPLE[1]!]))] });
    expect(r.control).toContain('unproven=yes');
    expect(r.multisig).toContain('weak=program-voters squads=v3');
    expect(r.codes).toEqual([1, 1]);
  });

  it('one such seat is enough: a 2 of 3 can be one key when its holder also controls the program', async () => {
    const r = await both({ [MS]: v4(2, vote([SEATS[0]!, PEOPLE[0]!, PEOPLE[1]!])) });
    expect(r.control).toContain('unproven=yes');
    expect(r.control).toContain('1 of its voters is a program address, not a key. Who controls it was not read, so it may take fewer keys.');
  });

  it('control: six keys, and a program address that may not vote, change nothing', async () => {
    const people = await both({ [MS]: v4(4, vote(PEOPLE)) });
    expect(people.control).toContain('unproven=no');
    expect(people.multisig).toContain('weak=no');
    expect(people.codes).toEqual([0, 0]);
    // Permission 1 (propose) and 4 (execute): no vote, so no approval of its own.
    const quiet = await both({ [MS]: v4(4, [...vote(PEOPLE), [SEATS[0]!, 1], [SEATS[1]!, 4]]) });
    expect(quiet.control).toContain('unproven=no');
    expect(quiet.multisig).toContain('weak=no');
    expect(quiet.codes).toEqual([0, 0]);
  });

  it('a config authority that is a multisig with such seats makes the settings unproven, in both commands', async () => {
    const cfg = offKey('program-voters-config');
    const r = await both({ [MS]: v4(4, vote(PEOPLE), cfg), [cfg]: v4(4, vote([...SEATS, PEOPLE[0]!, PEOPLE[1]!])) });
    expect(r.control).toContain('unproven=yes');
    expect(r.control).toContain('Its settings can be changed by an address this check could not prove');
    expect(r.control).not.toContain('of its voters');
    expect(r.multisig).toContain('weak=authority');
    expect(r.codes).toEqual([1, 1]);
  });

  it('the grade keeps its key count, and both facts can be said at once', () => {
    expect(countProgramVoters([PEOPLE[0]!, SEATS[0]!, 'not an address'])).toBe(2);
    const g = gradeOf({ kind: 'multisig', threshold: 4, voters: 6, timeLockSeconds: 86400, programVoters: 1, configAuthority: { kind: 'pda_other', address: SEATS[0]! } });
    expect(g).toMatchObject({ keysToTake: 4, grade: 'council_with_window', unproven: true, programVoters: 1, settingsUnproven: true });
    expect(isWeakControl(g)).toBe(true);
    expect(programVotersWords(0)).toBe('');
  });
});
