// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Grant thread, second and last break pass on --wait-floor, on commit 28a02ab (2026-12-17), which keeps every way through
// and grades by the weakest. It attacks only what that fix added. A red test is a miss or a limit to write down.
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { type ControlPath, gradeOf, isWeakControl } from '../src/keySafety';
import { key } from './helpers';

const MS = key('wait floor break2 multisig');
const ms = (threshold: number, voters: number, timeLockSeconds: number, configAuthority: ControlPath | null = null): ControlPath => ({ kind: 'multisig', threshold, voters, timeLockSeconds, configAuthority });
const DAY = 86400;
const onCurve = (): string => {
  // An ordinary wallet key (on the curve), found among the test keys.
  for (let i = 0; i < 500; i += 1) {
    const k = key(`wait floor break2 wallet ${i}`);
    if (gradeOf({ kind: 'one_key', address: k }).grade === 'one_key_no_window') return k;
  }
  throw new Error('no key found');
};

describe('every way through, at depth', () => {
  it('z1 three levels: a 5 of 9 with a day, under a 4 of 7 with a day, under a 2 of 3 with no wait: weak, and the line names the 2 of 3', () => {
    const g = gradeOf(ms(5, 9, DAY, ms(4, 7, DAY, ms(2, 3, 0))));
    expect(isWeakControl(g)).toBe(true);
    expect([g.grade, g.keysToTake, g.windowSeconds]).toEqual(['few_keys_no_window', 2, 0]);
  });

  it('z2 three levels with the floor: the short wait is two levels down', () => {
    const g = gradeOf(ms(5, 9, DAY, ms(4, 7, DAY, ms(3, 5, 30))));
    expect(isWeakControl(g)).toBe(false);
    expect(isWeakControl(g, 3600)).toBe(true);
  });

  it('z3 a single wallet key two levels down is the grade, whatever sits above it', () => {
    const g = gradeOf(ms(2, 3, DAY, ms(5, 9, DAY, { kind: 'one_key', address: onCurve() })));
    expect(g.grade).toBe('one_key_no_window');
    expect(isWeakControl(g)).toBe(true);
  });

  it('z4 councils only (4 or more keys on every way) stay not weak, floor or not, as before', () => {
    const g = gradeOf(ms(5, 9, 1, ms(4, 7, 0)));
    expect(isWeakControl(g)).toBe(false);
    expect(isWeakControl(g, 3600)).toBe(false);
  });

  it('z5 a strong pair is not flagged: 2 of 3 with a day under 3 of 5 with a day, floor one hour', () => {
    const g = gradeOf(ms(3, 5, DAY, ms(2, 3, DAY)));
    expect(isWeakControl(g, 3600)).toBe(false);
    expect(isWeakControl(g, DAY + 1)).toBe(true);
  });

  it('z6 a floor of 0 is no floor: a one second wait is still not weak without the option', () => {
    expect(isWeakControl(gradeOf(ms(2, 3, DAY, ms(3, 5, 1))), 0)).toBe(false);
  });
});

describe('the refusal', () => {
  const cli = async (args: string[]) => {
    const out: string[] = [];
    let reads = 0;
    const code = await run(args, { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { reads += 1; throw new Error('dead node'); }) as never });
    return { code, text: out.join('\n'), reads };
  };

  it('r1 check program --wait-floor without --fail-on-weak: exit 2 before any read; with --fail-on-weak it runs', async () => {
    const no = await cli(['check', 'program', MS, '--rpc', 'https://node.invalid', '--wait-floor', '3600']);
    expect([no.code, no.reads]).toEqual([2, 0]);
    const yes = await cli(['check', 'program', MS, '--rpc', 'https://node.invalid', '--wait-floor', '3600', '--fail-on-weak']);
    expect(yes.text).not.toMatch(/needs --fail-on-weak/);
  });

  it('r2 check multisig still takes --wait-floor alone (its line prints weak=), and check program without the option is unchanged', async () => {
    const m = await cli(['check', 'multisig', MS, '--rpc', 'https://node.invalid', '--wait-floor', '3600']);
    expect(m.text).not.toMatch(/needs --fail-on-weak|does not work/);
    const p = await cli(['check', 'program', MS, '--rpc', 'https://node.invalid']);
    expect(p.text).not.toMatch(/needs --fail-on-weak/);
  });
});
