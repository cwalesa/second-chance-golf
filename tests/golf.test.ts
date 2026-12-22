import { beforeEach, describe, expect, it } from 'vitest';
import { Game } from '../src/game';
import { autoCourse } from '../src/layout';
import { Rng } from '../src/rng';
import { RIVALS, playHole } from '../src/rivals';
import { profile, resetProfile, parseProfile, golferLevel, xpForLevel, trainSkill, handicap, skillPoints } from '../src/profile';
import { SHAPES } from '../src/owner';
import { center } from '../src/terrain';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
export const course = (() => { let g: Game | null = null; return () => { if (!g) { g = new Game(undefined, 5, { seed: 777 }); g.cash = 1e6; g.clubLevel = 1; autoCourse(g, [4, 3, 5, 4, 3, 4], 5); g.tutorial.done = true; } return g; }; })();

/** Play the current round out with timing errors of this size; `read` is how much of a putt's break the player allows for. */
export function playOut(g: Game, sd: number, read: number, rng: Rng) {
  const o = g.owner;
  let guard = 0;
  while (o.active && !o.summary && guard++ < 400) {
    if (o.completed) { o.next(g); continue; }
    if (o.club === 'putter' && o.aim) {
      const cup = center(g.hole(o.holeId).cup), sl = o.slope(g), b = 0.16 * Math.pow(Math.hypot(cup.x - o.ball.x, cup.y - o.ball.y), 1.5), e = { x: cup.x + sl.x * b, y: cup.y + sl.y * b };
      o.aim = { x: cup.x - (e.x - cup.x) * read, y: cup.y - (e.y - cup.y) * read };
    } else if (o.aim) { const l = o.landingPoint(g)!, d = o.drift(Math.hypot(l.x - o.ball.x, l.y - o.ball.y)); o.aim = { x: l.x - d.x * read, y: l.y - d.y * read }; }
    o.hit(g, Math.max(-1, Math.min(1, rng.normal() * sd)));
    o.update(g, 3);
  }
  if (!o.summary) throw new Error(JSON.stringify({ guard, a: o.active, c: o.completed, f: o.flight, club: o.club, aim: o.aim, ball: o.ball, s: o.strokes, sc: o.scores.length, r: o.route }));
  return o.summary;
}
beforeEach(() => resetProfile());

describe('a round of your own', () => {
  it('plays a full card, keeps the score and never touches the club\'s money, turf or luck', () => {
    const g = course(), cash = g.cash, rng = g.rng.state, wear = g.world.cond.slice();
    g.owner.start(g, true);
    const s = playOut(g, 0.2, 0.7, new Rng(1));
    expect(s.scores).toHaveLength(6);
    expect(s.diff).toBe(s.scores.reduce((a, x) => a + x.strokes - x.par, 0));
    g.owner.stop(g);
    expect(g.owner.active).toBe(false);
    expect(g.cash).toBe(cash); expect(g.rng.state).toBe(rng); expect(g.world.cond).toEqual(wear);
    expect(g.ownerRecords[g.ownerRecords.length - 1].scores).toHaveLength(6);
    expect(profile().golf.holes).toBe(6);
  });
  it('is harder for a poor strike than a good one, and rewards reading the greens', () => {
    const g = course();
    const avg = (sd: number, read: number) => { let t = 0; const n = 14; for (let i = 0; i < n; i++) { g.day = 6 + i; g.owner.start(g, true); t += playOut(g, sd, read, new Rng(i + 3)).diff; g.owner.stop(g); resetProfile(); } return t / n; };
    const good = avg(0.12, 1), ok = avg(0.28, 0.7), poor = avg(0.5, 0), blind = avg(0.12, 0);
    if (process.env.SHOW) { console.log('to par over 6 holes', { good, ok, poor, blind }); for (const r of RIVALS) { let t = 0; const q = new Rng(9); for (let i = 0; i < 40; i++) for (const h of g.openHoles) t += playHole(g.world, h, r.type, r.skill, q) - h.par; console.log(r.name, (t / 40).toFixed(1)); } }
    expect(good).toBeLessThan(ok); expect(ok).toBeLessThan(poor); expect(good).toBeLessThan(blind);
  });
  it('gives each shape its own flight: a draw bows left, a fade right, a punch stays under the wind', () => {
    expect(SHAPES.draw.bow).toBeLessThan(0); expect(SHAPES.fade.bow).toBeGreaterThan(0);
    const g = course(); g.owner.start(g); g.owner.wind = { a: 0, mph: 20 };
    const straight = g.owner.drift(20).x; g.owner.shape = 'punch';
    expect(g.owner.drift(20).x).toBeLessThan(straight * 0.5);
    g.owner.stop(g);
  });
  it('makes the ladder harder as it climbs', () => {
    const g = course(), score = (i: number) => { const q = new Rng(4); let t = 0; for (let k = 0; k < 40; k++) for (const h of g.openHoles) t += playHole(g.world, h, RIVALS[i].type, RIVALS[i].skill, q) - h.par; return t / 40; };
    const all = RIVALS.map((_, i) => score(i));
    for (let i = 1; i < all.length; i++) expect(all[i]).toBeLessThan(all[i - 1] + 0.35);
    expect(all[7]).toBeLessThan(all[0] - 4);
  });
  it('pays a rival\'s stake once per club', () => {
    const g = course();
    const win = () => { g.owner.start(g, true, false, 'walt'); g.owner.scores = [{ hole: 1, name: '', par: 4, strokes: 3, vs: 6 }]; g.owner.route = []; g.owner.finish(g); const p = g.owner.summary!.prize; g.owner.stop(g); return p; };
    expect(win()).toBe(400); expect(win()).toBe(0);
    expect(profile().rivals).toEqual(['walt']);
  });
});

describe('the player\'s profile', () => {
  it('turns experience into levels and skill points', () => {
    const p = profile(); p.golfer.xp = xpForLevel(4);
    expect(golferLevel()).toBe(4); expect(skillPoints()).toBe(3);
    expect(trainSkill('power')).toBe(true); expect(skillPoints()).toBe(2); expect(p.golfer.skills.power).toBe(1);
  });
  it('keeps what is sound in a damaged profile', () => {
    expect(parseProfile('not json').golfer.xp).toBe(0);
    const p = parseProfile(JSON.stringify({ golfer: { xp: 500, skills: { power: 99, touch: 'x' } }, rivals: ['walt', 3], golf: { diffs: [1, 'a', 4] } }));
    expect(p.golfer.xp).toBe(500); expect(p.golfer.skills.power).toBe(5); expect(p.golfer.skills.touch).toBe(0); expect(p.rivals).toEqual(['walt']); expect(p.golf.diffs).toEqual([1, 4]);
  });
  it('works out a handicap from the better half of recent rounds', () => {
    const p = profile(); expect(handicap(p)).toBeNull(); p.golf.diffs = [10, 20, 30, 40]; expect(handicap(p)).toBe(15);
  });
});
