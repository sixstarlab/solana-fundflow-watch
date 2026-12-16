# Security policy

This tool only reads public chain data. It sends no transactions and holds no keys, apart from the signing key file you pass with `--key` when you write an evidence pack. That file stays on your machine.

## Reporting a flaw

Please report a security flaw privately, not in a public issue. Use **Report a vulnerability** on this repository's Security tab. That opens a private report that only you and the maintainers can see.

A flaw here includes a check that reports a weak program, multisig or council as healthy, an output line that prints a node URL or key, and anything that makes the tool send a transaction.

We answer within 5 working days, and we agree a disclosure date with you before anything is made public.

## Flaws in a program this tool checks

If the tool finds weak control in someone else's program, that is their flaw, not ours. Tell that team privately first. Most Solana programs publish a contact in their `security.txt`.

## Supported versions

Only the newest release and `main` get fixes.
