// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Repository sweep, run in CI and before every push. Fails on:
//   - a 64-character hex string (a private key or a hash that does not belong in a public file)
//   - private key or token shapes (PEM headers, Solana secret key arrays, common API token prefixes)
//   - a node URL that carries a key in its path or query
//   - a source or test file without the Apache-2.0 SPDX line
//   - an em dash in a file meant for readers (README, docs, help text)
// The patterns are built from pieces so this file does not match itself.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f !== '' && !f.startsWith('node_modules/') && !f.startsWith('dist/') && f !== 'package-lock.json' && f !== 'LICENSE');

const hex = '[0-9a-fA-F]';
const checks = [
  ['64-hex literal', new RegExp(`(^|[^0-9a-fA-F])(0x)?${hex}{64}([^0-9a-fA-F]|$)`)],
  ['private key header', new RegExp(['-----BEGIN', '[A-Z ]*', 'PRIVATE KEY-----'].join(''))],
  ['secret key byte array', /\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/],
  ['token prefix', new RegExp(['(gh', '[pousr]_[A-Za-z0-9]{20,}|xox', '[bap]-[A-Za-z0-9-]{10,}|sk', '-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})'].join(''))],
  ['node URL with a key', new RegExp(['https://[^\\s"\']*(api', '[-_]?key=|/v2/[A-Za-z0-9]{24,})'].join(''), 'i')],
  ['internal host', new RegExp(['team', '\\.sixstarlab\\.com|recovery', '\\.sixstarlab\\.com|109', '\\.205\\.'].join(''))],
];
const emDash = String.fromCharCode(0x2014);
const readerFiles = (f) => f === 'README.md' || f === 'NOTICE' || f.startsWith('docs/') || f === 'src/cli.ts' || f === 'src/commands/program.ts';
const needsSpdx = (f) => /^(src|test|scripts)\/.*\.(ts|mjs|sh)$/.test(f) || f === 'action.yml' || f.startsWith('.github/');

let bad = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of checks) {
      if (re.test(line)) {
        bad += 1;
        console.log(`FAIL ${name}: ${f}:${i + 1}`);
      }
    }
    if (readerFiles(f) && line.includes(emDash)) {
      bad += 1;
      console.log(`FAIL em dash: ${f}:${i + 1}`);
    }
  });
  if (needsSpdx(f) && !text.split('\n').slice(0, 4).some((l) => l.includes('SPDX-License-Identifier: Apache-2.0'))) {
    bad += 1;
    console.log(`FAIL no SPDX line: ${f}`);
  }
}

// Control: each pattern must fire on a planted input, or the sweep proves nothing.
const plants = ['ab'.repeat(32), ['-----BEGIN', ' RSA', ' PRIVATE KEY-----'].join(''), `[${Array(64).fill('7').join(',')}]`, ['gh', 'p_', 'a'.repeat(30)].join(''), ['https://x/?api', '-key=1'].join(''), ['team', '.sixstarlab.com'].join('')];
const fired = checks.filter(([, re], i) => re.test(plants[i])).length;
console.log(`SWEEP files=${files.length} findings=${bad} controls=${fired} of ${checks.length}`);
process.exit(bad === 0 && fired === checks.length ? 0 : 1);
