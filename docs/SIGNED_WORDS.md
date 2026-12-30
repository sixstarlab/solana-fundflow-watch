<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Copyright 2026 SixStar Lab -->

# Signed words

Every sentence a reader of this repository sees was signed off before it went public. This file records which.

| Ids | What | Where |
|---|---|---|
| TO-3111 | README, as one text | `README.md` |
| TO-3112 | The help text | `src/cli.ts` (`HELP`) |
| TO-3113 to TO-3124 | The `check program` reasons, in the order of `reasonOf` | `src/commands/program.ts` |
| TO-3125 | The action's name, description and input and output descriptions | `action.yml` |
| TO-3126 | NOTICE | `NOTICE` |
| TO-3127 to TO-3129 | The incident file's comment, the Mango note and the BonkDAO DAO note | `cases/incidents.json` |

Signed 2026-12-10 at 12:01:15 UTC, with two edits made at signing: the README's Realms row says "It is never counted as harmless.", and the `unknown` reason says "Its control did not read. Treat it as unknown."

A second set was signed 2026-12-10 at 12:04:32 UTC:

| Ids | What | Where |
|---|---|---|
| TO-3137 to TO-3140 | The README paragraphs on what the tool sends and stores, rate limits and `--state`, and the evidence pack format | `README.md` |
| TO-3141 to TO-3146 | The `--state` help lines, the `STOPPED` line and the four `--state` errors | `src/cli.ts`, `src/commands/cctp.ts` |
| TO-3147 | The evidence pack format, as one text | `docs/EVIDENCE_PACK_SCHEMA.md` |
| TO-3148 | The schema's descriptions | `schema/evidence-pack-v0.1.schema.json` |
| TO-3149 | This file | `docs/SIGNED_WORDS.md` |

A third set was signed 2026-12-13 at 11:54:49 UTC, for the evidence pack writer. TO-3243 replaces TO-3140, TO-3244 replaces TO-3147 and TO-3245 replaces TO-3148; the ids it replaces stay listed above and are never used again.

| Ids | What | Where |
|---|---|---|
| TO-3227 | The help lines for `--pack`, `--key`, `--node-label`, `--public-key` and `pack verify` | `src/cli.ts` (`HELP`) |
| TO-3228 to TO-3238 | The eleven error lines of the pack writer and `pack verify` | `src/cli.ts`, `src/pack.ts` |
| TO-3239 to TO-3242 | The `PACK` lines, the `pack verify` result lines and the two texts for where the key came from | `src/cli.ts`, `src/pack.ts` |
| TO-3243 | The README paragraph on writing and checking a pack | `README.md` |
| TO-3244 | The evidence pack document's opening and "What the writer fills in today" | `docs/EVIDENCE_PACK_SCHEMA.md` |
| TO-3245 | The schema's top description | `schema/evidence-pack-v0.1.schema.json` |

A fourth set was signed 2026-12-13 at 12:05:12 UTC, for `--fail-on-weak`, the busy-node line and the README examples. Each replaces only the matching lines of TO-3111, TO-3112, TO-3125 and TO-3141; those ids stay listed above and are never used again.

| Ids | What | Where |
|---|---|---|
| TO-3246 | The help lines for `--state` in the usage, `--fail-on-weak` in the usage and the `--fail-on-weak` option | `src/cli.ts` (`HELP`) |
| TO-3247 | The `--fail-on-weak` error line | `src/cli.ts` |
| TO-3248 | The `CHECK program` line with the weak count | `src/commands/program.ts` |
| TO-3249 | The `WAIT` line on a busy node | `src/rpc.ts` |
| TO-3250 | The README's Use examples and the paragraph under them | `README.md` |
| TO-3251 | The README's GitHub Action paragraph | `README.md` |
| TO-3252 to TO-3253 | The action's `fail-on-weak` input and `weak` output descriptions | `action.yml` |

A fifth set was signed 2026-12-13 at 13:13:22 UTC, for `replay window`, the recorded-results and example slots, and the Iris recipient words. All new; nothing above is replaced.

| Ids | What | Where |
|---|---|---|
| TO-3254 | The help lines for `replay window`, `--program`, `--also` and `--max-pages` | `src/cli.ts` (`HELP`) |
| TO-3255 to TO-3259 | The five `replay window` error lines | `src/cli.ts` |
| TO-3260 to TO-3262 | The two `RUN replay window` lines and the `REPLAY window:` summary prefix | `src/cli.ts`, `src/commands/drift.ts` |
| TO-3263 to TO-3264 | The README's `replay window` row and Use line | `README.md` |
| TO-3265 | The recorded results page | `docs/results/README.md` |
| TO-3266 | The Drift example pack page | `examples/drift-pack/README.md` |
| TO-3267 | The mainnet fixtures page | `test/fixtures/mainnet/README.md` |
| TO-3268 | `recipient=unknown` and `verdict=PARTIAL` on the `IRIS-AGREE` line | `src/commands/cctp.ts` |

A sixth set was signed 2026-12-13 at 19:46:23 and 19:47:37 UTC, once the box's fixtures, results and example pack were in. Each replaces a page signed in the fifth set; those ids stay listed above and are never used again. TO-3282 was retired before signing and is never used.

| Ids | What | Where |
|---|---|---|
| TO-3281 | The recorded results page, replacing TO-3265 | `docs/results/README.md` |
| TO-3283 | The Drift example pack page, replacing TO-3266 | `examples/drift-pack/README.md` |
| TO-3284 | The mainnet fixtures page, replacing TO-3267 | `test/fixtures/mainnet/README.md` |

A seventh set was signed 2026-12-13 at 19:55:17 UTC, when the B2 and B3 box results were added. It replaces the results page TO-3281, which stays listed above and is never used again.

| Ids | What | Where |
|---|---|---|
| TO-3285 | The recorded results page with the CCTP sample and the replay window runs, replacing TO-3281 | `docs/results/README.md` |

An eighth set was signed 2026-12-14 at 07:57:31 UTC, when the Drift CCTP window and BonkDAO BIP-76 results were added. It replaces the results page TO-3285, which stays listed above and is never used again.

| Ids | What | Where |
|---|---|---|
| TO-3286 | The recorded results page with the Drift CCTP window and BonkDAO BIP-76 runs, replacing TO-3285 | `docs/results/README.md` |

A ninth set was signed 2026-12-16 at 12:06:58 UTC, when `check program` began to judge programs that cannot be upgraded, and accounts owned by another program, by their owner. It adds three reasons to the `check program` reasons (TO-3113 to TO-3124) and changes none of them.

| Ids | What | Where |
|---|---|---|
| TO-3297 | The reason for a native program | `src/commands/program.ts` (`reasonOf`) |
| TO-3298 | The reason for a program on a loader the check does not read | `src/commands/program.ts` (`reasonOf`) |
| TO-3299 | The reason for an account on the curve that another program owns | `src/commands/program.ts` (`reasonOf`) |

A tenth set was signed 2026-12-16 at 12:15:47 UTC, for the security policy, the contributing guide, the issue templates, the v0.1.0 release and two README fixes. Each README id replaces only the matching lines of TO-3111 and the fourth set; those ids stay listed above and are never used again.

| Ids | What | Where |
|---|---|---|
| TO-3300 | The `SEARCH` line | `src/commands/program.ts` |
| TO-3301 | The README's `check program` limit line | `README.md` |
| TO-3302 | The README's Use lines with real values in place of placeholders | `README.md` |
| TO-3303 | The README's Action `uses` line, pinned to `v0.1.0` | `README.md` |
| TO-3304 | The line for a node that cannot be reached | `src/rpc.ts` |
| TO-3305 | The security policy | `SECURITY.md` |
| TO-3306 | The contributing guide | `CONTRIBUTING.md` |
| TO-3307 | The issue templates | `.github/ISSUE_TEMPLATE/` |
| TO-3308 | The v0.1.0 release notes | GitHub release `v0.1.0` |

An eleventh set was signed 2026-12-16 at 12:52:02 UTC, after a stranger's run of the README: `replay window` now says when today's authority has no history in the window, long runs print progress, and the README's Drift window example names the addresses that held control then. TO-3315 replaces only the Drift window line of TO-3302; TO-3302 stays listed above.

| Ids | What | Where |
|---|---|---|
| TO-3312 | The `HISTORY-AFTER-WINDOW` line | `src/commands/drift.ts` |
| TO-3313 | The `PROGRESS signatures` lines | `src/commands/drift.ts`, `src/commands/incident.ts`, `src/commands/cctp.ts` |
| TO-3314 | The `PROGRESS transactions` lines | `src/commands/drift.ts`, `src/commands/incident.ts`, `src/commands/cctp.ts` |
| TO-3315 | The README's Drift `replay window` Use line with `--also` | `README.md` |
| TO-3316 | The README's paragraphs on `--also` and `PROGRESS` | `README.md` |

A twelfth set was signed 2026-12-16 at 15:48:38 UTC, after a second check of the repository for the grant.

| Ids | What | Where |
|---|---|---|
| TO-3367 | The line for a value that is not an address | `src/cli.ts` (`requireKeys`) |
| TO-3368 | The README's "Check it yourself in 5 minutes" section | `README.md` |
| TO-3369 | The code of conduct | `CODE_OF_CONDUCT.md` |
| TO-3370 | The pull request template | `.github/pull_request_template.md` |
| TO-3371 | The repository's website link | GitHub repository settings (About) |

A thirteenth set was signed 2026-12-16 at 15:49:18 UTC, for the npm package.

| Ids | What | Where |
|---|---|---|
| TO-3372 | The npm package page: keywords, homepage and version 0.1.1 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3373 | The README's `npx` line, added once the package is live on npm | `README.md` |
| TO-3374 | The v0.1.1 release notes | GitHub release `v0.1.1` |

A fourteenth set was signed 2026-12-16 at 16:57:15 UTC, for version 0.1.2, which carries the stake authority fix to npm and the Action tag. TO-3373 (the README's `npx` line) is applied from this version on, now that the package is live.

| Ids | What | Where |
|---|---|---|
| TO-3375 | Version 0.1.2 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3376 | The v0.1.2 release notes | GitHub release `v0.1.2` |

A fifteenth set was signed 2026-12-16 at 19:00:11 UTC, for a real recording of the Drift takeover window in the README.

| Ids | What | Where |
|---|---|---|
| TO-3387 | The README's lines that show the recording | `README.md` |
| TO-3388 | How the recording was made | `docs/recording/README.md` |
| TO-3389 | The recording | `docs/recording/drift-window.svg`, `docs/recording/drift-window.cast` |

A sixteenth set was signed 2026-12-16 at 19:19:59 UTC, for version 0.1.3.

| Ids | What | Where |
|---|---|---|
| TO-3390 | Version 0.1.3 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3391 | The v0.1.3 release notes | GitHub release `v0.1.3` |

A seventeenth set was signed 2026-12-17 at 06:54:48 UTC, for the fixes from an outside review (CC436).

| Ids | What | Where |
|---|---|---|
| TO-3394 | The stake handover event's `signed` and `via` fields | `src/wallet.ts` |
| TO-3395 | `check multisig` on a Squads v3 multisig | `src/commands/check.ts`, `src/cli.ts` (help), `README.md`, `action.yml` |
| TO-3396 | The README rows for `check multisig`, `check program` and `pack verify`, the "stores nothing" line, and the npm description | `README.md`, `package.json` |
| TO-3397 | The `--state` and `--quiet` messages and the `--quiet` help line | `src/cli.ts` |
| TO-3398 | The CCTP domain names | `src/cctp.ts` |

An eighteenth set was signed 2026-12-17 at 07:00:34 UTC, for the second round of fixes from that review.

| Ids | What | Where |
|---|---|---|
| TO-3399 | The stake handover rule for a signature that cannot be proven | `src/wallet.ts` |
| TO-3400 | The stake withdraw event SA-618 `WALLET_STAKE_WITHDRAW` | `src/wallet.ts` |
| TO-3401 | The proposal summary line for a stake withdraw | `src/rules.ts` |

A nineteenth set was signed 2026-12-17 at 07:13:42 UTC, for version 0.1.4.

| Ids | What | Where |
|---|---|---|
| TO-3402 | Version 0.1.4 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3403 | The v0.1.4 release notes | GitHub release `v0.1.4` |

A twentieth set was signed 2026-12-17 at 08:04:14 UTC, for `--stake` and the stricter options.

| Ids | What | Where |
|---|---|---|
| TO-3417 | The `--stake` usage line and help text | `src/cli.ts` |
| TO-3418 | The three `--stake` usage errors | `src/cli.ts` |
| TO-3419 | The ` stake=` ending of the WATCH line | `src/commands/incident.ts` |
| TO-3420 | The error for an option a command does not use | `src/cli.ts` |
| TO-3421 | The `--stake` sentence in the README | `README.md` |
| TO-3422 | The replay cctp errors for one way to run | `src/cli.ts` |
| TO-3423 | The error for an option given twice | `src/cli.ts` |
| TO-3424 | The count errors for `--limit`, `--max-tx` and `--max-pages` | `src/cli.ts` |
| TO-3425 | The `--recent` STOP line | `src/commands/cctp.ts` |
| TO-3426 | The help lines for `--sigs`, `--recent` and `--limit` | `src/cli.ts` |
| TO-3427 | The `--recent` sentence in the README | `README.md` |

A twenty-first set was signed 2026-12-17 at 12:01:19 UTC, for a note on how the tool is built.

| Ids | What | Where |
|---|---|---|
| TO-3428 | The "How this is built" section | `README.md` |
| TO-3429 | The sentence on earlier commits | `README.md` |

A twenty-second set was signed 2026-12-17 at 18:53:42 UTC, for the second outside review's stake and multisig fixes.

| Ids | What | Where |
|---|---|---|
| TO-3488 | The multisig placeholder in the Action example | `README.md` |
| TO-3489 | The list of program sources in "Where it comes from" | `README.md` |
| TO-3490 | The stake handover event for a lockup (`role=custodian`, `to`, `until`) | `src/wallet.ts` |
| TO-3491 | The proposal move "stake lockup custodian" | `src/realms/moves.ts` |
| TO-3492 | The proposal summary line for a lockup | `src/rules.ts` |
| TO-3493 | The `check multisig` row and help text (a config authority that is a program address) | `README.md`, `src/cli.ts` |
| TO-3494 | Stake lockups in the Realms limit | `README.md` |
| TO-3495 | The "Stake alerts" limit | `README.md` |

Signed with the same set, with no words of its own: a change of the staker alone no longer raises the stake handover event (planning placement FUNDFLOW-SA617-WITHDRAWER-ONLY).

A twenty-third set was signed 2026-12-17 at 18:54:08 UTC, for version 0.1.5.

| Ids | What | Where |
|---|---|---|
| TO-3496 | Version 0.1.5 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3497 | The v0.1.5 release notes | GitHub release `v0.1.5` |

A twenty-fourth set was signed 2026-12-17 at 20:52:49 UTC, for the `--wait-floor` option (a short waiting time counts as none when judging weak control).

| Ids | What | Where |
|---|---|---|
| TO-3512 | The `check multisig` usage line | `src/cli.ts` |
| TO-3513 | The `check program` usage line (retired 2026-12-18, replaced by TO-3521) | `src/cli.ts` |
| TO-3514 | The `--wait-floor` help text | `src/cli.ts` |
| TO-3515 | The `--wait-floor` sentence in the `check multisig` row | `README.md` |
| TO-3516 | The `wait-floor` sentence in the Action section | `README.md` |
| TO-3517 | The `wait-floor` input description | `action.yml` |
| TO-3518 | The error for a `--wait-floor` value that is not a whole number | `src/cli.ts` |
| TO-3519 | The Action's error for a `wait-floor` value that is not a whole number | `scripts/action-check.sh` |

Signed with the same set, with no words of its own: the default stays 0, so nothing changes for anyone who does not set the option; the `replay` commands keep the rule as it was.

A twenty-fifth set was signed 2026-12-18 at 03:32:47 UTC: `--wait-floor` on `check program` works only with `--fail-on-weak`, and the tool now says so instead of ignoring it.

| Ids | What | Where |
|---|---|---|
| TO-3520 | The error for `--wait-floor` on `check program` without `--fail-on-weak` | `src/cli.ts` |
| TO-3521 | The `check program` usage line (replaces TO-3513) | `src/cli.ts` |

Signed with the same set, with no words of its own: `check program` and `check multisig` judge every way to take control and grade by the weakest, and `--wait-floor` applies to every one of those ways.

A twenty-sixth set was signed 2026-12-18 at 03:34:47 UTC, for version 0.1.6.

| Ids | What | Where |
|---|---|---|
| TO-3531 | Version 0.1.6 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3532 | The v0.1.6 release notes | GitHub release `v0.1.6` |

A twenty-seventh set was signed 2026-12-18 at 05:49:36 UTC: two limits the replays do not read yet (Squads v4 batches and buffers, and programs taken from lookup tables).

| Ids | What | Where |
|---|---|---|
| TO-3527 | The "Squads v4 batches and buffers" limit | `README.md` |
| TO-3530 | The "Programs from lookup tables" limit | `README.md` |

Signed with the same set, with no words of its own: the tool does not read batches or buffers yet; that read may come in a later version.

A twenty-eighth set was signed 2026-12-18 at 14:14:44 UTC: a transaction newer than this tool reads is said in plain words, and `check node` says whether the tool can still read what Solana carries.

| Ids | What | Where |
|---|---|---|
| TO-3571 | The line for a transaction the node refused for its version | `src/rpc.ts` |
| TO-3572 | The `check node` usage line | `src/cli.ts` |
| TO-3573 | The `check node` help text | `src/cli.ts` |
| TO-3574 | The `NODE` line with the version counts | `src/commands/node.ts` |
| TO-3575 | The lines on what an older reader would miss | `src/commands/node.ts` |
| TO-3576 | The lines for a block refused for its version | `src/commands/node.ts` |
| TO-3577 | The `CHECK node` lines | `src/commands/node.ts` |
| TO-3578 | The error for `check node` with an address | `src/cli.ts` |
| TO-3579 | The `check node` row | `README.md` |
| TO-3580 | The `check node` use line | `README.md` |
| TO-3581 | The errors for a block or slot that answered no list or no slot | `src/commands/node.ts` |

Signed with the same set, with no words of its own: a version refusal is never retried; the node code alone counts as one, the words alone under another code do not; the GitHub Action is unchanged.

A twenty-ninth set was signed 2026-12-18 at 14:59:06 UTC: a transaction the node hands over at a newer version than asked is never decoded, and every command stops on it.

| Ids | What | Where |
|---|---|---|
| TO-3584 | The line for a newer transaction the node handed over instead of refusing it | `src/rpc.ts` |

A thirtieth set was signed 2026-12-18 at 14:37:16 UTC, for version 0.1.7.

| Ids | What | Where |
|---|---|---|
| TO-3582 | Version 0.1.7 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3583 | The v0.1.7 release notes | GitHub release `v0.1.7` |

A thirty-first set was signed 2026-12-18 at 18:09:34 UTC: a bug hunt before release, so that every part a run did not read is said, and the run ends with exit code 2.

| Ids | What | Where |
|---|---|---|
| TO-3585 | The `INCIDENT ... not read` line with the count of other reads that failed | `src/commands/incident.ts` |
| TO-3586 | ` not-read=` at the end of the `FIRST` line | `src/commands/incident.ts` |
| TO-3587 | The `PROGRAMDATA ... not read` line | `src/commands/incident.ts` |
| TO-3588 | ` not-read=` and `window NOT complete` on the `READ` and `MEASURE` lines | `src/commands/cctp.ts` |
| TO-3589 | The error for a signature list that did not come back | `src/commands/cctp.ts` |
| TO-3590 | The `REPLACE` line for a V1 `replace_deposit_for_burn` | `src/cctp.ts` |
| TO-3591 | ` mint=` on a `BURN` line for a token other than USDC | `src/cctp.ts` |
| TO-3592 | The lines for a V1 burn or replace that is too short | `src/cctp.ts` |
| TO-3593 | The error for a programdata account that did not read | `src/commands/drift.ts` |
| TO-3594 | ` not-read=` at the end of the `REPLAY` line | `src/commands/drift.ts` |
| TO-3595 | The `RUN replay window not read` line | `src/cli.ts` |
| TO-3596 | The Realms transaction count line and ` missing=` on the `REALMS` line | `src/commands/realms.ts` |
| TO-3597 | The second sentence of the DAO reason (replaced by TO-3606) | `src/commands/program.ts` |
| TO-3598 | The `NOT-A-FILE` and `EXTRA` folder lines | `src/pack.ts` |
| TO-3599 | The `PACK-JSON transfers` line | `src/pack.ts` |
| TO-3600 | The `UNSIGNED pack.json` line | `src/pack.ts` |
| TO-3601 | The `VERIFY ok` line when the key came from the pack | `src/pack.ts` |
| TO-3602 | A wallet outflow line with `amount=not-read` | `src/wallet.ts` |
| TO-3603 | The `INNER-NOT-READ` line and the window status word `UNTIMED` | `src/tx.ts`, `src/rpc.ts` |
| TO-3604 | The bug hunt sentences in the README and the help (its replay incident and check program sentences are replaced by TO-3607) | `README.md`, `src/cli.ts` |
| TO-3605 | The bug hunt part of the v0.1.7 release notes (replaced by TO-3608) | GitHub release `v0.1.7` |

A thirty-second set was signed 2026-12-18 at 21:18:52 UTC: fixes from two attack passes on the bug hunt, the results run again on this version, and the track record. TO-3606, TO-3607 and TO-3608 replace TO-3597, the two named sentences of TO-3604, and TO-3605; those ids stay listed above and are never used again.

| Ids | What | Where |
|---|---|---|
| TO-3606 | The second sentence of the DAO reason, only for a DAO with a wait, replacing TO-3597 | `src/commands/program.ts` |
| TO-3607 | The replay incident and check program sentences, replacing those two of TO-3604 | `README.md`, `src/cli.ts` |
| TO-3608 | The bug hunt part of the v0.1.7 release notes, replacing TO-3605 | GitHub release `v0.1.7` |
| TO-3609 | A DAO with no wait, or a wait that did not read, is weak at any floor, and its two reasons | `src/commands/program.ts`, `src/keySafety.ts` |
| TO-3610 | The `START` lines for an incident window | `src/commands/incident.ts` |
| TO-3611 | ` (not counted: its amount did not read)` on an `ALERT` line | `src/commands/incident.ts` |
| TO-3612 | The errors for a node answer that is not in the expected shape | `src/rpc.ts`, `src/commands/program.ts`, `src/commands/drift.ts` |
| TO-3613 | The replay incident and check program help sentences | `src/cli.ts` |
| TO-3614 | The `LISTING ... not read whole` line | `src/commands/incident.ts` |
| TO-3615 | The recorded results page re-run on this version, replacing TO-3286 | `docs/results/README.md` |
| TO-3616 | The wallet outflow sentence in the replay incident row | `README.md` |
| TO-3617 | The track record | `docs/TRACK_RECORD.md` |
| TO-3618 | The track record section | `README.md` |

A thirty-third set was signed 2026-12-19 at 13:44:51 UTC, for version 0.1.8: a lookup table or entry that did not read, and an instruction the rules could not decode, count as not read in `replay window`.

| Ids | What | Where |
|---|---|---|
| TO-3619 | Version 0.1.8 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3620 | The v0.1.8 release notes | GitHub release `v0.1.8` |
| TO-3621 | The `LOOKUP-TABLE ... entry ... NOT-READ` line for a lookup table entry the table does not hold yet | `src/commands/drift.ts` |

Signed with the same set, with no words of its own: the transaction an incident window starts from is version-checked like every other one; a node that does not answer gets no usage line; the tests that run the Action script find Git for Windows' bash.

A thirty-fourth set was signed 2026-12-19 at 14:43:46 UTC, after release 75 of the hosted watch: two sentences of the track record are brought up to date.

| Ids | What | Where |
|---|---|---|
| TO-3623 | The Step Finance sentence, replacing that part of TO-3617 | `docs/TRACK_RECORD.md` |
| TO-3624 | The Squads limits sentence, replacing that part of TO-3617 | `docs/TRACK_RECORD.md` |

A thirty-fifth set was signed 2026-12-20 at 14:48:26 UTC, for version 0.1.9: `check program` and `check multisig` use one rule for weak control, member lines say whether the member can vote, and the track record names all eight commands. TO-3429 is retired and never used again.

| Ids | What | Where |
|---|---|---|
| TO-3634 | The `check multisig` row, replacing that part of TO-3493 | `README.md` |
| TO-3635 | The sentence at the end of the `check program` row | `README.md` |
| TO-3636 | The `check multisig` help text, replacing that part of TO-3493 | `src/cli.ts` |
| TO-3637 | The sentence at the end of the `check program` help | `src/cli.ts` |
| TO-3638 | The `Fewer than half of its voters can approve, so it counts as weak.` sentence on a `CONTROL` line | `src/commands/program.ts` |
| TO-3639 | ` voter=yes` or ` voter=no` at the end of a member's `PATH` line | `src/commands/program.ts` |
| TO-3640 | The sentence on earlier commits, replacing TO-3429 | `README.md` |
| TO-3641 | Version 0.1.9 | `package.json`, `src/cli.ts` (`VERSION`) |
| TO-3642 | The v0.1.9 release notes | GitHub release `v0.1.9` |
| TO-3643 | The "Free for anyone today" sentence, replacing that part of TO-3617 | `docs/TRACK_RECORD.md` |

A thirty-sixth set was signed 2026-12-24 at 02:23:16 UTC: the track record says what can be re-run from this repository, and the Drift lines name both rules and when each one alerts in the replay.

| Ids | What | Where |
|---|---|---|
| TO-3861 | The Drift sentence, replacing that part of TO-3617 | `docs/TRACK_RECORD.md` |
| TO-3862 | The nonce account sentences in the `window-drift.txt` entry, added to TO-3615 | `docs/results/README.md` |
| TO-3864 | The first line, on what can be re-run | `docs/TRACK_RECORD.md` |

A thirty-seventh set was signed 2026-12-27 at 09:01:50 UTC, for version 0.1.10: a multisig voter that is a program address is not a proven key, and the Action's `fail-on-weak` takes only true or false.

| Ids | What | Where |
|---|---|---|
| TO-3823 | `unproven=yes` on `PATH` and `CONTROL` lines when another program's address is in control | `src/commands/program.ts` |
| TO-3830 | The `CONTROL` reason when several voters are program addresses | `src/commands/program.ts` |
| TO-3831 | The same reason for one voter | `src/commands/program.ts` |
| TO-3832 | The `check multisig` row and the `weak=program-voters` word, replacing that part of TO-3634 | `README.md` |
| TO-3833 | The sentence at the end of the `check program` row | `README.md` |
| TO-3834 | The Limits sentence on keys and people | `README.md` |
| TO-4162 | The error for a `fail-on-weak` that is not true or false | `scripts/action-check.sh` |
| TO-4163 | The `fail-on-weak` description | `action.yml` |
| TO-4164 | The `weak` output description | `action.yml` |
| TO-4165 | The v0.1.10 release notes | GitHub release `v0.1.10` |

A thirty-eighth set was signed 2026-12-27 at 15:44:46 UTC, for version 0.1.11: two new commands, `check proposals` and `check mint`, and `check program` reads Serum multisigs and more governance programs.

| Ids | What | Where |
|---|---|---|
| TO-3814 | The sentence on the test that `npm test` skips | `README.md` |
| TO-3815 | The Serum multisig in the `check program` row | `README.md` |
| TO-3818 and TO-3819 | The number of accounts and the governance program sentences in the `check program` limits | `README.md` |
| TO-3824 | The threshold and ` members=N` on the `FOUND` line in `replay window` | `src/commands/drift.ts` |
| TO-3825 to TO-3827 | The `CONTROL` reasons when another DAO can change the governance program | `src/commands/program.ts` |
| TO-3828 | The `PATH role=governance-program` line | `src/commands/program.ts` |
| TO-4176 to TO-4230 | The `check proposals` lines: what each step changes, what was not read, and the last line | `src/commands/proposals.ts` |
| TO-4231 to TO-4249 | What a key can do, in `check mint` | `src/mint.ts` |
| TO-4250 to TO-4269 | Who controls a key, and the other `check mint` lines | `src/commands/mint.ts` |
| TO-4270 | The help text of the two commands and of `check program`, and three errors on the command line | `src/cli.ts` |
| TO-4271 to TO-4284 | The README rows, examples and limits for version 0.1.11 | `README.md` |
| TO-4285 | The sentence on the public program sources | `README.md` |
| TO-4286 | The v0.1.11 release notes | GitHub release `v0.1.11` |

A thirty-ninth set was signed 2026-12-30 at 05:38:52 UTC, after version 0.1.11: the track record names all ten commands. TO-3643 is retired.

| Ids | What | Where |
|---|---|---|
| TO-4376 | The "Free for anyone today" sentence, replacing TO-3643 | `docs/TRACK_RECORD.md` |
