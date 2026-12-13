# Recorded results

Outputs of this tool run on real mainnet data, kept so anyone can compare their own run with ours.

Each file here names the commit it ran on, the date it ran (UTC), the exact command, and its MD5. A file is added only after we have read it and checked it. Node URLs and keys are never recorded.

| File | Command | Commit | Date | MD5 |
|---|---|---|---|---|
| `incidents-all.txt` | `replay incident all` | 1a7938e2 | 2026-12-13 | 1b8ee85b4a89b3d86f094924a2b3af21 |

Still to come:

| Slot | Command | Status |
|---|---|---|
| `drift-cctp-window.txt` | `replay cctp --from 2026-04-01T16:00:00Z --to 2026-04-02T14:00:00Z` | waiting |
| `bonkdao-bip76.txt` | `realms proposal` for BonkDAO BIP-76 | waiting |
| `cctp-sample-50.txt` | `replay cctp` over a sample of 50 burns, checked with `--iris` | waiting |

Your own run can differ where a public node no longer keeps old history. The tool says so on the `READ` and `COVERAGE` lines instead of guessing.
