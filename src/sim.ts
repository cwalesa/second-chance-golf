import { CFG, GolferType } from './config';
import { Rng } from './rng';
import { Hole, Pt, T, World, center, clubSites, findPath, idx, inBounds } from './terrain';
import { ExecutedShot, ShotPlan, executeShot, isValidLie, lieAt, nearestValid, planShot, puttLeave, puttProbability } from './physics';

/** A golfer who has taken a cart out of the barn: from the first tee until the round is over. */
export const cartOut = (g: { cart?: number; phase: string }) => g.cart !== undefined && g.cart >= 0 && g.phase !== 'arrive' && g.phase !== 'leave';
/** Golfers who rode in this one: driving between shots (the cart rolls with them). */
export const cartDriving = (g: { cart?: number; phase: string }) => g.cart !== undefined && g.cart >= 0 && (g.phase === 'toTee' || g.phase === 'toBall' || g.phase === 'toExit');

/** Arriving and leaving golfers are in their car on the entrance road: from the gate to the forecourt, and back out again. */
export const inCar = (g: { phase: string; timer: number }) => (g.phase === 'arrive' && g.timer === 0) || (g.phase === 'leave' && g.timer === 1);
/** How much faster a car covers the road than a golfer on foot. */
const CAR_SPEED = 3;

export type Phase = 'arrive' | 'toTee' | 'queue' | 'toBall' | 'address' | 'swing' | 'flight' | 'holed' | 'toExit' | 'leave';

export interface Flight {
  from: Pt;
  air: Pt;
  end: Pt;
  t: number;
  tAir: number;
  tRoll: number;
  apex: number;
  putt: boolean;
  holed: boolean;
  shot: ExecutedShot | null;
  penalty: number;
}

export interface Fx {
  kind: 'splash' | 'sand' | 'divot' | 'cup' | 'leaf' | 'coin' | 'cheer';
  /** words for coin and cheer pops: "+$34", "Birdie!" */
  text?: string;
  x: number;
  y: number;
  t0: number;
}

export interface RoundStats {
  shots: number;
  rough: number;
  bunker: number;
  water: number;
  tree: number;
  condSum: number;
  condN: number;
  wait: number;
  picked: number;
  closedOnMe: number;
}
export interface HoleTrack {
  /** water balls, sand shots and seconds spent waiting on this hole (for the hole report) */
  water?: number;
  sand?: number;
  wait?: number;
  strokes: number;
  shots: number;
  rough: number;
  carryWarned: boolean;
  saidRough: boolean;
  saidGreen: boolean;
  start: number;
  fwyHit: boolean | null;
  onGreenAt: number | null;
}

export interface Golfer {
  id: number;
  name: string;
  type: GolferType;
  returning: boolean;
  speed: number;
  x: number;
  y: number;
  dir: number;
  walkT: number;
  /** Riding a rented cart (its trim colour), or absent. */
  cart?: number;
  /** Shirt colour for someone who is not an ordinary guest (a professional, say). Drawing only. */
  outfit?: string;
  /** Which way the golfer last moved on the ground, in radians; the cart points the same way. */
  heading?: number;
  phase: Phase;
  phaseTime: number;
  timer: number;
  route: number[];
  holeId: number;
  ball: Pt;
  ballZ: number;
  ballVisible: boolean;
  plan: ShotPlan | null;
  flight: Flight | null;
  swingT: number;
  /** A small, purely visual reaction to the last shot (a fist pump, a head shake). Never read by the simulation. */
  react?: { kind: 'good' | 'poor'; t0: number; v: number };
  /** Sim time of a small cheer on the way home (the first paying round). Drawing only. */
  cheer?: number;
  trail: Pt[];
  bubble: { text: string; t: number } | null;
  lastSay: number;
  stats: RoundStats;
  hs: HoleTrack;
  designSum: number;
  scorecard: { hole: number; par: number; strokes: number; water?: number; sand?: number }[];
  holesDone: number;
  parDone: number;
  strokesDone: number;
  fee: number;
  age: number;
  said: Set<string>;
  scoreFlash: { text: string; t: number } | null;
  path: Pt[] | null;
  pathGoal: Pt | null;
  // previous-step and render-interpolated positions (render only)
  px: number;
  py: number;
  pbx: number;
  pby: number;
  pbz: number;
  rx: number;
  ry: number;
  rbx: number;
  rby: number;
  rbz: number;
  event: boolean;
  /** Dispersion multiplier for this golfer: 1 is typical for the type; lessons bring a regular's below 1. */
  skill?: number;
  /** A recurring golfer the club tracks by name (see regulars.ts). */
  regId?: number;
  /** Who this golfer is beyond skill: a resort visitor, a junior from the academy, or a tournament competitor. */
  seg?: 'resort' | 'junior' | 'field';
  /** After the round: stop at the academy or the restaurant before leaving (a tile to walk to). */
  stopAt?: { x: number; y: number; what: 'lesson' | 'dine' } | null;
  /** A free test golfer sent by the owner to try the layout: no fee, no sales, no ratings. */
  test?: boolean;
  fairFee: number | null;
}

export interface RoundResult {
  designSum?: number;
  golferId: number;
  name: string;
  type: GolferType;
  holes: number;
  strokes: number;
  par: number;
  fee: number;
  stats: RoundStats;
  event: boolean;
  test?: boolean;
  holeIds?: number[];
  fairFee: number | null;
  skill?: number;
  regId?: number;
  seg?: Golfer['seg'];
  scorecard?: Golfer['scorecard'];
}
export interface GuestComment {
  t: number;
  name: string;
  type: GolferType;
  text: string;
  hole: number;
}
export interface SimHooks {
  onRound(r: RoundResult): string | void;
  onComment(c: GuestComment): void;
  onAce?(g: Golfer): void;
  /** every finished hole, with strokes against par (-1 birdie, -2 eagle) */
  onHoleOut?(g: Golfer, h: Hole, diff: number): void;
  onHole?(g: Golfer, h: Hole): number;
  /** a finished hole with what happened on it, for the hole's own recent record */
  onHoleDone?(g: Golfer, h: Hole, strokes: number, picked: boolean): void;
  /** a golfer reached the academy or restaurant after the round */
  onStop?(g: Golfer): void;
  onShot?(h: Hole, shot: ExecutedShot): void;
}

const FIRST = ['Avery', 'Bo', 'Casey', 'Dana', 'Eli', 'Farah', 'Gus', 'Hana', 'Ivo', 'June', 'Kai', 'Lena', 'Milo', 'Nora', 'Omar', 'Pia', 'Quinn', 'Ravi', 'Sam', 'Tess', 'Uma', 'Vic', 'Wren', 'Xavi', 'Yara', 'Zed', 'Marta', 'Doug', 'Ines', 'Walt', 'Greta', 'Hugo'];
const LAST = 'ABCDEFGHJKLMNPRSTW';

export function scoreName(diff: number, strokes: number): string {
  if (strokes === 1) return 'Hole in one!';
  if (diff <= -3) return 'Albatross';
  if (diff === -2) return 'Eagle';
  if (diff === -1) return 'Birdie';
  if (diff === 0) return 'Par';
  if (diff === 1) return 'Bogey';
  if (diff === 2) return 'Double';
  return `+${diff}`;
}

const PLAYING: Phase[] = ['toBall', 'address', 'swing', 'flight', 'holed'];
const isPlaying = (g: Golfer) => PLAYING.includes(g.phase);
const newStats = (): RoundStats => ({ shots: 0, rough: 0, bunker: 0, water: 0, tree: 0, condSum: 0, condN: 0, wait: 0, picked: 0, closedOnMe: 0 });
const newTrack = (now: number): HoleTrack => ({ water: 0, sand: 0, wait: 0, strokes: 0, shots: 0, rough: 0, carryWarned: false, saidRough: false, saidGreen: false, start: now, fwyHit: null, onGreenAt: null });

export class CourseSim {
  golfers: Golfer[] = [];
  fx: Fx[] = [];
  nextId = 1;
  now = 0;
  queues = new Map<number, number[]>();
  tee = new Map<number, { last: number; occupant: number }>();
  wearMult = 1;
  teeIntervalMult = 1;
  private wearDirty = false;
  private pathBudget = 2;
  private lastWearBump = 0;

  constructor(public world: World, public rng: Rng, public hooks: SimHooks) {}

  /** Spawn point, door and entry for wherever this course's clubhouse stands. */
  private get sites() {
    return clubSites(this.world);
  }

  private addFx(kind: Fx['kind'], x: number, y: number, text?: string) {
    this.fx.push({ kind, x, y, t0: this.now, text });
    if (this.fx.length > 80) this.fx.shift();
  }

  /** A floating word over the course: money coming in, or a cheer for a good score. */
  pop(kind: 'coin' | 'cheer', x: number, y: number, text: string) {
    this.addFx(kind, x, y, text);
  }

  hole(id: number): Hole | undefined {
    return this.world.holes.find((h) => h.id === id);
  }
  queueFor(id: number): number[] {
    let q = this.queues.get(id);
    if (!q) this.queues.set(id, (q = []));
    return q;
  }
  teeFor(id: number) {
    let t = this.tee.get(id);
    if (!t) this.tee.set(id, (t = { last: -999, occupant: 0 }));
    return t;
  }
  waitingAt(id: number): Golfer[] {
    return this.queueFor(id).map((gid) => this.golfers.find((g) => g.id === gid)!).filter(Boolean);
  }
  onHole(id: number): number {
    return this.golfers.filter((g) => g.holeId === id && isPlaying(g)).length;
  }
  /** Position where a golfer stands to wait in line at a hole's tee. */
  queueSlot(h: Hole, i: number): Pt {
    const tee = center(h.tee);
    const bend = center(h.bend);
    let bx = tee.x - bend.x;
    let by = tee.y - bend.y;
    const l = Math.hypot(bx, by) || 1;
    bx /= l;
    by /= l;
    const px = -by;
    const py = bx;
    const side = i % 2 === 0 ? 0.5 : -0.5;
    return { x: tee.x + bx * (2.4 + i * 0.9) + px * side, y: tee.y + by * (2.4 + i * 0.9) + py * side };
  }

  spawn(type: GolferType, fee: number, opts: { event?: boolean; fair?: number; test?: boolean; holes?: number[]; name?: string; skill?: number; regId?: number; seg?: Golfer['seg'] } = {}): Golfer | null {
    const open = this.world.holes.filter((h) => h.open && (!opts.holes || opts.holes.includes(h.id)));
    if (!open.length) return null;
    // start on the least busy open hole, then play the rest in order
    let startIdx = 0;
    let bestLoad = Infinity;
    open.forEach((h, i) => {
      const load = this.queueFor(h.id).length + this.onHole(h.id) * 0.8;
      if (load < bestLoad) {
        bestLoad = load;
        startIdx = i;
      }
    });
    const route = open.map((_, i) => open[(startIdx + i) % open.length].id);
    const g: Golfer = {
      id: this.nextId++,
      name: opts.name ?? `${this.rng.pick(FIRST)} ${this.rng.pick(LAST.split(''))}.`,
      type,
      returning: this.rng.next() < 0.4,
      speed: this.rng.range(0.9, 1.12),
      x: this.sites.spawn.x,
      y: this.sites.spawn.y,
      dir: 1,
      walkT: this.rng.next() * 6,
      phase: 'arrive',
      phaseTime: 0,
      timer: 0,
      route,
      holeId: 0,
      ball: { x: 0, y: 0 },
      ballZ: 0,
      ballVisible: false,
      plan: null,
      flight: null,
      swingT: 0,
      trail: [],
      bubble: null,
      lastSay: -99,
      stats: newStats(),
      hs: newTrack(this.now),
      designSum: 0,
      scorecard: [],
      holesDone: 0,
      parDone: 0,
      strokesDone: 0,
      fee,
      age: 0,
      said: new Set(),
      scoreFlash: null,
      path: null,
      pathGoal: null,
      px: this.sites.spawn.x,
      py: this.sites.spawn.y,
      pbx: 0,
      pby: 0,
      pbz: 0,
      rx: this.sites.spawn.x,
      ry: this.sites.spawn.y,
      rbx: 0,
      rby: 0,
      rbz: 0,
      event: !!opts.event,
      test: !!opts.test,
      fairFee: opts.fair ?? null,
      skill: opts.skill,
      regId: opts.regId,
      seg: opts.seg,
    };
    this.golfers.push(g);
    return g;
  }

  private setPhase(g: Golfer, p: Phase) {
    g.phase = p;
    g.phaseTime = 0;
    g.path = null;
    g.pathGoal = null;
  }

  say(g: Golfer, text: string, force = false) {
    if (!force && this.now - g.lastSay < 3.5) return;
    g.lastSay = this.now;
    g.bubble = { text, t: 3.6 };
    this.hooks.onComment({ t: this.now, name: g.name, type: g.type, text, hole: g.holeId });
  }
  private sayOnce(g: Golfer, key: string, text: string) {
    if (g.said.has(key)) return;
    g.said.add(key);
    this.say(g, text);
  }

  private walk(g: Golfer, tx: number, ty: number, dt: number): boolean {
    const direct = Math.hypot(tx - g.x, ty - g.y);
    let gx = tx;
    let gy = ty;
    if (direct > 2.5) {
      if (!g.pathGoal || Math.hypot(g.pathGoal.x - tx, g.pathGoal.y - ty) > 1.2) {
        // Planning a walk is the most expensive thing a golfer does. A few per step is plenty; anyone else waits a step (a thirtieth of a second) so a crowd never piles them into one frame.
        if (this.pathBudget <= 0) return false;
        this.pathBudget--;
        g.path = findPath(this.world, { x: g.x, y: g.y }, { x: tx, y: ty });
        g.pathGoal = { x: tx, y: ty };
        // Nobody wades: if the ball lies where no one can walk (an island, the far bank with no bridge), it is dropped on the near side
        if (!g.path && g.phase === 'toBall') this.dropUnreachable(g);
      }
      while (g.path && g.path.length > 1 && Math.hypot(g.path[0].x - g.x, g.path[0].y - g.y) < 0.35) g.path.shift();
      if (g.path && g.path.length) {
        gx = g.path[0].x;
        gy = g.path[0].y;
      }
    } else g.path = null;
    const dx = gx - g.x;
    const dy = gy - g.y;
    const d = Math.hypot(dx, dy);
    const underfoot = this.world.terrain[idx(this.world, Math.floor(g.x), Math.floor(g.y))];
    const onPath = underfoot === T.PATH || underfoot === T.BRIDGE;
    const step = CFG.golfers.walkSpeed * g.speed * dt * (onPath ? 1.3 : 1);
    if (d <= step || d < 0.05) {
      g.x = gx;
      g.y = gy;
      if (g.path && g.path.length > 1) {
        g.path.shift();
        return false;
      }
      return gx === tx && gy === ty;
    }
    g.x += (dx / d) * step;
    g.y += (dy / d) * step;
    if (Math.abs(dx) > 0.01) g.dir = dx > 0 ? 1 : -1;
    g.heading = Math.atan2(dy, dx);
    g.walkT += dt * 9;
    return false;
  }

  /** A ball nobody can walk to is unplayable: drop it, with a stroke, on the closest ground the golfer can reach. */
  private dropUnreachable(g: Golfer) {
    const w = this.world;
    const seen = new Uint8Array(w.w * w.h);
    const q: number[] = [];
    const si = idx(w, Math.floor(g.x), Math.floor(g.y));
    seen[si] = 1;
    q.push(si);
    let best = -1;
    let bd = Infinity;
    for (let head = 0; head < q.length; head++) {
      const i = q[head];
      const x = i % w.w;
      const y = (i - x) / w.w;
      if (isValidLie(w, x + 0.5, y + 0.5)) {
        const d = Math.hypot(x + 0.5 - g.ball.x, y + 0.5 - g.ball.y);
        if (d < bd) { bd = d; best = i; }
      }
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= w.w || ny >= w.h) continue;
          const ni = ny * w.w + nx;
          if (seen[ni]) continue;
          const t = w.terrain[ni];
          if (t === T.WATER || t === T.BUILDING) continue;
          seen[ni] = 1;
          q.push(ni);
        }
    }
    if (best < 0) return;
    g.ball = { x: (best % w.w) + 0.5, y: Math.floor(best / w.w) + 0.5 };
    g.hs.strokes += 1;
    g.stats.water++;
    g.path = null;
    g.pathGoal = null;
    this.say(g, 'No way to walk over there. Dropping on this side.');
  }

  /** Move on to the next open hole in the golfer's route, or head for the exit. */
  private startNextHole(g: Golfer) {
    g.flight = null;
    g.plan = null;
    g.ballVisible = false;
    while (g.route.length) {
      const h = this.hole(g.route[0]);
      if (h && h.open) {
        g.holeId = h.id;
        g.hs = newTrack(this.now);
        g.timer = 0;
        this.setPhase(g, 'toTee');
        g.said.delete('slowTee');
        return;
      }
      g.route.shift();
    }
    g.holeId = 0;
    this.setPhase(g, 'toExit');
  }

  private completeHole(g: Golfer, h: Hole, strokes: number, picked: boolean) {
    const diff = strokes - h.par;
    g.designSum += this.hooks.onHole?.(g, h) ?? 0;
    if (!g.test) this.hooks.onHoleDone?.(g, h, strokes, picked);
    g.scorecard.push({ hole: h.id, par: h.par, strokes, water: g.hs.water ?? 0, sand: g.hs.sand ?? 0 });
    g.holesDone++;
    g.parDone += h.par;
    g.strokesDone += strokes;
    h.stats.rounds++;
    if (!picked) {
      h.stats.girN++;
      if (g.hs.onGreenAt !== null && g.hs.onGreenAt <= h.par - 2) h.stats.gir++;
      if (h.par > 3 && g.hs.fwyHit !== null) {
        h.stats.fwyN++;
        if (g.hs.fwyHit) h.stats.fwy++;
      }
    }
    h.stats.strokes += strokes;
    h.stats.par += h.par;
    if (picked) {
      h.stats.picked++;
      g.stats.picked++;
    }
    if (g.hs.shots >= 4 && g.hs.rough / g.hs.shots >= 0.5 && !g.hs.saidRough) {
      g.hs.saidRough = true;
      this.say(g, 'Spent half the hole in the rough.', true);
    } else if (!picked && diff <= -1) this.say(g, diff <= -2 ? 'Eagle! Put that on the wall.' : 'Birdie! Thank you.');
    else if (!picked && diff >= 3) this.say(g, 'That hole got away from me.');
    g.scoreFlash = { text: picked ? 'Picked up' : scoreName(diff, strokes), t: 2.2 };
    g.route.shift();
    this.startNextHole(g);
  }

  private abandon(g: Golfer, h: Hole | undefined, why: 'closed' | 'cap') {
    const t = this.tee.get(g.holeId);
    if (t && t.occupant === g.id) t.occupant = 0;
    const q = this.queues.get(g.holeId);
    if (q) {
      const i = q.indexOf(g.id);
      if (i >= 0) q.splice(i, 1);
    }
    if (why === 'cap' && h) {
      this.say(g, 'Picking up. That is enough for me.', true);
      this.completeHole(g, h, h.par + CFG.holes.maxStrokesOverPar, true);
      return;
    }
    if (isPlaying(g) || g.phase === 'queue' || g.phase === 'toTee') {
      g.stats.closedOnMe++;
      this.say(g, 'They closed my hole. Moving on.', true);
    }
    g.route.shift();
    this.startNextHole(g);
  }

  closeHole(id: number) {
    const q = this.queues.get(id);
    if (q) q.length = 0;
    const t = this.tee.get(id);
    if (t) t.occupant = 0;
    for (const g of this.golfers) if (g.holeId === id && g.phase !== 'leave' && g.phase !== 'toExit') this.abandon(g, this.hole(id), 'closed');
    for (const g of this.golfers) g.route = g.route.filter((r) => r !== id || g.holeId === id);
  }

  /** With onlyTests, guests are frozen where they stand (the business is held), so only test golfers queue and tee off. */
  private manageTees(onlyTests = false) {
    for (const h of this.world.holes) {
      if (!h.open) continue;
      const q = this.queueFor(h.id);
      const t = this.teeFor(h.id);
      if (t.occupant) {
        const o = this.golfers.find((g) => g.id === t.occupant);
        if (!o || o.holeId !== h.id || !isPlaying(o)) t.occupant = 0;
      }
      const occupant = t.occupant ? this.golfers.find((g) => g.id === t.occupant) : undefined;
      if (!q.length || (t.occupant && (!onlyTests || occupant?.test))) continue;
      const qi = onlyTests ? q.findIndex((id) => this.golfers.find((x) => x.id === id)?.test) : 0;
      if (qi < 0) continue;
      const busy = onlyTests ? this.golfers.filter((x) => x.test && x.holeId === h.id && isPlaying(x)).length : this.onHole(h.id);
      if (this.now - t.last < CFG.holes.teeInterval * this.teeIntervalMult || busy >= CFG.holes.maxOnHole) continue;
      const g = this.golfers.find((x) => x.id === q[qi]);
      q.splice(qi, 1);
      if (!g) continue;
      if (!t.occupant) t.occupant = g.id;
      t.last = this.now;
      const c = center(h.tee);
      g.ball = { x: c.x + this.rng.range(-0.8, 0.8), y: c.y + this.rng.range(-0.8, 0.8) };
      g.ballVisible = true;
      g.stats.wait += g.phaseTime;
      g.hs.wait = (g.hs.wait ?? 0) + g.phaseTime;
      if (g.phaseTime > 28) this.sayOnce(g, 'slowTee', 'Backed up at the tee again.');
      else if (g.returning && h.reopenedAt >= 0 && this.now - h.reopenedAt < 900) this.sayOnce(g, 'reopen' + h.id, 'Good to see this hole open again.');
      this.setPhase(g, 'toBall');
    }
  }

  private wearAt(x: number, y: number, amount: number, by?: Golfer) {
    if (by?.test) return; // test golfers are free and leave no mark on the turf
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    if (!inBounds(this.world, tx, ty)) return;
    const i = idx(this.world, tx, ty);
    const t = this.world.terrain[i];
    if (t !== T.FAIRWAY && t !== T.TEE && t !== T.GREEN) return;
    this.world.cond[i] = Math.max(CFG.turf.floor, this.world.cond[i] - amount * this.wearMult);
    this.world.dirty.add(i);
    this.wearDirty = true;
  }

  /** The tee-box tiles around a ball on the tee: golfers tee up anywhere on the box, so it wears, and is judged, as a whole. */
  private teeBox(x: number, y: number): number[] {
    const out: number[] = [];
    const tx = Math.floor(x), ty = Math.floor(y);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) if (inBounds(this.world, tx + dx, ty + dy) && this.world.terrain[idx(this.world, tx + dx, ty + dy)] === T.TEE) out.push(idx(this.world, tx + dx, ty + dy));
    return out;
  }

  private launch(g: Golfer, h: Hole) {
    const world = this.world;
    const lie = lieAt(world, g.ball.x, g.ball.y);
    // On the tee the golfer's impression is of the whole box, not of the one tile at its centre (which every round would otherwise grind to dirt within days
    // while the panel still showed a healthy tee).
    const box = lie.kind === 'tee' ? this.teeBox(g.ball.x, g.ball.y) : [];
    if (box.length) lie.cond = box.reduce((s, i) => s + world.cond[i], 0) / box.length;
    const cup = center(h.cup);
    const toCup = Math.hypot(cup.x - g.ball.x, cup.y - g.ball.y);
    // The same on the green close to the hole: every round finishes on the cup's own tile, so the putting surface around the cup is
    // judged, and worn, together. Otherwise that one tile goes bare in a week and every golfer rates the whole course by it.
    const around: number[] = [];
    if (lie.kind === 'green' && toCup <= CFG.wear.cupRadius + 0.5) {
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const x = h.cup.x + dx, y = h.cup.y + dy;
          if (Math.hypot(dx, dy) <= CFG.wear.cupRadius && inBounds(world, x, y) && world.terrain[idx(world, x, y)] === T.GREEN) around.push(idx(world, x, y));
        }
      if (around.length) lie.cond = around.reduce((s, i) => s + world.cond[i], 0) / around.length;
    }
    g.stats.shots++;
    g.hs.shots++;
    if (lie.kind === 'rough') {
      g.stats.rough++;
      g.hs.rough++;
    } else if (lie.kind === 'bunker') {
      g.stats.bunker++;
      g.hs.rough++;
      g.hs.sand = (g.hs.sand ?? 0) + 1;
    }
    if (lie.kind !== 'bunker') {
      g.stats.condSum += lie.cond * (lie.kind === 'green' ? 1.5 : 1);
      g.stats.condN += lie.kind === 'green' ? 1.5 : 1;
    }
    if (lie.kind === 'green' && toCup < 6) {
      const feet = toCup * CFG.grid.feetPerTile;
      const holed = this.rng.next() < puttProbability(feet, g.type, lie.cond, g.skill ?? 1);
      let end = cup;
      if (!holed) {
        const left = puttLeave(this.rng, feet) / CFG.grid.feetPerTile;
        const a = this.rng.range(0, Math.PI * 2);
        end = { x: cup.x + Math.cos(a) * left, y: cup.y + Math.sin(a) * left };
        if (!isValidLie(world, end.x, end.y)) end = nearestValid(world, end.x, end.y);
      }
      g.flight = { from: { ...g.ball }, air: { ...g.ball }, end, t: 0, tAir: 0, tRoll: 0.4 + feet / 35, apex: 0, putt: true, holed, shot: null, penalty: 0 };
      // a putt from beside the hole shares its own wear across that area; a longer one marks the spot it was struck from
      if (around.length) for (const i of around) this.wearAt((i % world.w) + 0.5, Math.floor(i / world.w) + 0.5, CFG.wear.putt / around.length, g);
      else this.wearAt(g.ball.x, g.ball.y, CFG.wear.putt, g);
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) if (Math.hypot(dx, dy) <= CFG.wear.cupRadius) this.wearAt(cup.x + dx, cup.y + dy, CFG.wear.putt * CFG.wear.cupShare, g);
      if (!g.hs.saidGreen) {
        g.hs.saidGreen = true;
        if (g.returning && h.fixedGreenAt >= 0 && this.now - h.fixedGreenAt < 900 && lie.cond >= 60) this.say(g, 'Much better since you fixed the green.');
        else if (lie.cond < CFG.turf.wornBelow) this.say(g, 'These greens are bumpy. Hard to read.');
      }
      return;
    }
    const plan = g.plan ?? planShot(world, h, g.type, g.ball);
    const shot = executeShot(world, this.rng, g.type, g.ball, plan, g.skill ?? 1);
    this.addFx(lie.kind === 'bunker' ? 'sand' : 'divot', g.ball.x, g.ball.y);
    if (box.length) {
      // the same wear as before, shared across the box
      const w = this.world;
      for (const i of box) this.wearAt((i % w.w) + 0.5, Math.floor(i / w.w) + 0.5, CFG.wear.teeShot / box.length, g);
    } else this.wearAt(g.ball.x, g.ball.y, lie.kind === 'tee' ? CFG.wear.teeShot : CFG.wear.fairwayShot, g);
    if (lie.kind !== 'tee' && lie.kind !== 'bunker' && lie.cond < 35) this.sayOnce(g, 'dirt', 'Playing off bare dirt out here.');
    const dist = Math.hypot(shot.air.x - g.ball.x, shot.air.y - g.ball.y);
    g.flight = {
      from: { ...g.ball },
      air: shot.air,
      end: shot.end,
      t: 0,
      tAir: shot.kind === 'tree' ? 0.35 : 0.45 + dist * 0.055,
      tRoll: 0.15 + Math.hypot(shot.end.x - shot.air.x, shot.end.y - shot.air.y) * 0.25,
      apex: shot.kind === 'tree' ? 0.5 : Math.min(4, 0.18 * dist),
      putt: false,
      holed: false,
      shot,
      penalty: shot.penalty,
    };
  }

  private land(g: Golfer, h: Hole) {
    const f = g.flight!;
    g.flight = null;
    g.ball = { ...f.end };
    g.ballZ = 0;
    g.trail = [];
    const t = this.teeFor(h.id);
    if (t.occupant === g.id) t.occupant = 0;
    g.hs.strokes += 1 + f.penalty;
    const sh = f.shot;
    this.reactTo(g, h, f);
    if (sh) this.hooks.onShot?.(h, sh);
    if (!f.putt) {
      const kind = lieAt(this.world, f.end.x, f.end.y).kind;
      if (g.hs.shots === 1 && g.hs.fwyHit === null) g.hs.fwyHit = kind === 'fairway' || kind === 'green';
      if (kind === 'green' && g.hs.onGreenAt === null && f.penalty === 0) g.hs.onGreenAt = g.hs.strokes;
    }
    if (f.putt) {
      if (f.holed) return this.holeOut(g);
    } else if (sh) {
      const cup = center(h.cup);
      if (sh.kind === 'water') {
        this.addFx('splash', sh.air.x, sh.air.y);
        g.stats.water++;
        h.stats.water++;
        g.hs.water = (g.hs.water ?? 0) + 1;
        this.say(g, this.rng.pick(['Splash. That is a penalty stroke.', 'Into the water. One-stroke penalty.']));
      } else if (sh.kind === 'oob') this.say(g, 'Out of bounds. Hitting again.');
      else if (sh.kind === 'tree' || sh.kind === 'treeLand') {
        this.addFx('leaf', sh.air.x, sh.air.y);
        g.stats.tree++;
        this.say(g, 'Right into the trees.');
      } else if (sh.mishit) this.say(g, this.rng.pick(['Topped it.', 'Caught that thin.']));
      else if (lieAt(this.world, g.ball.x, g.ball.y).kind === 'bunker') {
        this.addFx('sand', g.ball.x, g.ball.y);
        this.say(g, 'Plugged in the sand again.');
      } else {
        const dc = Math.hypot(cup.x - g.ball.x, cup.y - g.ball.y);
        if (dc < 0.12 && lieAt(this.world, g.ball.x, g.ball.y).kind === 'green') return this.holeOut(g);
        if (dc < 0.45 && g.type !== 'beginner' && lieAt(this.world, g.ball.x, g.ball.y).kind === 'green') this.say(g, 'Nice one. That is close.');
      }
    }
    if (g.hs.strokes >= h.par + CFG.holes.maxStrokesOverPar) return this.abandon(g, h, 'cap');
    this.setPhase(g, 'toBall');
  }

  /**
   * Pick a small reaction to how the shot turned out. It only sets a cosmetic field: no random numbers are drawn and nothing
   * the simulation uses is touched, so scoring and pacing are exactly as before. Varied by golfer and stroke, and only sometimes.
   */
  private reactTo(g: Golfer, h: Hole, f: NonNullable<Golfer['flight']>) {
    const v = (Math.imul((g.id * 7919 + g.hs.strokes * 104729 + h.id * 31) | 0, 0x9e3779b1 | 0) >>> 0) / 4294967296;
    const cup = center(h.cup);
    const dc = Math.hypot(cup.x - f.end.x, cup.y - f.end.y);
    const onGreen = lieAt(this.world, f.end.x, f.end.y).kind === 'green';
    let kind: 'good' | 'poor' | null = null;
    if (f.putt) {
      if (!f.holed && dc < 0.3 && v < 0.7) kind = 'poor'; // lipped out or just missed
    } else if (f.shot) {
      const k = f.shot.kind;
      if (k === 'water' || k === 'oob') kind = 'poor';
      else if ((k === 'tree' || k === 'treeLand' || f.shot.mishit) && v < 0.75) kind = 'poor';
      else if (onGreen && dc < 1.5 && v < 0.6) kind = 'good';
    }
    g.react = kind ? { kind, t0: this.now, v } : undefined;
  }

  private holeOut(g: Golfer) {
    const h = this.hole(g.holeId)!;
    this.addFx('cup', h.cup.x + 0.5, h.cup.y + 0.5);
    if (g.hs.strokes === 1 && !g.test) this.hooks.onAce?.(g);
    this.hooks.onHoleOut?.(g, h, g.hs.strokes - h.par);
    g.ballVisible = false;
    g.scoreFlash = { text: scoreName(g.hs.strokes - h.par, g.hs.strokes), t: 2.2 };
    g.timer = 1.2;
    this.setPhase(g, 'holed');
  }

  private finishRound(g: Golfer) {
    const farewell = this.hooks.onRound({
      designSum: g.designSum,
      golferId: g.id,
      name: g.name,
      type: g.type,
      holes: g.holesDone,
      strokes: g.strokesDone,
      par: g.parDone,
      fee: g.fee,
      stats: g.stats,
      event: g.event,
      test: g.test,
      holeIds: g.scorecard.map((c) => c.hole),
      fairFee: g.fairFee,
      skill: g.skill,
      regId: g.regId,
      seg: g.seg,
      scorecard: g.scorecard,
    });
    if (farewell) this.say(g, farewell, true);
    this.setPhase(g, 'leave');
  }

  /** onlyTests: the business is held, so guests already on the course stay frozen and only test golfers move. */
  update(dt: number, onlyTests = false) {
    this.pathBudget = 2;
    this.now += dt;
    while (this.fx.length && this.now - this.fx[0].t0 > 2.8) this.fx.shift();
    this.manageTees(onlyTests);
    for (const g of this.golfers) {
      if (onlyTests && !g.test) continue;
      g.px = g.x;
      g.py = g.y;
      g.pbx = g.ball.x;
      g.pby = g.ball.y;
      g.pbz = g.ballZ;
      g.age += dt;
      g.phaseTime += dt;
      if (g.bubble && (g.bubble.t -= dt) <= 0) g.bubble = null;
      if (g.scoreFlash && (g.scoreFlash.t -= dt) <= 0) g.scoreFlash = null;
      this.updateGolfer(g, dt);
    }
    // golfers that left
    if (this.golfers.some((g) => g.phase === 'leave' && g.x === this.sites.spawn.x && g.y === this.sites.spawn.y)) this.golfers = this.golfers.filter((g) => !(g.phase === 'leave' && g.x === this.sites.spawn.x && g.y === this.sites.spawn.y));
    if (this.wearDirty && this.now - this.lastWearBump > 1) {
      this.world.version++;
      this.world.wearBumps = (this.world.wearBumps ?? 0) + 1;
      this.wearDirty = false;
      this.lastWearBump = this.now;
    }
  }

  private updateGolfer(g: Golfer, dt: number) {
    const h = this.hole(g.holeId);
    switch (g.phase) {
      case 'arrive':
        if (g.timer === 0) {
          if (this.walk(g, this.sites.entry.x, this.sites.entry.y, dt * CAR_SPEED) || g.phaseTime > 30) g.timer = 1;
        } else if (this.walk(g, this.sites.door.x, this.sites.door.y, dt) || g.phaseTime > 60) {
          g.x = this.sites.door.x;
          g.y = this.sites.door.y;
          g.timer = 0;
          this.startNextHole(g);
        }
        break;
      case 'toTee': {
        if (!h || !h.open) return this.abandon(g, h, 'closed');
        const q = this.queueFor(h.id);
        const slot = this.queueSlot(h, q.length);
        if (this.walk(g, slot.x, slot.y, dt) || g.phaseTime > 60) {
          q.push(g.id);
          this.setPhase(g, 'queue');
        }
        break;
      }
      case 'queue': {
        if (!h || !h.open) return this.abandon(g, h, 'closed');
        const i = this.queueFor(h.id).indexOf(g.id);
        if (i < 0) return this.abandon(g, h, 'closed');
        const slot = this.queueSlot(h, i);
        this.walk(g, slot.x, slot.y, dt * 0.6);
        if (g.phaseTime > 400) {
          // safety valve: never wait forever
          this.queueFor(h.id).splice(i, 1);
          g.route.shift();
          this.startNextHole(g);
        }
        break;
      }
      case 'toBall': {
        if (!h || !h.open) return this.abandon(g, h, 'closed');
        if (!isValidLie(this.world, g.ball.x, g.ball.y)) g.ball = nearestValid(this.world, g.ball.x, g.ball.y);
        const sx = g.ball.x - 0.45;
        const sy = g.ball.y + 0.15;
        if (this.walk(g, sx, sy, dt) || g.phaseTime > 90) {
          g.x = sx;
          g.y = sy;
          g.timer = 0.35 + this.rng.next() * 0.35;
          this.setPhase(g, 'address');
        }
        break;
      }
      case 'address': {
        if (!h || !h.open) return this.abandon(g, h, 'closed');
        g.timer -= dt;
        if (g.timer > 0) return;
        if (!isValidLie(this.world, g.ball.x, g.ball.y)) g.ball = nearestValid(this.world, g.ball.x, g.ball.y);
        if (this.now - g.hs.start > CFG.holes.holeTimeout) return this.abandon(g, h, 'cap');
        const lie = lieAt(this.world, g.ball.x, g.ball.y);
        const cup = center(h.cup);
        const puttMode = lie.kind === 'green' && Math.hypot(cup.x - g.ball.x, cup.y - g.ball.y) < 6;
        g.plan = puttMode ? null : planShot(this.world, h, g.type, g.ball);
        if (g.plan?.directCarryTooLong && !g.hs.carryWarned) {
          g.hs.carryWarned = true;
          this.say(g, 'That carry is too long for me.', true);
        }
        g.timer = 0.4;
        g.swingT = 0;
        this.setPhase(g, 'swing');
        break;
      }
      case 'swing':
        g.swingT += dt;
        g.timer -= dt;
        if (g.timer <= 0) {
          if (!h || !h.open) return this.abandon(g, h, 'closed');
          this.launch(g, h);
          this.setPhase(g, 'flight');
        }
        break;
      case 'flight': {
        if (!h || !h.open) return this.abandon(g, h, 'closed');
        const f = g.flight;
        if (!f) return this.setPhase(g, 'toBall');
        f.t += dt;
        if (f.t < f.tAir) {
          const u = f.t / f.tAir;
          g.ball = { x: f.from.x + (f.air.x - f.from.x) * u, y: f.from.y + (f.air.y - f.from.y) * u };
          g.ballZ = f.apex * 4 * u * (1 - u);
        } else {
          const u = f.tRoll > 0 ? Math.min(1, (f.t - f.tAir) / f.tRoll) : 1;
          g.ball = { x: f.air.x + (f.end.x - f.air.x) * u, y: f.air.y + (f.end.y - f.air.y) * u };
          g.ballZ = 0;
          if (u >= 1 || f.t > 25) this.land(g, h);
        }
        if (g.flight && !f.putt) {
          g.trail.push({ x: g.ball.x, y: g.ball.y - g.ballZ });
          if (g.trail.length > 60) g.trail.shift();
        }
        break;
      }
      case 'holed':
        g.timer -= dt;
        if (g.timer <= 0 && h) this.completeHole(g, h, g.hs.strokes, false);
        else if (!h) this.startNextHole(g);
        break;
      case 'toExit':
        if (g.timer === 2 && g.stopAt) {
          // walking to the academy or the restaurant after the round (the round is already scored)
          if (this.walk(g, g.stopAt.x, g.stopAt.y, dt) || g.phaseTime > 70) {
            this.hooks.onStop?.(g);
            g.stopAt = null;
            g.timer = 0;
            this.setPhase(g, 'leave');
          }
          break;
        }
        if (this.walk(g, this.sites.door.x, this.sites.door.y, dt) || g.phaseTime > 90) {
          g.timer = 0;
          this.finishRound(g);
          // a lesson at the academy or a meal on the restaurant patio: they walk over before driving home
          if (g.stopAt) { this.setPhase(g, 'toExit'); g.timer = 2; }
        }
        break;
      case 'leave':
        if (g.timer === 0) {
          if (this.walk(g, this.sites.entry.x, this.sites.entry.y, dt) || g.phaseTime > 30) g.timer = 1;
        } else if (this.walk(g, this.sites.spawn.x, this.sites.spawn.y, dt * CAR_SPEED) || g.phaseTime > 60) {
          g.x = this.sites.spawn.x;
          g.y = this.sites.spawn.y;
        }
        break;
    }
    if (g.age > 1800 && g.phase !== 'leave') {
      // absolute guard: nobody stays forever
      const q = this.queues.get(g.holeId);
      if (q && q.includes(g.id)) q.splice(q.indexOf(g.id), 1);
      this.setPhase(g, 'leave');
    }
  }
}
