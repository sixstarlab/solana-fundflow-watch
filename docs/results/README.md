# Recorded results

Outputs of this tool run on real mainnet data, kept so anyone can compare their own run with ours.

Each file here names the commit it ran on, the date it ran (UTC), the exact command, and its MD5. A file is added only after we have read it and checked it. Node URLs and keys are never recorded.

| File | Command | Commit | Date | MD5 |
|---|---|---|---|---|
| `incidents-all.txt` | `replay incident all` | 1a7938e2 | 2026-12-13 | 1b8ee85b4a89b3d86f094924a2b3af21 |
| `cctp-sample-50.txt` | `replay cctp --sigs <10 signatures> --iris 10`, five times, 50 recent burns | 4c6d457f | 2026-12-13 | 4c6df742c19568ba887ac6b036ff831e |
| `window-drift.txt` | `replay window --program dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH --from 2026-03-20T00:00:00Z --to 2026-04-03T00:00:00Z` | 4c6d457f | 2026-12-13 | e0515c38a289c050621b3bd6f0afb776 |
| `window-drift-also.txt` | The same window with `--also` the Drift admin key and the council multisig | 4c6d457f | 2026-12-13 | 423f1e2d22e7fb7449d730d1b959fb7b |
| `window-jupiter.txt` | `replay window --program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 --from 2026-11-29T00:00:00Z --to 2026-12-10T00:00:00Z` | 4c6d457f | 2026-12-13 | ea617beb940eeed11c28ed6b1f80185d |
| `drift-cctp-window.txt` | `replay cctp --from 2026-04-01T16:00:00Z --to 2026-04-02T14:00:00Z` | 12e87559 | 2026-12-13 | d3b498e979ce5e1591e4f8dbe32cf6b6 |
| `bonkdao-bip76.txt` | `realms proposal 6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj` | 12e87559 | 2026-12-13 | a046540647aabaa2b63dc0b94d80285c |

What they show:

* `cctp-sample-50.txt`: on all 50 burns, Circle's attestation service agrees with the destination and amount read from the burn. The recipient agrees on 47. On 3, the service gave no recipient, so the line says `recipient=unknown` and `verdict=PARTIAL`.
* `window-drift.txt`: given only the program and the window, the replay finds the council multisig on the chain by itself. The durable nonce alert (SA-596) fires on both takeover transactions, at 16:05:18Z and 16:05:19Z, the same seconds as the takeover. That is no warning ahead of it.
* `window-jupiter.txt`: 386 durable nonce transactions by third parties reach the program in the window, and none of them alerts. The one real program upgrade in the window, at 2026-11-30T14:54:17Z, still alerts (SA-202).
* `drift-cctp-window.txt`: in the 22 hours from 16:00Z on the day of the Drift takeover, 117 CCTP burns of at least 1,000,000 USDC left Solana. Three Ethereum addresses received 63 of them, 174,580,348.34 USDC in all. The tool reads each burn on Solana; it does not follow the funds onto Ethereum.
* `bonkdao-bip76.txt`: the proposal ran 4 transactions. The tool reads the one that moves funds, a BONK transfer from the DAO's token account. The other 3 set up accounts; they are counted and listed as not read.

Both runs give the same lines as our earlier run of 2026-12-11 on an older commit. The BonkDAO file is the same byte for byte. The CCTP file adds `WAIT` lines, printed while the public node was busy. It also drops two `TX ... not found` lines: this time the node returned those two transactions, neither holds a burn, and every count stays the same.

Your own run can differ where a public node no longer keeps old history. The tool says so on the `READ` and `COVERAGE` lines instead of guessing.
