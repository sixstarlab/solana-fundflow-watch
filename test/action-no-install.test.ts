// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The Action runs the built checker that is committed under dist/, so an adopter's run installs nothing: the tool has
// no runtime dependencies, and npm ci pulled every development dependency on every scheduled run. CI rebuilds dist/
// and fails when the committed copy differs from the source.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '..');
const action = readFileSync(path.join(root, 'action.yml'), 'utf8');

describe('the GitHub Action', () => {
  it('installs and builds nothing on an adopter run', () => {
    expect(action).not.toMatch(/npm (ci|install|i |run build)/);
  });

  it('runs the committed dist/cli.js', () => {
    expect(action).toContain('CLI: ${{ github.action_path }}/dist/cli.js');
    expect(execFileSync('git', ['ls-files', 'dist/cli.js'], { cwd: root, encoding: 'utf8' }).trim()).toBe('dist/cli.js');
  });

  it('CI fails when the committed dist/ is not the build of the source', () => {
    expect(readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8')).toContain('git diff --exit-code -- dist');
  });
});
