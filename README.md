# my-rubiks — a Kociemba two-phase 3×3×3 solver

Entry for make.fun **"Build the best Rubik's Cube solver, 29 November 2026"**
($175, 50 places paid; deadline 2026-12-02 20:00 Beijing).

One program, `main.ts`, answers all 10 instances of a set: it reads
`/input/<id>/cube.txt` (54-letter facelet string, Kociemba order) and writes
`/output/<id>/solution.txt` (move string, half-turn metric). Node 22 runs
`node /bot/main.ts`; no dependencies, nothing installed, no network.

## How it works

**Algorithm.** Herbert Kociemba's two-phase method, implemented from scratch
in this file (coordinates, move tables, pruning tables and search are all in
`main.ts`; nothing is copied from an existing solver repository):

- Coordinates: corner twist (2187), edge flip (2048), slice-edge positions
  (FRtoBR, 11880), corner permutation URFtoDLF (20160), edge permutations
  URtoDF (20160) via URtoUL/UBtoDF (1320 each), corner parity.
- Pruning tables built at run time by breadth-first search (about 2 s):
  (twist, slice), (flip, slice), (URFtoDLF, slice-perm, parity),
  (URtoDF, slice-perm, parity).
- Phase 1 searches by iterative deepening into the subgroup
  ⟨U, D, R2, F2, L2, B2⟩; phase 2 finishes inside it.

**What makes it beat a first-solution two-phase search:**

1. **Six views of each cube.** The cube as given, rotated about the X axis,
   rotated about the Z axis (so phase 1 works on a different axis), and the
   inverse of each of the three. A solution of an inverse, inverted, solves
   the cube. The shortest solution over all views wins. (Measured: extra
   spins about the *same* axis add nothing — they conjugate by an element
   that normalises the phase-1 subgroup — so they are not used.)
2. **Node-budgeted improvement.** After a first solution (≤ 22 moves),
   targeted searches look for total length best−1, best−2, … (phase-1 depth
   ≤ 13) until the per-view node budget is spent, the space for that length
   is exhausted, or the solution reaches 14 moves (the practical floor for
   these 16–18-move scrambles).

**Determinism.** Every decision is driven by fixed node budgets, never by
the wall clock, so two executions write the same bytes. Verified: two runs
on the practice set are byte-identical.

## Measured results (all with the kit's own checker/scorer)

| set | my-rubiks | house baseline (two-phase 1.0.0) |
| --- | --- | --- |
| Practice set (10 cubes, kit) | **715,552** / 1,000,000, avg 18.5 moves, 14.3 s | 564,967, avg 21.7 moves, 1.9 s |
| 30 random cubes, kit generator, L 16–18 (seeded, reproducible) | **729,102**, avg 18.37 moves, 30/30 solved, max 20 | 579,745, avg 21.57 moves, 30/30 solved |

So on unseen scrambles it scores about **+26% over the house baseline**,
well inside the 60 s limit (10 cubes ≈ 15 s on the development machine;
the limit is per set, and the budget is node-counted, not timed).

## Files

- `main.ts` — the whole solver (self-contained, ~32 KB).
- `LICENSE` — MIT.
- `README.md` — this file.
- `SUBMIT_CHECKLIST.md` — what is still needed before submitting.

## Reproduce locally

```sh
# practice set, from the unpacked kit directory:
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
# score it with the kit scorer:
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=practice/reference \
  MAKEFUN_SCORES_DIR=scores node program/scorer/score.ts
```

## Attribution

- The algorithm is Kociemba's two-phase method; the public tools named in
  the brief (min2phase, Cube Explorer, kociemba, cube20) were used only as
  algorithm references.
- The cube model (facelet order, move definitions) follows the competition's
  own specification in the kit (`generator/subject/cube.mjs`): the facelet
  string is Kociemba's, faces U, R, F, D, L, B. The whole-cube rotation
  tables were computed from the facelet 3D geometry of that same net and
  verified against the kit's checker (solving a rotated cube and mapping the
  moves back solves the original on every practice instance).
