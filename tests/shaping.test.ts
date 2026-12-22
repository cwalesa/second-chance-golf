// Designing by hand: reshaping a standing hole, ready-made shapes, fairway widths, and judging unbuilt work.
import { describe, expect, it } from 'vitest';
import { FAIRWAY_HALF, applyPlan, endpointProblem, fairwayHalf, planMoveCup, planMoveTee, planNewHole, planReshape, shapeBends, worldWith } from '../src/editing';
import type { EditPlan } from '../src/editing';
import { Game } from '../src/game';
import { deserialize, serialize } from '../src/save';
import { suggestHole } from '../src/layout';
import { createWilderness, suggestClubhouse } from '../src/wilderness';
import { Rng } from '../src/rng';
import { T, holeBends, holeYards, validateHole } from '../src/terrain';
import { run } from './helpers';
import { createTestCourse } from './fixtures/classic-course';

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

const open = () => {
  const g = new Game(createTestCourse());
  // plain owned ground, so only the shaping itself is under test
  g.world.terrain.fill(T.ROUGH); g.world.tree.fill(0); g.world.cond.fill(70); g.world.parcels.fill(1);
  g.world.holes = []; g.world.items = []; g.world.clubhouse = null; g.world.version++;
  g.cash = 200000;
  const plan = planNewHole(g.world, 1, { x: 30, y: 20 }, { x: 60, y: 28 }) as EditPlan;
  applyPlan(g.world, plan, 'do');
  return g;
};

const createWildernessWithClub = (seed: number) => { const g = new Game(createWilderness(seed)); g.buildClubhouse(suggestClubhouse(g.world)!); return g.world; };

describe('reshaping a hole', () => {
  it('moving one end alone costs what the single-purpose tools charge', () => {
    const g = open(), h = g.world.holes[0];
    expect((planReshape(g.world, h, { tee: { x: 27, y: 24 } }) as EditPlan).cost).toBe((planMoveTee(g.world, h, 27, 24) as EditPlan).cost);
    expect((planReshape(g.world, h, { cup: { x: 64, y: 31 } }) as EditPlan).cost).toBe((planMoveCup(g.world, h, 64, 31) as EditPlan).cost);
    expect(planReshape(g.world, h, {})).toBeNull();
    expect(planReshape(g.world, h, { cup: { x: 32, y: 21 } })).toContain('on top of each other');
  });
  it('any mix of moves leaves a playable hole, builds what was shown, and undoes cleanly', () => {
    const rng = new Rng(7);
    let tried = 0;
    for (let k = 0; k < 24; k++) {
      const g = open(), h = g.world.holes[0];
      const at = (x: number, y: number, r: number) => ({ x: Math.round(x + rng.range(-r, r)), y: Math.round(y + rng.range(-r, r)) });
      const plan = planReshape(g.world, h, { tee: at(30, 20, 6), cup: at(60, 28, 6), bends: rng.next() < 0.6 ? [at(46, 24, 7)] : [], fw: [FAIRWAY_HALF.narrow, FAIRWAY_HALF.normal, FAIRWAY_HALF.wide][Math.floor(rng.next() * 3)] });
      if (!plan || typeof plan === 'string') continue;
      tried++;
      const before = { t: g.world.terrain.slice(), hole: JSON.stringify(h) };
      const shown = worldWith(g.world, plan);
      expect(same(g.world.terrain, before.t)).toBe(true); // looking ahead changes nothing
      applyPlan(g.world, plan, 'do');
      expect(same(g.world.terrain, shown.terrain)).toBe(true);
      expect(validateHole(g.world, g.world.holes[0]).problems).toEqual([]);
      const cup = g.world.holes[0].cup;
      expect(g.world.terrain[cup.y * g.world.w + cup.x]).toBe(T.GREEN);
      expect(g.world.terrain.filter((t) => t === T.TEE).length).toBe(9);
      applyPlan(g.world, plan, 'undo');
      expect(same(g.world.terrain, before.t)).toBe(true);
      expect(JSON.parse(JSON.stringify(g.world.holes[0]))).toMatchObject({ tee: JSON.parse(before.hole).tee, cup: JSON.parse(before.hole).cup, par: JSON.parse(before.hole).par });
    }
    expect(tried).toBeGreaterThan(18);
  });
  it('width changes the ground both ways and is kept in the save', () => {
    const g = open(), h = g.world.holes[0];
    const fairway = () => g.world.terrain.filter((t) => t === T.FAIRWAY).length;
    const normal = fairway();
    applyPlan(g.world, planReshape(g.world, h, { fw: FAIRWAY_HALF.wide }) as EditPlan, 'do');
    const wide = fairway();
    applyPlan(g.world, planReshape(g.world, g.world.holes[0], { fw: FAIRWAY_HALF.narrow }) as EditPlan, 'do');
    expect(wide).toBeGreaterThan(normal * 1.25);
    expect(fairway()).toBeLessThan(normal * 0.85);
    expect(validateHole(g.world, g.world.holes[0]).ok).toBe(true);
    expect(fairwayHalf(g.world.holes[0])).toBe(FAIRWAY_HALF.narrow);
    expect(fairwayHalf(deserialize(serialize(g))!.game.world.holes[0])).toBe(FAIRWAY_HALF.narrow);
  });
  it('a dogleg left turns left from the tee, right turns right, and an S does both', () => {
    const g = open(), tee = { x: 30, y: 20 }, cup = { x: 62, y: 20 };
    const side = (p: { x: number; y: number }) => Math.sign((cup.x - tee.x) * (p.y - tee.y) - (cup.y - tee.y) * (p.x - tee.x)); // y runs down the map: left is negative
    expect(shapeBends(g.world, tee, cup, 'left')!.map(side)).toEqual([-1]);
    expect(shapeBends(g.world, tee, cup, 'right')!.map(side)).toEqual([1]);
    expect(shapeBends(g.world, tee, cup, 's')!.map(side)).toEqual([-1, 1]);
    const h = planNewHole(g.world, 2, { x: 30, y: 34 }, { x: 62, y: 34 }, { bends: shapeBends(g.world, { x: 30, y: 34 }, { x: 62, y: 34 }, 'left')! }) as EditPlan;
    expect(holeBends(h.newHole!).length).toBe(1);
    expect(holeYards(h.newHole!)).toBeGreaterThan(320);
    expect(endpointProblem(g.world, { x: 30, y: 20 }, 'tee', 1)).toBeNull();
  });
  it('suggests holes that can be built and opened on wild land, one after another, and a fresh idea each time', () => {
    for (const seed of [11, 22, 33]) {
      const g = new Game(createWilderness(seed));
      g.buildClubhouse(suggestClubhouse(g.world)!);
      g.cash = 1e6;
      const pars: number[] = [];
      for (let k = 0; k < 4; k++) {
        const f = suggestHole(g.world, 50 + k, { seed: k });
        if (!f) break; // the starting land can fill up
        const plan = planNewHole(g.world, 50 + k, f.tee, f.cup, { bends: f.bends }) as EditPlan;
        applyPlan(g.world, plan, 'do');
        const h = g.world.holes.find((x) => x.id === 50 + k)!;
        expect(validateHole(g.world, h).problems).toEqual([]);
        pars.push(h.par);
      }
      expect(pars.length, `land ${seed}: ${pars}`).toBeGreaterThanOrEqual(3);
      expect(new Set(pars).size).toBeGreaterThan(1);
      const a = suggestHole(createWildernessWithClub(seed), 2, { seed: 0 }), b = suggestHole(createWildernessWithClub(seed), 2, { seed: 1 });
      expect(a && b && JSON.stringify(a) !== JSON.stringify(b)).toBe(true);
    }
  });
  it('a hole drawn across a river at any angle can open and golfers finish it; a lake is still too far', () => {
    let river = 0, done = 0, sent = 0;
    for (const deg of [0, 17, 35, 50, 73, 90, 110, 140]) {
      const g = open(), w = g.world;
      w.holes = [];
      const a = (deg / 180) * Math.PI, c = { x: 55, y: 45 }, dir = { x: Math.cos(a), y: Math.sin(a) };
      const water = (half: number) => { for (let y = 0; y < w.h; y++) for (let x = 0; x < w.w; x++) if (Math.abs((x - c.x) * -Math.sin(0.6) + (y - c.y) * Math.cos(0.6)) < half) w.terrain[y * w.w + x] = T.WATER; };
      w.terrain.fill(T.ROUGH);
      water(2.5);
      if (Math.abs(dir.x * -Math.sin(0.6) + dir.y * Math.cos(0.6)) < 0.45) continue; // running along the river, not across it
      const tee = { x: Math.round(c.x - dir.x * 13), y: Math.round(c.y - dir.y * 13) }, cup = { x: Math.round(c.x + dir.x * 13), y: Math.round(c.y + dir.y * 13) };
      const plan = planNewHole(w, 1, tee, cup) as EditPlan;
      expect(typeof plan).toBe('object');
      river++;
      applyPlan(w, plan, 'do');
      const v = validateHole(w, w.holes[0]);
      expect(v.problems.filter((p) => p.includes('does not reach')), `${deg} degrees`).toEqual([]);
      // a bridge lets golfers walk across
      for (let k = -9; k <= 9; k++) for (let q = 0; q < 2; q++) { const x = Math.round(c.x + dir.x * k) + q, y = Math.round(c.y + dir.y * k); if (w.terrain[y * w.w + x] === T.WATER) w.terrain[y * w.w + x] = T.BRIDGE; }
      w.version++; w.layout = (w.layout ?? 0) + 1;
      expect(g.openHole(1).problems).toEqual([]);
      g.sendTestGolfers(1); sent += g.sim.golfers.length;
      const before = w.holes[0].stats.rounds;
      run(g, 260);
      done += w.holes[0].stats.rounds - before - w.holes[0].stats.picked;
      w.terrain.fill(T.ROUGH); w.holes = [];
      water(12);
      const far = planNewHole(w, 1, { x: Math.round(c.x - dir.x * 30), y: Math.round(c.y - dir.y * 30) }, { x: Math.round(c.x + dir.x * 30), y: Math.round(c.y + dir.y * 30) });
      if (typeof far !== 'string') { applyPlan(w, far, 'do'); expect(validateHole(w, w.holes[0]).ok).toBe(false); }
    }
    expect(river).toBeGreaterThan(3);
    expect(sent).toBeGreaterThan(0);
    expect(done / sent, `${done} of ${sent} finished`).toBeGreaterThan(0.6);
  });
});
