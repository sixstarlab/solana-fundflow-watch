// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The Action's own switches (found by an outside check, 2026-12-27): fail-on-weak worked only for the exact word "true",
// so 'True' or 'yes' let a weak program pass with a green job, and weak= stayed "false" when one address was weak and
// another did not read. Red first on v0.1.9.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BASH, NEEDS_BASH } from './bash';
import { key } from './helpers';

const script = path.join(__dirname, '..', 'scripts', 'action-check.sh');
const dir = mkdtempSync(path.join(tmpdir(), 'action-words-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const A = key('action words address');

/** Runs the script with a stand-in for the tool that prints `line` and ends with `code`. */
function act(line: string, code: number, failOnWeak?: string, where: 'MULTISIGS' | 'PROGRAMS' = 'PROGRAMS') {
  const cli = path.join(dir, 'cli.js');
  const out = path.join(dir, 'out.txt');
  writeFileSync(cli, `process.stdout.write(${JSON.stringify(`${line}\n`)}); process.exitCode = ${code};\n`);
  writeFileSync(out, '');
  const r = spawnSync(BASH ?? 'bash', [script], {
    env: { PATH: process.env.PATH ?? '', RPC_URL: 'https://node.invalid', MULTISIGS: '', PROGRAMS: '', [where]: A, CLI: cli, GITHUB_OUTPUT: out, ...(failOnWeak === undefined ? {} : { FAIL_ON_WEAK: failOnWeak }) },
    encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: readFileSync(out, 'utf8').trim() };
}
const WEAK = 'CHECK program: 1 asked, 1 checked, 1 weak, 0 not checked';
const CLEAN = 'CHECK program: 1 asked, 1 checked, 0 weak, 0 not checked';

describe('the Action: fail-on-weak', () => {
  it.skipIf(BASH === null)('true in any case, or nothing, fails the job on weak control' + NEEDS_BASH, () => {
    for (const v of [undefined, '', 'true', 'True', 'TRUE']) {
      const r = act(WEAK, 1, v);
      expect([v, r.status, r.output]).toEqual([v, 1, 'weak=true']);
      expect(r.stdout).toContain(WEAK);
    }
  });

  it.skipIf(BASH === null)('false in any case only prints' + NEEDS_BASH, () => {
    for (const v of ['false', 'False', 'FALSE']) expect([v, act(WEAK, 1, v).status, act(WEAK, 1, v).output]).toEqual([v, 0, 'weak=true']);
  });

  it.skipIf(BASH === null)('any other word stops the job and says why, also when nothing is weak' + NEEDS_BASH, () => {
    for (const v of ['yes', 'no', '1', '0', 'true ', ' true', 'on', 'true\nfalse', 'tru', '*', '[Tt]rue']) {
      for (const [line, code] of [[WEAK, 1], [CLEAN, 0]] as const) {
        const r = act(line, code, v);
        expect([v, r.status]).toEqual([v, 2]);
        expect(r.stderr).toContain('fail-on-weak must be true or false');
      }
    }
  });
});

describe('the Action: the weak output', () => {
  it.skipIf(BASH === null)('one weak and one that did not read: weak=true, and the job fails also with fail-on-weak false' + NEEDS_BASH, () => {
    for (const v of ['true', 'false']) {
      const p = act('CHECK program: 2 asked, 1 checked, 1 weak, 1 not checked', 2, v);
      expect([p.status, p.output]).toEqual([1, 'weak=true']);
      const m = act('CHECK multisig: 2 asked, 1 read, 1 weak, 1 not read', 2, v, 'MULTISIGS');
      expect([m.status, m.output]).toEqual([1, 'weak=true']);
    }
  });

  it.skipIf(BASH === null)('none weak but one that did not read: weak=unknown, never false' + NEEDS_BASH, () => {
    const r = act('CHECK program: 2 asked, 1 checked, 0 weak, 1 not checked', 2);
    expect([r.status, r.output]).toEqual([1, 'weak=unknown']);
  });

  it.skipIf(BASH === null)('a tool that dies without a word: the job fails and weak=unknown' + NEEDS_BASH, () => {
    const r = act('', 134, 'false');
    expect([r.status, r.output]).toEqual([1, 'weak=unknown']);
  });

  it.skipIf(BASH === null)('all read and none weak: weak=false and the job passes' + NEEDS_BASH, () => {
    expect([act(CLEAN, 0).status, act(CLEAN, 0).output]).toEqual([0, 'weak=false']);
  });
});
