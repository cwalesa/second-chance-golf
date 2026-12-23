import { describe, expect, it } from 'vitest';
import { Game } from '../src/game';
import { STEPS, TUTORIAL_VERSION } from '../src/tutorial';
import { suggestHole } from '../src/layout';
import { EditPlan, FAIRWAY_HALF, planNewHole, shapeBends } from '../src/editing';
import { suggestClubhouse } from '../src/wilderness';
import { REGION_IDS, RegionId } from '../src/progression';
import { deserialize, serialize } from '../src/save';
import { Pt, T, holeBends } from '../src/terrain';

/** A stand-in for what the tutorial reads from the editor and the interface; the checks under test only touch the game and `mark`. */
const ctxFor = (g: Game) => ({ g, e: { proposal: null, tool: 'inspect', overlay: {} } as Record<string, any>, r: {} as never, ui: { tab: 'none' } as never, mark: {} as Record<string, unknown> });
const step = (id: string) => STEPS.find((s) => s.id === id)!;
/** Where the coach's glowing spots are for one lesson. */
function spots(c: ReturnType<typeof ctxFor>, par: number): { tee: Pt; cup: Pt } | null {
  const s = step(`p${par}-tee`);
  c.e = { ...c.e, tool: 'build', overlay: {} };
  const tee = s.hint!(c as never)?.tee;
  c.e.overlay = { buildTee: tee };
  const cup = s.hint!(c as never)?.cup;
  c.e = { ...c.e, tool: 'inspect', overlay: {} };
  return tee && cup ? { tee, cup } : null;
}
/** Do what the coach asks, on the spots it suggests. Returns what the three holes cost. */
function followLessons(g: Game): number[] {
  const c = ctxFor(g), paid: number[] = [];
  for (const par of [3, 4, 5]) {
    const at = spots(c, par);
    expect(at, `par ${par} has a suggested spot`).toBeTruthy();
    const id = g.nextHoleId(), { tee, cup } = at!;
    let plan: ReturnType<typeof planNewHole> = 'none';
    for (const side of par === 4 ? (['right', 'left'] as const) : ([null] as const)) {
      const bends = side ? shapeBends(g.world, tee, cup, side) : [];
      if (bends) plan = planNewHole(g.world, id, tee, cup, { par, bends, fw: par === 4 ? FAIRWAY_HALF.wide : undefined, rate: g.newHoleRate });
      if (typeof plan !== 'string') break;
    }
    if (typeof plan === 'string') throw new Error(`par ${par}: ${plan}`);
    paid.push(plan.cost);
    expect(g.commitEdit(plan).ok, `par ${par} is affordable`).toBe(true);
    expect(step(`p${par}-build`).check!(c as never)).toBe(true);
  }
  return paid;
}

describe('the design tutorial', () => {
  it('teaches a par 3, a par 4 and a par 5, then the clubhouse, then opening day', () => {
    const ids = STEPS.map((s) => s.id), at = (id: string) => ids.indexOf(id);
    expect(at('p3')).toBeGreaterThan(-1);
    expect(at('p3')).toBeLessThan(at('p4')); expect(at('p4')).toBeLessThan(at('p5')); expect(at('p5')).toBeLessThan(at('club')); expect(at('club')).toBeLessThan(at('finish'));
    expect(ids[ids.length - 1]).toBe('finish');
  });
  it('a new course is open land: no clubhouse, no holes, nothing running', () => {
    const g = new Game(undefined, 5);
    expect(g.world.clubhouse).toBeNull(); expect(g.world.holes).toEqual([]); expect(g.businessRunning).toBe(false); expect(g.tutorial.done).toBe(false);
  });
  it.each(REGION_IDS)('its suggested holes and clubhouse work on any land: %s', (region: RegionId) => {
    for (let seed = 1; seed <= 6; seed++) {
      const g = new Game(undefined, seed * 977, { region });
      const paid = followLessons(g), label = `${region} ${seed}`;
      if (process.env.SHOW) console.log(label, paid, 'left', Math.round(g.cash), 'walk', (() => { const f = !suggestClubhouse(g.world), c = suggestClubhouse(g.world, f)!, t = g.world.holes[0].tee; return Math.round(Math.hypot(c.x + 3 - t.x, c.y + 3 - t.y)); })());
      expect(g.cash, label).toBeGreaterThan(1500);
      expect(holeBends(g.world.holes[1]).length, label).toBeGreaterThan(0);
      const green = g.world.terrain.filter((t) => t === T.GREEN || t === T.TEE || t === T.FAIRWAY).length;
      const flip = !suggestClubhouse(g.world), spot = suggestClubhouse(g.world, flip);
      expect(spot, label).toBeTruthy();
      expect(g.buildClubhouse(spot!, flip), label).toBe(true);
      expect(g.world.terrain.filter((t) => t === T.GREEN || t === T.TEE || t === T.FAIRWAY).length, `${label}: clubhouse and road miss the holes`).toBe(green);
      expect(Math.hypot(spot!.x + 3 - g.world.holes[0].tee.x, spot!.y + 3 - g.world.holes[0].tee.y), label).toBeLessThan(45);
      expect(step('finish').action!(ctxFor(g) as never), label).toBe(true);
      expect(g.openHoles.length, label).toBe(3);
      expect(g.businessRunning).toBe(true);
    }
  }, 60000);
  it('holes are half price for the three lessons only', () => {
    const g = new Game(undefined, 977);
    expect(g.newHoleRate).toBe(0.5);
    followLessons(g);
    expect(g.newHoleRate).toBe(1);
    const h = new Game(undefined, 977); h.tutorial.done = true;
    expect(h.newHoleRate).toBe(1);
    const r = new Game(undefined, 977); r.tutorial.replay = true;
    expect(r.newHoleRate).toBe(1);
  });
  it('a clubhouse cannot go on a hole, nor its road across one', () => {
    const g = new Game(undefined, 977);
    followLessons(g);
    const h = g.world.holes[1];
    expect(g.buildClubhouse({ x: h.cup.x - 3, y: h.cup.y - 2 })).toBe(false);
    expect(g.world.clubhouse).toBeNull();
  });
  it('opening for business opens every hole that is ready', () => {
    const g = new Game(undefined, 1954);
    followLessons(g);
    expect(g.openForBusiness()).toBe(false); // still needs its clubhouse
    expect(g.openHoles).toHaveLength(0);
    g.buildClubhouse(suggestClubhouse(g.world)!);
    expect(g.openForBusiness()).toBe(true);
    expect(g.openHoles).toHaveLength(3);
  });
  it('skipping works too: any suggested hole, then a clubhouse, then open', () => {
    for (let seed = 1; seed <= 16; seed++) {
      const g = new Game(undefined, seed * 131, { region: REGION_IDS[seed % REGION_IDS.length] });
      g.tutorial.done = true;
      const s = suggestHole(g.world, 1, { seed, upright: seed % 2 === 0 })!;
      expect(g.commitEdit(planNewHole(g.world, 1, s.tee, s.cup, { bends: s.bends }) as EditPlan).ok, `seed ${seed}`).toBe(true);
      const flip = !suggestClubhouse(g.world);
      expect(g.buildClubhouse(suggestClubhouse(g.world, flip)!, flip), `seed ${seed}`).toBe(true);
      expect(g.validate(1).problems, `seed ${seed}`).toEqual([]);
      expect(g.openForBusiness(), `seed ${seed}`).toBe(true);
      expect(g.openHoles, `seed ${seed}`).toHaveLength(1);
    }
  }, 30000);
  it('a save partway through keeps its place; one from the old tutorial is simply finished with it', () => {
    const g = new Game(undefined, 5);
    g.tutorial.step = 4;
    expect(deserialize(serialize(g))!.game.tutorial).toMatchObject({ step: 4, done: false, v: TUTORIAL_VERSION });
    const old = JSON.parse(serialize(g)); old.tutorial = { step: 6, done: false, v: 3 }; old.ownerRecords = [{ day: 1, scores: [{ hole: 1, par: 4, strokes: 5 }] }];
    const back = deserialize(JSON.stringify(old))!.game;
    expect(back.tutorial.done).toBe(true);
    expect('ownerRecords' in back).toBe(false);
  });
  it('every step has an instruction, and the optional ones can be skipped to a real step', () => {
    const c = ctxFor(new Game(undefined, 5));
    for (const s of STEPS) {
      expect(s.short(c as never).length, s.id).toBeGreaterThan(5);
      if (s.skipTo) expect(STEPS.some((x) => x.id === s.skipTo), s.id).toBe(true);
    }
  });
});
