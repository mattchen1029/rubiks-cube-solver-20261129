// A Rubik's Cube solver of my own: a two-phase search in the style of Kociemba.
//
// Idea: a cube is "phase-1 solved" when every corner and edge is oriented and
// the four middle-slice edges sit in the middle slice. From there only ten
// moves (quarter/half turns of U and D, half turns of the other faces) are
// needed, and those never disturb orientation or the slice. So a solution is
// a phase-1 prefix (any of the 18 moves) plus a phase-2 suffix (the 10 moves).
// Both phases are searched depth-first with iterative deepening, guided by
// pruning tables that lower-bound the moves still needed. Everything is
// counted in nodes, never in wall-clock time, so two runs write the same
// bytes. No dependencies, no network, no clock.
//
// Coordinates (all my own derivation from the cubie model):
//   twist  corner orientation, 3^7 = 2187
//   flip   edge orientation,   2^11 = 2048
//   slice  which 4 of 12 edge slots hold middle-slice edges, C(12,4) = 495
//   cp     corner permutation, 8! = 40320
//   ep     permutation of the 8 non-slice edges, 8! = 40320
//   sp     permutation of the 4 slice edges, 4! = 24
// Phase 1 prunes on (twist, slice) and (flip, slice); phase 2 on
// (cp, sp) and (ep, sp). The tables are built here at startup by a
// breadth-first search from the solved state, so the repository ships no
// lookup data at all.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_OF = (m) => (m / 3) | 0; // move number m = face * 3 + power
const POWER_OF = (m) => m % 3; // 0 quarter, 1 half, 2 counter-quarter
export const moveName = (m) => FACES[FACE_OF(m)] + ['', '2', "'"][POWER_OF(m)];

// ---------------------------------------------------------------------------
// The cubie model. A cube is cp[8], co[8], ep[12], eo[12]:
// corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF DL DB
// FR FL BL BR. A quarter turn of a face permutes cubies and twists them;
// the six tables below are that geometry, face by face. Applying a move M
// to a cube C gives C * M: newCp[to] = C.cp[M.cp[to]], and the orientation
// a cubie carries picks up M's twist at its destination.
// ---------------------------------------------------------------------------

// [cp, co, ep, eo] for the six clockwise quarter turns U R F D L B.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two cubie moves: (a then b) under the C * M convention above.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: face * 3 + power, power 0/1/2 = quarter / half / counter.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = BASIC[f];
  MOVES.push(m);
  m = composeMove(m, BASIC[f]);
  MOVES.push(m);
  m = composeMove(m, BASIC[f]);
  MOVES.push(m);
}

// The ten phase-2 moves: U, U2, U' , D, D2, D', R2, L2, F2, B2.
const PHASE2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const IS_PHASE2 = new Uint8Array(18);
for (const m of PHASE2) IS_PHASE2[m] = 1;

// ---------------------------------------------------------------------------
// Facelets. The 54-letter string lists faces U R F D L B, nine facelets
// each, row by row as seen from outside. The tables below name, for each
// cubie position, the facelet indexes its stickers occupy.
// ---------------------------------------------------------------------------

const faceIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [faceIdx('U', 9), faceIdx('R', 1), faceIdx('F', 3)],
  [faceIdx('U', 7), faceIdx('F', 1), faceIdx('L', 3)],
  [faceIdx('U', 1), faceIdx('L', 1), faceIdx('B', 3)],
  [faceIdx('U', 3), faceIdx('B', 1), faceIdx('R', 3)],
  [faceIdx('D', 3), faceIdx('F', 9), faceIdx('R', 7)],
  [faceIdx('D', 1), faceIdx('L', 9), faceIdx('F', 7)],
  [faceIdx('D', 7), faceIdx('B', 9), faceIdx('L', 7)],
  [faceIdx('D', 9), faceIdx('R', 9), faceIdx('B', 7)],
];
const EDGE_FACELET = [
  [faceIdx('U', 6), faceIdx('R', 2)],
  [faceIdx('U', 8), faceIdx('F', 2)],
  [faceIdx('U', 4), faceIdx('L', 2)],
  [faceIdx('U', 2), faceIdx('B', 2)],
  [faceIdx('D', 6), faceIdx('R', 8)],
  [faceIdx('D', 2), faceIdx('F', 8)],
  [faceIdx('D', 4), faceIdx('L', 8)],
  [faceIdx('D', 8), faceIdx('B', 8)],
  [faceIdx('F', 6), faceIdx('R', 4)],
  [faceIdx('F', 4), faceIdx('L', 6)],
  [faceIdx('B', 6), faceIdx('L', 4)],
  [faceIdx('B', 4), faceIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cubie a facelet string names, or null when it names no real cube.
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply a move list to a cubie, in place on fresh arrays (used to replay a
// phase-1 prefix when phase 2 needs the full cube again).
function replayedCube(cube, moves) {
  let cp = cube.cp.slice();
  let ep = cube.ep.slice();
  for (const m of moves) {
    const mv = MOVES[m];
    const ncp = new Array(8);
    const nep = new Array(12);
    for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
    for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
    cp = ncp;
    ep = nep;
  }
  return { cp, ep };
}

// ---------------------------------------------------------------------------
// Coordinates: small integers that name a cube's orientation, slice and
// permutation, with encode/decode pairs. Factorials and binomials first.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

function twistOf(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
}
function coOf(v) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = v % 3;
    sum += co[i];
    v = (v / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
}
function eoOf(v) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = v % 2;
    sum += eo[i];
    v = (v / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}
// The slice coordinate: the sorted slots of the four middle-slice edges,
// ranked in the combinatorial number system and flipped so the solved
// cube (slice edges in slots 8..11) reads 0.
const N_SLICE = 495;
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let v = 0;
  for (let k = 0; k < 4; k++) v += binom(pos[k], k + 1);
  return (N_SLICE - 1) - v;
}
function sliceSlots(v) {
  v = (N_SLICE - 1) - v;
  const pos = [];
  for (let k = 3; k >= 0; k--) {
    let n = k;
    while (binom(n + 1, k + 1) <= v) n++;
    pos[k] = n;
    v -= binom(n, k + 1);
  }
  return pos;
}
// A permutation's Lehmer code.
function permOf(p) {
  const n = p.length;
  let v = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    v += c * FACT[n - 1 - i];
  }
  return v;
}
function permFrom(v, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (v / f) | 0;
    v -= c * f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}
// Phase-2 coordinates of a cube already in the phase-1 group: the
// permutation of its 8 non-slice edges (slots 0..7) and of its 4 slice
// edges (slots 8..11).
function epOf(ep) {
  return permOf(ep.slice(0, 8));
}
function spOf(ep) {
  return permOf(ep.slice(8, 12).map((e) => e - 8));
}

// ---------------------------------------------------------------------------
// Move tables, built once at startup by running every move through the
// coordinate decoders. Indexing: table[coord * stride + move].
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_CP = 40320;
const N_EP = 40320;
const N_SP = 24;

let twistMove; // N_TWIST x 18
let flipMove; // N_FLIP x 18
let sliceMove; // N_SLICE x 18
let cpMove; // N_CP x 18
let epMove; // N_EP x 10 (phase-2 moves only)
let spMove; // N_SP x 10

function buildMoveTables() {
  twistMove = new Uint16Array(N_TWIST * 18);
  for (let v = 0; v < N_TWIST; v++) {
    const co = coOf(v);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[v * 18 + m] = twistOf(nc);
    }
  }
  flipMove = new Uint16Array(N_FLIP * 18);
  for (let v = 0; v < N_FLIP; v++) {
    const eo = eoOf(v);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flipMove[v * 18 + m] = flipOf(ne);
    }
  }
  // Inverse edge permutation of each move, for tracking slice slots.
  const invEp = MOVES.map((mv) => {
    const inv = new Array(12);
    for (let i = 0; i < 12; i++) inv[mv.ep[i]] = i;
    return inv;
  });
  sliceMove = new Uint16Array(N_SLICE * 18);
  for (let v = 0; v < N_SLICE; v++) {
    const pos = sliceSlots(v);
    for (let m = 0; m < 18; m++) {
      const np = pos.map((p) => invEp[m][p]).sort((a, b) => a - b);
      let nv = 0;
      for (let k = 0; k < 4; k++) nv += binom(np[k], k + 1);
      sliceMove[v * 18 + m] = (N_SLICE - 1) - nv;
    }
  }
  cpMove = new Uint16Array(N_CP * 18);
  for (let v = 0; v < N_CP; v++) {
    const cp = permFrom(v, 8);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cp[mv.cp[i]];
      cpMove[v * 18 + m] = permOf(nc);
    }
  }
  epMove = new Uint16Array(N_EP * 10);
  for (let v = 0; v < N_EP; v++) {
    const ep = permFrom(v, 8);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[PHASE2[j]];
      const ne = new Array(8);
      for (let i = 0; i < 8; i++) ne[i] = ep[mv.ep[i]];
      epMove[v * 10 + j] = permOf(ne);
    }
  }
  spMove = new Uint16Array(N_SP * 10);
  for (let v = 0; v < N_SP; v++) {
    const sp = permFrom(v, 4);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[PHASE2[j]];
      const ns = new Array(4);
      for (let i = 0; i < 4; i++) ns[i] = sp[mv.ep[8 + i] - 8];
      spMove[v * 10 + j] = permOf(ns);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: breadth-first distances from solved, over pairs of
// coordinates, built at startup. A table entry is the fewest moves that
// can fix both coordinates at once, so it lower-bounds the search below.
// ---------------------------------------------------------------------------

let pruneTS; // twist x slice
let pruneFS; // flip x slice
let pruneCPS; // cp x slice-perm (phase 2)
let pruneEPS; // ep x slice-perm (phase 2)

// Breadth-first fill of table[a * sizeB + b] over moves. Each coordinate
// has its own transition table, stride and move list, since phase-2 tables
// index some coordinates by move number and others by phase-2 slot.
function bfsPrune(sizeA, sizeB, moveA, strideA, movesA, moveB, strideB, movesB) {
  const n = sizeA * sizeB;
  const table = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    for (let k = 0; k < movesA.length; k++) {
      const na = moveA[a * strideA + movesA[k]];
      const nb = moveB[b * strideB + movesB[k]];
      const ni = na * sizeB + nb;
      if (table[ni] < 0) {
        table[ni] = d + 1;
        queue[tail++] = ni;
      }
    }
  }
  return table;
}

function buildPruneTables() {
  const all18 = [];
  for (let m = 0; m < 18; m++) all18.push(m);
  const slots10 = [];
  for (let j = 0; j < 10; j++) slots10.push(j);
  pruneTS = bfsPrune(N_TWIST, N_SLICE, twistMove, 18, all18, sliceMove, 18, all18);
  pruneFS = bfsPrune(N_FLIP, N_SLICE, flipMove, 18, all18, sliceMove, 18, all18);
  // Phase 2: cpMove is indexed by move number, spMove/epMove by slot.
  pruneCPS = bfsPrune(N_CP, N_SP, cpMove, 18, PHASE2, spMove, 10, slots10);
  pruneEPS = bfsPrune(N_EP, N_SP, epMove, 10, slots10, spMove, 10, slots10);
}

// ---------------------------------------------------------------------------
// Search. A shared node counter caps the work per cube; every decision the
// search makes depends only on node counts and fixed orders, never on the
// clock, so the output is byte-identical between runs.
// ---------------------------------------------------------------------------

const OPPOSITE_FACE = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B

class Searcher {
  constructor(cube) {
    this.cube = cube;
    this.nodes = 0;
    this.cap = 0;
    this.aborted = false;
    this.phase2Tries = 0;
    this.maxPhase2Tries = 1000;
    this.stopD1 = false;
    this.path1 = []; // phase-1 moves so far
    this.path2 = []; // phase-2 moves so far
    this.solution = null;
    this.twist0 = twistOf(cube.co);
    this.flip0 = flipOf(cube.eo);
    this.slice0 = sliceOf(cube.ep);
  }

  // Phase-2 depth-first search from (cp, ep, sp), at most maxD more moves.
  dfs2(cp, ep, sp, depth, maxD, lastFace) {
    if (this.aborted) return false;
    this.nodes++;
    if (this.nodes > this.cap) {
      this.aborted = true;
      return false;
    }
    const h = Math.max(pruneCPS[cp * N_SP + sp], pruneEPS[ep * N_SP + sp]);
    if (depth + h > maxD) return false;
    if (cp === 0 && ep === 0 && sp === 0) return true;
    if (depth === maxD) return false;
    for (let j = 0; j < 10; j++) {
      const m = PHASE2[j];
      const f = FACE_OF(m);
      if (f === lastFace) continue;
      if (OPPOSITE_FACE[f] === lastFace && f < lastFace) continue;
      this.path2.push(m);
      if (
        this.dfs2(
          cpMove[cp * 18 + m],
          epMove[ep * 10 + j],
          spMove[sp * 10 + j],
          depth + 1,
          maxD,
          f,
        )
      ) {
        return true;
      }
      this.path2.pop();
      if (this.aborted) return false;
    }
    return false;
  }

  // Try phase 2 from the cube reached by the current phase-1 prefix.
  // Iterative deepening from its own lower bound, so the first solution
  // found for this state is its shortest completion, and a loose budget
  // never makes the search wander a huge tree first.
  tryPhase2(maxD2) {
    const { cp, ep } = replayedCube(this.cube, this.path1);
    const cpC = permOf(cp);
    const epC = epOf(ep);
    const spC = spOf(ep);
    const h = Math.max(pruneCPS[cpC * N_SP + spC], pruneEPS[epC * N_SP + spC]);
    if (h > maxD2) return false;
    this.phase2Tries++;
    if (this.phase2Tries > this.maxPhase2Tries) {
      this.stopD1 = true;
      return false;
    }
    for (let d = h; d <= maxD2; d++) {
      this.path2 = [];
      if (this.dfs2(cpC, epC, spC, 0, d, -1)) {
        this.solution = this.path1.concat(this.path2);
        return true;
      }
      if (this.aborted) return false;
    }
    return false;
  }

  // Phase-1 depth-first search to exactly depth maxD1, calling phase 2 at
  // every phase-1-solved state found at that depth, until one completes.
  dfs1(twist, flip, slice, depth, maxD1, maxD2, lastFace) {
    if (this.aborted || this.stopD1) return false;
    this.nodes++;
    if (this.nodes > this.cap) {
      this.aborted = true;
      return false;
    }
    const h = Math.max(pruneTS[twist * N_SLICE + slice], pruneFS[flip * N_SLICE + slice]);
    if (depth + h > maxD1) return false;
    if (depth === maxD1) {
      if (twist === 0 && flip === 0 && slice === 0) {
        // A prefix ending in a phase-2 move is skipped: the state before
        // that move is already phase-1 solved, and phase 2 from there can
        // apply the move itself, reaching the same total one step sooner.
        if (depth === 0 || !IS_PHASE2[this.path1[depth - 1]]) return this.tryPhase2(maxD2);
      }
      return false;
    }
    for (let m = 0; m < 18; m++) {
      const f = FACE_OF(m);
      if (f === lastFace) continue;
      if (OPPOSITE_FACE[f] === lastFace && f < lastFace) continue;
      this.path1.push(m);
      if (
        this.dfs1(
          twistMove[twist * 18 + m],
          flipMove[flip * 18 + m],
          sliceMove[slice * 18 + m],
          depth + 1,
          maxD1,
          maxD2,
          f,
        )
      ) {
        return true;
      }
      this.path1.pop();
      if (this.aborted || this.stopD1) return false;
    }
    return false;
  }

  // Search for a solution of total length at most maxLen, with a node cap.
  // Phase-1 depths from the lower bound up; the first completion found is
  // returned. Null when none was found within the cap (aborted) or at all.
  searchTotal(maxLen, cap) {
    this.cap = cap;
    this.nodes = 0;
    this.aborted = false;
    this.solution = null;
    const lb1 = Math.max(
      pruneTS[this.twist0 * N_SLICE + this.slice0],
      pruneFS[this.flip0 * N_SLICE + this.slice0],
    );
    const top = Math.min(12, maxLen);
    for (let d1 = lb1; d1 <= top; d1++) {
      this.path1 = [];
      this.phase2Tries = 0;
      this.stopD1 = false;
      if (this.dfs1(this.twist0, this.flip0, this.slice0, 0, d1, maxLen - d1, -1)) {
        return this.solution;
      }
      if (this.aborted) return null;
    }
    return null;
  }

  // --- improvement pass (branch-and-bound) ---
  // Like tryPhase2, but only a total strictly shorter than the best so far
  // counts, and the best is updated instead of stopping the search.
  tryPhase2bb(d1) {
    const { cp, ep } = replayedCube(this.cube, this.path1);
    const cpC = permOf(cp);
    const epC = epOf(ep);
    const spC = spOf(ep);
    const h = Math.max(pruneCPS[cpC * N_SP + spC], pruneEPS[epC * N_SP + spC]);
    if (d1 + h >= this.bestLen) return;
    this.phase2Tries++;
    if (this.phase2Tries > this.maxPhase2Tries) {
      this.stopD1 = true;
      return;
    }
    const maxD2 = Math.min(18, this.bestLen - 1 - d1);
    for (let d = h; d <= maxD2; d++) {
      this.path2 = [];
      if (this.dfs2(cpC, epC, spC, 0, d, -1)) {
        this.best = this.path1.concat(this.path2);
        this.bestLen = this.best.length;
        return;
      }
      if (this.aborted) return;
    }
  }

  // Phase-1 enumeration for the improvement pass: exact depth maxD1, with
  // branches that cannot beat the best total pruned away. Never stops at
  // the first improvement; it keeps looking until the node cap is spent.
  dfs1bb(twist, flip, slice, depth, maxD1, lastFace) {
    if (this.aborted || this.stopD1) return;
    this.nodes++;
    if (this.nodes > this.cap) {
      this.aborted = true;
      return;
    }
    const h = Math.max(pruneTS[twist * N_SLICE + slice], pruneFS[flip * N_SLICE + slice]);
    if (depth + h > maxD1) return;
    if (depth + h >= this.bestLen) return;
    if (depth === maxD1) {
      if (twist === 0 && flip === 0 && slice === 0) {
        if (depth === 0 || !IS_PHASE2[this.path1[depth - 1]]) this.tryPhase2bb(depth);
      }
      return;
    }
    for (let m = 0; m < 18; m++) {
      const f = FACE_OF(m);
      if (f === lastFace) continue;
      if (OPPOSITE_FACE[f] === lastFace && f < lastFace) continue;
      this.path1.push(m);
      this.dfs1bb(
        twistMove[twist * 18 + m],
        flipMove[flip * 18 + m],
        sliceMove[slice * 18 + m],
        depth + 1,
        maxD1,
        f,
      );
      this.path1.pop();
      if (this.aborted || this.stopD1) return;
    }
  }

  // Improvement pass: starting from a known solution, enumerate phase-1
  // depths from the lower bound up, keeping the shortest total found.
  // Node-capped and deterministic; returns the best move list.
  searchImprove(seed, cap) {
    this.cap = cap;
    this.nodes = 0;
    this.aborted = false;
    this.best = seed.slice();
    this.bestLen = seed.length;
    const lb1 = Math.max(
      pruneTS[this.twist0 * N_SLICE + this.slice0],
      pruneFS[this.flip0 * N_SLICE + this.slice0],
    );
    for (let d1 = lb1; d1 <= 12; d1++) {
      if (d1 >= this.bestLen) break;
      this.path1 = [];
      this.phase2Tries = 0;
      this.stopD1 = false;
      this.dfs1bb(this.twist0, this.flip0, this.slice0, 0, d1, -1);
      if (this.aborted) break;
    }
    return this.best;
  }
}

// Solve one cube. First find a solution at the house baseline's length
// (22 moves), which the search reaches quickly, then run one bounded
// branch-and-bound pass that looks for a shorter total, seeded with that
// solution. All caps are node counts, never the clock, so the output is
// deterministic.
export function solveCube(cube, nodeCap) {
  const s = new Searcher(cube);
  let best = null;
  let spent = 0;
  const first = s.searchTotal(22, nodeCap ?? 2000000);
  spent += s.nodes;
  if (first) {
    best = first;
  } else {
    for (const len of [24, 26, 30]) {
      const sol = s.searchTotal(len, 8000000);
      spent += s.nodes;
      if (sol) {
        best = sol;
        break;
      }
    }
  }
  if (!best) return { moves: [], nodes: spent, maxLen: -1 };
  best = s.searchImprove(best, 16000000);
  spent += s.nodes;
  return { moves: best, nodes: spent, maxLen: best.length };
}

// ---------------------------------------------------------------------------
// Entry point: read /input/<id>/cube.txt, write /output/<id>/solution.txt.
// ---------------------------------------------------------------------------

export function initTables() {
  buildMoveTables();
  buildPruneTables();
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const { moves } = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
