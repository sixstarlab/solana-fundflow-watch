# Recorded results

Outputs of this tool run on real mainnet data, kept so anyone can compare their own run with ours.

Each file here names the commit it ran on, the date it ran (UTC), the exact command, its exit code and its MD5. A file is added only after we have read it and checked it. Node URLs and keys are never recorded.

| File | Command | Commit | Date | Exit | MD5 |
|---|---|---|---|---|---|
| `incidents-all.txt` | `replay incident all` | d14f412e | 2026-12-18 | 2 | 0388d274cb29ee22ac0e16d6bd56e88d |
| `incident-raydium.txt` | `replay incident raydium` | d14f412e | 2026-12-18 | 0 | 0699fa3879d08fe1ff7539428abf636b |
| `incident-loopscale.txt` | `replay incident loopscale` | d14f412e | 2026-12-18 | 0 | c54bba797e3969bbf831350b508dfd3e |
| `cctp-sample-50.txt` | `replay cctp --sigs <10 signatures> --iris 10`, five times, 50 recent burns | 4c6d457f | 2026-12-13 | 0 | 4c6df742c19568ba887ac6b036ff831e |
| `cctp-sample-50-reread.txt` | The same 50 signatures with `--iris 0`, five times | d14f412e | 2026-12-18 | 0 | a45763f739c8613ff51b31b8de1ffe3e |
| `window-drift.txt` | `replay window --program dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH --from 2026-03-20T00:00:00Z --to 2026-04-03T00:00:00Z` | d14f412e | 2026-12-18 | 0 | 3bcb1a51e5202a445905baf475114903 |
| `window-drift-also.txt` | The same window with `--also` the Drift admin key and the council multisig | d14f412e | 2026-12-18 | 0 | 774ef5784be17f7130ce3139792fdd1f |
| `window-jupiter.txt` | `replay window --program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 --from 2026-11-29T00:00:00Z --to 2026-12-10T00:00:00Z` | d14f412e | 2026-12-18 | 0 | a898953a93b2ab3ff9b8f4318a9cefbb |
| `drift-cctp-window.txt` | `replay cctp --from 2026-04-01T16:00:00Z --to 2026-04-02T14:00:00Z --state <file>` | d14f412e | 2026-12-18 | 2 | a203c4733c7e9b16076c99a8a98189ea |
| `drift-cctp-window-resume.txt` | The same command again with the same `--state` file | d14f412e | 2026-12-18 | 0 | 068f1895adbaec3fd7c06e542b38aa3a |
| `bonkdao-bip76.txt` | `realms proposal 6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj` | d14f412e | 2026-12-18 | 0 | a046540647aabaa2b63dc0b94d80285c |

## When a public node skips a transaction

A busy public node sometimes answers "not found" for a transaction it holds, and returns it when asked again later. The tool never counts such a transaction as read. In these runs it happened 7 times:

* `incidents-all.txt`: 2 of Raydium's 1,203 transactions and 1 of Loopscale's 1,171, so both incidents end `not read` and the run ends `4 of 6 read` with exit code 2. Each was run again on its own (`incident-raydium.txt`, `incident-loopscale.txt`) and read whole.
* `drift-cctp-window.txt`: 3 of 2,846 transactions, so the window ends `NOT complete` with exit code 2. The same command run again with the same `--state` file read only those 3 and ended complete (`drift-cctp-window-resume.txt`).
* `window-jupiter.txt`: a first run on another public node skipped 1 transaction and said so. The run kept here read every transaction.

## What they show

What `attack=` marks in each incident: BonkDAO BIP-76, the treasury transfer. Wormhole, the signature check. Raydium, one example drain transaction; the attacker first used the pool owner key about four hours earlier. Loopscale, the first of four drain transactions. Mango, the attacker's first funding.

A wallet outflow alert (SA-210) fires on every outflow from a watched wallet, so a busy wallet gets many alerts: Loopscale's vault had 409 before the first drain. No lead time is claimed from them. A busy wallet needs a size floor before this alert is useful.

* Loopscale (`incident-loopscale.txt`): the four drain transactions alert in the second they happen. They are among 418 wallet outflow alerts that day. 409 come before the first drain, all USDC outflows from the vault, from 0.00023 to 237,018.53 USDC (median 1.56 USDC, three of 100,000 or more); 5 more come after it. We did not judge each one. The `lead=` on the FIRST line is the time from the first of these outflows, not a warning.
* Raydium (`incident-raydium.txt`): 13 wallet outflow alerts, each a rent-sized SOL outflow (0.002 to 0.004 SOL). The first, at 10:11:58Z, is the attacker's own first transaction with the pool owner key (as CertiK's write-up of the attack names it), 4 hours 2 minutes before the example drain transaction. These are the attacker's own steps, not a warning before the attack began.
* BonkDAO BIP-76: 4 alerts. 3 come 4 to 11 seconds before the treasury transfer and are rent-sized SOL outflows; the transfer alerts in its own second.
* Wormhole and Mango: no alert.
* `cctp-sample-50.txt`: on all 50 burns, Circle's attestation service agrees with the destination and amount read from the burn. The recipient agrees on 47. On 3, the service gave no recipient, so the line says `recipient=unknown` and `verdict=PARTIAL`. `cctp-sample-50-reread.txt` reads the same 50 burns again on the newer commit, without the attestation service: every BURN line is the same, except that the destination now prints its network name, such as `(HyperEVM)`, in place of `(CCTP domain 19)`.
* `window-drift.txt`: given only the program and the window, the replay finds the council multisig on the chain by itself. The durable nonce alert (SA-596) fires on both takeover transactions, at 16:05:18Z and 16:05:19Z, the same seconds as the takeover. That is no warning ahead of it. The same file also shows the nonce account alert (SA-205) on 24 March and 31 March, when the two accounts used in the takeover were made. That rule was written after the attack and needs the council members' keys. This is a replay, and nobody was warned.
* `window-jupiter.txt`: 386 durable nonce transactions in the window name the program's data account, and none of them alerts. They use 16 nonce accounts, on 1 to 3 December. The window lists the program's data account, not the program address, so a transaction that names only the program address is not read. The one real program upgrade in the window, at 2026-11-30T14:54:17Z, still alerts (SA-202).
* `drift-cctp-window-resume.txt`: in the 22 hours from 16:00Z on the day of the Drift takeover, 118 CCTP burns of at least 1,000,000 USDC left Solana. Three Ethereum addresses received 63 of them, 174,580,348.34 USDC in all. The 118th, at 02:22:12Z, is a V1 burn the tool did not read before this version. The tool reads each burn on Solana; it does not follow the funds onto Ethereum.
* `bonkdao-bip76.txt`: the proposal ran 4 transactions. The tool reads the one that moves funds, a BONK transfer from the DAO's token account. The other 3 set up accounts; they are counted and listed as not read. It is the same byte for byte as our runs of 2026-12-11 and 2026-12-13.

Your own run can differ where a public node no longer keeps old history, or skips a transaction while busy. The tool says so on the `READ`, `COVERAGE`, `SKIP` and `TX` lines instead of guessing, and ends with exit code 2.

## Cases not used to write any rule

Four past incidents and three controls that none of the rules was written from, run on v0.1.8, with what each shows and what was missed: [out-of-sample/README.md](out-of-sample/README.md).
