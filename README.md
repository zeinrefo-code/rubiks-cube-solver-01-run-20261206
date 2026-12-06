# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zeinrefo-code/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zeinrefo-code/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for [make.fun's `rubiks-cube-solver-01-run-20261206` bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).
One program answers a set of 10 scrambled 3x3x3 cubes with a move string per cube.

## Method

A Kociemba two-phase solver, written from scratch for this entry, in a single `main.ts`:

- Phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` by IDA* over the twist / flip / slice coordinates, pruned by the exact distances of all three coordinate pairs (twist×flip, twist×slice, flip×slice).
- Phase 2 solves inside that subgroup by IDA* over the corner permutation, the U/D edge permutation and the slice-edge permutation, pruned by exact tables that combine each permutation with the slice permutation.
- Every table is generated at run time by breadth-first search from the cube geometry; nothing is shipped as data.
- One integrated search per cube: the phase-1 depth limit rises from the root heuristic upward, and every subgroup state on the frontier is tried in phase 2 against the current best length, so the bound tightens as solutions improve. Three moves on one axis in a row are never tried (opposite faces commute, so such a triple always shortens).
- All budgets are counted in search nodes, never wall time, so two executions write the same bytes (a wall-clock valve exists only as an emergency stop).

## Results

- Practice set (kit): **658,343** of 1,000,000 — solutions of 20, 20, 20, 20, 19, 20, 21, 18, 20, 21 moves (house two-phase baseline: 585,405).
- Runtime: ~33 s locally for the 10-cube set (limit 60 s); deterministic — two runs write identical bytes.

## Run it

```sh
node main.ts   # reads MAKEFUN_INPUT_DIR (default /input), writes MAKEFUN_OUTPUT_DIR (default /output)
```

Node 22+ (type stripping; erasable TypeScript only). No dependencies, no network, no files outside `/bot`, `/input`, `/output`, `/tmp`.
