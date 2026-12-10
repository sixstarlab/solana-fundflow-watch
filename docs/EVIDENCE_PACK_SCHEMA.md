<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Copyright 2026 SixStar Lab -->

# Evidence pack, schema v0.1

An evidence pack is one folder that a team can hand to an exchange, a stablecoin issuer or the police after funds left Solana through CCTP. It holds what the chain said, where the funds went, and proof that nobody changed the files afterwards.

**This version of the tool does not write packs.** This file and `schema/evidence-pack-v0.1.schema.json` only fix the format, so it can be reviewed before any code writes it. There is no signing code and no PDF code here.

## What a pack holds

| Part | What it is |
|---|---|
| `pack` | The schema name, version 0.1, when the pack was made (UTC) and which tool and version made it. |
| `rpcSnapshots` | Every node answer the pack relies on, saved byte for byte, with the method, its parameters and the time it was read. The node is named by a label, never by its URL, because a URL can carry a key. |
| `transfers` | One entry per CCTP burn followed. See below. |
| `manifest` | Every file in the pack with its SHA-256 and size, written to `MANIFEST.sha256`. |
| `custody` | An Ed25519 signature over `MANIFEST.sha256`, made with the operator's own local key. |
| `incident` | Filled in by the team that lost the funds, not by the tool. |

### One transfer

* `burn`: the burn on Solana, read from the burn itself. The transaction, the UTC time, the burner, the amount in base units, the destination domain, the recipient, the CCTP version, and `finalityAsked` (what the burn requested, not how it settled).
* `attestation`: Circle's attestation service answer, saved byte for byte, with the CCTP message hash and `finalityExecuted` (how the transfer settled).
* `arrival`: the mint on the destination chain, the `MessageReceived` transaction, its time and the recipient.
* `link`: whether the burn and the arrival are the same transfer, and on which fields they matched (`matched`, `differs` or `not_checked`).
* `firstHop`: where the funds went next after they arrived.

Every reader result has a status of `read`, `not_read` or `not_found`. `not_read` means the reader did not answer or was not run. It is never read as clean.

Today the tool reads the burn and can compare it with Circle's attestation (`replay cctp --iris`). It does not yet read the arrival, the link or the first hop. In a pack made now, those would say `not_read` and `not_checked`.

## Chain of custody, not notarisation

The signature shows that the files are the same ones the operator signed, at the time they say they signed. It does not show that the operator is who they say they are, and it is not a notary's seal or a timestamp from a third party. Anyone checking a pack should get the operator's public key from the operator, not from the pack.

## The incident block

The team that lost the funds fills this in, not the tool:

* `stillMoving`: are the funds still moving (`yes`, `no` or `unknown`).
* `safeHarborStatus`: whether the protocol has adopted a whitehat safe harbor agreement.
* `warRoomContact`: how responders reach the team's incident room.
* `caseReference`: a police, exchange or other case number.

## Times

Every time is a whole UTC second, like `2026-04-01T16:05:19Z`.
