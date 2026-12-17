// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// CC437: the GitHub Action and account parser read both Squads v4 and Squads v3 since v0.1.4, and decode Stake
// instructions too, so the README's Action example and layout source note must not say Squads v4 alone.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');

describe('README matches v0.1.4 Squads v3 and Stake support', () => {
  it('the GitHub Action YAML example names Squads v4 or v3, matching action.yml', () => {
    const line = readme.split('\n').find((l) => l.includes('multisigs: <your ')) ?? '';
    expect(line).toContain('Squads v4 or v3 multisig address');
  });

  it('Where it comes from names Squads v3 and the Stake program alongside Squads v4', () => {
    const line = readme.split('\n').find((l) => l.startsWith('This code was cut from the watch')) ?? '';
    expect(line).toContain('Squads v3 and v4');
    expect(line).toContain('the Stake program');
  });
});
