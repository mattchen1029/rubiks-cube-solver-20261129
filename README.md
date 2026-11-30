# rubiks-cube-solver-20261129

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/mattchen1029/rubiks-cube-solver-20261129/rank.svg)](https://make.fun/leaderboard/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/mattchen1029/rubiks-cube-solver-20261129/reward.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129): one program answers a set of ten scrambled 3x3x3 cubes as shortly as it can in the half-turn metric.

How it works: a two-phase search in the style of Kociemba. Phase 1 takes a cube into the subgroup where every corner and edge is oriented and the middle-slice edges sit in the slice; phase 2 finishes it with only quarter and half turns of U and D and half turns of the other faces. Both phases are depth-first searches guided by pruning tables that are built at startup by breadth-first search from the solved state, so the repository ships no lookup data. The search budgets work in nodes, never in wall-clock time, so two runs write the same bytes. It first finds a solution at 22 moves, then runs one bounded branch-and-bound pass looking for a shorter total. No dependencies, no network, no clock.

On the kit's practice set it averages 19.6 moves per cube (house baseline: 21.8), for an estimated practice score of about 658,000 out of 1,000,000.

## Run it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for each instance and writes `/output/<id>/solution.txt` (or set `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` to run it on a local directory, as the kit's starter shows). Node 22 or later, nothing to install.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
