// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The bash that runs scripts/action-check.sh in the tests (AG CC438 W1, 2026-12-19). On Windows, `bash` can be the
// WSL launcher, which exits 1 when no Linux system is installed; Git for Windows' bash is then tried. When no working
// bash exists, the tests that run the script say so in their name and are skipped; every other test still runs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const works = (b: string): boolean => spawnSync(b, ['-c', 'exit 0'], { encoding: 'utf8' }).status === 0;

function findBash(): string | null {
  if (works('bash')) return 'bash';
  if (process.platform !== 'win32') return null;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}\\Programs`];
  for (const r of roots) {
    const b = r ? `${r}\\Git\\bin\\bash.exe` : '';
    if (b && existsSync(b) && works(b)) return b;
  }
  return null;
}

export const BASH = findBash();
export const NEEDS_BASH = BASH === null ? ' (skipped: no working bash on this machine; install Git for Windows)' : '';
