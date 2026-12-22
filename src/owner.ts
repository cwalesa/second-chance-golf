import { SwingMeter } from './swing';
import type { Game } from './game';
import { Pt, T, center, hash2, terrainAt, treeAt } from './terrain';
import { executeShot, lieAt, puttProbability, puttLeave, resolveShot, ShotResult } from './physics';
import { Rng } from './rng';
import { profile, saveProfile, golferLevel } from './profile';
import { Rival, playHole, rivalById } from './rivals';

export const CLUBS = {
  driver: { name: 'Driver', reach: 25 }, wood: { name: '3 wood', reach: 21 }, iron: { name: 'Iron', reach: 17 },
  short: { name: '9 iron', reach: 12 }, wedge: { name: 'Wedge', reach: 8 }, putter: { name: 'Putter', reach: 4 },
};
export type ClubId = keyof typeof CLUBS;
/** The tutorial's bag: four clubs are enough to learn with. */
export const FIRST_CLUBS: ClubId[] = ['driver', 'iron', 'wedge', 'putter'];

/** Ways to hit a full shot. `carry` and `roll` scale distance and run-out, `wind` how much the breeze moves it, `bow` how far it curves (tiles at full reach), `low` how much of the start of the flight trees can stop. */
export const SHAPES = {
  straight: { name: 'Straight', carry: 1, roll: 1, wind: 1, bow: 0, low: 1, spread: 1, apex: 1, tip: 'The stock shot.' },
  draw: { name: 'Draw', carry: 1, roll: 1.25, wind: 1, bow: -2.4, low: 1, spread: 1.12, apex: 0.95, tip: 'Starts right and curves back left. Round a tree or a corner.' },
  fade: { name: 'Fade', carry: 0.98, roll: 0.8, wind: 1, bow: 2.4, low: 1, spread: 1.12, apex: 1.05, tip: 'Starts left and curves back right. Lands softer.' },
  punch: { name: 'Punch', carry: 0.82, roll: 1.7, wind: 0.3, bow: 0, low: 1.2, spread: 0.9, apex: 0.4, tip: 'Low and running. Hardly feels the wind.' },
  high: { name: 'High', carry: 0.92, roll: 0.25, wind: 1.5, bow: 0, low: 0.25, spread: 1.08, apex: 1.55, tip: 'Up over trees and stops quickly. The wind gets hold of it.' },
} as const;
export type ShapeId = keyof typeof SHAPES;

export interface OwnerScore { hole: number; name: string; par: number; strokes: number; /** the rival's strokes, in a match */ vs?: number; }
export interface OwnerRecord { day: number; scores: OwnerScore[]; rival?: string; won?: boolean; }
export interface OwnerFlight { from: Pt; shot: ShotResult; t: number; holed: boolean; putt: boolean; /** seconds from strike to rest, and the share of it in the air */ dur: number; air: number; apex: number; /** sideways bow of the path in tiles, and the way the ball is heading */ bow: number; /** the curve of a putt, start to finish */ path?: Pt[] }
/** What a finished round amounted to, shown until the player leaves it. */
export interface RoundSummary { scores: OwnerScore[]; diff: number; xp: number; levelUp: boolean; record: boolean; rival: Rival | null; won: boolean | null; margin: string; prize: number }

const XP = { par: 10, birdie: 25, eagle: 60, ace: 150, bogey: 5, other: 2 };

/** A round of the player's own: practice, a full card, or a match with a rival. No guest income, wear, or simulation RNG is consumed. */
export class OwnerRound {
  swing = new SwingMeter();
  lastStrike = '';
  active = false;
  holeId = 0;
  ball: Pt = { x: 0, y: 0 };
  aim: Pt | null = null;
  club: ClubId = 'driver';
  shape: ShapeId = 'straight';
  strokes = 0;
  completed = false;
  scores: OwnerScore[] = [];
  route: number[] = [];
  flight: OwnerFlight | null = null;
  message = 'Tap the course to aim, then hit your shot.';
  /** The tutorial's round: the player aims every shot themselves and picks the club for the approach. No wind, no break, four clubs. */
  guided = false;
  /** Where the last shot finished, what it finished on, and how far was left: shown on the map for a few seconds. */
  landing: { at: Pt; lie: string; left: number; penalty: number; t: number } | null = null;
  /** Shots hit on this hole (penalties not counted), so a step can tell a new shot from an old one. */
  shots = 0;
  /** The breeze on this hole: a direction on the map and a speed in mph. */
  wind = { a: 0, mph: 0 };
  rival: Rival | null = null;
  /** Set when the last hole is finished, until the player closes the card. */
  summary: RoundSummary | null = null;
  /** The ball's recent path, for the tracer. */
  trail: { x: number; y: number; z: number }[] = [];
  /** When the current swing was struck (seconds of real time), so the figure on the map can follow through. */
  struckAt = 0;
  private xp = 0;
  private rng = new Rng(78391);
  private rivalRng = new Rng(4421);

  start(g: Game, all = false, guided = false, rivalId?: string) {
    const h = g.world.holes.find(h => h.id === g.selectedHole) ?? g.openHoles[0];
    if (!h) return;
    this.guided = guided;
    this.rival = rivalById(rivalId);
    this.summary = null; this.xp = 0;
    // each round of a day plays differently, and the same way if it is loaded again
    const seed = guided ? 78391 : 78391 + g.day * 613 + g.ownerRecords.length * 97 + (g.world.landSeed % 9973);
    this.rng = new Rng(seed); this.rivalRng = new Rng(seed + 5);
    this.active = true; this.scores = []; this.route = all || this.rival ? g.openHoles.map(h => h.id) : [h.id];
    if (this.rival) this.route = this.route.slice(0, 9);
    if (!this.route.length) this.route = [h.id];
    this.next(g);
  }
  next(g: Game): void {
    const id = this.route.shift();
    if (id === undefined) { this.stop(g); return; }
    const h = g.world.holes.find(h => h.id === id);
    if (!h) return this.next(g);
    this.swing.cancel(); this.lastStrike = ''; this.trail = [];
    this.holeId = id; this.ball = center(h.tee); this.strokes = 0; this.shots = 0; this.completed = false; this.flight = null; this.landing = null;
    this.shape = 'straight';
    this.wind = this.guided ? { a: 0, mph: 0 } : this.windFor(g, id);
    this.aim = this.guided ? null : center(h.cup); this.club = h.par === 3 ? (this.guided || Math.hypot(h.cup.x - h.tee.x, h.cup.y - h.tee.y) > 12 ? 'iron' : 'short') : 'driver'; this.message = 'Tap a landing spot. Pick a club, then hit.';
    if (!this.guided) this.suggestAim(g);
    g.selectedHole = id;
  }
  /** The breeze on a hole today: steady in direction through the day with a little swirl hole to hole, stronger by the sea and in storms. */
  private windFor(g: Game, hole: number) {
    const s = g.world.landSeed % 100003, wx = g.weather;
    const base = hash2(g.day, 7, s) * Math.PI * 2, swirl = (hash2(g.day, hole, s + 3) - 0.5) * 0.9;
    const mph = (2 + hash2(g.day, 11, s) * 10 + (hash2(hole, g.day, s + 9) - 0.5) * 4) * g.regionDef.wind * (wx === 'storm' ? 1.8 : wx === 'rain' ? 1.25 : wx === 'heat' ? 0.5 : 1);
    return { a: base + swirl, mph: Math.max(0, Math.round(mph)) };
  }
  /** The slope of a green under a putt: a fixed direction and strength for each hole, so greens can be learned. */
  slope(g: Game, hole = this.holeId): Pt {
    if (this.guided) return { x: 0, y: 0 };
    const s = g.world.landSeed % 100003, a = hash2(hole, 21, s) * Math.PI * 2, k = 0.35 + hash2(hole, 22, s) * 0.65;
    return { x: Math.cos(a) * k, y: Math.sin(a) * k };
  }
  /** Start this hole again from the tee (the tutorial's retry): the score so far is not kept. */
  restartHole(g: Game) {
    if (!this.active || this.rival) return;
    this.route.unshift(this.holeId);
    this.next(g);
  }
  /** Where the ball would land with the current aim and club, before any wind: along the aim line, no further than the club reaches. */
  landingPoint(g: Game): Pt | null {
    if (!this.aim) return null;
    const d = this.distance, k = d > 0 ? Math.min(1, this.reach(g) / d) : 0;
    return { x: this.ball.x + (this.aim.x - this.ball.x) * k, y: this.ball.y + (this.aim.y - this.ball.y) * k };
  }
  /** How far the breeze would carry a shot of this length off its landing spot, in tiles. */
  drift(dist: number): Pt {
    const k = (this.wind.mph / 10) * Math.pow(dist / 25, 1.3) * 1.7 * SHAPES[this.shape].wind;
    return { x: Math.cos(this.wind.a) * k, y: Math.sin(this.wind.a) * k };
  }
  /** The curve a putt of this aim would take: straight in the tutorial, bending with the slope otherwise. */
  puttPath(g: Game, aim = this.aim, off = 0, pace = 1): Pt[] {
    if (!aim) return [];
    const s = this.slope(g), dx = aim.x - this.ball.x, dy = aim.y - this.ball.y, a = Math.atan2(dy, dx) + off;
    // struck to run a foot and a half past where it is aimed, as a good putt is
    const d = (Math.min(Math.hypot(dx, dy), this.reach(g)) + 0.05) * pace;
    const out: Pt[] = [];
    for (let i = 0; i <= 32; i++) { const t = i / 32, r = d * t, b = 0.16 * Math.pow(r, 1.5); out.push({ x: this.ball.x + Math.cos(a) * r + s.x * b, y: this.ball.y + Math.sin(a) * r + s.y * b }); }
    return out;
  }
  /** The club that suits the shot left. */
  suggestedClub(g: Game): ClubId {
    const h = g.world.holes.find(x => x.id === this.holeId);
    if (!h) return 'iron';
    const lie = lieAt(g.world, this.ball.x, this.ball.y);
    const d = Math.hypot(h.cup.x + .5 - this.ball.x, h.cup.y + .5 - this.ball.y);
    if (lie.kind === 'green') return 'putter';
    if (this.guided) return d < 8 ? 'wedge' : 'iron';
    if (lie.kind === 'tee' && h.par > 3) return 'driver';
    const need = d / Math.max(0.3, lie.distF * g.regionDef.distance * this.powerF);
    return need <= 8 ? 'wedge' : need <= 12 ? 'short' : need <= 17 || lie.kind === 'rough' || lie.kind === 'bunker' ? 'iron' : 'wood';
  }
  /** Aim where a sensible golfer would: the pin when it can be reached, otherwise as far along the hole as the club goes. */
  suggestAim(g: Game) {
    const h = g.world.holes.find(x => x.id === this.holeId);
    if (!h) return;
    const cup = center(h.cup), R = this.reach(g);
    this.aim = cup;
    if (this.club === 'putter' || Math.hypot(cup.x - this.ball.x, cup.y - this.ball.y) <= R) return;
    // walk the hole's route from wherever the ball is and take the furthest point in reach
    const pts = [center(h.tee), ...((h.bends?.length ? h.bends : [h.bend]).map(center)), cup];
    let best: Pt | null = null, bestS = -1, s = 0, ballS = 0, ballD = Infinity;
    const walk = (f: (p: Pt, s: number) => void) => { s = 0; for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], L = Math.hypot(b.x - a.x, b.y - a.y); for (let t = 0; t < L; t += 0.5) f({ x: a.x + ((b.x - a.x) * t) / L, y: a.y + ((b.y - a.y) * t) / L }, s + t); s += L; } };
    walk((p, at) => { const d = Math.hypot(p.x - this.ball.x, p.y - this.ball.y); if (d < ballD) { ballD = d; ballS = at; } });
    walk((p, at) => { if (at > ballS && at > bestS && Math.hypot(p.x - this.ball.x, p.y - this.ball.y) <= R && terrainAt(g.world, p.x, p.y) !== T.WATER && !treeAt(g.world, p.x, p.y)) { bestS = at; best = p; } });
    if (best) this.aim = best;
  }
  /** Fine adjustment from the round panel: turn the aim, or move it nearer or further. */
  nudge(g: Game, turn: number, push = 0) {
    if (!this.aim || this.flight || this.completed) return;
    const p = this.landingPoint(g)!, putt = this.club === 'putter';
    const dx = p.x - this.ball.x, dy = p.y - this.ball.y, d = Math.hypot(dx, dy);
    const a = Math.atan2(dy, dx) + (turn * (putt ? 1 : 0.9) * Math.PI) / 180;
    const L = Math.max(0.05, d + push * (putt ? 0.034 : 0.5));
    this.aim = { x: this.ball.x + Math.cos(a) * L, y: this.ball.y + Math.sin(a) * L };
    this.swing.cancel();
  }
  pick(g: Game, club: ClubId) {
    if (this.flight || this.completed) return;
    this.club = club; this.swing.cancel();
    if (club === 'putter') this.shape = 'straight';
    if (!this.guided && this.shots === 0 && this.aim) this.suggestAim(g);
  }
  stop(g: Game) {
    if (this.scores.length && !this.guided && !this.summary) this.finish(g);
    if (this.scores.length) { const won = this.rival ? this.matchResult().won : undefined; g.ownerRecords.push({ day: g.day, scores: [...this.scores], ...(this.rival ? { rival: this.rival.id, won } : {}) }); g.ownerRecords = g.ownerRecords.slice(-12); g.dirtySave = true; }
    this.active = false; this.flight = null; this.swing.cancel(); this.rival = null; this.summary = null;
  }
  /** Holes won and lost so far in a match. */
  matchScore() { let up = 0; for (const s of this.scores) if (s.vs !== undefined) up += s.strokes < s.vs ? 1 : s.strokes > s.vs ? -1 : 0; return up; }
  private matchResult() {
    const up = this.matchScore(), left = this.route.length;
    return { won: up > 0, margin: up === 0 ? 'All square' : left ? `${Math.abs(up)} & ${left}` : `${Math.abs(up)} up` };
  }
  /** The match is over early once one side leads by more holes than are left. */
  get matchDecided() { return !!this.rival && Math.abs(this.matchScore()) > this.route.length; }
  /** Close the card: records, experience, and the result of a match. */
  finish(g: Game) {
    if (this.summary || !this.scores.length) return;
    const p = profile(), diff = this.scores.reduce((s, x) => s + x.strokes - x.par, 0);
    const before = golferLevel(p.golfer.xp);
    p.golfer.xp += this.xp; p.golf.rounds++;
    const full = this.scores.length >= 3;
    if (full) p.golf.diffs = [...p.golf.diffs, Math.round((diff * 180) / this.scores.length) / 10].slice(-20);
    // a course record needs the whole course as it stands
    const n = this.scores.length, old = g.ownerRecords.filter((r) => r.scores.length === n).map((r) => r.scores.reduce((s, x) => s + x.strokes - x.par, 0));
    const record = full && old.length > 0 && diff < Math.min(...old);
    let won: boolean | null = null, margin = '', prize = 0;
    if (this.rival) {
      const r = this.matchResult(); won = this.matchScore() === 0 ? null : r.won; margin = r.margin;
      if (r.won) {
        // the stake is paid once per club, so matches are never a way to farm money
        if (!g.ownerRecords.some((x) => x.rival === this.rival!.id && x.won)) { prize = this.rival.prize; if (!g.sandbox) g.earn('bonus', prize, `Match won against ${this.rival.name}`); g.prestige = Math.min(100, g.prestige + 2); }
        if (!p.rivals.includes(this.rival.id)) { p.rivals.push(this.rival.id); p.golfer.xp += 60; this.xp += 60; }
      }
    }
    saveProfile();
    this.summary = { scores: [...this.scores], diff, xp: this.xp, levelUp: golferLevel(p.golfer.xp) > before, record, rival: this.rival, won, margin, prize };
    g.onFeedback(won || record || this.summary.levelUp ? 'level' : 'reward');
  }
  get distance() { return this.aim ? Math.hypot(this.aim.x - this.ball.x, this.aim.y - this.ball.y) : 0; }
  private get powerF() { return this.guided ? 1 : 1 + profile().golfer.skills.power * 0.02; }
  reach(g: Game, club: ClubId = this.club) {
    const lie = lieAt(g.world, this.ball.x, this.ball.y);
    if (club === 'putter') return CLUBS.putter.reach;
    const rec = this.guided ? 0 : profile().golfer.skills.recovery;
    const lieF = lie.kind === 'rough' || lie.kind === 'bunker' ? lie.distF + (1 - lie.distF) * rec * 0.1 : lie.distF;
    // a driver off the deck, and long clubs from sand, lose more than a short iron does
    const long = this.guided ? 1 : club === 'driver' && lie.kind !== 'tee' ? 0.84 : (club === 'wood' || club === 'driver') && (lie.kind === 'bunker' || lie.kind === 'rough') ? 0.8 : 1;
    return CLUBS[club].reach * lieF * long * g.regionDef.distance * this.powerF * (this.guided ? 1 : SHAPES[this.shape].carry);
  }
  /** How wide the timing window is for this shot: sand and long rough make it tighter, a wedge is easier than a driver. */
  get window() {
    const c = this.club;
    return this.guided ? 1 : c === 'putter' ? 1.15 : c === 'wedge' ? 1.1 : c === 'driver' ? 0.88 : 1;
  }
  hit(g: Game, timingOffset = 0) {
    if (!this.active || this.completed || this.flight || !this.aim || this.distance < .01) return;
    const h = g.world.holes.find(h => h.id === this.holeId); if (!h) { this.stop(g); return; }
    const cup = center(h.cup), lie = lieAt(g.world, this.ball.x, this.ball.y);
    const miss = Math.min(1, Math.abs(timingOffset) / this.window);
    const side = Math.sign(timingOffset) * miss;
    this.lastStrike = miss < .12 ? 'Pure strike' : miss < .4 ? 'Solid contact' : timingOffset < 0 ? 'Early · pulled left' : 'Late · pushed right';
    const skills = profile().golfer.skills;
    // the tutorial forgives a mistimed strike; a round of your own asks for a better one
    const pull = this.guided || this.club === 'putter' ? .13 : .24;
    let d = Math.min(this.distance, this.reach(g)) * (1 - miss * (this.guided ? .12 : .22));
    const angle = Math.atan2(this.aim.y - this.ball.y, this.aim.x - this.ball.x) + side * pull;
    let holed = false, bow = 0, path: Pt[] | undefined;
    let shot: ShotResult;
    const putt = this.club === 'putter', sh = SHAPES[this.shape];
    if (putt && !this.guided) {
      // the ball runs where it is sent: the line, the slope and the pace decide it, not a die roll
      const rough = lie.kind === 'green' ? 1 : 0.55;
      path = this.puttPath(g, this.aim, side * .13 + this.rng.normal() * 0.012, rough * (1 - miss * 0.16 + this.rng.normal() * 0.03));
      const catchR = 0.03 + skills.touch * 0.006;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i], L = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
        const t = Math.max(0, Math.min(1, ((cup.x - a.x) * (b.x - a.x) + (cup.y - a.y) * (b.y - a.y)) / (L * L)));
        const near = Math.hypot(a.x + (b.x - a.x) * t - cup.x, a.y + (b.y - a.y) * t - cup.y);
        // a ball going much too fast runs over the edge of the cup
        const left = Math.hypot(path[32].x - cup.x, path[32].y - cup.y);
        if (near <= catchR * (left > 0.5 ? 0.45 : 1)) { holed = true; path = [...path.slice(0, i), cup]; break; }
      }
      let end = path[path.length - 1];
      // a putt never runs into water or off the property
      if (!holed) for (let i = path.length - 1; i > 0; i--) { const tt = terrainAt(g.world, path[i].x, path[i].y); if (tt !== T.WATER && tt !== -1 && tt !== T.BUILDING) { end = path[i]; path = path.slice(0, i + 1); break; } }
      shot = { air: end, end, kind: 'ok', penalty: 0 };
    } else if (putt && lie.kind === 'green') {
      const cupDist = Math.hypot(cup.x - this.ball.x, cup.y - this.ball.y);
      const aimedAtCup = Math.hypot(this.aim.x - cup.x, this.aim.y - cup.y) < .75;
      holed = aimedAtCup && cupDist <= this.reach(g) && this.rng.next() < puttProbability(cupDist * 30, 'skilled', lie.cond) * (1 - miss * .7);
      let end = { x: this.ball.x + Math.cos(angle) * d, y: this.ball.y + Math.sin(angle) * d };
      if (holed) end = cup;
      else if (aimedAtCup && cupDist <= this.reach(g)) { const a = this.rng.next() * Math.PI * 2, left = puttLeave(this.rng, cupDist * 30) / 30; end = { x: cup.x + Math.cos(a) * left, y: cup.y + Math.sin(a) * left }; }
      shot = { air: end, end, kind: 'ok', penalty: 0 };
    } else if (this.guided) {
      shot = executeShot(g.world, this.rng, 'skilled', this.ball, { angle, dist: d, aim: this.aim, directCarryTooLong: false });
      holed = shot.kind === 'ok' && Math.hypot(shot.end.x - cup.x, shot.end.y - cup.y) < .18;
    } else {
      const tough = lie.kind === 'rough' || lie.kind === 'bunker';
      const spread = 1.35 * (1 - skills.accuracy * 0.09) * sh.spread * (1 + (lie.dispF - 1) * (tough ? 1 - skills.recovery * 0.13 : 1)) * (0.7 + miss * 0.9);
      const a2 = angle + this.rng.normal() * 0.03 * spread;
      d = Math.max(0.3, d * (1 + this.rng.normal() * 0.03 * spread));
      const w = this.drift(d);
      const lx = this.ball.x + Math.cos(a2) * d + w.x, ly = this.ball.y + Math.sin(a2) * d + w.y;
      bow = sh.bow * Math.min(1, d / 22);
      // trees stop the low start of the flight, along the way the ball really leaves; a high shot clears all but the closest
      const blocked = this.lowTree(g, { x: lx, y: ly }, bow, Math.min(3, d * 0.3) * sh.low);
      if (blocked) shot = blocked;
      else {
        shot = resolveShot(g.world, this.ball, Math.atan2(ly - this.ball.y, lx - this.ball.x), Math.hypot(lx - this.ball.x, ly - this.ball.y), true);
        if (shot.kind === 'ok') {
          // spin: how much of the run-out this shot keeps
          const keep = Math.min(1, sh.roll) * (this.club === 'wedge' || this.club === 'short' ? 0.7 - skills.touch * 0.05 : 1);
          shot = { ...shot, end: { x: shot.air.x + (shot.end.x - shot.air.x) * keep, y: shot.air.y + (shot.end.y - shot.air.y) * keep } };
          // holed from the fairway: the run-out crosses the cup
          const ax = shot.end.x - shot.air.x, ay = shot.end.y - shot.air.y, L2 = ax * ax + ay * ay || 1e-9;
          const t = Math.max(0, Math.min(1, ((cup.x - shot.air.x) * ax + (cup.y - shot.air.y) * ay) / L2));
          if (Math.hypot(shot.air.x + ax * t - cup.x, shot.air.y + ay * t - cup.y) < 0.09) { holed = true; shot = { ...shot, end: cup }; }
        }
      }
      profile().golf.longest = Math.max(profile().golf.longest, Math.round(Math.hypot(shot.end.x - this.ball.x, shot.end.y - this.ball.y) * 10));
    }
    g.onFeedback(putt ? 'putt' : 'swing');
    this.strokes += 1 + shot.penalty;
    this.shots++;
    this.landing = null; this.trail = [];
    this.struckAt = typeof performance === 'undefined' ? 0 : performance.now() / 1000;
    const carry = Math.hypot(shot.air.x - this.ball.x, shot.air.y - this.ball.y);
    const roll = Math.hypot(shot.end.x - shot.air.x, shot.end.y - shot.air.y);
    // long shots hang, putts trickle; never longer than two seconds, so a round keeps moving
    const dur = putt ? Math.min(1.7, 0.6 + carry * 0.55) : Math.min(2, 0.75 + carry * 0.038 + roll * 0.12);
    this.flight = { from: { ...this.ball }, shot, t: 0, holed, putt, dur, air: putt ? 1 : shot.penalty ? 1 : Math.max(0.55, 1 - roll * 0.12), apex: putt ? 0 : (0.6 + carry * 0.17) * (this.guided ? 1 : sh.apex), bow, path };
    this.message = shot.penalty ? `${shot.kind === 'water' ? 'Water' : 'Out of bounds'}. One penalty stroke; drop included.` : shot.kind === 'tree' ? 'Into the trees.' : 'Ball in motion…';
  }
  /** The first tree the ball would meet in the low part of a curved flight, as a shot that stops there. */
  private lowTree(g: Game, land: Pt, bow: number, low: number): ShotResult | null {
    const D = Math.hypot(land.x - this.ball.x, land.y - this.ball.y);
    if (D < 1.2) return null;
    for (let s = 0.8; s <= low; s += 0.3) {
      const p = curveAt(this.ball, land, s / D, bow);
      if (!treeAt(g.world, p.x, p.y)) continue;
      const back = resolveShot(g.world, this.ball, Math.atan2(p.y - this.ball.y, p.x - this.ball.x), Math.max(0.3, s - 0.5), true);
      return { air: back.end, end: back.end, kind: 'tree', penalty: 0 };
    }
    return null;
  }
  /** Where the ball is on the map right now, and how high. */
  ballAt(): { x: number; y: number; z: number } {
    const f = this.flight;
    if (!f) return { ...this.ball, z: 0 };
    if (f.path) { const k = (1 - Math.pow(1 - f.t, 1.8)) * (f.path.length - 1), i = Math.min(f.path.length - 2, Math.floor(k)), u = k - i, a = f.path[i], b = f.path[i + 1]; return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: 0 }; }
    if (f.putt) { const k = 1 - Math.pow(1 - f.t, 1.8); return { x: f.from.x + (f.shot.end.x - f.from.x) * k, y: f.from.y + (f.shot.end.y - f.from.y) * k, z: 0 }; }
    if (f.t < f.air) { const k = f.t / f.air, p = curveAt(f.from, f.shot.air, k, f.bow); return { ...p, z: Math.sin(Math.pow(k, 0.85) * Math.PI) * f.apex }; }
    // two short hops, then a roll
    const k = (f.t - f.air) / Math.max(0.001, 1 - f.air), e = 1 - Math.pow(1 - k, 2);
    const hop = f.shot.penalty ? 0 : k < 0.35 ? Math.sin((k / 0.35) * Math.PI) * 0.45 : k < 0.6 ? Math.sin(((k - 0.35) / 0.25) * Math.PI) * 0.16 : 0;
    return { x: f.shot.air.x + (f.shot.end.x - f.shot.air.x) * e, y: f.shot.air.y + (f.shot.end.y - f.shot.air.y) * e, z: hop };
  }
  update(g: Game, dt: number) {
    if (!this.active) return;
    this.swing.update(dt);
    const h = g.world.holes.find(h => h.id === this.holeId);
    if (!h) { this.stop(g); return; }
    const f = this.flight; if (!f) return;
    const was = f.t;
    f.t = Math.min(1, f.t + dt / f.dur);
    this.trail.push(this.ballAt()); if (this.trail.length > 90) this.trail.shift();
    if (!f.putt && was < f.air && f.t >= f.air) g.onFeedback(f.shot.kind === 'water' ? 'splash' : f.shot.kind === 'tree' || f.shot.kind === 'treeLand' ? 'tree' : terrainAt(g.world, f.shot.air.x, f.shot.air.y) === T.BUNKER ? 'sand' : 'land');
    if (f.t < 1) return;
    this.ball = { ...f.shot.end }; this.flight = null;
    {
      const lie = lieAt(g.world, this.ball.x, this.ball.y);
      this.landing = { at: { ...this.ball }, lie: f.holed ? 'cup' : lie.kind, left: Math.round(Math.hypot(h.cup.x + .5 - this.ball.x, h.cup.y + .5 - this.ball.y) * 10), penalty: f.shot.penalty, t: performance.now() };
    }
    if (f.holed || this.strokes >= h.par + 5) this.holeDone(g, h, f.holed);
    else {
      const lie = lieAt(g.world, this.ball.x, this.ball.y);
      // guided: the putter is picked for the player on the green, but away from it they choose the club and aim themselves
      if (this.guided) { if (lie.kind === 'green') this.club = 'putter'; this.aim = null; }
      else { this.shape = 'straight'; this.club = this.suggestedClub(g); this.suggestAim(g); }
      const left = Math.hypot(h.cup.x + .5 - this.ball.x, h.cup.y + .5 - this.ball.y);
      if (!f.shot.penalty) this.message = lie.kind === 'green' ? `${Math.max(1, Math.round(left * 30))} feet to the hole.` : `${Math.round(left * 10)} yards to the pin. ${lie.kind}.`;
    }
  }
  private holeDone(g: Game, h: { id: number; name: string; par: number; tee: Pt; cup: Pt }, holed: boolean) {
    this.completed = true;
    g.onFeedback('cup');
    const score: OwnerScore = { hole: h.id, name: h.name, par: h.par, strokes: this.strokes };
    if (this.rival) score.vs = playHole(g.world, g.hole(h.id), this.rival.type, this.rival.skill, this.rivalRng);
    this.scores.push(score);
    const diff = this.strokes - h.par;
    this.message = holed ? `${this.strokes === 1 ? 'Hole in one' : diff === 0 ? 'Par' : diff === -1 ? 'Birdie' : diff === -2 ? 'Eagle' : diff < -2 ? 'Albatross' : '+' + diff}! Hole complete.` : 'Stroke limit reached. Score recorded.';
    if (!this.guided) {
      const p = profile().golf;
      p.holes++;
      if (holed) {
        if (this.strokes === 1) { p.aces++; this.xp += XP.ace; }
        else if (diff <= -2) { p.eagles++; this.xp += XP.eagle; }
        else if (diff === -1) { p.birdies++; this.xp += XP.birdie; }
        else if (diff === 0) { p.pars++; this.xp += XP.par; }
        else this.xp += diff === 1 ? XP.bogey : XP.other;
      }
      if (this.matchDecided || !this.route.length) this.finish(g);
    }
  }
}

/** A point on a flight that bows to one side and comes back to its landing spot. */
export function curveAt(a: Pt, b: Pt, t: number, bow: number): Pt {
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, s = Math.sin(t * Math.PI) * -bow;
  return { x: a.x + dx * t + (-dy / L) * s, y: a.y + dy * t + (dx / L) * s };
}
