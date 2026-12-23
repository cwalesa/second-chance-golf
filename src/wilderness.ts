// "Blank canvas" start: untouched forest with a creek, a few ponds and rolling valleys, and a spot for the
// player to choose for the clubhouse. Everything here is deterministic from the land seed, so the valley
// shading can be rebuilt on load without saving anything extra.
import { CFG } from './config';
import { lotKindAt, reserveLots } from './lots';
import { ITEMS } from './items';
import { REGIONS, RegionId } from './progression';
import { CLUB_H, CLUB_W, clubDims, clubRel, Pt, T, World, computeZones, hash2, idx, inBounds, isOwned, parcelCols, parcelRows, startBlock, vnoise } from './terrain';

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export interface Pond {
  x: number;
  y: number;
  r: number;
}
/** A named place out in the wider land: a reason to buy it and build there. Holes beside one are more scenic. */
export interface Landmark { id: 'lake' | 'orchard' | 'meadow'; name: string; x: number; y: number; r: number; blurb: string }
export interface Land {
  creek: Pt[];
  ponds: Pond[];
  /** Bigger maps only: named places outside the starting block, and a walking trail that links them. */
  sites: Landmark[];
  trail: Pt[];
  /** 0 = valley floor, 1 = ridge top, one value per tile. */
  relief: Float32Array;
}
const lands = new Map<string, Land>();
export interface Dims {
  w: number;
  h: number;
}

/**
 * Distance to the creek. The creek runs left to right with a point every 5 tiles from x = -4, so only the segments within
 * about 40 tiles across can be closest; anything further than that reads as 99 (no use of the distance cares beyond ~30).
 * Exact where it matters and an order of magnitude faster than measuring every segment, which the bigger map needs.
 */
function nearestCreek(creek: Pt[], x: number, y: number): number {
  const k0 = Math.max(0, Math.floor((x - 40 + 4) / 5) - 1), k1 = Math.min(creek.length - 2, Math.ceil((x + 40 + 4) / 5) + 1);
  let best = 99 * 99;
  for (let k = k0; k <= k1; k++) {
    const a = creek[k], b = creek[k + 1];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    let t = l2 ? ((x - a.x) * dx + (y - a.y) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = a.x + dx * t - x, ey = a.y + dy * t - y, d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/** How much the ground rises and falls: mountains are rugged, prairie and coast are gentle. */
const RELIEF_GAIN: Record<RegionId, number> = { parkland: 1, coast: 0.7, mountain: 1.6, plains: 0.5, desert: 0.9 };

/** The land for a seed: a creek crossing the map, ponds in hollows, and a smooth height field with valleys carved around them. */
export function landOf(seed: number, dims: Dims & { region?: RegionId } = CFG.grid): Land {
  const gain = RELIEF_GAIN[dims.region ?? 'parkland'];
  const key = `${seed}:${dims.w}x${dims.h}:${gain}`;
  const hit = lands.get(key);
  if (hit) return hit;
  const { w, h } = dims;
  const s = seed | 0;
  const creek: Pt[] = [];
  const base = h * (0.3 + 0.4 * hash2(s, 1, 5));
  const phase = hash2(s, 2, 5) * 6.28;
  const amp = 7 + hash2(s, 3, 5) * 5;
  for (let x = -4; x <= w + 4; x += 5) creek.push({ x, y: clamp(base + amp * Math.sin(x / 15 + phase) + (vnoise(x / 8, 3, s) - 0.5) * 8, 6, h - 7) });
  const ponds: Pond[] = [];
  const tries = [[0.16, 0.22], [0.5, 0.2], [0.82, 0.24], [0.2, 0.78], [0.55, 0.8], [0.84, 0.76], [0.38, 0.5]];
  for (let k = 0; k < tries.length && ponds.length < 3; k++) {
    const r = 3.2 + hash2(s, 10 + k, 6) * 2.6;
    for (let j = 0; j < 14; j++) {
      const x = clamp(w * tries[k][0] + (hash2(s, 20 + k * 20 + j, 7) - 0.5) * 18, 12, w - 13);
      const y = clamp(h * tries[k][1] + (hash2(s, 21 + k * 20 + j, 8) - 0.5) * 12, 10, h - 11);
      if (nearestCreek(creek, x, y) < r + 6) continue;
      if (ponds.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + r + 16)) continue;
      ponds.push({ x, y, r });
      break;
    }
  }
  // A bigger map gets more ponds, a proper lake, an orchard and a high meadow out in the land beyond the starting block,
  // and a trail linking them. The original size keeps exactly what it always had.
  const big = w * h > 240 * 160;
  const sites: Landmark[] = [];
  let trail: Pt[] = [];
  if (big) {
    const sx = w / 240, sy = h / 160;
    const inStart = (x: number, y: number) => x > w * 0.2 - 4 && x < w * 0.7 + 4 && y > h * 0.25 - 4 && y < h * 0.75 + 4;
    const spots = [[0.08, 0.12], [0.92, 0.12], [0.08, 0.88], [0.92, 0.88], [0.5, 0.08], [0.5, 0.92], [0.85, 0.5], [0.1, 0.5]];
    for (let k = 0; k < spots.length && ponds.length < 7; k++) {
      const r = 3.4 + hash2(s, 40 + k, 6) * 2.8;
      const x = clamp(w * spots[k][0] + (hash2(s, 41 + k, 7) - 0.5) * 20 * sx, 12, w - 13), y = clamp(h * spots[k][1] + (hash2(s, 42 + k, 8) - 0.5) * 14 * sy, 10, h - 11);
      if (nearestCreek(creek, x, y) < r + 6 || ponds.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + r + 16)) continue;
      ponds.push({ x, y, r });
    }
    // the three landmarks, each in a different corner region outside the start block
    const corners = [[0.12, 0.2], [0.86, 0.2], [0.12, 0.8], [0.86, 0.8]];
    const order = [0, 1, 2, 3].sort((a, b) => hash2(s, 70 + a, 3) - hash2(s, 70 + b, 3));
    const place = (id: Landmark['id'], name: string, blurb: string, r: number, k: number) => {
      const [fx, fy] = corners[order[k]];
      for (let j = 0; j < 20; j++) {
        const x = clamp(w * fx + (hash2(s, 80 + k * 20 + j, 9) - 0.5) * 30, r + 8, w - r - 9), y = clamp(h * fy + (hash2(s, 81 + k * 20 + j, 9) - 0.5) * 24, r + 8, h - r - 9);
        if (inStart(x, y) || nearestCreek(creek, x, y) < r + 4 || ponds.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + r + 6)) continue;
        sites.push({ id, name, x, y, r, blurb });
        return;
      }
    };
    const reg = dims.region ?? 'parkland';
    const N = { lake: { parkland: 'Heron Lake', coast: 'Saltwater Lagoon', mountain: 'Glacier Tarn', plains: 'Prairie Lake', desert: 'Palm Oasis' }, orchard: { parkland: 'Old Orchard', coast: 'Pine Grove', mountain: 'Larch Grove', plains: 'Old Orchard', desert: 'Date Grove' }, meadow: { parkland: 'High Meadow', coast: 'Lookout Bluff', mountain: 'Alpine Meadow', plains: 'Wildflower Rise', desert: 'Painted Flats' } };
    place('lake', N.lake[reg], 'A wide, still stretch of water. Holes along its shore are the most scenic on the property.', 10 + hash2(s, 75, 2) * 3, 0);
    place('orchard', N.orchard[reg], 'Trees in tidy rows around a sunny clearing: a ready-made setting for a memorable hole.', 9, 1);
    place('meadow', N.meadow[reg], 'Open, flower-strewn ground with long views.', 12, 2);
    const lake = sites.find((x) => x.id === 'lake');
    if (lake) ponds.push({ x: lake.x, y: lake.y, r: lake.r });
    // a trail from the edge of the starting block out to each landmark, gently winding
    const hub = { x: w * 0.45, y: h * 0.75 + 2 };
    for (const site of sites) {
      const pts: Pt[] = [];
      const n = Math.ceil(Math.hypot(site.x - hub.x, site.y - hub.y) / 4);
      const tx = site.id === 'lake' ? site.x + (site.x > hub.x ? -site.r - 2 : site.r + 2) : site.x, ty = site.y;
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const wob = Math.sin(t * Math.PI) * 10 * (vnoise(k / 3, site.x, s + 95) - 0.5);
        pts.push({ x: hub.x + (tx - hub.x) * t + wob, y: hub.y + (ty - hub.y) * t + wob * 0.6 });
      }
      trail = trail.concat(pts, [{ x: NaN, y: NaN }]);
    }
  }
  const relief = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 0.5 * vnoise(x / 30, y / 30, s) + 0.3 * vnoise(x / 13, y / 13, s + 1) + 0.2 * vnoise(x / 6, y / 6, s + 2);
      const d = nearestCreek(creek, x + 0.5, y + 0.5);
      v -= 0.34 * Math.exp(-Math.pow(d / 9, 2));
      for (const p of ponds) v -= 0.3 * Math.exp(-Math.pow(Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y) / (p.r * 2.1), 2));
      relief[y * w + x] = clamp((clamp(v * 1.35 + 0.1) - 0.5) * gain + 0.5);
    }
  const land = { creek, ponds, relief, sites, trail };
  lands.set(key, land);
  return land;
}

/** Height at a tile, 0 (valley floor) to 1 (ridge). Returns 0.5 for the classic course, which has no relief. */
export function reliefAt(seed: number, x: number, y: number, dims: Dims & { region?: RegionId } = CFG.grid): number {
  if (!seed) return 0.5;
  const { w, h } = dims;
  return landOf(seed, dims).relief[clamp(Math.floor(y), 0, h - 1) * w + clamp(Math.floor(x), 0, w - 1)];
}

/** A random-looking but repeatable land seed. */
export const newLandSeed = (n: number) => 1 + (Math.floor(Math.abs(n)) % 99991);

/** Untouched wilderness: no holes, no clubhouse, every tile ready to build on. */
export function createWilderness(landSeed: number, region: RegionId = 'parkland', dims: Dims = CFG.grid): World {
  const { w, h } = dims;
  const n = w * h;
  const s = landSeed;
  const land = landOf(s, { ...dims, region });
  const world: World = {
    w,
    h,
    terrain: new Uint8Array(n),
    cond: new Float32Array(n),
    tree: new Uint8Array(n),
    zone: new Uint8Array(n),
    holes: [],
    version: 1,
    region,
    parcels: new Uint8Array(parcelCols(dims) * parcelRows(dims)),
    dirty: new Set(),
    clubhouse: null,
    gate: { x: 0.5, y: h / 2 + 0.5 },
    landSeed: s,
    items: [],
  };
  // The original 240 x 160 map was owned outright; a bigger map starts with the middle block and the rest is for sale.
  if (w * h <= 240 * 160) world.parcels.fill(1);
  else {
    const b = startBlock(dims), cols = parcelCols(dims);
    for (let r = b.r0; r <= b.r1; r++) for (let c = b.c0; c <= b.c1; c++) world.parcels[r * cols + c] = 1;
  }
  // Coast: the sea fills the top or bottom edge (never the sides, so the entrance road always has land to leave by).
  const seaTop = hash2(s, 90, 3) < 0.5;
  const seaDepth = (x: number) => 18 + 12 * vnoise(x / 22, 4, s + 91) + 4 * vnoise(x / 6, 9, s + 92);
  const seaDist = (x: number, y: number) => (seaTop ? y + 0.5 : h - y - 0.5) - seaDepth(x);
  const desert = region === 'desert';
  const reg = REGIONS[region];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const relief = land.relief[i];
      const d = nearestCreek(land.creek, x + 0.5, y + 0.5);
      const wob = (vnoise(x / 2.5, y / 2.5, s + 40) - 0.5) * 1.1;
      // the desert creek is a dry wash; its ponds become oases
      let wet = !desert && d < 1.15 + wob * 0.8;
      for (const p of land.ponds) if (Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y) < p.r * (desert ? 1.35 : 1) * (1 + wob * 0.55)) wet = true;
      const sea = region === 'coast' ? seaDist(x, y) : 99;
      if (sea < wob * 1.2) wet = true;
      if (wet) {
        world.terrain[i] = T.WATER;
        world.cond[i] = 100;
        continue;
      }
      let shore = Math.min(desert ? 99 : d - 1.2, sea - 0.5);
      for (const q of land.ponds) shore = Math.min(shore, Math.hypot(x + 0.5 - q.x, y + 0.5 - q.y) - q.r * (desert ? 1.35 : 1));
      // Meadows gather on valley floors; ridges and slopes are forest.
      const valley = smooth(0.62, 0.34, relief);
      const open = clamp(0.1 + 0.6 * valley + 1.15 * (vnoise(x / 10, y / 10, s + 7) - 0.5));
      let p = (0.04 + 0.64 * (1 - open)) * Math.min(1.35, reg.treeDensity);
      let flowers = open > 0.6 && vnoise(x / 4.5, y / 4.5, s + 50) > 0.58;
      let natural: number = T.ROUGH;
      let dry = 0;
      if (region === 'parkland') p *= 0.8 - 0.3 * smooth(0.4, 0.7, vnoise(x / 24, y / 24, s + 60)); // big clearings
      else if (region === 'plains') p *= 0.25 + 1.6 * smooth(0.55, 0.78, vnoise(x / 15, y / 15, s + 61)); // a few groves in open grass
      else if (region === 'mountain') {
        p = Math.min(0.95, (0.32 + 0.8 * (1 - open)) * (0.85 + 0.5 * relief)) * (1 - 0.85 * smooth(0.82, 0.97, relief)); // dense pines up to a bare treeline
        flowers = false;
      } else if (region === 'coast') {
        // beach, then dunes of sand and scrub, then thin grass inland
        const dune = vnoise(x / 4, y / 5, s + 62) + 0.35 * vnoise(x / 2, y / 2, s + 63);
        if (sea < 3.2 + wob) natural = T.BUNKER;
        else if (sea < 30 && dune > 0.82 + sea * 0.01) natural = T.BUNKER;
        p *= 0.5 + 0.6 * smooth(0.3, 0.7, vnoise(x / 12, y / 12, s + 64));
        dry = sea < 30 ? 1 : 0;
        flowers = false;
      } else if (desert) {
        const dune = vnoise(x / 9, y / 7, s + 65) + 0.3 * vnoise(x / 3, y / 3, s + 66);
        const wash = nearestCreek(land.creek, x + 0.5, y + 0.5) < 1.6 + wob;
        if (wash || dune > 0.98) natural = T.BUNKER;
        // sparse scrub, with palms gathered around the oases
        p = 0.012 + 0.03 * (1 - open);
        if (shore < 6) p = Math.max(p, 0.55 - shore * 0.07);
        dry = 1;
        flowers = false;
      }
      if (!desert && shore < 2.2) p *= 0.45;
      const edge = Math.min(x, y, w - 1 - x, h - 1 - y);
      if (edge < 3 && !desert) p = Math.max(p, 0.9 - edge * 0.12);
      if (natural === T.BUNKER) {
        world.terrain[i] = T.BUNKER;
        world.cond[i] = 60;
        if (hash2(x, y, s + 23) < p * 0.12) world.tree[i] = 1;
        continue;
      }
      if (hash2(x, y, s + 21) < p) world.tree[i] = 1;
      world.cond[i] = flowers ? 24 + hash2(x, y, 3) * 14 : dry ? 30 + hash2(x, y, 1) * 14 : world.tree[i] ? 54 + hash2(x, y, 2) * 14 : 60 + hash2(x, y, 1) * 16;
    }
  if (land.sites.length) shapeLandmarks(world, land, s);
  computeZones(world);
  world.version++;
  return world;
}

/** The orchard's rows of trees, the meadow's open flowers, and the trail out to them (bigger maps only). */
function shapeLandmarks(world: World, land: Land, s: number) {
  const { w, h } = world;
  for (const site of land.sites) {
    if (site.id === 'lake') continue;
    for (let y = Math.floor(site.y - site.r - 2); y <= site.y + site.r + 2; y++)
      for (let x = Math.floor(site.x - site.r - 2); x <= site.x + site.r + 2; x++) {
        if (!inBounds(world, x, y)) continue;
        const i = idx(world, x, y), d = Math.hypot(x + 0.5 - site.x, y + 0.5 - site.y);
        if (d > site.r + (vnoise(x / 3, y / 3, s + 97) - 0.5) * 2 || world.terrain[i] === T.WATER) continue;
        world.terrain[i] = T.ROUGH;
        if (site.id === 'orchard') {
          // trees in tidy rows, three tiles apart, with mown grass between them
          world.tree[i] = x % 3 === 0 && y % 3 === 0 && d < site.r - 1 ? 1 : 0;
          world.cond[i] = 70 + hash2(x, y, 4) * 10;
        } else {
          world.tree[i] = 0;
          world.cond[i] = 26 + hash2(x, y, 5) * 12; // flowers
        }
      }
  }
  // the trail: one tile of path, with a footbridge where it crosses water
  let prev: Pt | null = null;
  for (const p of land.trail) {
    if (!Number.isFinite(p.x)) { prev = null; continue; }
    if (prev) {
      const n = Math.ceil(Math.hypot(p.x - prev.x, p.y - prev.y) * 2);
      for (let k = 0; k <= n; k++) {
        const x = Math.floor(prev.x + ((p.x - prev.x) * k) / n), y = Math.floor(prev.y + ((p.y - prev.y) * k) / n);
        if (!inBounds(world, x, y) || x < 2 || y < 2 || x > w - 3 || y > h - 3) continue;
        const i = idx(world, x, y);
        world.tree[i] = 0;
        world.terrain[i] = world.terrain[i] === T.WATER ? T.BRIDGE : T.PATH;
        world.cond[i] = 60;
      }
    }
    prev = p;
  }
}
/** The named places on this map (none on the original size). */
export const landmarksOf = (world: World): Landmark[] => (world.landSeed ? landOf(world.landSeed, world).sites : []);

// ---- Choosing the clubhouse spot ----

/** Tile rectangle the clubhouse lawn, plaza and entrance road occupy around a footprint's top-left corner. */
export const clubLot = (c: Pt, flip = false) => (flip ? { x0: c.x - 2, y0: c.y - 3, x1: c.x + 8, y1: c.y + 17 } : { x0: c.x - 3, y0: c.y - 2, x1: c.x + 17, y1: c.y + 8 });

/** Highest minus lowest ground under the building: valley sides are too steep to build on. */
export function slopeAt(world: World, c: Pt, flip = false): number {
  if (!world.landSeed) return 0;
  const { w: CW, h: CH } = clubDims(flip);
  let lo = 1;
  let hi = 0;
  for (const [dx, dy] of [[0, 0], [CW, 0], [0, CH], [CW, CH], [CW / 2, CH / 2]]) {
    const v = reliefAt(world.landSeed, c.x + dx, c.y + dy, world);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return hi - lo;
}

/** Why a clubhouse cannot stand with its top-left corner here, or null when it can. */
export function clubhouseProblem(world: World, c: Pt, flip = false): string | null {
  const lot = clubLot(c, flip);
  const { w: CW, h: CH } = clubDims(flip);
  if (lot.x0 < 1 || lot.y0 < 1 || lot.x1 > world.w - 2 || lot.y1 > world.h - 2) return 'Too close to the edge. The clubhouse needs room for its lawn, car park and road.';
  for (const [x, y] of [[c.x, c.y], [c.x + CW - 1, c.y], [c.x, c.y + CH - 1], [c.x + CW - 1, c.y + CH - 1]]) if (!isOwned(world, x, y)) return 'You do not own that land. Build on your own property, or buy the land first.';
  for (let y = c.y - 1; y <= c.y + CH; y++)
    for (let x = c.x - 1; x <= c.x + CW; x++) if (world.terrain[idx(world, x, y)] === T.WATER) return 'Too close to the water. Pick drier ground.';
  if (slopeAt(world, c, flip) > 0.2) return 'Too steep. Look for flatter ground on the valley floor.';
  return null;
}

/** Fairway, green and tee tiles the entrance road would run over, leaving toward the low edge and toward the high one. */
function roadHits(world: World, c: Pt, flip: boolean): { low: number; high: number } {
  const along = flip ? world.h : world.w, pos = flip ? c.y : c.x, lane = flip ? c.x + 6 : c.y + 6;
  const count = (a0: number, a1: number) => {
    let n = 0;
    for (let a = Math.max(0, a0); a <= Math.min(along - 1, a1); a++)
      for (let l = lane; l <= lane + 1; l++) {
        const x = flip ? l : a, y = flip ? a : l;
        if (!inBounds(world, x, y)) continue;
        const t = world.terrain[idx(world, x, y)];
        if (t === T.FAIRWAY || t === T.GREEN || t === T.TEE) n++;
      }
    return n;
  };
  return { low: count(0, pos + 19), high: count(pos - 3, along - 1) };
}
/** Why a first clubhouse cannot go here: as clubhouseProblem, and clear of any holes built before it, its road included. */
export function firstClubhouseProblem(world: World, c: Pt, flip = false): string | null {
  const why = clubhouseProblem(world, c, flip);
  if (why || !world.holes.length) return why;
  const lot = clubLot(c, flip);
  for (let y = lot.y0 - 1; y <= lot.y1 + 1; y++)
    for (let x = lot.x0 - 1; x <= lot.x1 + 1; x++) {
      if (!inBounds(world, x, y)) continue;
      const t = world.terrain[idx(world, x, y)];
      if (t === T.FAIRWAY || t === T.GREEN || t === T.TEE) return 'A hole is in the way. The clubhouse needs room for its lawn and car park.';
    }
  const road = roadHits(world, c, flip);
  if (road.low && road.high) return 'The entrance road would cross a hole. Try another spot, or turn the clubhouse.';
  return null;
}

/** The best-looking legal spot: open meadow, a view of water, and room for holes around it. Once there are holes, a short walk from the first tee. */
export function suggestClubhouse(world: World, flip = false): Pt | null {
  const tee = world.holes[0]?.tee;
  let best: Pt | null = null;
  let bestScore = -Infinity;
  for (let y = 3; y <= world.h - 10; y += 2)
    for (let x = 4; x <= world.w - 19; x += 2) {
      const c = { x, y };
      const dm = clubDims(flip);
      const walk = tee ? Math.hypot(x + dm.w / 2 - tee.x, y + dm.h / 2 - tee.y) : 0;
      if (walk > 60 || firstClubhouseProblem(world, c, flip)) continue;
      const lot = clubLot(c, flip);
      let trees = 0;
      for (let yy = lot.y0; yy <= lot.y1; yy++) for (let xx = lot.x0; xx <= lot.x1; xx++) if (world.tree[idx(world, xx, yy)] || world.terrain[idx(world, xx, yy)] === T.BUNKER) trees++;
      // a view of water: some within sight, but not right under the clubhouse
      let nearWater = 0;
      for (let ry = -24; ry <= 24 && !nearWater; ry += 4)
        for (let rx = -24; rx <= 24; rx += 4) {
          const d = Math.hypot(rx, ry);
          if (d < 8 || d > 24) continue;
          const xx = x + 3 + rx, yy = y + 2 + ry;
          if (inBounds(world, xx, yy) && world.terrain[idx(world, xx, yy)] === T.WATER) { nearWater = 12; break; }
        }
      // Holes will fan out from the clubhouse, so sitting near the middle of the map gives the most room.
      const middle = Math.hypot(x + 3.5 - world.w * 0.45, y + 2.5 - world.h * 0.5);
      const score = -trees - (tee ? Math.abs(walk - 14) * 3 : middle * 0.6) + nearWater - slopeAt(world, c, flip) * 60;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  return best;
}

/** The tiles the clubhouse, its forecourt paths and its entrance road cover, as laid out for an orientation (the road is chosen by the caller). */
function clubStamp(c: Pt, flip: boolean): { building: Pt[]; paths: Pt[] } {
  const at = (dx: number, dy: number): Pt => { const r = clubRel(flip, dx, dy); return { x: c.x + r.x, y: c.y + r.y }; };
  const building: Pt[] = [];
  for (let y = 0; y < CLUB_H; y++) for (let x = 0; x < CLUB_W; x++) building.push(at(x, y));
  const paths: Pt[] = [];
  for (let x = 8; x <= 16; x++) for (let y = 1; y <= 5; y++) paths.push(at(x, y));
  for (let y = 1; y <= 5; y++) paths.push(at(7, y));
  for (let x = -2; x <= 5; x++) paths.push(at(x, -1));
  for (let y = -1; y <= 5; y++) for (let x = -2; x <= -1; x++) paths.push(at(x, y));
  return { building, paths };
}

/** Build the clubhouse, its lawn, car park and an entrance road to the nearest edge. Free: it is the club's start. */
export function placeClubhouse(world: World, c: Pt, flip = false): string | null {
  const why = clubhouseProblem(world, c, flip);
  if (why) return why;
  const lot = clubLot(c, flip);
  const set = (x: number, y: number, t: number, cond: number) => {
    if (!inBounds(world, x, y)) return;
    const i = idx(world, x, y);
    world.terrain[i] = t;
    world.cond[i] = cond;
    world.tree[i] = 0;
    world.dirty.add(i);
  };
  // Clear the lawn: trees go, with a ragged edge so it looks mown rather than stamped.
  for (let y = lot.y0 - 1; y <= lot.y1 + 1; y++)
    for (let x = lot.x0 - 1; x <= lot.x1 + 1; x++) {
      if (!inBounds(world, x, y)) continue;
      const i = idx(world, x, y);
      const rim = x < lot.x0 || x > lot.x1 || y < lot.y0 || y > lot.y1;
      if (world.terrain[i] === T.WATER) continue;
      if (rim && hash2(x, y, 77) > 0.5) continue;
      world.tree[i] = 0;
      world.dirty.add(i);
      if (world.terrain[i] === T.ROUGH) world.cond[i] = Math.max(world.cond[i], 66);
    }
  const stamp = clubStamp(c, flip);
  for (const p of stamp.building) set(p.x, p.y, T.BUILDING, 100);
  for (const p of stamp.paths) set(p.x, p.y, T.PATH, 60);
  // The road leaves along the side with the least water to cross: along a row to the left or right edge, or (turned) along a column to the top or bottom.
  const along = flip ? world.h : world.w, pos = flip ? c.y : c.x, lane = flip ? c.x + 6 : c.y + 6;
  const isWater = (a: number, l: number) => (flip ? world.terrain[idx(world, l, a)] : world.terrain[idx(world, a, l)]) === T.WATER;
  const wet = (a0: number, a1: number) => {
    let n = 0;
    for (let a = a0; a <= a1; a++) for (let l = lane; l <= lane + 1; l++) if (inBounds(world, flip ? l : a, flip ? a : l) && isWater(a, l)) n++;
    return n;
  };
  const reach = flip ? 19 : 19;
  const low = wet(0, pos + reach < along ? pos + reach : along - 1);
  const high = wet(pos - 3, along - 1);
  // and never over a hole that is already there, if the other way is clear
  const holes = roadHits(world, c, flip);
  const goLow = low + pos * 0.02 + holes.low * 100 <= high + (along - pos) * 0.02 + holes.high * 100;
  const a0 = goLow ? 0 : pos - 3;
  const a1 = goLow ? Math.min(along - 1, pos + reach) : along - 1;
  for (let a = a0; a <= a1; a++) for (let l = lane; l <= lane + 1; l++) set(flip ? l : a, flip ? a : l, T.PATH, 60);
  world.gate = flip ? { x: lane + 0.5, y: goLow ? 0.5 : world.h - 0.5 } : { x: goLow ? 0.5 : world.w - 0.5, y: lane + 0.5 };
  world.clubhouse = { x: c.x, y: c.y };
  world.clubFlip = flip;
  computeZones(world);
  world.version++;
  return null;
}

/** Why the standing clubhouse cannot move to this corner and orientation, or null when it can. Anything of the player's in the way has to be moved first. */
export function relocateProblem(world: World, c: Pt, flip: boolean): string | null {
  const old = world.clubhouse;
  if (!old) return 'There is no clubhouse yet.';
  const why = clubhouseProblem(world, c, flip);
  if (why) return why;
  const lot = clubLot(c, flip);
  const mine = new Set<number>();
  const oldStamp = clubStamp(old, !!world.clubFlip);
  for (const p of [...oldStamp.building, ...oldStamp.paths]) if (inBounds(world, p.x, p.y)) mine.add(idx(world, p.x, p.y));
  const newStamp = clubStamp(c, flip);
  for (const p of newStamp.building) {
    if (!inBounds(world, p.x, p.y)) return 'Too close to the edge of the map.';
    const t = world.terrain[idx(world, p.x, p.y)];
    if (!mine.has(idx(world, p.x, p.y)) && t !== T.ROUGH && t !== T.PATH) return 'Something is built there. Pick open ground.';
  }
  for (let y = lot.y0; y <= lot.y1; y++)
    for (let x = lot.x0; x <= lot.x1; x++) {
      if (!inBounds(world, x, y)) continue;
      const t = world.terrain[idx(world, x, y)];
      if (t === T.FAIRWAY || t === T.GREEN || t === T.TEE || t === T.BUNKER || t === T.BRIDGE) return 'A hole is in the way. The clubhouse needs its lawn, car park and road clear.';
      if (world.items?.some((it) => x >= it.x && y >= it.y && x < it.x + (ITEMS[it.k].w ?? 1) && y < it.y + (ITEMS[it.k].h ?? 1))) return 'A building or object stands in the way. Move it first.';
    }
  return null;
}

/** Take the clubhouse and its grounds up and put them down at a new corner and orientation. Free. The old ground goes back to rough. */
export function relocateClubhouse(world: World, c: Pt, flip: boolean): string | null {
  const old = world.clubhouse;
  const why = relocateProblem(world, c, flip);
  if (why || !old) return why;
  const wasFlip = !!world.clubFlip;
  // the old forecourt, building and road back to ordinary rough
  const stamp = clubStamp(old, wasFlip);
  const back = (x: number, y: number) => {
    if (!inBounds(world, x, y)) return;
    const i = idx(world, x, y);
    world.terrain[i] = T.ROUGH;
    world.cond[i] = 66;
    world.dirty.add(i);
  };
  for (const p of [...stamp.building, ...stamp.paths]) back(p.x, p.y);
  // the old entrance road: its two lanes, from the gate to the grounds
  const lane = wasFlip ? old.x + 6 : old.y + 6;
  const len = wasFlip ? world.h : world.w, pos = wasFlip ? old.y : old.x;
  const wentLow = (wasFlip ? world.gate.y : world.gate.x) < len / 2;
  for (let a = wentLow ? 0 : pos - 3; a <= (wentLow ? Math.min(len - 1, pos + 19) : len - 1); a++)
    for (let l = lane; l <= lane + 1; l++) {
      const x = wasFlip ? l : a, y = wasFlip ? a : l;
      if (inBounds(world, x, y) && world.terrain[idx(world, x, y)] === T.PATH) back(x, y);
    }
  world.clubhouse = null;
  const bad = placeClubhouse(world, c, flip);
  if (bad) return bad;
  delete world.lots;
  reserveLots(world);
  return null;
}

// ---- A gentle first hole ----

/**
 * A short, dry, easy-to-build par 3 near the clubhouse for the tutorial to point at: a clear corridor with
 * no water or paving in the way, a pond to look at beside the green when there is one, and as few trees to cut as it can find.
 */
export function suggestFirstHole(world: World): { tee: Pt; cup: Pt } | null {
  const c = world.clubhouse;
  if (!c) return null;
  const door = { x: c.x + 3.5, y: c.y + 2.5 };
  const blocked = (x: number, y: number) => {
    if (!inBounds(world, x, y)) return true;
    const t = world.terrain[idx(world, x, y)];
    // the putting green and range lots stay clear, and so does any hole already there and land not owned
    return t === T.WATER || t === T.PATH || t === T.BUILDING || t === T.FAIRWAY || t === T.GREEN || t === T.TEE || t === T.BUNKER || world.zone[idx(world, x, y)] !== 0 || !isOwned(world, x, y) || lotKindAt(world, x, y) !== null;
  };
  let best: { tee: Pt; cup: Pt } | null = null;
  let bestScore = -Infinity;
  for (let ty = 5; ty < world.h - 5; ty += 2)
    for (let tx = 5; tx < world.w - 5; tx += 2) {
      const dd = Math.hypot(tx - door.x, ty - door.y);
      if (dd < 9 || dd > 20) continue;
      for (let a = 0; a < 24; a++) {
        const ang = (a / 24) * Math.PI * 2;
        const len = 15 + (a % 3);
        const cup = { x: Math.round(tx + Math.cos(ang) * len), y: Math.round(ty + Math.sin(ang) * len) };
        if (cup.x < 6 || cup.y < 6 || cup.x > world.w - 7 || cup.y > world.h - 7) continue;
        let ok = true;
        let trees = 0;
        for (let k = 0; k <= 30 && ok; k++) {
          const px = tx + ((cup.x - tx) * k) / 30;
          const py = ty + ((cup.y - ty) * k) / 30;
          for (let y = Math.floor(py - 3.4); y <= py + 3.4 && ok; y++)
            for (let x = Math.floor(px - 3.4); x <= px + 3.4; x++) {
              if (Math.hypot(x + 0.5 - px, y + 0.5 - py) > 3.4) continue;
              if (blocked(x, y)) {
                ok = false;
                break;
              }
              if (k % 3 === 0 && Math.hypot(x + 0.5 - px, y + 0.5 - py) <= 2.5 && (world.tree[idx(world, x, y)] || world.terrain[idx(world, x, y)] === T.BUNKER)) trees++;
            }
        }
        if (!ok) continue;
        let view = 0;
        for (let y = cup.y - 9; y <= cup.y + 9 && !view; y++)
          for (let x = cup.x - 9; x <= cup.x + 9; x++) {
            const d = Math.hypot(x - cup.x, y - cup.y);
            if (d >= 4.5 && d <= 9 && inBounds(world, x, y) && world.terrain[idx(world, x, y)] === T.WATER) {
              view = 1;
              break;
            }
          }
        const score = -trees * 0.25 + view * 10 - dd * 0.4;
        if (score > bestScore) {
          bestScore = score;
          best = { tee: { x: tx, y: ty }, cup };
        }
      }
    }
  return best;
}
