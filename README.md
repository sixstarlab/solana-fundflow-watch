# solana-fundflow-watch

Read-only tools for following funds and control changes on Solana, from SixStar Lab.

It reads public chain data from a Solana node you choose. It never signs or sends a transaction.

## Check it yourself in 5 minutes

These need Node 20 or later, and no node URL or key. They run every test offline and check the signed Drift evidence pack in this repository.

```sh
npm ci
npm run build
npm test
node dist/cli.js pack verify examples/drift-pack/pack --public-key examples/drift-pack/operator-public-key.pem
```

The last command prints `VERIFY ok` when every file in the pack is unchanged and the signature matches. `npm test` skips one test on your own machine, because that test checks the GitHub runner.

## What it does

| Command | What it prints |
|---|---|
| `replay cctp` | Every CCTP burn on Solana in a time window: who burned, how much USDC, which chain it was sent to, and the recipient there. All of this is read from the burn itself. Then totals per burner and per recipient. `--recent` reads the newest `--limit` signatures (default 100) and shows at most the first 3 burns among them. Exit code 2 when a transaction it listed or was asked for, or an Iris answer, could not be read. Such a window is never `complete`. |
| `realms proposal` | A Realms (SPL Governance) proposal and every instruction it stores, with the funds or control each one would move. An instruction this tool does not decode is printed as "not read". It is never counted as harmless. Exit code 2 when the proposal or a transaction it holds could not be read. |
| `replay incident` | Runs this repository's rules over the real transactions of six past incidents (Drift, BonkDAO BIP-76, Wormhole, Raydium, Loopscale, Mango). It keeps the incidents where the rules give no warning. For BonkDAO BIP-76, Raydium and Loopscale, `--stake <a>,<a>` names up to 20 stake accounts of the watched wallet. Each incident's time window starts from a signature just after the window's end, kept in `cases/incidents.json`, so the listing reaches a window years back; that start must read and be after the window, or the incident is not read. An incident with a transaction, an account, a window start or a whole window that did not read ends `not read`, and the exit code is 2. An alert whose amount did not read is printed, but does not count towards the first alert. A wallet outflow alert fires on every outflow, so a busy wallet gets many alerts: `docs/results/README.md` says, for each incident, which alerts are the attack's own, and no lead time is claimed. |
| `replay window` | The same control replay as the Drift incident, for any upgradeable program and time window you choose. It finds who controls the program on the chain, reads their transactions in the window, and prints the alerts with the base rules only and with the durable nonce and Squads rules added. Exit code 2 when a transaction, a listing or a nonce scan could not be read. |
| `check multisig` | A Squads v4 or v3 multisig's settings (a v3 line ends `squads=v3`), flagged when `check program` would call the same settings weak (one key; two or three keys with no time lock; or no time lock and fewer than half of the voters can act), or when one real key can change the settings alone, directly or through a config authority that is a program address, or when one of its voters is a program address, not a key (`program-voters`: one program can hold several seats, and who controls it is not read). With `--wait-floor <seconds>`, a time lock shorter than that counts as none (we suggest 3600, one hour). Exit code 1 when one is flagged, 2 when one could not be read. |
| `check program` | Who can take control of a program: one key, a Squads multisig with its threshold and time lock, a Serum multisig (an older kind, which has no time lock), or a DAO on an allow-listed governance program. Prints each step and a grade with a reason. Exit code 2 when one could not be checked; with `--fail-on-weak`, 1 when one has weak or unproven control. A DAO's voters are not read, so a DAO with no wait after the vote, or a wait that did not read, counts as weak. With `--wait-floor`, a DAO whose wait is shorter than the floor counts as weak too. A council where fewer than half of the voters can act, with no wait, counts as weak too. A member that cannot vote is marked `voter=no`. A voter that is a program address is not counted as proven: the line says `unproven=yes` and how many there are. |
| `check proposals` | What each proposal of a Squads v4 or v3 multisig would change, read from the accounts Squads keeps on the chain, not from a web page or a description. Give the multisig, or one of its proposals. First come the multisig's settings, as `check multisig --wait-floor 3600` prints them: here a waiting time under one hour counts as none, unless you give `--wait-floor`. Then it looks at the newest `--last` transactions (default 100) and prints the ones that can still run (`--all` prints the others too), with one `CHANGE` line for each step, in plain words, with a risk. A change of members, approvals or waiting time is judged by the council it leaves behind, also together with the other proposals that wait. It is high risk when that council is weak, or when its new voters alone can approve. For an upgrade, a `CODE` line gives the SHA-256 of the new code, made as `solana-verify` makes it, and says who can still rewrite that code. A step this tool does not decode is `not-judged`. It is never counted as fine. A proposal whose status did not read is `can-run=unknown` and is always printed. Exit code 1 when a proposal that can still run is high risk or not judged, 2 when a part could not be read. |
| `check mint` | Every key with power over a token (SPL Token and Token-2022): who can make more, freeze it, take it from holders, stop transfers or change its rules, and who controls each key, followed on the chain as `check program` does it. A token program's own multisig is counted by the fewest different keys that can act. A wallet counts as one key whatever is stored at its address, because a signature is checked against the address alone. Exit code 2 when a token could not be read, when this tool cannot tell who controls one of its keys, or when the token has a setting this tool does not know. |
| `check node` | Whether this tool can still read what Solana carries. It reads one recent block, counts its transaction versions, and says what a reader that asks for an older version would miss (a node refuses such a reader the whole block). Exit code 2 when the block holds a version newer than this tool reads, or could not be read. When any command meets a transaction newer than it reads, it says so in plain words and never counts it as nothing happened. |
| `pack verify` | Re-hashes every file of an evidence pack written by `replay incident --pack` and checks its signature. Exit code 0 when everything matches, 1 on any changed, missing or extra file or a bad signature. `pack.json` must say what the signed files say, and a line names the `pack.json` fields the signature does not cover. `--quiet` leaves out the line for each matching file. |

There is also a GitHub Action that runs `check multisig` and `check program` on a schedule or on push.

## What it never does

* It never signs, sends or simulates a transaction. Every request goes through one function that allows read methods only (`src/rpc.ts`, `READ_METHODS`). Anything else is refused before a request leaves.
* It has no default node and no API key. You pass `--rpc <url>`. With `--rpc -` it reads the URL from standard input, so a URL that carries a key stays out of your shell history. The URL is never printed.
* It sends nothing anywhere except to the node you chose. `replay cctp --iris <n>` also asks Circle's public attestation service about the first n burns.
* It stores nothing, except the progress file you name with `replay cctp --state <file>` and the evidence pack folder you name with `replay incident <name> --pack <folder>`.

## Install

Node 20 or later.

```
git clone https://github.com/sixstarlab/solana-fundflow-watch
cd solana-fundflow-watch
npm ci
npm run build
npm test
```

The tests run offline. Any network use inside a test fails it.

Or run it straight from npm, with no clone:

```
npx solana-fundflow-watch --help
```

## Use

```
node dist/cli.js replay cctp --rpc https://api.mainnet-beta.solana.com --recent --limit 5
node dist/cli.js replay cctp --rpc <your-rpc-url> --from 2026-04-01T16:00:00Z --to 2026-04-01T17:00:00Z
node dist/cli.js replay cctp --rpc <your-rpc-url> --from 2026-04-01T16:00:00Z --to 2026-04-02T14:00:00Z --state drift-window.json
node dist/cli.js replay cctp --rpc https://api.mainnet-beta.solana.com --sigs 3iRu6ckX7j9BCQbhqJYUxxw8PCFgAZNpALUU9WbytUVNXwHDsZ6qkqMKcThBcEiAT2tdu4Sa7PYYTz5QTPtkNMXS --iris 1
node dist/cli.js realms proposal 6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj --rpc https://api.mainnet-beta.solana.com
node dist/cli.js replay incident wormhole --rpc https://api.mainnet-beta.solana.com
node dist/cli.js replay incident all --rpc <your-rpc-url>
node dist/cli.js replay window --program dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH --also H7PiGqqUaanBovwKgEtreJbKmQe6dbq6VTrw6guy7ZgL,2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88 --rpc <your-rpc-url> --from 2026-04-01T16:00:00Z --to 2026-04-01T17:00:00Z
node dist/cli.js check multisig 2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88 --rpc https://api.mainnet-beta.solana.com
node dist/cli.js check program dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH --rpc https://api.mainnet-beta.solana.com
node dist/cli.js check proposals 2yMoQqQrtbhq3nQ3wFoQQawWS65qcqUXcwHEYha4rshW --rpc https://api.mainnet-beta.solana.com --last 10 --all
node dist/cli.js check mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v --rpc https://api.mainnet-beta.solana.com
node dist/cli.js check node --rpc https://api.mainnet-beta.solana.com
node dist/cli.js --help
```

Single checks (`--recent`, `realms proposal`, `check multisig`, `check program`, `check proposals`, `check mint`, and small incidents like `wormhole`) work on the free public Solana node. Historical `--from`/`--to` windows and `replay incident all` make many calls and hit rate limits on the public node, so pass your own RPC URL and add `--state <file>` for long windows.

Every line starts with a word that says what it is (`BURN`, `TOTAL`, `PTX`, `MOVE`, `ALERT`, `MULTISIG`, `PATH`, `CONTROL` and so on), so the output is easy to filter.

`replay window` finds who controls the program today. Drift's upgrade authority today was first used on 24 June 2026, after the attack, so the example names the Drift admin key and the council multisig with `--also`, as `docs/results/window-drift-also.txt` does. Without them the window prints no alerts, and the tool prints a `HISTORY-AFTER-WINDOW` line to say that today's authority has no history that far back.

Long runs print a `PROGRESS` line for each page of signatures and every 100 transactions, so a slow run is never mistaken for a hang.

A real run of that window, 10 minutes around the takeover, recorded as it happened (how it was made: `docs/recording/README.md`):

![replay window over the Drift takeover, ending in two SA-596 alerts at 16:05:18 and 16:05:19 UTC](docs/recording/drift-window.svg)

Public nodes limit what they answer. Some refuse `getProgramAccounts`, and some do not keep old history. The tool says so instead of guessing:

* A time window prints `complete`, `ENDED` (history ran out first), `EMPTY` or `PARTIAL` (stopped at a cap). Only `complete` means every transaction in the window was read.
* `realms proposal` prints `PTX-SOURCE derived` when it had to work out each stored transaction's address instead of listing them.
* A check that could not read prints `NOT-READ` or `NOT-CHECKED` and exits with code 2. It is never reported as healthy.

When a node says it is busy (HTTP 429), the tool waits as long as the node asks, or up to a minute, and tries again, up to 8 times. For a long window, add `--state <file>`. If the run stops anyway, run the same command again with the same file: it goes on from where it stopped, and the totals still cover the whole window.

## GitHub Action

```yaml
name: solana-control-check
on:
  schedule:
    - cron: '17 * * * *'
  workflow_dispatch:
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: sixstarlab/solana-fundflow-watch@v0.1.11
        with:
          rpc-url: ${{ secrets.SOLANA_RPC_URL }}
          multisigs: <your Squads v4 or v3 multisig address>
          programs: <your program id>
```

The job fails when a multisig or program is flagged weak (set `fail-on-weak: 'false'` to only print), or when a check could not read. Set `wait-floor: '3600'` to also flag a waiting time shorter than one hour; the default, `'0'`, flags only no waiting time at all. Keep the node URL in a repository secret. The action passes it to the tool on standard input.

## Evidence pack format

`docs/EVIDENCE_PACK_SCHEMA.md` and `schema/evidence-pack-v0.1.schema.json` describe a format for handing over what happened to funds that left Solana through CCTP: node answers saved byte for byte, the burn, Circle's attestation, the arrival and the first hop, a SHA-256 manifest, an Ed25519 chain of custody signature by the operator's own key, and a block the affected team fills in.

This version writes a pack for one incident run: `replay incident <name> --rpc <url> --pack <folder> --key <file>`. The pack holds every node answer the run relied on, the lines it printed, the manifest and the signature, made with your own Ed25519 key file. It does not fill in the burn, attestation, arrival or first hop parts yet, so `transfers` is empty. `pack verify <folder> --public-key <file>` hashes every file again and checks the signature. It exits with 1 when any file was changed, removed or added.

## Limits

Read these before you rely on a result.

* **CCTP.** The tool reads the burn on Solana. It does not yet match the matching mint on the destination chain. `finality-asked` is what the burn requested. It is not how the transfer settled: Circle can settle a burn that asked for fast finality at full finality. With `--iris`, `finality-executed` shows what Circle's attestation says. A V1 burn made with `deposit_for_burn_with_caller` is read too, and a V1 `replace_deposit_for_burn` prints a `REPLACE` line with the new recipient of an earlier burn. A burn of a token other than USDC prints its mint.
* **Realms.** It decodes System transfers, SPL Token and Token-2022 transfers, approvals and account closes, and changes of upgrade, mint and stake authority, and stake lockups. Every other instruction is printed as "not read".
* **Stake alerts.** A stake hand-over is reported when the watched wallet signed the transaction and is listed in the stake instruction. A transaction does not show which accounts a program passed its signature on to, so a wallet that only paid the fee, co-signed, or deposited stake into a pool can get the same alert. A change of the staker alone is not reported, because the staker cannot withdraw.
* **Incident replays.** Every rule in this repository was written after these incidents. A replay shows what the rules would see today. It does not show what anyone could have known at the time.
* **check program.** It reads at most 41 accounts, signature pages and transactions per address, paging back to an authority's first use. A path deeper than that is marked `unproven=yes`, and a `SEARCH` line says how far it looked. A DAO counts only on the governance programs listed in `src/commands/program.ts`, and only if the address that can upgrade that governance program is still the one we saw when we checked. A DAO that can upgrade the governance program can act for every DAO on it, so the wait printed is the shorter of the two DAOs' waits. A grade describes who can take control. It is not a security audit.
* **check multisig.** It reads the settings as they are now, not their history. Keys are counted, not people: two keys held by one person count as two. The replays do not say when a voter is a program address; the two checks do.
* **check proposals.** It reads what is on the chain at that moment. A proposal can still be made, approved or run a minute later. It looks at the newest transactions only and says how many older ones it did not look at. An older proposal that was approved can still run, and anyone who may propose can add new ones in front of it, so use a larger `--last` when that number is not 0. One run reads at most 500 transactions of batches and 5,000 instructions of v3 transactions, approved ones first, then those being voted on, then drafts, and says what it did not read. An approved proposal that takes an address from a lookup table closed since cannot be read in full, so the check ends in exit code 2 while that proposal is among the ones it looks at. Risk is about what a step does, not about who asked for it or whether the address it pays is right. New voters are told from old ones by their address, so it cannot see that an old voter helps the new ones. When many changes of settings wait at the same time it does not try every order, and marks them high. It does not compare the new code of an upgrade with published source code: use `solana-verify` for that.
* **check mint.** It reads the keys named in the token's own account. When the token's name and details are kept in another account, that account's own key is not listed. It does not read who holds the token, where it trades, or what a program that holds one of the keys can do with it. A key that is a program address and not a Squads vault, a token multisig or a listed DAO is shown as not proven.
* **Squads v4 batches and buffers.** A batch keeps each of its transactions in its own account, added with `batch_add_transaction`, and a large proposal can be written into a transaction buffer first and made with `vault_transaction_create_from_buffer`. The replays do not read either yet, so an upgrade or authority change inside a batch or a buffer is not reported. Plain vault and config proposals are read. `check proposals` reads batches, and proposals made from a buffer.
* **Programs from lookup tables.** In the replays, when a proposal takes its program from a lookup table entry the tool cannot read (the table is gone, or the entry is added later), that instruction is not reported.

## Track record

The dated detail behind each result is in `docs/TRACK_RECORD.md`.

## Where it comes from

This code was cut from the watch that SixStar Lab runs, then reduced to the read-only parts. The account layouts follow the public program sources (Squads v3 and v4, the Serum multisig, SPL Governance, SPL Token and Token-2022, the Stake program, the CCTP programs and the upgradeable loader). The source files say which.

## How this is built

We build this with AI coding tools. We decide what gets built, sign off every word a user sees, and approve every release. Every change passes the automatic tests before it is released. Most commits made with these tools before 17 December 2026 say so in their message; three made on 13 December 2026 do not (2b94f1d, e7e7320 and 1590b0c).

## License

Apache-2.0. See `LICENSE` and `NOTICE`.
