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
// The ONLY files where a 64-hex value is allowed, each by its exact path and for the 64-hex check alone (owner decision
// 2026-12-13). Each holds public values whose job is to be hex: SHA-256 file hashes that `pack verify` re-computes
// (test/mainnet-cases.test.ts runs it), or Circle's public attestation answer, filed unedited. Every exempt file is
// printed with its line count, and a listed path that is missing fails the sweep.
const HEX_OK = new Map([
  ['examples/drift-pack/pack/MANIFEST.sha256', 'the example pack manifest: SHA-256 of each pack file'],
  ['examples/drift-pack/pack/pack.json', 'the example pack index: SHA-256 of each pack file'],
  ['test/fixtures/mainnet/drift-cctp-v2-burn-iris.json', "Circle's public Iris answer for one burn"],
]);
const emDash = String.fromCharCode(0x2014);
const readerFiles = (f) => f === 'README.md' || f === 'NOTICE' || f.startsWith('docs/') || f === 'src/cli.ts' || f === 'src/commands/program.ts';
const needsSpdx = (f) => /^(src|test|scripts)\/.*\.(ts|mjs|sh)$/.test(f) || f === 'action.yml' || f.startsWith('.github/');

let bad = 0;
const exempt = new Map();
for (const p of HEX_OK.keys()) {
  if (!files.includes(p)) {
    bad += 1;
    console.log(`FAIL exempt path missing: ${p}`);
  }
}
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of checks) {
      if (re.test(line)) {
        if (name === '64-hex literal' && HEX_OK.has(f)) {
          exempt.set(f, (exempt.get(f) ?? 0) + 1);
          continue;
        }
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
for (const [f, n] of exempt) console.log(`EXEMPT 64-hex ${f} lines=${n} (${HEX_OK.get(f)})`);
console.log(`SWEEP files=${files.length} findings=${bad} controls=${fired} of ${checks.length}`);
process.exit(bad === 0 && fired === checks.length ? 0 : 1);
