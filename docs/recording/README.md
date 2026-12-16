# Recording: the Drift takeover window

`drift-window.svg` plays a real run of `replay window` over the Drift takeover window, 1 April 2026 16:00 to 16:10 UTC, with `--also` the Drift admin key and the council multisig. It was recorded on 16 December 2026 with version 0.1.0 (commit `1adb46db`) against a paid Solana node, with the node URL read from standard input so it never appears.

Nothing in it was staged or retyped. The terminal was captured with `script --log-timing`, and the timing is the run's own: the whole run took about 6.5 seconds. The player holds the last screen for 8 seconds before it starts again, so the two alerts can be read.

* `drift-window.cast` is the same recording as an asciicast v2 file, without the hold. Play it with `asciinema play docs/recording/drift-window.cast`.
* The raw capture files were `drift2.out` (MD5 2ae6e68c7d1e92ebaa586d607c6dd991) and `drift2.tm` (MD5 9f71e504173dbfad07ec3aaefab416a3).

The two `ALERT ... SA-596` lines in it are the same, character for character, as the ones in `docs/results/window-drift-also.txt`.
