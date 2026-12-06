// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// A from-scratch Kociemba two-phase solver, written for this bounty.
// Phase 1 drives the cube into the subgroup G1 = <U,D,R2,F2,L2,B2> (all
// corners/edges oriented, UD-slice edges in the slice). Phase 2 solves
// inside G1. Both phases are IDA* searches guided by pruning tables that
// are computed at run time by breadth-first search (no tables are shipped).
// The search is driven by deterministic node budgets, so two runs write
// the same bytes; a wall-clock valve exists only as an emergency stop.
//
// Input:  /input/<id>/cube.txt (env MAKEFUN_INPUT_DIR, default /input)
// Output: /output/<id>/solution.txt (env MAKEFUN_OUTPUT_DIR, default /output)
// Moves are in the half-turn metric; U, U2 and U' each count one move.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B. A move number is face*3 + power (0 quarter, 1 half,
// 2 counter-quarter). The six basic quarter turns below are the cube's
// definition: for each, cp/co/ep/eo say where a cubie goes. Corners are
// URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). UD-slice edges are 8..11 (FR FL BL BR).

const FACES = 'URFDLB';
const BASIC_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose two moves: "a then b". (S*a).cp[to] = S.cp[a.cp[to]], so the
// composed move has cp[to] = a.cp[b.cp[to]], and likewise for the rest.
function composeMove(
  a: { cp: number[]; co: number[]; ep: number[]; eo: number[] },
  b: { cp: number[]; co: number[]; ep: number[]; eo: number[] },
) {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

type Move = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
// The 18 moves: for face f and power p, BASIC[f] applied p+1 times.
const MOVES: Move[] = [];
for (let f = 0; f < 6; f++) {
  const base = { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] };
  MOVES.push(base);
  MOVES.push(composeMove(base, base));
  MOVES.push(composeMove(composeMove(base, base), base));
}
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Phase-2 moves (the subgroup G1 generators): U U2 U' D D2 D' R2 F2 L2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ------------------------------------------------------------ facelet parsing
// Facelet indices: face f occupies 9*f..9*f+8, rows as seen from outside.
const fidx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fidx('U', 6), fidx('R', 2)],
  [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)],
  [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)],
  [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)],
  [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)],
  [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)],
  [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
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

function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

function applyMove(c: Cubie, m: number): void {
  const mv = MOVES[m];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    ncp[to] = c.cp[mv.cp[to]];
    nco[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    nep[to] = c.ep[mv.ep[to]];
    neo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------ coordinates
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function coFromTwist(t: number, out: number[]): void {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    out[i] = Math.floor(t / POW3[i]) % 3;
    sum += out[i];
  }
  out[7] = (3 - (sum % 3)) % 3;
}
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] << i;
  return f;
}
function eoFromFlip(f: number, out: number[]): void {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    out[i] = (f >> i) & 1;
    sum += out[i];
  }
  out[11] = sum % 2;
}
// Slice coordinate: which 4 of the 12 edge positions hold the slice edges
// (values 8..11). Index = sum over sorted positions p_k of C(p_k, k+1).
// Solved (positions 8,9,10,11) -> 8+36+120+330 = 494.
const SLICE_SOLVED = 494;
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}
function posFromSlice(idx: number, out: number[]): void {
  let rest = idx;
  let prev = 12;
  for (let k = 3; k >= 0; k--) {
    let p = prev - 1;
    while (BINOM[p][k + 1] > rest) p--;
    out[k] = p;
    rest -= BINOM[p][k + 1];
    prev = p;
  }
}
// Lehmer code of a permutation of 0..n-1 (solved = 0).
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(rest / f);
    rest -= q * f;
    out[i] = avail[q];
    avail.splice(q, 1);
  }
}
function cpOf(cp: number[]): number {
  return permIndex(cp);
}
function epUDOf(ep: number[]): number {
  return permIndex(ep.slice(0, 8));
}
function slicePermOf(ep: number[]): number {
  return permIndex(ep.slice(8, 12).map((v) => v - 8));
}

// ------------------------------------------------------------ move tables
// twistMove[2187*18], flipMove[2048*18], sliceMove[495*18] (all 18 moves);
// cpMove2[40320*10], epMove2[40320*10], spMove2[24*10] (phase-2 moves only).
let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cpMove2: Uint16Array;
let epMove2: Uint16Array;
let spMove2: Uint16Array;

function buildMoveTables(): void {
  twistMove = new Uint16Array(2187 * 18);
  {
    const co = new Array<number>(8);
    const nco = new Array<number>(8);
    for (let t = 0; t < 2187; t++) {
      coFromTwist(t, co);
      for (let m = 0; m < 18; m++) {
        const mv = MOVES[m];
        for (let to = 0; to < 8; to++) nco[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
        twistMove[t * 18 + m] = twistOf(nco);
      }
    }
  }
  flipMove = new Uint16Array(2048 * 18);
  {
    const eo = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let f = 0; f < 2048; f++) {
      eoFromFlip(f, eo);
      for (let m = 0; m < 18; m++) {
        const mv = MOVES[m];
        for (let to = 0; to < 12; to++) neo[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
        flipMove[f * 18 + m] = flipOf(neo);
      }
    }
  }
  sliceMove = new Uint16Array(495 * 18);
  {
    const pos = new Array<number>(4);
    for (let s = 0; s < 495; s++) {
      posFromSlice(s, pos);
      const inSlice = new Array<boolean>(12).fill(false);
      for (const p of pos) inSlice[p] = true;
      for (let m = 0; m < 18; m++) {
        const mv = MOVES[m];
        // New position set: { to : mv.ep[to] was a slice position }.
        const npos: number[] = [];
        for (let to = 0; to < 12; to++) if (inSlice[mv.ep[to]]) npos.push(to);
        sliceMove[s * 18 + m] =
          BINOM[npos[0]][1] + BINOM[npos[1]][2] + BINOM[npos[2]][3] + BINOM[npos[3]][4];
      }
    }
  }
  cpMove2 = new Uint16Array(40320 * 10);
  {
    const cp = new Array<number>(8);
    const ncp = new Array<number>(8);
    for (let c = 0; c < 40320; c++) {
      permFromIndex(c, 8, cp);
      for (let k = 0; k < 10; k++) {
        const mv = MOVES[P2_MOVES[k]];
        for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
        cpMove2[c * 10 + k] = permIndex(ncp);
      }
    }
  }
  epMove2 = new Uint16Array(40320 * 10);
  {
    const ep = new Array<number>(8);
    const nep = new Array<number>(8);
    for (let e = 0; e < 40320; e++) {
      permFromIndex(e, 8, ep);
      for (let k = 0; k < 10; k++) {
        const mv = MOVES[P2_MOVES[k]];
        for (let to = 0; to < 8; to++) nep[to] = ep[mv.ep[to]];
        epMove2[e * 10 + k] = permIndex(nep);
      }
    }
  }
  spMove2 = new Uint16Array(24 * 10);
  {
    const sp = new Array<number>(4);
    const nsp = new Array<number>(4);
    for (let s = 0; s < 24; s++) {
      permFromIndex(s, 4, sp);
      for (let k = 0; k < 10; k++) {
        const mv = MOVES[P2_MOVES[k]];
        for (let to = 0; to < 4; to++) nsp[to] = sp[mv.ep[8 + to] - 8];
        spMove2[s * 10 + k] = permIndex(nsp);
      }
    }
  }
}

// ------------------------------------------------------------ pruning tables
// BFS distances (in the relevant move set) from the solved coordinate.
// flipSlice: flip(2048) x slice(495); twistSlice: twist(2187) x slice(495);
// cpSlice / epSlice: perm(40320) x slicePerm(24), phase-2 moves only.
function bfsPair(
  sizeA: number,
  sizeB: number,
  moveA: Uint16Array,
  moveB: Uint16Array,
  startA: number,
  startB: number,
  nMoves: number,
): Int8Array {
  const n = sizeA * sizeB;
  const depth = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  const start = startA * sizeB + startB;
  depth[start] = 0;
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = depth[s];
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (depth[ns] === -1) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

let flipSlicePrun: Int8Array;
let twistSlicePrun: Int8Array;
let twistFlipPrun: Int8Array;
let cpSlicePrun: Int8Array;
let epSlicePrun: Int8Array;

function buildPruningTables(): void {
  flipSlicePrun = bfsPair(2048, 495, flipMove, sliceMove, 0, SLICE_SOLVED, 18);
  twistSlicePrun = bfsPair(2187, 495, twistMove, sliceMove, 0, SLICE_SOLVED, 18);
  twistFlipPrun = bfsPair(2187, 2048, twistMove, flipMove, 0, 0, 18);
  cpSlicePrun = bfsPair(40320, 24, cpMove2, spMove2, 0, 0, 10);
  epSlicePrun = bfsPair(40320, 24, epMove2, spMove2, 0, 0, 10);
}

// ------------------------------------------------------------ two-phase search
let nodeCount = 0;
let nodeLimit = 0;
let searchAborted = false;
let foundAtDepth = -1;
// Shared path buffers (depth <= 30 is far beyond anything we search).
const p1Path = new Array<number>(30);
const p2Path = new Array<number>(30);
let solution: number[] | null = null;

function h1(twist: number, flip: number, slice: number): number {
  const a = flipSlicePrun[flip * 495 + slice];
  const b = twistSlicePrun[twist * 495 + slice];
  const c = twistFlipPrun[twist * 2048 + flip];
  let m = a > b ? a : b;
  return c > m ? c : m;
}
function h2(cp: number, ep: number, sp: number): number {
  const a = cpSlicePrun[cp * 24 + sp];
  const b = epSlicePrun[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase 2: IDA* inside G1. depth counts moves already made in phase 2.
// A single phase-2 call is capped (p2CallLimit nodes): a call that would
// burn the whole budget proving no short phase-2 path exists is cut off
// and the phase-1 search moves on. Node counts only, so this stays
// deterministic. prevFace is the face of the move before last: three
// moves on one axis in a row always reduce to two or fewer (opposite
// faces commute), so they are never part of a shortest solution.
let p2CallNodes = 0;
let p2CallLimit = 0;
let p2CallAborted = false;

function searchP2(
  depth: number,
  maxDepth: number,
  lastFace: number,
  prevFace: number,
  cp: number,
  ep: number,
  sp: number,
): boolean {
  if (searchAborted || p2CallAborted) return false;
  if (++nodeCount > nodeLimit) {
    searchAborted = true;
    return false;
  }
  if (++p2CallNodes > p2CallLimit) {
    p2CallAborted = true;
    return false;
  }
  const h = h2(cp, ep, sp);
  if (depth + h > maxDepth) return false;
  if (h === 0) {
    foundAtDepth = depth;
    return true;
  }
  if (depth === maxDepth) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (prevFace >= 0 && face % 3 === lastFace % 3 && lastFace % 3 === prevFace % 3) continue;
    p2Path[depth] = m;
    if (
      searchP2(
        depth + 1,
        maxDepth,
        face,
        lastFace,
        cpMove2[cp * 10 + k],
        epMove2[ep * 10 + k],
        spMove2[sp * 10 + k],
      )
    )
      return true;
    if (searchAborted || p2CallAborted) return false;
  }
  return false;
}

// The length we are currently trying to beat (drops as solutions are
// found). Phase 2 at a G1 node at depth d gets remain = seekTarget - d.
let seekTarget = 22;

// Phase 1: IDA* over all 18 moves, to depth d1limit. At a G1 node on the
// frontier (depth == d1limit) the path is replayed to get phase-2
// coordinates and phase 2 runs with the remaining depth under seekTarget.
// G1 nodes above the frontier were already tried at their own frontier in
// an earlier pass, so they are not retried here.
function searchP1(
  depth: number,
  d1limit: number,
  lastFace: number,
  prevFace: number,
  twist: number,
  flip: number,
  slice: number,
  start: Cubie,
): boolean {
  if (searchAborted) return false;
  if (++nodeCount > nodeLimit) {
    searchAborted = true;
    return false;
  }
  const h = h1(twist, flip, slice);
  if (depth + h > d1limit) return false;
  if (h === 0 && depth === d1limit) {
    const c = cloneCubie(start);
    for (let i = 0; i < depth; i++) applyMove(c, p1Path[i]);
    const cp = cpOf(c.cp);
    const ep = epUDOf(c.ep);
    const sp = slicePermOf(c.ep);
    const remain = seekTarget - depth;
    p2CallNodes = 0;
    p2CallAborted = false;
    if (remain >= h2(cp, ep, sp) && searchP2(0, remain, -1, -1, cp, ep, sp)) {
      solution = p1Path.slice(0, depth).concat(p2Path.slice(0, foundAtDepth));
      return true;
    }
    p2CallAborted = false;
    if (searchAborted) return false;
  }
  if (depth === d1limit) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (prevFace >= 0 && face % 3 === lastFace % 3 && lastFace % 3 === prevFace % 3) continue;
    p1Path[depth] = m;
    if (
      searchP1(
        depth + 1,
        d1limit,
        face,
        lastFace,
        twistMove[twist * 18 + m],
        flipMove[flip * 18 + m],
        sliceMove[slice * 18 + m],
        start,
      )
    )
      return true;
    if (searchAborted) return false;
  }
  return false;
}

// Solve one cube with a single phase-1 enumeration: the phase-1 depth
// limit rises from the root heuristic upward, and every G1 node on the
// frontier is tried in phase 2 against the current best length. Budgets
// are node counts (deterministic).
function solveCube(start: Cubie, nodeBudget: number): number[] {
  nodeCount = 0;
  nodeLimit = nodeBudget;
  searchAborted = false;
  solution = null;
  p2CallLimit = 30_000;
  const twist = twistOf(start.co);
  const flip = flipOf(start.eo);
  const slice = sliceOf(start.ep);
  const hRoot = h1(twist, flip, slice);
  let best: number[] | null = null;
  seekTarget = 22;
  for (let d1 = hRoot; d1 <= 15; d1++) {
    if (searchAborted) break;
    if (searchP1(0, d1, -1, -1, twist, flip, slice, start)) {
      if (solution !== null && (best === null || solution.length < best.length)) {
        best = solution;
        seekTarget = best.length - 1;
        solution = null;
        if (seekTarget < 16) break;
      }
    }
  }
  if (best === null) {
    // Nothing within 22: escalate the target (rare; the 22 bound almost
    // always yields a solution) with the remaining budget.
    seekTarget = 24;
    nodeLimit = nodeBudget;
    for (let d1 = hRoot; d1 <= 15; d1++) {
      if (searchAborted) break;
      if (searchP1(0, d1, -1, -1, twist, flip, slice, start)) {
        if (solution !== null) {
          best = solution;
          break;
        }
      }
    }
  }
  return best ?? [];
}

// ------------------------------------------------------------ main
const START_WALL = Date.now();
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  let moves: number[] = [];
  if (cube !== null) {
    // Emergency wall valve (55 s): keep what we have; remaining cubes get
    // a small-budget attempt only. Node budgets above are the real limiter
    // and keep a normal run well clear of this valve.
    const budget = Date.now() - START_WALL > 55_000 ? 100_000 : 30_000_000;
    moves = solveCube(cube, budget);
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
