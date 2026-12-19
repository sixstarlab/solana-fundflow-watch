// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// --wait-floor: a council's waiting time that is shorter than the floor counts as no waiting time. Before it, a 2 of 7
// council with a one second wait was judged like one with a day's wait (weak=no), because only a time lock of exactly 0
// counted. The default is 0, so a run without the option prints exactly what it printed before. The account BYTES here are
// made by the fixtures; no real member key is used.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASH, NEEDS_BASH } from './bash';
import { run } from '../src/cli';
import { checkMultisigs } from '../src/commands/check';
import { isWeakControl } from '../src/keySafety';
import { weakCouncilReasons } from '../src/rules';
import { SQUADS_V4, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key } from './helpers';

const MS = key('wait floor multisig');
const voters = (n: number) => Array.from({ length: n }, (_, i) => [key(`wait-floor-member-${i}`), 7] as const);
const cfg = (threshold: number, voterCount: number, timeLock: number) => ({ threshold, voters: voterCount, members: voterCount, timeLock, configAuthority: null });

const check = async (timeLock: number, waitFloor?: number) => {
  const out: string[] = [];
  const bytes = squadsV4Multisig({ threshold: 2, timeLock, members: voters(7) });
  const code = await checkMultisigs([MS], { rpc: fakeRpc({ getAccountInfo: () => accountInfo(SQUADS_V4, bytes) }), say: (l) => out.push(l), ...(waitFloor === undefined ? {} : { waitFloor }) });
  return { code, out };
};

describe('weakCouncilReasons with a wait floor', () => {
  it('without a floor, a one second wait clears few, and no wait does not (unchanged)', () => {
    expect(weakCouncilReasons(cfg(2, 7, 1))).toEqual([]);
    expect(weakCouncilReasons(cfg(2, 7, 0))).toEqual(['few']);
  });
  it('with 3600, any wait under an hour is few, and an hour or more is not', () => {
    for (const t of [0, 1, 59, 1800, 3599]) expect(weakCouncilReasons(cfg(2, 7, t), 3600)).toEqual(['few']);
    for (const t of [3600, 86400]) expect(weakCouncilReasons(cfg(2, 7, t), 3600)).toEqual([]);
  });
  it('the threshold rule is unchanged: half or more of the voters is never few', () => {
    expect(weakCouncilReasons(cfg(7, 14, 1), 3600)).toEqual([]);
  });
});

describe('check multisig --wait-floor', () => {
  it('a 2 of 7 council with a one second wait: weak=no without the floor, weak=few and exit 1 with 3600', async () => {
    const off = await check(1);
    expect(off.out[0]).toBe(`MULTISIG ${MS} threshold=2 voters=7 members=7 time-lock=1s config-authority=none weak=no`);
    expect(off.code).toBe(0);
    const on = await check(1, 3600);
    expect(on.out[0]).toBe(`MULTISIG ${MS} threshold=2 voters=7 members=7 time-lock=1s config-authority=none weak=few`);
    expect(on.code).toBe(1);
  });
  it('an hour wait is not weak with the floor', async () => {
    expect((await check(3600, 3600)).code).toBe(0);
  });
});

describe('check program: few keys with a short wait', () => {
  const g = (windowSeconds: number) => ({ keysToTake: 2, windowSeconds, grade: 'few_keys_with_window' as const, unproven: false });
  it('is weak only with a floor above the wait', () => {
    expect(isWeakControl(g(30))).toBe(false);
    expect(isWeakControl(g(30), 3600)).toBe(true);
    expect(isWeakControl(g(3600), 3600)).toBe(false);
    expect(isWeakControl({ keysToTake: 5, windowSeconds: 30, grade: 'council_with_window', unproven: false }, 3600)).toBe(false);
  });
});

describe('the --wait-floor option', () => {
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const code = await run(args, { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '', makeRpc: () => (async () => { throw new Error('dead node'); }) as never });
    return { code, out };
  };
  it('takes a whole number of seconds', async () => {
    const r = await cli(['check', 'multisig', MS, '--rpc', 'https://node.invalid', '--wait-floor', 'an hour']);
    expect(r.code).toBe(2);
    expect(r.out.join('\n')).toMatch(/--wait-floor takes a whole number/);
  });
  it('is refused on commands that do not judge control', async () => {
    const r = await cli(['realms', 'proposal', MS, '--rpc', 'https://node.invalid', '--wait-floor', '3600']);
    expect(r.code).toBe(2);
    expect(r.out.join('\n')).toMatch(/--wait-floor does not work with realms proposal/);
  });
  it('the help names it and suggests one hour', async () => {
    const r = await cli(['--help']);
    expect(r.out.join('\n')).toMatch(/--wait-floor <s>[\s\S]*3600, one hour/);
  });
});

describe('the Action passes wait-floor to both checks', () => {
  const script = path.join(__dirname, '..', 'scripts', 'action-check.sh');
  const stubDir = mkdtempSync(path.join(tmpdir(), 'wf-'));
  const stub = path.join(stubDir, 'cli.js');
  writeFileSync(stub, "process.stdout.write(process.argv.slice(2).join(' ') + '\\n');\n");
  const act = (waitFloor: string | undefined) =>
    spawnSync(BASH ?? 'bash', [script], { env: { PATH: process.env.PATH ?? '', RPC_URL: 'https://node.invalid', MULTISIGS: MS, PROGRAMS: MS, CLI: stub, ...(waitFloor === undefined ? {} : { WAIT_FLOOR: waitFloor }) }, encoding: 'utf8' });
  it.skipIf(BASH === null)('defaults to 0, and passes the given value' + NEEDS_BASH, () => {
    expect(act(undefined).stdout).toContain(`check multisig ${MS} --rpc - --wait-floor 0`);
    const r = act('3600');
    expect(r.stdout).toContain(`check multisig ${MS} --rpc - --wait-floor 3600`);
    expect(r.stdout).toContain(`check program ${MS} --rpc - --fail-on-weak --wait-floor 3600`);
    expect(r.status).toBe(0);
  });
  it.skipIf(BASH === null)('refuses a value that is not a whole number, exit 2' + NEEDS_BASH, () => {
    const r = act('1h');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('wait-floor must be a whole number of seconds');
  });
});
