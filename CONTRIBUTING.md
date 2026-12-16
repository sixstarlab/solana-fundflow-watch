# Contributing

Thank you for helping. Bug reports, wrong results and pull requests are all welcome.

## Before you open a pull request

1. Use Node 20 or 22. Run `npm ci`, then `npm run build`, `npm test` and `node scripts/sweep.mjs`. All four must pass. Continuous integration runs the same steps.
2. Write the test first. A fix comes with a test that fails without it and passes with it.
3. Keep tests offline. Use a saved node answer under `test/fixtures/`, never a live node.
4. Add no runtime dependencies. The tool has none, and that is on purpose.
5. Keep it read only. A change that sends a transaction, or that asks for any key other than the `--key` signing file for evidence packs, will not be merged.

## What the sweep checks

`scripts/sweep.mjs` fails on a node URL with a key in it, on private key and token shapes, on a 64-character hex value outside the files it names, on a source file without its licence line, and on an em dash in files people read. If it fails, fix the file. Do not widen the sweep.

## Output lines

Every output line starts with a word in capitals that says what it is. Scripts read these lines, so a change to a line's shape is a breaking change. Say so in the pull request.

## Licence

By contributing you agree that your work is released under the Apache License 2.0, the licence of this repository.
