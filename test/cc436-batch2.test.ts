// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// CC436 second batch: what the README and package say, a flag that was silently ignored, CCTP domain names, and a
// short pack verify. No network.
import { mkdtempSync, readFileSync, rmSync, cpSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { domainName } from '../src/cctp';
import { run } from '../src/cli';

const root = path.join(__dirname, '..');
const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { description: string };
const cli = async (args: string[]) => {
  const out: string[] = [];
  const code = await run(args, { say: (l) => out.push(l), fetch: (async () => { throw new Error('no network in tests'); }) as never, stdinLine: async () => '' });
  return { code, out };
};

describe('README and package say what the tool does', () => {
  it('the table names pack verify, and check multisig and check program say their exit codes', () => {
    const row = (cmd: string) => readme.split('\n').find((l) => l.startsWith(`| \`${cmd}\``)) ?? '';
    expect(row('pack verify')).not.toBe('');
    expect(row('check multisig')).toMatch(/exit code 1/i);
    expect(row('check program')).toMatch(/--fail-on-weak/);
  });
  it('"stores nothing" names the evidence pack folder too', () => {
    const line = readme.split('\n').find((l) => l.startsWith('* It stores nothing')) ?? '';
    expect(line).toContain('--pack <folder>');
    expect(line).toContain('--state <file>');
  });
  it('the package description names the program check and the evidence pack', () => {
    expect(pkg.description).toMatch(/program control check/);
    expect(pkg.description).toMatch(/evidence pack/);
  });
});

describe('--state on replay window', () => {
  it('is a usage error, exit 2, never silently ignored', async () => {
    const r = await cli(['replay', 'window', '--program', 'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH', '--from', '2026-04-01T16:00:00Z', '--to', '2026-04-01T17:00:00Z', '--state', 'x.json', '--rpc', 'https://node.invalid']);
    expect(r.code).toBe(2);
    expect(r.out[0]).toBe('error: --state <file> works with replay cctp --from and --to only');
  });
});

describe('CCTP domain names', () => {
  it('names every domain on Circle’s supported list, 19 included', () => {
    expect(domainName(19)).toBe('HyperEVM');
    expect(domainName(10)).toBe('Unichain');
    expect(domainName(4)).toBe('Noble');
    expect(domainName(37)).toBe('X Layer');
    expect(domainName(99)).toBe('CCTP domain 99');
  });
});

describe('pack verify --quiet', () => {
  it('prints only the problems and the summary lines', async () => {
    const r = await cli(['pack', 'verify', path.join(root, 'examples', 'drift-pack', 'pack'), '--public-key', path.join(root, 'examples', 'drift-pack', 'operator-public-key.pem'), '--quiet']);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(['PACK-JSON matches', 'UNSIGNED pack.json pack.createdUtc, pack.tool, custody.signedUtc and incident (the signature covers MANIFEST.sha256 and the files it names)', 'SIGNATURE ok key=from --public-key', 'VERIFY ok files=257']);
  });
  it('still prints a changed file', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ffw-quiet-'));
    try {
      cpSync(path.join(root, 'examples', 'drift-pack', 'pack'), dir, { recursive: true });
      const f = path.join(dir, 'output.txt');
      const { writeFileSync } = await import('node:fs');
      writeFileSync(f, `${readFileSync(f, 'utf8')}x`);
      const r = await cli(['pack', 'verify', dir, '--quiet']);
      expect(r.code).toBe(1);
      expect(r.out).toContain('CHANGED output.txt');
      expect(r.out.some((l) => l.startsWith('OK '))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
