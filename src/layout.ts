// Lay out a real course on blank land the way a player would (clubhouse, then holes of a chosen par mix, each tee near the
// previous green), open the holes, and place buildings on clear ground near the clubhouse. Challenges that start on a course
// already standing are built with this, as are the courses the tests, browser checks and balance runs play.
import type { Game } from './game';
import { FAIRWAY_HALF, endpointProblem, planNewHole, shapeBends, worldWith } from './editing';
import { suggestClubhouse } from './wilderness';
import { Pt, T, World, center, holePath, idx, inBounds, isOwned, polyDist, validateHole } from './terrain';
import { Rng } from './rng';
import { ITEMS, ItemKind, buildingProblem, toggleItem } from './items';

const LEN: Record<number, [number, number]> = { 3: [15, 21], 4: [30, 40], 5: [46, 54] };

/** Add one hole of this par, close to the last green. Returns its cost, or null if no spot worked. */
export function addHole(g: Game, par: number, rng: Rng, bend = false): number | null {
  const holes = g.world.holes;
  const club = g.world.clubhouse!;
  const from = holes.length ? holes[holes.length - 1].cup : { x: club.x + 3, y: club.y + 3 };
  for (let attempt = 0; attempt < 5; attempt++) {
    let best: { plan: Exclude<ReturnType<typeof planNewHole>, string>; score: number } | null = null;
    for (let k = 0; k < 400; k++) {
      const r = 4 + rng.next() * 14, a0 = rng.next() * Math.PI * 2;
      const tee = { x: Math.round(from.x + Math.cos(a0) * r), y: Math.round(from.y + Math.sin(a0) * r) };
      const [lo, hi] = LEN[par];
      const L = lo + rng.next() * (hi - lo), a = rng.next() * Math.PI * 2;
      const cup = { x: Math.round(tee.x + Math.cos(a) * L), y: Math.round(tee.y + Math.sin(a) * L) };
      const bends = bend ? [{ x: Math.round((tee.x + cup.x) / 2 - Math.sin(a) * 6), y: Math.round((tee.y + cup.y) / 2 + Math.cos(a) * 6) }] : undefined;
      const plan = planNewHole(g.world, g.nextHoleId(), tee, cup, { par, bends });
      if (typeof plan === 'string') continue;
      let overlap = 0;
      for (const t of plan.tiles) if (t.before.t === T.FAIRWAY || t.before.t === T.BUNKER || t.before.t === T.WATER) overlap++;
      const path = holePath(plan.newHole!);
      let near = 0;
      for (const h of holes) { if (polyDist(h.cup.x, h.cup.y, path).d < 6) near += 10; if (polyDist(h.tee.x, h.tee.y, path).d < 6) near += 10; }
      if (club && polyDist(club.x + 3, club.y + 3, path).d < 8) near += 10;
      const score = overlap * 30 + near * 40 + r * 10;
      if (!best || score < best.score) best = { plan, score };
    }
    if (!best) continue;
    if (g.cash < best.plan.cost) g.cash = best.plan.cost + 1;
    if (!g.commitEdit(best.plan).ok) continue;
    const v = g.openHole(best.plan.newHole!.id);
    if (v.ok) return best.plan.cost;
    g.undo();
  }
  return null;
}

/** A clubhouse and a set of open holes. `cash` tops the account up so construction never fails a test. */
export function autoCourse(g: Game, pars: number[], seed = 1, cash = 400000): void {
  if (!g.world.clubhouse) g.buildClubhouse(suggestClubhouse(g.world)!);
  g.tutorial.done = true;
  g.cash = cash;
  const rng = new Rng(seed * 7 + 1);
  pars.forEach((p, i) => addHole(g, p, rng, i === 2));
  // building a later hole can touch an earlier one and close it for work: open everything that is ready
  for (const h of g.world.holes) if (!h.open && g.validate(h.id).ok) g.openHole(h.id);
  g.settings.open = true;
  g.settings.paused = false;
  g.designMode = false;
}

/** Put a building on the nearest clear ground to the clubhouse (or to a point). Returns its top-left tile or null. */
export function placeNear(g: Game, k: ItemKind, near?: { x: number; y: number }): { x: number; y: number } | null {
  const c = near ?? { x: g.world.clubhouse!.x + 3, y: g.world.clubhouse!.y + 3 };
  const d = ITEMS[k];
  if (g.cash < d.cost) g.cash = d.cost + 1;
  for (let r = 4; r < 40; r++)
    for (let a = 0; a < 24; a++) {
      const x = Math.round(c.x + Math.cos((a / 24) * Math.PI * 2) * r), y = Math.round(c.y + Math.sin((a / 24) * Math.PI * 2) * r);
      if (x < 2 || y < 2 || x + (d.w ?? 1) >= g.world.w - 2 || y + (d.h ?? 1) >= g.world.h - 2) continue;
      if (buildingProblem(g.world, x, y, k)) continue;
      // keep it out of the way of play: nothing of a hole's fairway within the footprint and a tile around it
      let clear = true;
      for (let yy = y - 1; yy <= y + (d.h ?? 1) && clear; yy++) for (let xx = x - 1; xx <= x + (d.w ?? 1); xx++) { const t = g.world.terrain[idx(g.world, xx, yy)]; if (t === T.FAIRWAY || t === T.GREEN || t === T.TEE) { clear = false; break; } }
      if (!clear) continue;
      if (toggleItem(g, { x, y }, k).ok) return { x, y };
    }
  return null;
}

/**
 * A good place for the next hole: clear of the other holes, a short walk from the last green (or the clubhouse), on mostly
 * dry ground and sure to open. Without a par it offers the one the course has least of. `tee` keeps a tee already placed.
 * Each `seed` gives another idea. Null when the land left has no room.
 */
export function suggestHole(world: World, id: number, opts: { par?: number; tee?: Pt | null; fw?: number; seed?: number; /** no bends: a plain line from tee to green */ straight?: boolean; /** where to look from when there is no hole yet */ from?: Pt; /** how much trees in the way count: they cost money to clear */ trees?: number; /** prefer holes that run up the screen, so a long one fits a phone held upright */ upright?: boolean } = {}): { tee: Pt; cup: Pt; bends: Pt[] } | null {
  const rng = new Rng(9176 + (opts.seed ?? 0) * 7919 + id * 131);
  const holes = world.holes, club = world.clubhouse;
  const from = holes.length ? holes[holes.length - 1].cup : club ? { x: club.x + 3, y: club.y + 3 } : opts.from ?? { x: world.w / 2, y: world.h / 2 };
  const have = (n: number) => holes.filter((h) => h.par === n).length;
  // a balanced card is mostly par 4s, with a par 3 and a par 5 for every two of them
  const par = opts.par ?? [4, 3, 5].sort((a, b) => have(a) / (a === 4 ? 2 : 1) - have(b) / (b === 4 ? 2 : 1))[0];
  const [lo, hi] = LEN[par];
  const paths = holes.map(holePath);
  const found: { tee: Pt; cup: Pt; bends: Pt[]; score: number }[] = [];
  for (let k = 0; k < 900; k++) {
    const r = 5 + rng.next() * (k < 450 ? 14 : 40), a0 = rng.next() * Math.PI * 2;
    const tee = opts.tee ?? { x: Math.round(from.x + Math.cos(a0) * r), y: Math.round(from.y + Math.sin(a0) * r) };
    const L = lo + rng.next() * (hi - lo), a = rng.next() * Math.PI * 2;
    const cup = { x: Math.round(tee.x + Math.cos(a) * L), y: Math.round(tee.y + Math.sin(a) * L) };
    if (endpointProblem(world, tee, 'tee') || endpointProblem(world, cup, 'green')) continue;
    const bends = par === 3 || opts.straight ? [] : shapeBends(world, tee, cup, (['straight', 'left', 'right', 's'] as const)[Math.floor(rng.next() * (par === 5 ? 4 : 3))]);
    if (!bends) continue;
    const route = [tee, ...bends, cup].map(center);
    // walk the route: other holes, water, buildings and wild land all count against it; trees only a little
    let bad = 0, wet = 0, trees = 0, n = 0;
    for (let q = 0; q + 1 < route.length && bad < 6; q++) {
      const A = route[q], B = route[q + 1], len = Math.hypot(B.x - A.x, B.y - A.y);
      for (let t = 0; t <= len; t++) {
        const x = Math.floor(A.x + ((B.x - A.x) * t) / len), y = Math.floor(A.y + ((B.y - A.y) * t) / len);
        n++;
        if (!inBounds(world, x, y) || !isOwned(world, x, y)) { bad += 3; continue; }
        const g = world.terrain[idx(world, x, y)];
        if (g === T.BUILDING || g === T.FAIRWAY || g === T.GREEN || g === T.TEE) bad += 2;
        if (g === T.WATER) wet++;
        if (world.tree[idx(world, x, y)]) trees++;
        if (t % 3 === 0) for (const p of paths) if (polyDist(x + 0.5, y + 0.5, p).d < 7) bad++;
      }
    }
    if (club && polyDist(club.x + 4, club.y + 3, route).d < 9) bad += 4;
    const walk = Math.hypot(tee.x - from.x, tee.y - from.y);
    // across the screen runs x - y; a hole of any length fits when that stays small
    const across = opts.upright ? Math.max(0, Math.abs(cup.x - cup.y - tee.x + tee.y) - 16) * 1.5 : 0;
    found.push({ tee, cup, bends, score: bad * 12 + wet * 5 + (trees / n) * (opts.trees ?? 6) + walk * 0.5 + across + rng.next() * 6 });
  }
  found.sort((a, b) => a.score - b.score);
  for (const f of found.slice(0, 10)) {
    if (f.score > 90) break;
    const plan = planNewHole(world, id, f.tee, f.cup, { par: opts.par, bends: f.bends, fw: opts.fw ?? FAIRWAY_HALF.normal });
    if (typeof plan === 'string') continue;
    const w = worldWith(world, plan), h = w.holes.find((x) => x.id === id)!;
    if (validateHole(w, h).ok) return { tee: f.tee, cup: f.cup, bends: f.bends };
  }
  return null;
}
