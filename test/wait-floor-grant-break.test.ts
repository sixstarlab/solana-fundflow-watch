// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Grant thread break pass on --wait-floor (commit ec9e629 on main 55f4f14, 2026-12-17), written by someone other than the
// builder. Each test states what a correct tool does; a red test is a miss or a limit to write down. The x tests reach
// the grade that `check program` (and the Action) judge with; the p tests are the option itself.
//
// Builder note: kept unchanged as the grant thread wrote it. Red first on ec9e629 (x1, x2, y1, y2, p3 failed, 6 passed);
// green on the fix, which keeps every path in GradeResult.paths, grades by the weakest, applies the floor to every path,
// and refuses --wait-floor on check program without --fail-on-weak.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASH, NEEDS_BASH } from './bash';
import { run } from '../src/cli';
import { type ControlPath, gradeOf, isWeakControl } from '../src/keySafety';
import { key } from './helpers';

const MS = key('wait floor break multisig');
const ms = (threshold: number, voters: number, timeLockSeconds: number, configAuthority: ControlPath | null = null): ControlPath => ({ kind: 'multisig', threshold, voters, timeLockSeconds, configAuthority });
const DAY = 86400;

describe('check program: the floor is applied to ONE path, the one with the fewest keys', () => {
  it('x0 control: each of these councils alone is weak with the floor', () => {
    expect(isWeakControl(gradeOf(ms(3, 5, 1)), 3600)).toBe(true); // 3 keys, one second wait
    expect(isWeakControl(gradeOf(ms(2, 3, 1)), 3600)).toBe(true);
    expect(isWeakControl(gradeOf(ms(2, 3, DAY)), 3600)).toBe(false); // 2 keys, a day's wait
  });

  it('x1 a 2 of 3 with a day wait whose settings a 3 of 5 with a ONE SECOND wait can change: weak with the floor', () => {
    // The config authority can remove the main multisig's wait at once, so three keys and one second take it. The grade
    // keeps only the path with the fewest keys (2 keys, a day), and the floor is then asked about that path alone.
    const g = gradeOf(ms(2, 3, DAY, ms(3, 5, 1)));
    expect(isWeakControl(g, 3600)).toBe(true);
  });

  it('x2 the other way round: a 3 of 5 with a ONE SECOND wait whose config authority is a 2 of 3 with a day wait: weak with the floor', () => {
    // The main council alone is weak with the floor (x0). Giving it a stronger-looking config authority must not clear it.
    const g = gradeOf(ms(3, 5, 1, ms(2, 3, DAY)));
    expect(isWeakControl(g, 3600)).toBe(true);
  });

  it('x3 held: the same number of keys on both paths: the shorter wait is kept, so the floor sees it', () => {
    expect(isWeakControl(gradeOf(ms(2, 3, DAY, ms(2, 5, 1))), 3600)).toBe(true);
    expect(isWeakControl(gradeOf(ms(2, 3, 1, ms(2, 5, DAY))), 3600)).toBe(true);
  });
});

describe('the same two shapes with NO floor (already in v0.1.5, not made by this commit)', () => {
  it('y0 control: a 3 of 5 with no wait is weak alone', () => {
    expect(isWeakControl(gradeOf(ms(3, 5, 0)))).toBe(true);
  });
  it('y1 a 2 of 3 with a day wait whose settings a 3 of 5 with NO wait can change: weak', () => {
    expect(isWeakControl(gradeOf(ms(2, 3, DAY, ms(3, 5, 0))))).toBe(true);
  });
  it('y2 a 3 of 5 with NO wait whose config authority is a 2 of 3 with a day wait: weak', () => {
    expect(isWeakControl(gradeOf(ms(3, 5, 0, ms(2, 3, DAY))))).toBe(true);
  });
});

describe('the option itself', () => {
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const code = await run(args, { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { throw new Error('dead node'); }) as never });
    return { code, text: out.join('\n') };
  };

  it('p1 held: values that are not a whole number of seconds up to 30 days are refused, never read as 0', async () => {
    for (const v of ['3600s', '1e3', '-1', '3600.0', ' 3600', '3600 ', '0x10', '2592001', '99999999999999999999']) {
      const r = await cli(['check', 'multisig', MS, '--rpc', 'https://node.invalid', `--wait-floor=${v}`]);
      expect(r.code, v).toBe(2);
      expect(r.text, v).toMatch(/--wait-floor takes a whole number/);
    }
    const bare = await cli(['check', 'multisig', MS, '--rpc', 'https://node.invalid', '--wait-floor']);
    expect(bare.text).toMatch(/--wait-floor takes a whole number/);
    const twice = await cli(['check', 'multisig', MS, '--rpc', 'https://node.invalid', '--wait-floor', '3600', '--wait-floor', '0']);
    expect(twice.text).toMatch(/--wait-floor is given twice/);
  });

  it('p2 held: the largest value is accepted and the replay commands refuse the option', async () => {
    const top = await cli(['check', 'multisig', MS, '--rpc', 'https://node.invalid', '--wait-floor', '2592000']);
    expect(top.text).not.toMatch(/whole number/);
    const replay = await cli(['replay', 'window', '--program', MS, '--rpc', 'https://node.invalid', '--from', '2026-01-01T00:00:00Z', '--to', '2026-01-02T00:00:00Z', '--wait-floor', '3600']);
    expect(replay.text).toMatch(/--wait-floor does not work with replay window/);
  });

  it('p3 check program --wait-floor WITHOUT --fail-on-weak changes neither a printed line nor the exit code, so the tool says so or refuses it', async () => {
    // cli.ts: "Any other known option is refused, so nothing a user types is silently ignored." checkPrograms counts weak
    // only for the exit code under --fail-on-weak, and the CONTROL line does not read the floor.
    const r = await cli(['check', 'program', MS, '--rpc', 'https://node.invalid', '--wait-floor', '3600']);
    expect(r.text).toMatch(/--wait-floor.*--fail-on-weak/);
  });

  it.skipIf(BASH === null)('p4 held: the Action refuses a value with a second line or over 30 days through the real command line (exit 2, fails the job)' + NEEDS_BASH, () => {
    const script = path.join(__dirname, '..', 'scripts', 'action-check.sh');
    const cliJs = path.join(__dirname, '..', 'dist', 'cli.js');
    const act = (waitFloor: string) => spawnSync(BASH ?? 'bash', [script], { env: { PATH: process.env.PATH ?? '', RPC_URL: 'https://node.invalid', MULTISIGS: MS, PROGRAMS: '', CLI: cliJs, WAIT_FLOOR: waitFloor }, encoding: 'utf8' });
    for (const v of ['3600\nabc', '9999999', '3600 ']) {
      const r = act(v);
      expect(r.status, JSON.stringify(v)).not.toBe(0);
      expect(r.stdout + r.stderr, JSON.stringify(v)).toMatch(/whole number/);
    }
  });
});
