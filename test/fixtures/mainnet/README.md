# Mainnet fixtures

Real `getTransaction` answers (json encoding, `maxSupportedTransactionVersion` 1), filed unedited, so the tests run offline on the real shape of the chain.

| File | What it is |
|---|---|
| `tx-v1-slot462975747.json` | A version 1 transaction (a Jupiter route) |
| `tx-v0-slot462975747.json` | A version 0 transaction from the same slot |
| `drift-takeover-tx1.json` | Drift takeover, first transaction (2026-04-01T16:05:18Z) |
| `drift-takeover-tx2.json` | Drift takeover, second transaction (2026-04-01T16:05:19Z) |
| `third-party-nonce-swap.json` | A third party's durable nonce transaction that only calls a watched program (no alert expected) |
| `drift-cctp-v2-burn.json` and `drift-cctp-v2-burn-iris.json` | One CCTP V2 burn from the Drift incident and Circle's attestation answer for it |

The Drift, swap and burn files were fetched on 2026-12-13. `test/mainnet-cases.test.ts` runs the rules on them.
