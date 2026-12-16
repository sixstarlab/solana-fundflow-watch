<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Copyright 2026 SixStar Lab -->

## What this changes

## How it was tested

- [ ] `npm ci`, `npm run build`, `npm test` and `node scripts/sweep.mjs` all pass on Node 20 or 22
- [ ] A new test fails without this change and passes with it
- [ ] Tests stay offline (saved node answers under `test/fixtures/`)

## Checks

- [ ] No runtime dependency added
- [ ] Still read only: nothing signs or sends a transaction
- [ ] If an output line changed shape, it is named here, because scripts read these lines
