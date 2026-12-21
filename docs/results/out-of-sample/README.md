# Cases not used to write any rule

A separate review picked these cases on 20 December 2026: four past incidents and three controls that none of this tool's rules was written from. It ran them on release v0.1.8 (commit b12c087c) the same day. The outputs below are our own re-run of the same commands on the same release, on 21 December 2026. They agree with the review's on every line we compared.

Each file names the command it ran, its exit code and its MD5. All runs read the public Solana node. Node URLs and keys are never recorded.

| File | Command | Exit | MD5 |
|---|---|---|---|
| `synthetify-proposal.txt` | `realms proposal 5ma5FMHZHWVrfZMQYsooqS584PtCiXPcuZ1QBbvK93aH` | 0 | c45333416623e684652fd88f0d059497 |
| `synthetify-program.txt` | `check program 5TeGDBaMNPc2uxvx6YLDycsoxFnBuqierPt3a8Bk4xFX --fail-on-weak` | 2 | 680aaec6e619dbe7b63eb9e7472a8166 |
| `serum-program.txt` | `check program 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin --fail-on-weak` | 1 | 8df84622ef3f3b7644cb72512efe0218 |
| `solend-program.txt` | `check program So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo --fail-on-weak` | 1 | 896dc14bae5e9f247f62ff6991a00738 |
| `pumpfun-program.txt` | `check program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P --fail-on-weak` | 1 | d11505023f2af643bfd26da2a5aae88a |
| `pumpfun-multisig.txt` | `check multisig 2yMoQqQrtbhq3nQ3wFoQQawWS65qcqUXcwHEYha4rshW` | 0 | 7857d49bfc9d4a503167eb0fc7fb6ecd |
| `squads-program.txt` | `check program SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf --fail-on-weak` | 0 | 95135df50986edcd5174b94c77d6bee4 |
| `orca-program.txt` | `check program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc --fail-on-weak` | 0 | ac46aa1cb50697742bb1bec039074bf1 |
| `orca-multisig.txt` | `check multisig BQsDWkL417U4tVE2sDnPks469pKdm6YzFgKH77doiEjF` | 0 | c607866edb69fdfdcbe1494166b79afb |
| `orca-window.txt` | `replay window --program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc --from 2026-12-10T13:00:00Z --to 2026-12-11T19:00:00Z` | 0 | 7b6f668fb8feb1816f254663c9528490 |
| `marinade-program.txt` | `check program MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD --fail-on-weak` | 1 | c12d7f3a4229e4f5113129f0ad7b6915 |

## What they show

Incidents:

* Synthetify (October 2023). The proposal named "SNY Airdrop" stores one instruction: an upgrade of the program's code (`MOVE ... move=control what="program code"`). It was drafted on 9 October 2023 and ran on 17 October 2023, so the change could be read on chain 8 days before it ran. The program has since been closed, so `check program` cannot read it today and says so (`NOT-CHECKED`, exit code 2).
* Serum (November 2022) and Solend (June 2022). Both programs can still be changed by one key with no waiting time, and both are graded weak. This is a warning about how the program is set up, not about an attack.
* Pump.fun (May 2024). Missed. The theft used a withdraw key held inside the program, and this tool does not read keys inside a program. Today the program's upgrade authority is a Squads multisig that 3 of 4 keys control with no waiting time, which `check program` grades weak. On v0.1.8, `check multisig` on the same multisig printed `weak=no`. The two commands disagreed; since v0.1.9 they use one rule, and `check multisig` prints `weak=few` for it.

Controls:

* Squads v4 program: no upgrade authority, so nobody can change it. Not weak.
* Orca Whirlpool: 5 of 9 voting keys, with a 1-day wait. Not weak. A replay of a routine change window (10 to 11 December 2026) raised 2 alerts, on a config change and an upgrade proposal by its own council. Those alerts fire on every control change; they are not a weak grade and not an attack.
* Marinade: flagged as unproven (`grade=pda_other`). Its upgrade authority belongs to another program that this release does not read, and the tool says so rather than guess.

These runs are a small sample. They show what the checks read on cases they were not built from; they do not prove a rate of detection.
