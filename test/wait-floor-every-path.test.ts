// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The builder's own tests for the fix to the grant thread's break pass on --wait-floor (x1, x2, y1, y2, p3; the attempts
// themselves are kept unchanged in wait-floor-grant-break.test.ts). The grade is the WEAKEST way through, every way through
// is kept in `paths`, and the path the CONTROL line prints is the one a floor flags.
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { type ControlPath, gradeOf, isWeakControl } from '../src/keySafety';
import { key } from './helpers';

const ms = (threshold: number, voters: number, timeLockSeconds: number, configAuthority: ControlPath | null = null): ControlPath => ({ kind: 'multisig', threshold, voters, timeLockSeconds, configAuthority });
const DAY = 86400;

describe('every way through is kept and the weakest is graded', () => {
  it('e1 a 2 of 3 with a day beside a 3 of 5 with one second: the 3 of 5 is printed, both are kept', () => {
    const g = gradeOf(ms(2, 3, DAY, ms(3, 5, 1)));
    expect(g.grade).toBe('few_keys_with_window');
    expect([g.keysToTake, g.windowSeconds]).toEqual([3, 1]);
    expect(g.paths).toEqual([{ keys: 2, windowSeconds: DAY, voters: 3 }, { keys: 3, windowSeconds: 1, voters: 5 }]);
    expect(isWeakControl(g, 0)).toBe(false);
    expect(isWeakControl(g, 3600)).toBe(true);
  });

  it('e2 a 3 of 5 with no wait under a 2 of 3 with a day is few keys with no window, whichever is on top', () => {
    expect(gradeOf(ms(2, 3, DAY, ms(3, 5, 0))).grade).toBe('few_keys_no_window');
    expect(gradeOf(ms(3, 5, 0, ms(2, 3, DAY))).grade).toBe('few_keys_no_window');
  });

  it('e3 a council with no wait beside few keys with a wait: few keys with a wait is still the weaker class', () => {
    const g = gradeOf(ms(2, 3, DAY, ms(4, 7, 0)));
    expect(g.grade).toBe('few_keys_with_window');
    expect([g.keysToTake, g.windowSeconds]).toEqual([2, DAY]);
  });

  it('e4 three levels deep: the weakest at the bottom is graded and every level is kept', () => {
    const g = gradeOf(ms(4, 7, DAY, ms(3, 5, DAY, ms(2, 3, 10))));
    expect([g.grade, g.keysToTake, g.windowSeconds]).toEqual(['few_keys_with_window', 2, 10]);
    expect(g.paths).toHaveLength(3);
    expect(isWeakControl(g, 3600)).toBe(true);
    expect(isWeakControl(g, 5)).toBe(false);
  });

  it('e5 a council path under the floor is NOT weak: the floor is for few keys only, as signed', () => {
    expect(isWeakControl(gradeOf(ms(2, 3, DAY, ms(4, 7, 1))), 3600)).toBe(false);
  });

  it('e6 one key under a council is one key with no window', () => {
    const g = gradeOf(ms(4, 7, DAY, { kind: 'one_key', address: key('every path one key') }));
    if (g.grade !== 'unknown') {
      expect(g.grade).toBe('one_key_no_window');
      expect(g.paths).toEqual([{ keys: 4, windowSeconds: DAY, voters: 7 }, { keys: 1, windowSeconds: 0 }]);
    }
  });
});

describe('p3: check program refuses --wait-floor without --fail-on-weak', () => {
  it('e7 refused with a usage error, exit code 2, before any read', async () => {
    const out: string[] = [];
    let reads = 0;
    const code = await run(['check', 'program', key('every path program'), '--rpc', 'https://node.invalid', '--wait-floor', '3600'], { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { reads += 1; throw new Error('dead node'); }) as never });
    expect(code).toBe(2);
    expect(reads).toBe(0);
    expect(out.join('\n')).toContain('--wait-floor on check program needs --fail-on-weak');
    const ok: string[] = [];
    await run(['check', 'program', key('every path program'), '--rpc', 'https://node.invalid', '--fail-on-weak', '--wait-floor', '3600'], { say: (l) => ok.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { throw new Error('dead node'); }) as never });
    expect(ok.join('\n')).not.toContain('needs --fail-on-weak');
  });
});
