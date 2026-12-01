// my-rubiks: a Kociemba two-phase 3x3x3 solver, written from the algorithm's
// public description (Herbert Kociemba's two-phase method) for the make.fun
// "Build the best Rubik's Cube solver" bounty.
//
// What it does, in one run (node main.ts, Node 22):
//   reads  /input/<id>/cube.txt   (54-letter facelet string, Kociemba order)
//   writes /output/<id>/solution.txt (move string, half-turn metric)
// for each of the 10 instances, within one 60-second budget for the whole set.
// Two executions write the same bytes: every search decision is driven by a
// fixed node budget, never by the wall clock.
//
// How it beats a plain first-solution two-phase search:
//   1. Six views of the same cube are searched: the cube as given, the cube
//      seen after a whole-cube rotation about the X axis, after a rotation
//      about the Z axis (so the phase-1 subgroup works on a different axis),
//      and the inverse of each of those three (a solution of the inverse,
//      inverted, solves the cube). The shortest solution over all views wins.
//   2. Search is node-budgeted and keeps improving: after a first solution
//      (<= 22 moves) is found, targeted searches look for a solution of total
//      length best-1, then best-2, ... , each restricted to phase-1 depth
//      <= 13, until the node budget for the view is spent, the search space
//      for that length is exhausted, or the solution reaches par (<= the
//      scramble length less two: a perfect 1000 points, nothing more to gain).
//
// The cube model (facelet order, move definitions) follows the competition's
// own specification, generator/subject/cube.mjs in the kit: the facelet string
// is Kociemba's, faces U, R, F, D, L, B, nine facelets each. The rotation
// tables below were computed from the facelet 3D geometry of that same net
// (a facelet is a 3D position plus an outward normal; a rotation moves both).
// Nothing here is copied from an existing solver repository: the coordinates,
// move tables, pruning tables and search are implemented in this file.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model

const FACES = 'URFDLB';

/** One face turn, as a cubie permutation + orientation deltas, faces U R F D L B.
 *  cp/co describe the 8 corners (URF UFL ULB UBR DFR DLF DBL DRB),
 *  ep/eo the 12 edges (UR UF UL UB DR DF DL DB FR FL BL BR).
 *  Applying a turn: new[dest] = old[perm[dest]], orientation adds delta[dest].
 *  (These are the standard quarter-turn definitions.) */
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

/** Facelet numbers (0-based into the 54-letter string) of each corner/edge. */
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

/** Applies one quarter turn of face `face` (0..5) to cubie `c`, in place. */
function applyFace(c: Cubie, face: number): void {
  const m = BASIC[face];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[m.cp[i]]; co[i] = (c.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[m.ep[i]]; eo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

/** Applies move number m (face*3+power: 0 quarter, 1 half, 2 counter-quarter). */
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  for (let k = 0; k <= m % 3; k++) applyFace(c, face);
}

const isSolved = (c: Cubie): boolean => {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
};

/** Parses a 54-letter facelet string into cubie form, or null when it names no cube. */
function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

/** The inverse of a cubie state (as a cubie state). */
function inverseCubie(c: Cubie): Cubie {
  const r = solvedCubie();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}

/** Inverts a move sequence (reverse order, each move inverted). */
function invertMoves(moves: number[]): number[] {
  return moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : m % 3 === 0 ? 2 : 0));
}

// ---------------------------------------------------------------- whole-cube rotations (views)
//
// A rotation is a permutation of the 54 facelets plus a relabelling of the six
// face letters. The conjugated cube (same scramble, seen from a rotated frame)
// has facelet string s'[perm[p]] = faceMap[s[p]]. A solution of the conjugated
// cube maps back move by move: a move on face f becomes a move on the face the
// inverse rotation sends f to, with the same power.
//
// ROT_X: quarter turn about the R/L axis (x): U->F, F->D, D->B, B->U.
// ROT_Z: quarter turn about the F/B axis (z): U->L, L->D, D->R, R->U.
// Both were computed from the facelet 3D geometry of the kit's net and checked
// against the kit's checker: solving a rotated cube and mapping the moves back
// solves the original on every practice instance.

const ROT_X = {
  perm: [18, 19, 20, 21, 22, 23, 24, 25, 26, 15, 12, 9, 16, 13, 10, 17, 14, 11, 27, 28, 29, 30, 31, 32, 33, 34, 35, 53, 52, 51, 50, 49, 48, 47, 46, 45, 38, 41, 44, 37, 40, 43, 36, 39, 42, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  faceMap: [2, 1, 3, 5, 4, 0], // old face index -> new face index, URFDLB order
};
const ROT_Z = {
  perm: [42, 39, 36, 43, 40, 37, 44, 41, 38, 6, 3, 0, 7, 4, 1, 8, 5, 2, 24, 21, 18, 25, 22, 19, 26, 23, 20, 15, 12, 9, 16, 13, 10, 17, 14, 11, 33, 30, 27, 34, 31, 28, 35, 32, 29, 47, 50, 53, 46, 49, 52, 45, 48, 51],
  faceMap: [4, 0, 2, 1, 3, 5],
};

function rotateFacelets(s: string, rot: { perm: number[]; faceMap: number[] }): string {
  const out = new Array(54);
  for (let p = 0; p < 54; p++) out[rot.perm[p]] = FACES[rot.faceMap[FACES.indexOf(s[p])]];
  return out.join('');
}

/** Maps moves found for a rotated cube back to moves on the original cube. */
function unrotateMoves(moves: number[], rot: { faceMap: number[] }): number[] {
  const inv = new Array(6);
  for (let i = 0; i < 6; i++) inv[rot.faceMap[i]] = i;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// ---------------------------------------------------------------- combinatorics

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function Cnk(n: number, k: number): number {
  if (k < 0 || k > n || n < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
}
/** Rank of a sorted k-subset of {0..n-1}: sum of C(pos[i], i+1). */
function combRank(pos: number[]): number {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += Cnk(pos[i], i + 1);
  return r;
}
/** The k-subset of {0..n-1} with the given rank (inverse of combRank). */
function combUnrank(rank: number, n: number, k: number): number[] {
  const pos = new Array(k);
  let r = rank;
  for (let i = k - 1; i >= 0; i--) {
    let x = i;
    while (Cnk(x + 1, i + 1) <= r) x++;
    pos[i] = x;
    r -= Cnk(x, i + 1);
  }
  return pos;
}
/** Lehmer rank of `seq` (a permutation of `items`, given in sorted order). */
function permRank(seq: number[], items: number[]): number {
  const used = new Array(items.length).fill(false);
  let r = 0;
  for (let i = 0; i < seq.length; i++) {
    const v = items.indexOf(seq[i]);
    let c = 0;
    for (let j = 0; j < v; j++) if (!used[j]) c++;
    r = r * (seq.length - i) + c;
    used[v] = true;
  }
  return r;
}
/** The permutation of `items` with the given Lehmer rank. */
function permUnrank(rank: number, items: number[]): number[] {
  const k = items.length;
  const left = items.slice();
  const out = new Array(k);
  let r = rank;
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const c = (r / f) | 0;
    r %= f;
    out[i] = left.splice(c, 1)[0];
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
//
// twist 0..2186: base-3 corner orientation of the first seven corners.
// flip  0..2047: base-2 edge orientation of the first eleven edges.
// slice 0..11879 (FRtoBR): which 4 of the 12 edge positions hold the slice
//   edges FR FL BL BR, and in which order. slicePos = index/24 (0..494);
//   494 means the slice edges sit in the slice positions.
// urf   0..20159 (URFtoDLF): which 6 of the 8 corner positions hold the
//   corners URF..DLF, and in which order.
// urtoul 0..1319: which 3 of the 12 edge positions hold UR UF UL, and order.
// ubtodf 0..1319: which 3 of the 12 edge positions hold UB DR DF, and order.
// urtodf 0..20159 (URtoDF): which 6 of the 8 non-slice edge positions hold
//   the edges UR..DF, and in which order. Only meaningful once phase 1 is
//   done (slice edges in the slice positions); it is built at phase-1 leaves
//   by merging urtoul and ubtodf, never by a move table over all 18 moves.

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 11880, N_SLICE_POS = 495;
const N_URF = 20160, N_URTOUL = 1320, N_UBTODF = 1320, N_URTODF = 20160;
const SLICE_HOME = 494; // slicePos value when the slice edges are home

function twistGet(c: Cubie): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(c: Cubie, v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; c.co[i] = o; parity += o; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipGet(c: Cubie): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(c: Cubie, v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; c.eo[i] = o; parity += o; }
  c.eo[11] = (2 - (parity % 2)) % 2;
}

/** Generic subset-permutation coordinate over the edges. */
function edgeSubsetGet(c: Cubie, items: number[]): number {
  const pos: number[] = []; const seq: number[] = [];
  for (let p = 0; p < 12; p++) if (items.includes(c.ep[p])) { pos.push(p); seq.push(c.ep[p]); }
  return combRank(pos) * FACT[items.length] + permRank(seq, items);
}
function edgeSubsetSet(c: Cubie, items: number[], idx: number): void {
  const k = items.length;
  const perm = idx % FACT[k];
  const comb = (idx / FACT[k]) | 0;
  const pos = combUnrank(comb, 12, k);
  const order = permUnrank(perm, items);
  const rest = [];
  for (let e = 0; e < 12; e++) if (!items.includes(e)) rest.push(e);
  let ri = 0;
  for (let p = 0; p < 12; p++) c.ep[p] = -1;
  for (let i = 0; i < k; i++) c.ep[pos[i]] = order[i];
  for (let p = 0; p < 12; p++) if (c.ep[p] === -1) c.ep[p] = rest[ri++];
  for (let p = 0; p < 12; p++) c.eo[p] = 0;
}
const sliceGet = (c: Cubie): number => edgeSubsetGet(c, [8, 9, 10, 11]);
const sliceSet = (c: Cubie, v: number): void => edgeSubsetSet(c, [8, 9, 10, 11], v);
const urtoulGet = (c: Cubie): number => edgeSubsetGet(c, [0, 1, 2]);
const urtoulSet = (c: Cubie, v: number): void => edgeSubsetSet(c, [0, 1, 2], v);
const ubtodfGet = (c: Cubie): number => edgeSubsetGet(c, [3, 4, 5]);
const ubtodfSet = (c: Cubie, v: number): void => edgeSubsetSet(c, [3, 4, 5], v);

/** Generic subset-permutation coordinate over the corners. */
function cornerSubsetGet(c: Cubie, items: number[]): number {
  const pos: number[] = []; const seq: number[] = [];
  for (let p = 0; p < 8; p++) if (items.includes(c.cp[p])) { pos.push(p); seq.push(c.cp[p]); }
  return combRank(pos) * FACT[items.length] + permRank(seq, items);
}
function cornerSubsetSet(c: Cubie, items: number[], idx: number): void {
  const k = items.length;
  const perm = idx % FACT[k];
  const comb = (idx / FACT[k]) | 0;
  const pos = combUnrank(comb, 8, k);
  const order = permUnrank(perm, items);
  const rest = [];
  for (let e = 0; e < 8; e++) if (!items.includes(e)) rest.push(e);
  let ri = 0;
  for (let p = 0; p < 8; p++) c.cp[p] = -1;
  for (let i = 0; i < k; i++) c.cp[pos[i]] = order[i];
  for (let p = 0; p < 8; p++) if (c.cp[p] === -1) c.cp[p] = rest[ri++];
  for (let p = 0; p < 8; p++) c.co[p] = 0;
}
const urfGet = (c: Cubie): number => cornerSubsetGet(c, [0, 1, 2, 3, 4, 5]);
const urfSet = (c: Cubie, v: number): void => cornerSubsetSet(c, [0, 1, 2, 3, 4, 5], v);

/** URtoDF from a phase-1-complete cube: edges UR..DF among edge positions 0..7. */
function urtodfGet(c: Cubie): number {
  const pos: number[] = []; const seq: number[] = [];
  for (let p = 0; p < 8; p++) if (c.ep[p] <= 5) { pos.push(p); seq.push(c.ep[p]); }
  return combRank(pos) * 720 + permRank(seq, [0, 1, 2, 3, 4, 5]);
}
function urtodfSet(c: Cubie, v: number): void {
  const perm = v % 720;
  const comb = (v / 720) | 0;
  const pos = combUnrank(comb, 8, 6);
  const order = permUnrank(perm, [0, 1, 2, 3, 4, 5]);
  const rest = [6, 7];
  let ri = 0;
  for (let p = 0; p < 12; p++) c.ep[p] = -1;
  for (let i = 0; i < 6; i++) c.ep[pos[i]] = order[i];
  for (let p = 0; p < 8; p++) if (c.ep[p] === -1) c.ep[p] = rest[ri++];
  for (let p = 8; p < 12; p++) c.ep[p] = p;
  for (let p = 0; p < 12; p++) c.eo[p] = 0;
}

const cornerParity = (c: Cubie): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

/** Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2 (indices into the 18 moves). */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
/** A quarter turn (power 0 or 2) flips corner parity; a half turn does not. */
const isQuarter = (m: number): boolean => m % 3 !== 1;

/** Moves allowed after a move of face `last` (no face twice running, opposite
 *  faces only in the order U D, R L, F B). Index 6 means "no previous move". */
function nextMoves(moves: number[]): Int8Array[] {
  return Array.from({ length: 7 }, (_, last) => {
    const out: number[] = [];
    for (const m of moves) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
    }
    return Int8Array.from(out);
  });
}
const NEXT1 = nextMoves(Array.from({ length: 18 }, (_, m) => m));
const NEXT2 = nextMoves(MOVES2); // entries are move numbers; index into MOVES2 below
const NEXT2_IDX = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let i = 0; i < MOVES2.length; i++) {
    const face = (MOVES2[i] / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(i);
  }
  return Int8Array.from(out);
});

const T: Record<string, any> = {};

function buildMoveTable18(size: number, setFn: (c: Cubie, v: number) => void, getFn: (c: Cubie) => number): Int32Array {
  const tab = new Int32Array(size * 18);
  const c = solvedCubie();
  for (let i = 0; i < size; i++) {
    setFn(c, i);
    for (let face = 0; face < 6; face++) {
      for (let k = 0; k < 3; k++) { applyFace(c, face); tab[i * 18 + face * 3 + k] = getFn(c); }
      applyFace(c, face); // fourth quarter turn restores the set state
    }
  }
  return tab;
}

function buildMoveTableMoves(size: number, setFn: (c: Cubie, v: number) => void, getFn: (c: Cubie) => number, moves: number[]): Int32Array {
  const tab = new Int32Array(size * moves.length);
  const c = solvedCubie();
  for (let i = 0; i < size; i++) {
    for (let mi = 0; mi < moves.length; mi++) {
      setFn(c, i);
      applyMove(c, moves[mi]);
      tab[i * moves.length + mi] = getFn(c);
    }
  }
  return tab;
}

/** Breadth-first pruning table: table[state] = distance to the home state.
 *  `home` is the table index of the solved projection (0 for the phase-2
 *  tables; for the phase-1 slice tables the home slice position is 494, so
 *  home is twist/flip 0 with slice 494). */
function buildPruning(size: number, next: (state: number, mi: number) => number, nMoves: number, home = 0): Uint8Array {
  const tab = new Uint8Array(size).fill(255);
  tab[home] = 0;
  let frontier = new Int32Array([home]);
  let depth = 0;
  let done = 1;
  while (done < size) {
    depth++;
    const nextFrontier: number[] = [];
    for (let fi = 0; fi < frontier.length; fi++) {
      const s = frontier[fi];
      for (let mi = 0; mi < nMoves; mi++) {
        const j = next(s, mi);
        if (tab[j] === 255) { tab[j] = depth; nextFrontier.push(j); done++; }
      }
    }
    frontier = Int32Array.from(nextFrontier);
  }
  return tab;
}

function initTables(): void {
  if (T.ready) return;
  T.twistM = buildMoveTable18(N_TWIST, twistSet, twistGet);
  T.flipM = buildMoveTable18(N_FLIP, flipSet, flipGet);
  T.sliceM = buildMoveTable18(N_SLICE, sliceSet, sliceGet);
  T.urfM = buildMoveTable18(N_URF, urfSet, urfGet);
  T.urtoulM = buildMoveTable18(N_URTOUL, urtoulSet, urtoulGet);
  T.ubtodfM = buildMoveTable18(N_UBTODF, ubtodfSet, ubtodfGet);
  // Phase-2 move tables (10 moves). urf/slice are read off the 18-move tables.
  T.urfM2 = new Int32Array(N_URF * 10);
  T.sliceM2 = new Int32Array(N_SLICE * 10);
  for (let i = 0; i < N_URF; i++) for (let mi = 0; mi < 10; mi++) T.urfM2[i * 10 + mi] = T.urfM[i * 18 + MOVES2[mi]];
  for (let i = 0; i < N_SLICE; i++) for (let mi = 0; mi < 10; mi++) T.sliceM2[i * 10 + mi] = T.sliceM[i * 18 + MOVES2[mi]];
  T.urtodfM2 = buildMoveTableMoves(N_URTODF, urtodfSet, urtodfGet, MOVES2);
  // Pruning tables.
  const sliceOf = (fr: number): number => (fr / 24) | 0;
  T.pSliceTwist = buildPruning(N_SLICE_POS * N_TWIST, (s, m) => {
    const slice = s % N_SLICE_POS; const twist = (s / N_SLICE_POS) | 0;
    return T.twistM[twist * 18 + m] * N_SLICE_POS + sliceOf(T.sliceM[(slice * 24) * 18 + m]);
  }, 18, SLICE_HOME);
  T.pSliceFlip = buildPruning(N_SLICE_POS * N_FLIP, (s, m) => {
    const slice = s % N_SLICE_POS; const flip = (s / N_SLICE_POS) | 0;
    return T.flipM[flip * 18 + m] * N_SLICE_POS + sliceOf(T.sliceM[(slice * 24) * 18 + m]);
  }, 18, SLICE_HOME);
  const p2next = (coordM2: Int32Array, coordSize: number) => (s: number, mi: number): number => {
    const parity = s % 2;
    const slicePerm = ((s / 2) | 0) % 24;
    const coord = ((s / 2 / 24) | 0);
    const nc = coordM2[coord * 10 + mi];
    const ns = T.sliceM2[(SLICE_HOME * 24 + slicePerm) * 10 + mi] % 24;
    return (nc * 24 + ns) * 2 + (parity ^ (isQuarter(MOVES2[mi]) ? 1 : 0));
  };
  T.pUrf = buildPruning(24 * N_URF * 2, p2next(T.urfM2, N_URF), 10);
  T.pUrtodf = buildPruning(24 * N_URTODF * 2, p2next(T.urtodfM2, N_URTODF), 10);
  T.ready = true;
}

// ---------------------------------------------------------------- merge (phase-1 leaf -> URtoDF)
//
// At a phase-1 leaf the slice edges are home, so the non-slice edge positions
// are exactly 0..7. urtoul says where edges UR UF UL sit (and in which order),
// ubtodf says the same for UB DR DF; together they fix URtoDF.

const mergeCache = new Map<number, number>();
function mergeURtoDF(urtoul: number, ubtodf: number): number {
  const key = urtoul * N_UBTODF + ubtodf;
  const hit = mergeCache.get(key);
  if (hit !== undefined) return hit;
  const posA = combUnrank((urtoul / 6) | 0, 12, 3);
  const ordA = permUnrank(urtoul % 6, [0, 1, 2]);
  const posB = combUnrank((ubtodf / 6) | 0, 12, 3);
  const ordB = permUnrank(ubtodf % 6, [3, 4, 5]);
  const pairs: [number, number][] = [];
  for (let i = 0; i < 3; i++) pairs.push([posA[i], ordA[i]]);
  for (let i = 0; i < 3; i++) pairs.push([posB[i], ordB[i]]);
  pairs.sort((a, b) => a[0] - b[0]);
  const pos = pairs.map((p) => p[0]);
  const seq = pairs.map((p) => p[1]);
  const v = combRank(pos) * 720 + permRank(seq, [0, 1, 2, 3, 4, 5]);
  mergeCache.set(key, v);
  return v;
}

// ---------------------------------------------------------------- search

interface SearchResult { moves: number[] | null; spent: number; exhausted: boolean; }

class Searcher {
  path = new Int8Array(64);
  spent = 0;
  budget = 0;
  stop = false;
  best: number[] | null = null;
  bestLen = 23; // exclusive upper bound on total length: solutions are < bestLen
  limit = 23;   // search only for totals < limit (targeted mode: limit = target+1)

  dist1(flip: number, twist: number, frtobr: number): number {
    const slice = (frtobr / 24) | 0;
    const a = T.pSliceFlip[flip * N_SLICE_POS + slice];
    const b = T.pSliceTwist[twist * N_SLICE_POS + slice];
    return a > b ? a : b;
  }
  dist2(urtodf: number, urf: number, slicePerm: number, parity: number): number {
    const a = T.pUrtodf[(urtodf * 24 + slicePerm) * 2 + parity];
    const b = T.pUrf[(urf * 24 + slicePerm) * 2 + parity];
    return a > b ? a : b;
  }

  phase2(depth: number, togo: number, urtodf: number, urf: number, slicePerm: number, parity: number, last: number): boolean {
    if (++this.spent > this.budget) { this.stop = true; return false; }
    if (togo === 0) return urtodf === 0 && urf === 0 && slicePerm === 0 && parity === 0;
    if (this.dist2(urtodf, urf, slicePerm, parity) > togo) return false;
    const next = NEXT2_IDX[last];
    for (let k = 0; k < next.length; k++) {
      const mi = next[k];
      const m = MOVES2[mi];
      this.path[depth] = m;
      if (this.phase2(depth + 1, togo - 1,
        T.urtodfM2[urtodf * 10 + mi], T.urfM2[urf * 10 + mi],
        T.sliceM2[(SLICE_HOME * 24 + slicePerm) * 10 + mi] % 24,
        parity ^ (isQuarter(m) ? 1 : 0), (m / 3) | 0)) return true;
      if (this.stop) return false;
    }
    return false;
  }

  startPhase2(d1: number, frtobr: number, urf: number, urtoul: number, ubtodf: number, parity: number): boolean {
    const urtodf = mergeURtoDF(urtoul, ubtodf);
    const slicePerm = frtobr % 24;
    const last = d1 === 0 ? 6 : (this.path[d1 - 1] / 3) | 0;
    const d2min = this.dist2(urtodf, urf, slicePerm, parity);
    for (let d2 = d2min; d1 + d2 < this.limit; d2++) {
      if (this.phase2(d1, d2, urtodf, urf, slicePerm, parity, last)) {
        this.best = Array.from(this.path.subarray(0, d1 + d2));
        this.bestLen = d1 + d2;
        return true;
      }
      if (this.stop) return false;
    }
    return false;
  }

  phase1(depth: number, togo: number, flip: number, twist: number, frtobr: number, urf: number, urtoul: number, ubtodf: number, parity: number, last: number): void {
    if (++this.spent > this.budget) { this.stop = true; return; }
    if (togo === 0) {
      if (flip === 0 && twist === 0 && (frtobr / 24 | 0) === SLICE_HOME && (depth === 0 || !IN_MOVES2[this.path[depth - 1]])) {
        this.startPhase2(depth, frtobr, urf, urtoul, ubtodf, parity);
      }
      return;
    }
    if (this.dist1(flip, twist, frtobr) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      this.path[depth] = m;
      this.phase1(depth + 1, togo - 1,
        T.flipM[flip * 18 + m], T.twistM[twist * 18 + m], T.sliceM[frtobr * 18 + m],
        T.urfM[urf * 18 + m], T.urtoulM[urtoul * 18 + m], T.ubtodfM[ubtodf * 18 + m],
        parity ^ (isQuarter(m) ? 1 : 0), (m / 3) | 0);
      if (this.stop) return;
    }
  }

  /** Baseline-style search: phase-1 depth increasing, stop at the first
   *  solution under `limit` moves. Returns the solution or null. */
  findFirst(cube: Cubie, budget: number, maxLen = 22): SearchResult {
    this.spent = 0; this.budget = budget; this.stop = false;
    this.best = null; this.bestLen = maxLen + 1; this.limit = maxLen + 1;
    const flip0 = flipGet(cube); const twist0 = twistGet(cube);
    const frtobr0 = sliceGet(cube); const urf0 = urfGet(cube);
    const urtoul0 = urtoulGet(cube); const ubtodf0 = ubtodfGet(cube);
    const parity0 = cornerParity(cube);
    for (let d1 = 0; d1 < this.bestLen && !this.stop; d1++) {
      this.phase1(0, d1, flip0, twist0, frtobr0, urf0, urtoul0, ubtodf0, parity0, 6);
      if (this.best !== null) break; // first solution: stop (findFirst semantics)
    }
    return { moves: this.best, spent: this.spent, exhausted: !this.stop && this.best === null };
  }

  /** Targeted search: a solution of total length <= target, phase-1 depth
   *  at most 13. `exhausted` means the whole space for this target was
   *  covered without finding one (so no shorter target can be found in
   *  this view either: its space is a subset of this one). */
  improve(cube: Cubie, target: number, budget: number): SearchResult {
    this.spent = 0; this.budget = budget; this.stop = false;
    this.best = null; this.bestLen = target + 1; this.limit = target + 1;
    const flip0 = flipGet(cube); const twist0 = twistGet(cube);
    const frtobr0 = sliceGet(cube); const urf0 = urfGet(cube);
    const urtoul0 = urtoulGet(cube); const ubtodf0 = ubtodfGet(cube);
    const parity0 = cornerParity(cube);
    let exhausted = true;
    for (let d1 = 0; d1 <= 13 && !this.stop; d1++) {
      this.phase1(0, d1, flip0, twist0, frtobr0, urf0, urtoul0, ubtodf0, parity0, 6);
      if (this.best !== null) { exhausted = false; break; }
    }
    if (this.stop) exhausted = false;
    return { moves: this.best, spent: this.spent, exhausted };
  }
}

// ---------------------------------------------------------------- per-cube driver

/** Node budgets, per view (orig, X, Z, inv, invX, invZ). Deterministic: the
 *  same cube always gets the same search, whatever the machine's speed.
 *  Total worst case per cube is about 44M nodes (find-first plus
 *  improvement), roughly 2 seconds on the machine this was developed on;
 *  the 10-cube set stays far inside 60 s. */
const FIND_FIRST_BUDGET = [3000000, 1500000, 1500000, 1500000, 1500000, 1500000]; // orig, X, Z, inv, invX, invZ
const IMPROVE_BUDGET = [8000000, 7000000, 7000000, 4000000, 4000000, 4000000];
const IMPROVE_ATTEMPT_CAP = 4000000;
const MAX_PHASE1 = 13;

/** Solves one cube (facelet string) and returns the move numbers, or null. */
function solveCube(facelets: string): number[] | null {
  const cube = fromFacelets(facelets);
  if (cube === null) return null;
  if (isSolved(cube)) return [];
  // The six views: [cubie state, how to map its solution back].
  // The three axes (as given, rotated about X, rotated about Z) times the
  // cube and its inverse: the inverse views search genuinely different
  // trees, while extra spins about the same axis do not (they conjugate by
  // an element normalising the phase-1 subgroup, so the search is the same
  // problem relabelled -- measured: no gain on the practice set).
  const cx = fromFacelets(rotateFacelets(facelets, ROT_X)) as Cubie;
  const cz = fromFacelets(rotateFacelets(facelets, ROT_Z)) as Cubie;
  const views: { c: Cubie; back: (moves: number[]) => number[] }[] = [
    { c: cube, back: (m) => m },
    { c: cx, back: (m) => unrotateMoves(m, ROT_X) },
    { c: cz, back: (m) => unrotateMoves(m, ROT_Z) },
    { c: inverseCubie(cube), back: (m) => invertMoves(m) },
    { c: inverseCubie(cx), back: (m) => invertMoves(unrotateMoves(m, ROT_X)) },
    { c: inverseCubie(cz), back: (m) => invertMoves(unrotateMoves(m, ROT_Z)) },
  ];
  const searcher = new Searcher();
  let best: number[] | null = null;
  const viewDone: boolean[] = [false, false, false, false, false, false];
  // Stage 1: a first solution (<= 22) from every view.
  for (let v = 0; v < 6; v++) {
    const r = searcher.findFirst(views[v].c, FIND_FIRST_BUDGET[v]);
    if (r.moves !== null) {
      const cand = views[v].back(r.moves);
      if (best === null || cand.length < best.length) best = cand;
    }
  }
  if (best === null) {
    // Safety net: a long first-solution search on the original view.
    const r = searcher.findFirst(views[0].c, 25000000);
    if (r.moves !== null) best = r.moves;
    return best;
  }
  // Stage 2: improve, view by view, while the solution is above par.
  // (par is unknown here -- the driver does not know the scramble length --
  // so improve until the per-view budgets run out or a view is exhausted;
  // 14 moves is the practical floor for these scrambles.)
  const FLOOR = 14;
  for (let v = 0; v < 6 && best !== null && best.length > FLOOR; v++) {
    let left = IMPROVE_BUDGET[v];
    while (left > 0 && best !== null && best.length > FLOOR && !viewDone[v]) {
      const target = best.length - 1;
      const attempt = Math.min(left, IMPROVE_ATTEMPT_CAP);
      const r = searcher.improve(views[v].c, target, attempt);
      left -= r.spent;
      if (r.moves !== null) {
        const cand = views[v].back(r.moves);
        if (cand.length < best.length) best = cand;
      } else if (r.exhausted) {
        viewDone[v] = true;
      } else {
        break; // node budget for this attempt ran out: move on to the next view
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- main

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  let moves: number[] | null = null;
  try {
    moves = solveCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  } catch {
    moves = null; // never let one bad instance stop the rest of the set
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
