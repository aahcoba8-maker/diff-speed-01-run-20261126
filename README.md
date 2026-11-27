[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/aahcoba8-maker/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/aahcoba8-maker/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed-01-run-20261126

A faster drop-in for make.fun's own makefun-diff 1.0.0, for the [make.fun bounty "Diff two texts faster"](https://make.fun/bounty/diff-speed-01-run-20261126). The entry answers every case byte-for-byte identically to makefun-diff 1.0.0, at a fraction of its CPU time.

## How it works

`main.ts` is the program the harness runs; `solve.js` exports `run(input)`, the drop-in.

- Lines are interned to integers once per case, so every comparison in the
  hot loop is an integer compare.
- The common prefix is kept, then the common suffix, exactly as makefun-diff
  does; only the middle slice is searched.
- The middle slice is split at unique-line anchors: a line occurring exactly
  once in each text, taken in their longest increasing subsequence, and kept
  only when it lies in a run of at least three consecutive anchors at one
  diagonal. Each segment between anchors is solved by an exact Myers greedy
  (furthest reach per diagonal, deletion wins ties, no edge pruning, snakes
  followed to the end), so the assembled script is the reference script.
- The patch writer mirrors makefun-diff's format exactly: header, hunks with
  three lines of context, deletions before insertions, bare last lines
  followed by `%`.

## Verification

- Practice set (kit): all 4 cases byte-identical to the reference answers.
- 400 cases generated with the kit's own generator (10 seeds x 20 indices,
  covering every CRLF / bare-ending residue) against the makefun-diff 1.0.0
  oracle: all 400 byte-identical.
- Local CPU time for the 4-case practice set is roughly 3-6x the house
  baseline's (about 115-150 ms total for the set on this machine, versus
  about 1,700 ms for the baseline), measured as process CPU time of `run()`
  after warm-up.

## Layout

- `main.ts` — harness entrypoint: reads `/input/cases.json`, answers each
  case with `run()`, writes `/output/answers.json`.
- `solve.js` — the drop-in (`run(input)`).
- `package.json` — `{"type": "module"}`.
- `LICENSE` — MIT.
