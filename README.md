[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/kriptmwan/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/kriptmwan/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# Diff Speed — a faster drop-in for makefun-diff 1.0.0

`run(input)` returns make.fun's own patch of `{ old, new }` — byte-identical to
makefun-diff 1.0.0 on every case — in about half the CPU time.

## How it is faster

The reference spends its time allocating one linked-list path object per
Myers `(d, k)` step and comparing line strings in every snake. This entry
instead:

- interns every line once to a small integer id (equal lines share one id),
- runs Myers on flat `Int32Array`s with zero allocation in the hot loop,
- compares integers, not strings, in the snakes,
- keeps every depth's V array in one big `Int32Array`, so the backtrack
  replays the exact same forward tie-break (deletion wins ties, no edge
  pruning) instead of rebuilding paths.

Nothing is cached between cases: each `run()` call interns its own two texts
from scratch.

## Measured (practice set, this machine, Node 22)

| | CPU, 4 cases |
|---|---|
| makefun-diff 1.0.0 (baseline) | ~1.30–1.40 s |
| this entry | ~0.60–0.64 s |
| speedup | **~2.1–2.2×** |

Real scorer on the practice set: `passed=1`, 4/4 cases identical. Two full
driver runs are byte-identical, and the output is byte-identical to the
baseline driver's output. Verified against the baseline on 3,047 targeted +
fuzz cases and 20 generator-like medium cases (moves, CRLF, bare endings,
repeated runs) — all byte-identical.

## Files

- `solve.js` — the drop-in: `run(input)` (dependency-free ES module).
- `main.ts` — the program the harness runs: reads `/input/cases.json`,
  answers each case with `run`, writes `/output/answers.json`.
- `LICENSE` — MIT.
