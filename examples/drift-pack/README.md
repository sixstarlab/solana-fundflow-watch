# Example evidence pack: Drift

An evidence pack made with `replay incident drift --pack <folder> --key <file>`. It holds every node answer the run relied on, the lines it printed, a SHA-256 manifest and an Ed25519 signature over the manifest.

Made on 2026-12-13 at commit 1a7938e2, with 255 node answers. The pack is in `pack/`, and the public key that checks it is `operator-public-key.pem`.

Check it with:

```
node dist/cli.js pack verify examples/drift-pack/pack --public-key examples/drift-pack/operator-public-key.pem
```

The pack is signed with a key made only for this example. It proves the files were not changed after the run. It does not prove what the chain said: for that, run the same command against a node you choose and compare.
