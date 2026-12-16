// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// What npm ships. The version the tool prints is the version in package.json, the package is public, and it
// carries the built tool, the incident cases and the licence files only: no tests, fixtures, examples or keys.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/cli';

const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as Record<string, unknown>;

describe('the npm package', () => {
  it('prints the version in package.json', () => {
    expect(VERSION).toBe(pkg.version);
  });

  it('is public and ships only the tool, the cases and the licence files', () => {
    expect(pkg.private).toBeUndefined();
    expect(pkg.files).toEqual(['dist', 'cases', 'LICENSE', 'NOTICE', 'README.md']);
    expect(pkg.bin).toEqual({ 'solana-fundflow-watch': 'dist/cli.js' });
  });

  it('builds and tests before every publish, and has no runtime dependencies', () => {
    expect((pkg.scripts as Record<string, string>).prepublishOnly).toBe('npm run build && npm test');
    expect(pkg.dependencies).toBeUndefined();
  });

  it('the command starts with a node shebang, so npx can run it', () => {
    expect(readFileSync(path.join(__dirname, '..', 'src', 'cli.ts'), 'utf8').split('\n')[0]).toBe('#!/usr/bin/env node');
  });
});
