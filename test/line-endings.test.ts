// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Windows. Git for Windows checks text files out with CRLF unless the repository says otherwise, and then the shebang
// reads "#!/usr/bin/env node\r", fixture text no longer matches, and the evidence pack's hashes break. The repository
// pins LF for every text file on every checkout, keeps the example pack byte for byte, and CI runs on Windows too.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '..');
const lines = (f: string): string[] => readFileSync(path.join(root, f), 'utf8').split('\n').map((l) => l.trim());

describe('line endings', () => {
  it('.gitattributes checks every text file out with LF, and keeps the example pack untouched', () => {
    const a = lines('.gitattributes');
    expect(a).toContain('* text=auto eol=lf');
    expect(a).toContain('examples/drift-pack/pack/** -text');
    expect(a.indexOf('* text=auto eol=lf')).toBeLessThan(a.indexOf('examples/drift-pack/pack/** -text'));
  });

  it('CI runs the tests on Windows as well as Linux', () => {
    expect(readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8')).toMatch(/windows-latest/);
  });

  it('the command file has no carriage return, so the shebang works', () => {
    expect(readFileSync(path.join(root, 'src', 'cli.ts'), 'utf8')).not.toContain('\r');
  });
});
