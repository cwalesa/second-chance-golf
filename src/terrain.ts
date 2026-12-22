import { CFG } from './config';
import { RegionId } from './progression';

export const T = { ROUGH: 0, FAIRWAY: 1, GREEN: 2, TEE: 3, BUNKER: 4, WATER: 5, PATH: 6, BUILDING: 7, BRIDGE: 8 } as const;
export type TerrainId = (typeof T)[keyof typeof T];
export const TERRAIN_NAMES = ['Rough', 'Fairway', 'Green', 'Tee box', 'Bunker', 'Water', 'Cart path', 'Clubhouse', 'Bridge'];

export interface Pt {
  x: number;
  y: number;
}

export interface Hole {
  id: number;
  name: string;
  tee: Pt; // tile coordinates (integer); play position is +0.5
  cup: Pt;
  bend: Pt; // first routing point (the midpoint for a straight hole); kept in step with `bends` so older code and saves still work
  /** Optional turning points between tee and cup, in playing order. Absent on older saves: derived from `bend`. */
  bends?: Pt[];
  /** Half the fairway's width in tiles when it is not the standard one. */
  fw?: number;
  open: boolean;
  par: number;
  fixedGreenAt: number; // total sim time a worn green was repaired, -1 if never
  reopenedAt: number;
  /** Newly built, or closed by building work, and not opened since: the interface keeps a reminder up until it is. */
  awaiting?: boolean;
  stats: HoleStats;
  /** The most recent plays of this hole, newest last (see quality.ts). Absent on older saves. */
  log?: HolePlay[];
  /** The last renovation: how the hole played before work started, for a before-and-after comparison. */
  reno?: Renovation;
}
/** One golfer's play of one hole: strokes against par, water balls, sand shots, seconds waited, picked up, golfer kind. */
export interface HolePlay { d: number; w: number; s: number; t: number; p: 0 | 1; k: 'b' | 'r' | 's' | 'v' | 'j' | 'f'; day: number; }
export interface PlaySummary { n: number; over: number; water: number; sand: number; wait: number; picked: number; quality: number; byKind: Partial<Record<HolePlay['k'], number>>; }
export interface Renovation { day: number; before: PlaySummary; }
export interface HoleStats {
  rounds: number;
  strokes: number;
  par: number;
  water: number;
  picked: number;
  fwy: number; // fairways hit off the tee (par 4/5 only)
  fwyN: number;
  gir: number; // greens in regulation
  girN: number;
}
export const newStats = (): HoleStats => ({ rounds: 0, strokes: 0, par: 0, water: 0, picked: 0, fwy: 0, fwyN: 0, gir: 0, girN: 0 });

export interface World {
  w: number;
  h: number;
  terrain: Uint8Array;
  cond: Float32Array; // turf condition 0..100
  tree: Uint8Array;
  zone: Uint8Array; // owning hole id, 0 = none
  holes: Hole[];
  version: number;
  /** How many of the `version` bumps were only gradual turf wear (see layoutStamp). */
  wearBumps?: number;
  /** Bumped whenever the layout (ground types, holes) changes, but not for wear: validation results stay valid until it moves. */
  layout?: number;
  region: RegionId;
  parcels: Uint8Array; // 1 when the parcel is owned
  dirty: Set<number>; // tile indices changed since the renderer last looked
  /** Top-left tile of the 7x5 clubhouse. null while the player has not chosen a spot yet. */
  clubhouse: Pt | null;
  /** The clubhouse is turned: its plan is mirrored across the diagonal, so the 7x5 footprint stands 5x7 and the entrance faces the other way. */
  clubFlip?: boolean;
  /** Where arriving golfers appear: the far end of the entrance road. */
  gate: Pt;
  /** Seeds the generated land and its valley shading (see wilderness.ts). */
  landSeed: number;
  /** Flowers, benches, fountains and other things the player placed (see items.ts). */
  items?: { x: number; y: number; k: import('./items').ItemKind }[];
  /** Reserved ground near the clubhouse for the putting green and the driving range (see lots.ts). */
  lots?: { puttingGreen?: Pt; range?: Pt };
}

export const CLUB_W = 7;
export const CLUB_H = 5;
/** Footprint of the clubhouse in tiles for an orientation. */
export const clubDims = (flip?: boolean) => (flip ? { w: CLUB_H, h: CLUB_W } : { w: CLUB_W, h: CLUB_H });
/** A point given relative to the clubhouse's top-left corner as laid out unturned, moved to the clubhouse's orientation. */
export const clubRel = (flip: boolean | undefined, dx: number, dy: number): Pt => (flip ? { x: dy, y: dx } : { x: dx, y: dy });

/** Where golfers spawn, walk in and queue at the door, worked out from wherever the clubhouse stands. */
export function clubSites(w: Pick<World, 'clubhouse' | 'gate' | 'clubFlip'>): { spawn: Pt; door: Pt; entry: Pt } {
  const c = w.clubhouse ?? { x: w.gate.x, y: w.gate.y };
  const d = clubRel(w.clubFlip, 3.5, -0.4), e = clubRel(w.clubFlip, -1.4, -0.4);
  return { spawn: w.gate, door: { x: c.x + d.x, y: c.y + d.y }, entry: { x: c.x + e.x, y: c.y + e.y } };
}

export const idx = (w: World, x: number, y: number) => y * w.w + x;
export const inBounds = (w: World, x: number, y: number) => x >= 0 && y >= 0 && x < w.w && y < w.h;
export const center = (p: Pt): Pt => ({ x: p.x + 0.5, y: p.y + 0.5 });

/** Land is sold in parcels of CFG.land.pw x ph tiles; a map has as many as fit (older 240 x 160 saves have 5 x 4). */
export const parcelCols = (w: { w: number }) => Math.ceil(w.w / CFG.land.pw);
export const parcelRows = (w: { h: number }) => Math.ceil(w.h / CFG.land.ph);
export function parcelIndex(w: { w: number }, tx: number, ty: number): number {
  return Math.floor(ty / CFG.land.ph) * parcelCols(w) + Math.floor(tx / CFG.land.pw);
}
export function isOwned(w: World, tx: number, ty: number): boolean {
  return inBounds(w, tx, ty) && w.parcels[parcelIndex(w, tx, ty)] === 1;
}
/** The test fixture's starting land: the top-left 3 x 3 parcels. */
export const startsOwned = (col: number, row: number) => col < 3 && row < 3;
/** A new course's starting block: startCols x startRows parcels in the middle of the map. Everything around it is for sale. */
export function startBlock(w: { w: number; h: number }): { c0: number; r0: number; c1: number; r1: number } {
  const cols = parcelCols(w), rows = parcelRows(w);
  const sc = Math.min(cols, CFG.land.startCols), sr = Math.min(rows, CFG.land.startRows);
  const c0 = Math.floor((cols - sc) / 2), r0 = Math.floor((rows - sr) / 2);
  return { c0, r0, c1: c0 + sc - 1, r1: r0 + sr - 1 };
}
/** The tiles worth scanning for one hole: its route plus the zone radius, and its green. Loops over a hole use this, not the whole map. */
export function holeBox(world: { w: number; h: number }, h: Hole, pad = CFG.holes.zoneRadius + 1): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of holePath(h)) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0: Math.max(0, Math.floor(x0 - pad)), y0: Math.max(0, Math.floor(y0 - pad)), x1: Math.min(world.w - 1, Math.ceil(x1 + pad)), y1: Math.min(world.h - 1, Math.ceil(y1 + pad)) };
}

export function terrainAt(w: World, x: number, y: number): number {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (!inBounds(w, tx, ty) || !isOwned(w, tx, ty)) return -1;
  return w.terrain[ty * w.w + tx];
}
export function treeAt(w: World, x: number, y: number): boolean {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  return inBounds(w, tx, ty) && w.tree[ty * w.w + tx] === 1;
}

export function hash2(x: number, y: number, s = 0): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function vnoise(x: number, y: number, s = 0): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, s);
  const b = hash2(x0 + 1, y0, s);
  const c = hash2(x0, y0 + 1, s);
  const d = hash2(x0 + 1, y0 + 1, s);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export function segDist(px: number, py: number, a: Pt, b: Pt): { d: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2));
  return { d: Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t)), t };
}

/** Distance to a polyline plus the arc-length position of the nearest point. */
export function polyDist(px: number, py: number, pts: Pt[]): { d: number; s: number; total: number } {
  let best = Infinity;
  let bestS = 0;
  let acc = 0;
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    const r = segDist(px, py, pts[i], pts[i + 1]);
    if (r.d < best) {
      best = r.d;
      bestS = acc + len * r.t;
    }
    acc += len;
  }
  return { d: best, s: bestS, total };
}

const offLine = (a: Pt, b: Pt, c: Pt) => Math.abs((c.x - a.x) * (a.y - b.y) - (a.x - b.x) * (c.y - a.y)) / (Math.hypot(c.x - a.x, c.y - a.y) || 1);
/** The hole's turning points. A single `bend` that sits on the straight line is not a dogleg, so it is not one. */
export const holeBends = (h: Hole): Pt[] => h.bends ?? (offLine(h.tee, h.bend, h.cup) > 1.5 ? [h.bend] : []);
/** Set the turning points (up to MAX_BENDS) and keep the legacy `bend` field consistent. */
export function setRoute(h: Hole, bends: Pt[]) {
  h.bends = bends.slice(0, MAX_BENDS).map((p) => ({ x: p.x, y: p.y }));
  h.bend = h.bends[0] ? { ...h.bends[0] } : { x: Math.round((h.tee.x + h.cup.x) / 2), y: Math.round((h.tee.y + h.cup.y) / 2) };
}
export const MAX_BENDS = 3;
export const holePath = (h: Hole): Pt[] => [center(h.tee), ...holeBends(h).map(center), center(h.cup)];
/** Length in tiles along the whole route: what the scorecard yardage is based on. */
export const holePathTiles = (h: Hole) => pathTiles(holePath(h));
export const pathTiles = (pts: Pt[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
/** Playing length in yards along tee, turning points and cup. */
export const holeYards = (h: Hole) => Math.round(holePathTiles(h) * CFG.grid.yardsPerTile);
export const holeStraightTiles = (h: Hole) => Math.hypot(h.cup.x - h.tee.x, h.cup.y - h.tee.y);
/** Suggested length for each par, in yards. Guidance only: nothing is refused for being outside it. */
export const PAR_YARDS: Record<number, [number, number]> = { 3: [80, 230], 4: [230, 430], 5: [430, 620] };
export function lengthAdvice(par: number, yards: number): string | null {
  const [lo, hi] = PAR_YARDS[par] ?? PAR_YARDS[4];
  if (yards >= lo && yards <= hi) return null;
  const alt = yards < lo ? (par === 5 ? 4 : 3) : par === 3 ? 4 : 5;
  return `${yards} yd is ${yards < lo ? 'short' : 'long'} for a par ${par} (about ${lo} to ${hi} yd). It plays like a par ${alt}.`;
}
export function parFor(tiles: number): number {
  const yards = tiles * CFG.grid.yardsPerTile;
  return yards <= CFG.holes.par3Max * 10 ? 3 : yards <= CFG.holes.par4Max * 10 ? 4 : 5;
}

export function computeZones(world: World) {
  const R = CFG.holes.zoneRadius;
  world.zone.fill(0);
  // Each hole only claims tiles within R of its route, so scan just the box around it instead of the whole map.
  // Holes are visited in order and a later hole wins an exact tie, exactly as a full scan would decide.
  const best = new Float64Array(world.w * world.h).fill(R);
  for (const h of world.holes) {
    const path = holePath(h);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of path) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const bx0 = Math.max(0, Math.floor(x0 - R - 1)), by0 = Math.max(0, Math.floor(y0 - R - 1));
    const bx1 = Math.min(world.w - 1, Math.ceil(x1 + R + 1)), by1 = Math.min(world.h - 1, Math.ceil(y1 + R + 1));
    for (let y = by0; y <= by1; y++)
      for (let x = bx0; x <= bx1; x++) {
        const i = y * world.w + x;
        const d = polyDist(x + 0.5, y + 0.5, path).d;
        if (d <= best[i]) {
          best[i] = d;
          world.zone[i] = h.id;
        }
      }
  }
}

export interface HoleCondition {
  fairway: number;
  green: number;
  tee: number;
  overall: number;
  wornShare: number;
}
/**
 * A number that changes whenever the ground is edited, and only every `every` wear updates otherwise. Turf wear bumps the
 * world's version about once a simulated second while golfers play; things that are costly to rebuild and only mildly
 * sensitive to wear (routes, hole condition) key their caches on this instead of the raw version.
 */
export const layoutStamp = (world: World, every: number) => (world.version - (world.wearBumps ?? 0)) * 1e6 + Math.floor((world.wearBumps ?? 0) / every);
const condCache = new WeakMap<World, Map<string, { v: number; r: HoleCondition }>>();
export function holeCondition(world: World, h: Hole): HoleCondition {
  let localCache = condCache.get(world);
  if (!localCache) condCache.set(world, localCache = new Map());
  const key = String(h.id);
  const hit = localCache.get(key);
  const stamp = layoutStamp(world, 5);
  if (hit && hit.v === stamp) return hit.r;
  const sums = { f: 0, fn: 0, t: 0, tn: 0 };
  let gs = 0;
  let gn = 0;
  let worn = 0;
  let total = 0;
  const cup = center(h.cup);
  const box = holeBox(world, h);
  for (let by = box.y0; by <= box.y1; by++) for (let bx = box.x0; bx <= box.x1; bx++) {
    const i = by * world.w + bx;
    const t = world.terrain[i];
    if (t !== T.FAIRWAY && t !== T.GREEN && t !== T.TEE) continue;
    const x = bx + 0.5;
    const y = by + 0.5;
    if (t === T.GREEN) {
      if (Math.hypot(x - cup.x, y - cup.y) <= 4) {
        gs += world.cond[i];
        gn++;
        total++;
        if (world.cond[i] < CFG.turf.wornBelow) worn++;
      }
      continue;
    }
    if (world.zone[i] !== h.id) continue;
    total++;
    if (world.cond[i] < CFG.turf.wornBelow) worn++;
    if (t === T.FAIRWAY) {
      sums.f += world.cond[i];
      sums.fn++;
    } else {
      sums.t += world.cond[i];
      sums.tn++;
    }
  }
  const fairway = sums.fn ? sums.f / sums.fn : 0;
  const green = gn ? gs / gn : 0;
  const tee = sums.tn ? sums.t / sums.tn : 0;
  const nn = sums.fn + sums.tn + gn;
  const overall = nn ? (sums.f + sums.t + gs) / nn : 0;
  const r = { fairway, green, tee, overall, wornShare: total ? worn / total : 0 };
  localCache.set(key, { v: stamp, r });
  return r;
}

// ---- Route field: weighted distance-to-cup used by golfers to choose safe lines ----
const fieldCache = new WeakMap<World, Map<number, { layout: number; epoch: number; cx: number; cy: number; f: Float64Array }>>();
function stepCost(world: World, i: number): number {
  let c: number;
  switch (world.terrain[i]) {
    case T.FAIRWAY: c = 0.92; break;
    case T.GREEN: c = 0.9; break;
    case T.TEE: c = 1; break;
    case T.ROUGH: c = world.cond[i] < 40 ? 1.4 : 1.15; break;
    case T.BUNKER: c = 2.2; break;
    case T.WATER: c = 7; break;
    case T.PATH: c = 1; break;
    case T.BRIDGE: c = 1; break;
    default: c = 40;
  }
  return world.tree[i] ? c + 5 : c;
}
// scratch space for the search: one cost grid and one heap, reused by every field
let rfN = 0;
let rfCost = new Float32Array(0);
let rfHeapD = new Float64Array(0);
let rfHeapI = new Int32Array(0);
const lastWearRefresh = new WeakMap<World, number>();

/**
 * Weighted distance to the cup for every tile. Editing the ground rebuilds a hole's field the next time it is asked for; gradual
 * turf wear only makes it slightly out of date, so then the old field keeps serving while at most one hole is refreshed per
 * wear update. (Rebuilding all of them together was the biggest spike in a busy course.)
 */
export function routeField(world: World, h: Hole): Float64Array {
  let fields = fieldCache.get(world);
  if (!fields) fieldCache.set(world, fields = new Map());
  const hit = fields.get(h.id);
  const wb = world.wearBumps ?? 0;
  const layout = world.version - wb;
  const epoch = Math.floor(wb / 60);
  if (hit && hit.layout === layout && hit.cx === h.cup.x && hit.cy === h.cup.y) {
    if (hit.epoch === epoch || lastWearRefresh.get(world) === wb) return hit.f;
    lastWearRefresh.set(world, wb);
  }
  const W = world.w;
  const n = W * world.h;
  if (rfN !== n) { rfN = n; rfCost = new Float32Array(n); rfHeapD = new Float64Array(n * 8); rfHeapI = new Int32Array(n * 8); }
  const cost = rfCost, heapD = rfHeapD, heapI = rfHeapI;
  for (let i = 0; i < n; i++) cost[i] = stepCost(world, i);
  const dist = new Float64Array(n).fill(1e9);
  let size = 0;
  const push = (d: number, i: number) => {
    let k = size++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heapD[p] <= d) break;
      heapD[k] = heapD[p];
      heapI[k] = heapI[p];
      k = p;
    }
    heapD[k] = d;
    heapI[k] = i;
  };
  const start = h.cup.y * W + h.cup.x;
  dist[start] = 0;
  push(0, start);
  while (size) {
    const d = heapD[0];
    const i = heapI[0];
    size--;
    if (size > 0) {
      const ld = heapD[size], li = heapI[size];
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= size) break;
        if (c + 1 < size && heapD[c + 1] < heapD[c]) c++;
        if (heapD[c] >= ld) break;
        heapD[k] = heapD[c];
        heapI[k] = heapI[c];
        k = c;
      }
      heapD[k] = ld;
      heapI[k] = li;
    }
    if (d > dist[i]) continue;
    const x = i % W;
    const y = (i - x) / W;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= world.h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= W) continue;
        const j = ny * W + nx;
        const nd = d + cost[j] * (dx && dy ? 1.414 : 1);
        if (nd < dist[j]) {
          dist[j] = nd;
          push(nd, j);
        }
      }
    }
  }
  fields.set(h.id, { layout, epoch, cx: h.cup.x, cy: h.cup.y, f: dist });
  return dist;
}

// ---- Validation ----
/** One thing stopping a hole from opening: what is wrong, where it is, and the tool that fixes it. */
export interface Issue {
  text: string;
  at: Pt | null;
  fix: 'tee' | 'cup' | 'fairway' | 'green' | 'path' | null;
}
/** Water a beginner can carry from the tee, and the most any golfer can, in tiles. */
export const COMFORT_CARRY = 14;
export const MAX_CARRY = 22;
/** Shortest legal hole: the tee box and the green must not run into each other. */
export const MIN_HOLE_TILES = 5;
export interface Validation {
  ok: boolean;
  problems: string[];
  warnings: string[];
  breakAt: Pt | null;
  issues: Issue[];
}
/**
 * Can a ball be played from tee to cup? Walks the 3-wide playable ground (fairway, green, tee, paths and
 * bridges) and may hop a stretch of water (up to `maxWater` tiles) or sand (up to 12) in a straight line to the
 * next playable ground, which is how a carry works. Returns whether the cup was reached, the longest water
 * carry the shortest route needs, and where it got stuck.
 */
export function playableRoute(world: World, h: Hole, maxWater: number): { reached: boolean; carry: number; carryAt: Pt | null; best: Pt } {
  const r = routeSearch(world, h, maxWater, false);
  // a river rarely runs square to the grid: before giving up, look for a carry in every direction a ball can fly
  return r.reached ? r : routeSearch(world, h, maxWater, true);
}
/** The directions a carry may take besides the eight on the grid. */
const CARRY_DIRS = Array.from({ length: 48 }, (_, k) => ({ x: Math.cos((k / 48) * Math.PI * 2), y: Math.sin((k / 48) * Math.PI * 2) }));
function routeSearch(world: World, h: Hole, maxWater: number, anyAngle: boolean): { reached: boolean; carry: number; carryAt: Pt | null; best: Pt } {
  const ok = (x: number, y: number) => {
    if (!inBounds(world, x, y)) return false;
    const t = world.terrain[idx(world, x, y)];
    return t === T.FAIRWAY || t === T.GREEN || t === T.TEE || t === T.PATH || t === T.BRIDGE;
  };
  const wide = (x: number, y: number) => ok(x, y) && ok(x + 1, y) && ok(x - 1, y) && ok(x, y + 1) && ok(x, y - 1);
  const start = idx(world, h.tee.x, h.tee.y);
  const from = new Map<number, { prev: number; gap: number; at: Pt | null }>();
  from.set(start, { prev: -1, gap: 0, at: null });
  const q: Pt[] = [h.tee];
  let bestD = Infinity;
  let best = h.tee;
  let end = -1;
  for (let head = 0; head < q.length; head++) {
    const p = q[head];
    const pi = idx(world, p.x, p.y);
    const dd = Math.hypot(p.x - h.cup.x, p.y - h.cup.y);
    if (dd < bestD) { bestD = dd; best = p; }
    if (p.x === h.cup.x && p.y === h.cup.y) { end = pi; break; }
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = p.x + dx;
        const ny = p.y + dy;
        if (!inBounds(world, nx, ny)) continue;
        const ni = idx(world, nx, ny);
        if (from.has(ni)) continue;
        if (wide(nx, ny)) {
          from.set(ni, { prev: pi, gap: 0, at: null });
          q.push({ x: nx, y: ny });
          continue;
        }
        // A hop. The shore tiles beside water are never 3 wide, so allow a couple of ordinary ground tiles before
        // the hazard and after it: step over those, cross the hazard in a straight line, and land on wide ground.
        const kind = (x: number, y: number) => (inBounds(world, x, y) ? world.terrain[idx(world, x, y)] : -1);
        const haz = (t: number) => t === T.WATER || t === T.BUNKER;
        let k = 1;
        let pre = 0;
        while (pre < 3 && ok(p.x + dx * k, p.y + dy * k) && !haz(kind(p.x + dx * k, p.y + dy * k))) { k++; pre++; }
        if (!haz(kind(p.x + dx * k, p.y + dy * k))) continue;
        let water = 0;
        let sand = 0;
        for (; k <= maxWater + 16; k++) {
          const t = kind(p.x + dx * k, p.y + dy * k);
          if (t === T.WATER) water++;
          else if (t === T.BUNKER) sand++;
          else break;
        }
        if (water > maxWater || sand > 12) continue;
        for (let extra = 0; extra < 3; extra++) {
          const x = p.x + dx * (k + extra);
          const y = p.y + dy * (k + extra);
          if (!ok(x, y)) break;
          if (wide(x, y)) {
            if (!from.has(idx(world, x, y))) {
              from.set(idx(world, x, y), { prev: pi, gap: water * Math.hypot(dx, dy), at: { x: p.x + dx, y: p.y + dy } });
              q.push({ x, y });
            }
            break;
          }
        }
      }
    if (anyAngle) for (const d of CARRY_DIRS) {
      // from wide ground near a bank, over the water in a straight line, to the first wide ground beyond it
      let wet = 0, sand = 0, dry = 0, at: Pt | null = null;
      for (let k = 1; k <= maxWater + 8; k++) {
        const x = Math.round(p.x + d.x * k), y = Math.round(p.y + d.y * k);
        if (!inBounds(world, x, y)) break;
        const t = world.terrain[idx(world, x, y)];
        if (t === T.WATER) { wet++; at ??= { x, y }; } else if (t === T.BUNKER) sand++;
        else {
          if (wet && wide(x, y)) {
            const i = idx(world, x, y);
            if (!from.has(i)) { from.set(i, { prev: pi, gap: wet, at }); q.push({ x, y }); }
            break;
          }
          if (!ok(x, y) || ++dry > 5) break;
        }
        if (wet > maxWater || sand > 12) break;
      }
    }
  }
  let carry = 0;
  let carryAt: Pt | null = null;
  if (end >= 0) for (let i = end; i !== -1; i = from.get(i)!.prev) { const e = from.get(i)!; if (e.gap > carry) { carry = e.gap; carryAt = e.at; } }
  return { reached: end >= 0, carry, carryAt, best };
}

export function validateHole(world: World, h: Hole): Validation {
  const problems: string[] = [];
  const issues: Issue[] = [];
  const warnings: string[] = [];
  let breakAt: Pt | null = null;
  const problem = (text: string, at: Pt | null, fix: Issue['fix']) => {
    problems.push(text);
    issues.push({ text, at, fix });
  };
  const ti = idx(world, h.tee.x, h.tee.y);
  const ci = idx(world, h.cup.x, h.cup.y);
  if (world.terrain[ti] !== T.TEE) problem('The tee box is damaged. Use Move tee to build it again.', h.tee, 'tee');
  if (world.terrain[ci] !== T.GREEN) problem('The cup is not on a green. Paint green around it, or use Move cup to cut a new green.', h.cup, 'green');
  let greenTiles = 0;
  for (let dy = -4; dy <= 4; dy++)
    for (let dx = -4; dx <= 4; dx++) {
      const x = h.cup.x + dx;
      const y = h.cup.y + dy;
      if (inBounds(world, x, y) && Math.hypot(dx, dy) <= 3.5 && world.terrain[idx(world, x, y)] === T.GREEN) greenTiles++;
    }
  if (world.terrain[ci] === T.GREEN && greenTiles < 8) problem(`The green is too small (${greenTiles} tiles, it needs 8). Paint more green around the cup, or use Move cup.`, h.cup, 'green');
  const len = holeStraightTiles(h);
  if (len < MIN_HOLE_TILES) problem('Tee and cup are on top of each other. Use Move tee or Move cup to give the hole some length.', h.cup, 'cup');
  if (!problems.length) {
    const easy = playableRoute(world, h, COMFORT_CARRY);
    const far = easy.reached ? easy : playableRoute(world, h, MAX_CARRY);
    if (!far.reached) {
      breakAt = far.best;
      problem(`The fairway does not reach the green. It stops near the marked spot (the playable ground must be 3 tiles wide): paint fairway across the gap, or make any water carry shorter than ${MAX_CARRY * CFG.grid.yardsPerTile} yards.`, far.best, 'fairway');
    } else if (!easy.reached) {
      warnings.push(`This hole needs a ${Math.round(far.carry * CFG.grid.yardsPerTile)} yard carry over water. Only strong golfers will make it, so expect lost balls. A shorter carry or a bridge helps.`);
    }
    // golfers have to be able to walk it too: water and buildings are not crossed on foot, bridges are
    if (!problems.length && !findPath(world, center(h.tee), center(h.cup))) {
      const gap = far.carryAt ?? far.best;
      problem('Golfers cannot walk from the tee to the green: water cuts the way. Paint a path across the water to make a bridge.', gap, 'path');
    }
  }
  const yards = holeYards(h);
  const advice = problems.length ? null : lengthAdvice(h.par, yards);
  if (advice) warnings.push(advice);
  if (!problems.length) {
    const mine = holePath(h);
    for (const o of world.holes) {
      if (o.id === h.id) continue;
      if (Math.hypot(o.tee.x - h.cup.x, o.tee.y - h.cup.y) < 6 || Math.hypot(o.cup.x - h.tee.x, o.cup.y - h.tee.y) < 6) warnings.push(`Hole ${o.id} has a tee or green right beside this one. Golfers may mix them up.`);
      else if (routesCross(mine, holePath(o))) warnings.push(`This hole's route crosses hole ${o.id}, ${o.name}. Golfers may hit into each other.`);
    }
  }
  const c = holeCondition(world, h);
  if (!problems.length && c.overall < 45) warnings.push('Turf is in poor shape. Expect complaints until you repair it.');
  if (!problems.length && c.green < 40) warnings.push('The green is badly worn and will make putting hard.');
  return { ok: problems.length === 0, problems, warnings, breakAt, issues };
}

/** True when two routes (polylines) properly cross each other. */
export function routesCross(a: Pt[], b: Pt[]): boolean {
  const orient = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  for (let i = 0; i < a.length - 1; i++)
    for (let j = 0; j < b.length - 1; j++) {
      const [p1, p2, p3, p4] = [a[i], a[i + 1], b[j], b[j + 1]];
      if (orient(p1, p2, p3) * orient(p1, p2, p4) < 0 && orient(p3, p4, p1) * orient(p3, p4, p2) < 0) return true;
    }
  return false;
}

export function cloneHole(h: Hole): Hole {
  return JSON.parse(JSON.stringify(h));
}

// ---- Walking paths for golfers (avoid water, buildings and, where possible, trees) ----
// Walking. Searches reuse their buffers too: a golfer asks for a new walk at nearly every shot, and this was the largest single cost of a busy course.
let pathN = 0, pathGen = 0;
let pathG = new Float64Array(0), pathFrom = new Int32Array(0), pathSeen = new Uint32Array(0), pathClosed = new Uint32Array(0);
let pathHeapF = new Float64Array(0), pathHeapI = new Int32Array(0);
/** Cost of stepping onto each terrain type while walking; -1 is not walkable. Trees add to it (see findPath). */
const WALK_COST = (() => {
  const t = new Float32Array(32).fill(1);
  t[T.WATER] = -1;
  t[T.BUILDING] = -1;
  t[T.PATH] = 0.8;
  t[T.BRIDGE] = 0.8;
  t[T.BUNKER] = 1.6;
  t[T.ROUGH] = 1.1;
  return t;
})();
export function findPath(world: World, a: Pt, b: Pt): Pt[] | null {
  const sx = Math.floor(a.x);
  const sy = Math.floor(a.y);
  const gx = Math.floor(b.x);
  const gy = Math.floor(b.y);
  if (!inBounds(world, sx, sy) || !inBounds(world, gx, gy)) return null;
  const W = world.w, H = world.h;
  const n = W * H;
  if (pathN !== n) {
    pathN = n; pathG = new Float64Array(n); pathFrom = new Int32Array(n); pathSeen = new Uint32Array(n); pathClosed = new Uint32Array(n); pathGen = 0;
    pathHeapF = new Float64Array(n * 8); pathHeapI = new Int32Array(n * 8);
  }
  const gen = ++pathGen;
  const gArr = pathG, fromArr = pathFrom, seen = pathSeen, closedArr = pathClosed, hf = pathHeapF, hi = pathHeapI;
  const terrain = world.terrain, trees = world.tree;
  const costAt = (i: number) => { const c = WALK_COST[terrain[i]]; return c >= 0 && trees[i] ? c + 3 : c; };
  let size = 0;
  const push = (f: number, i: number) => {
    let k = size++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (hf[p] <= f) break;
      hf[k] = hf[p];
      hi[k] = hi[p];
      k = p;
    }
    hf[k] = f;
    hi[k] = i;
  };
  const si = sy * W + sx;
  gArr[si] = 0; seen[si] = gen; fromArr[si] = -1;
  push(Math.hypot(sx - gx, sy - gy), si);
  while (size) {
    const cur = hi[0];
    size--;
    if (size > 0) {
      const lf = hf[size], li = hi[size];
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= size) break;
        if (c + 1 < size && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= lf) break;
        hf[k] = hf[c];
        hi[k] = hi[c];
        k = c;
      }
      hf[k] = lf;
      hi[k] = li;
    }
    if (closedArr[cur] === gen) continue;
    closedArr[cur] = gen;
    const cx = cur % W;
    const cy = (cur - cx) / W;
    if (cx === gx && cy === gy) {
      const out: Pt[] = [];
      for (let i = cur; i !== -1 && i !== si; i = fromArr[i]) out.push({ x: (i % W) + 0.5, y: Math.floor(i / W) + 0.5 });
      out.reverse();
      if (out.length) out[out.length - 1] = { x: b.x, y: b.y };
      return out;
    }
    const gCur = gArr[cur];
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= W) continue;
        const ni = ny * W + nx;
        if (closedArr[ni] === gen) continue;
        const c = costAt(ni);
        if (c < 0 && !(nx === gx && ny === gy)) continue;
        if (dx && dy && (costAt(cy * W + nx) < 0 || costAt(ny * W + cx) < 0)) continue;
        const ng = gCur + Math.max(0.5, c) * (dx && dy ? 1.414 : 1);
        if (seen[ni] !== gen || ng < gArr[ni]) {
          gArr[ni] = ng;
          seen[ni] = gen;
          fromArr[ni] = cur;
          push(ng + Math.hypot(nx - gx, ny - gy), ni);
        }
      }
    }
  }
  return null;
}
