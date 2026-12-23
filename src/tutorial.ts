import type { Game } from './game';
import type { Editor } from './input';
import type { Renderer } from './render';
import type { UI } from './ui';
import { FAIRWAY_HALF, planNewHole, shapeBends } from './editing';
import { suggestHole } from './layout';
import { suggestClubhouse } from './wilderness';
import { Hole, PAR_YARDS, Pt, T, holePathTiles, idx, inBounds, isOwned } from './terrain';
import { tapWord, usesTouch } from './device';

import { TUTORIAL_VERSION } from './tutorial-state';
export { freshTutorial, TUTORIAL_VERSION } from './tutorial-state';
export type { TutorialState } from './tutorial-state';

interface Ctx {
  g: Game;
  e: Editor;
  r: Renderer;
  ui: UI;
  /** Values remembered from earlier steps, so a step checks what the player did, not what was already true. */
  mark: Record<string, unknown>;
}
interface Step {
  id: string;
  /** Which of the tutorial's six parts this belongs to (shown as 2/6). */
  phase: number;
  /** One short, actionable instruction. */
  short: (c: Ctx) => string;
  /** A little more help, shown only when the player expands the strip. Touch gestures are described exactly. */
  more?: string;
  /** What to point at; the first selector that is on screen gets the pulsing ring. */
  target?: (c: Ctx) => string[];
  /** The action is done when this is true; the tutorial then moves on by itself. */
  check?: (c: Ctx) => boolean;
  /** Runs once when the step starts (and again after a reload). */
  enter?: (c: Ctx) => void;
  /** Runs on every update, to keep the right panel in view. */
  ensure?: (c: Ctx) => void;
  /** Tidies up when the player moves on or skips. */
  leave?: (c: Ctx) => void;
  /** Steps without a check advance with a button. A function lets the button appear only when it makes sense. */
  manual?: boolean | ((c: Ctx) => boolean);
  nextLabel?: string;
  /** Runs when the button is tapped; false keeps the player on this step. */
  action?: (c: Ctx) => boolean;
  /** Optional steps can be skipped: the id of the step to continue with. */
  skipTo?: string;
  /** Glowing suggestions on the map: where a clubhouse, a tee and a green might go, or rings around spots to aim at. */
  hint?: (c: Ctx) => { tee?: Pt; cup?: Pt; club?: Pt; marks?: { at: Pt; r: number; text: string }[] } | null;
  /** The step's work has been undone (a hole removed, say): go back to this step. */
  regressTo?: (c: Ctx) => string | null;
}

const PHASES = 6;
type LessonPar = 3 | 4 | 5;
const tap = () => tapWord();

// ---- the three lessons: a par 3, a par 4 and a par 5 ----
/** The hole this lesson asked for is on the course. A replay builds nothing, so there it never is. */
const lessonHole = (c: Ctx, par: LessonPar): Hole | undefined => (c.g.tutorial.replay ? undefined : c.g.world.holes.find((h) => h.par === par));
/** The sides a hole between these points could bend to, given the ground. */
function bendSide(c: Ctx, tee: Pt, cup: Pt, par: number): 'left' | 'right' | null {
  for (const side of ['right', 'left'] as const) {
    const bends = shapeBends(c.g.world, tee, cup, side);
    if (bends?.length && typeof planNewHole(c.g.world, c.g.nextHoleId(), tee, cup, { par, bends, fw: FAIRWAY_HALF.normal }) !== 'string') return side;
  }
  return null;
}
/** Where the coach suggests this lesson's hole goes: worked out once, a short walk from the last one. The par 4 needs room to bend. */
function spots(c: Ctx, par: LessonPar): { tee: Pt; cup: Pt } | null {
  const key = `spots${par}`;
  if (!(key in c.mark)) {
    const w = c.g.world, club = w.clubhouse || w.holes.length ? null : suggestClubhouse(w);
    let got: { tee: Pt; cup: Pt } | null = null;
    for (let seed = 0; seed < 6 && !got; seed++) {
      const s = suggestHole(w, c.g.nextHoleId(), { par, straight: true, trees: 45, upright: c.r.ch > c.r.cw, seed, from: club ? { x: club.x + 4, y: club.y + 3 } : undefined });
      if (s && (par !== 4 || seed === 5 || bendSide(c, s.tee, s.cup, 4))) got = { tee: s.tee, cup: s.cup };
    }
    c.mark[key] = got;
  }
  return c.mark[key] as { tee: Pt; cup: Pt } | null;
}
/**
 * How far this lesson's hole has got: 0 nothing, 1 New hole picked, 2 tee down, 3 preview showing, 4 built.
 * It is read from the editor, so a player who wanders off and back sees the instruction for where they actually are.
 */
const stage = (c: Ctx, par: LessonPar) => (lessonHole(c, par) && !c.e.proposal ? 4 : c.e.proposal?.newHole ? 3 : c.e.overlay.buildTee ? 2 : c.e.tool === 'build' ? 1 : 0);
const LESSON: Record<LessonPar, { open: string; tee: string; green: string; more: string }> = {
  3: {
    open: 'First, a par 3: a short hole, reached in one shot.',
    tee: 'where golfers start',
    green: 'the green, where the flag stands',
    more: 'Par is the number of shots a good golfer needs. A par 3 is one shot to the green and two putts, usually 80 to 230 yards. Use the glowing spots or any open ground you like. Holes are half price while you learn.',
  },
  4: {
    open: 'Next, a par 4: a drive, then a shot to the green.',
    tee: 'a short walk from your last green',
    green: 'far enough for two shots',
    more: 'Par 4s are 230 to 430 yards and make up most of a course. Starting each hole near the last green keeps the walk short for golfers.',
  },
  5: {
    open: 'Last, a par 5: a long hole of three shots.',
    tee: 'with plenty of land ahead of it',
    green: 'a long way off',
    more: 'Par 5s are 430 yards or more. Long holes cost more to build and keep up, but golfers love a chance to be bold. A course with all three pars is more interesting to play.',
  },
};
/** The unbuilt hole's length against what its par usually is, when it is well outside it. */
function lengthTip(c: Ctx, par: LessonPar): string {
  const h = c.e.proposal?.newHole;
  if (!h) return '';
  const yards = Math.round(holePathTiles(h) * 10), [lo, hi] = PAR_YARDS[par];
  return yards < lo ? `${yards} yards is short for a par ${par}. ${tap()} the G pin, then drag it further away.` : yards > hi ? `${yards} yards is long for a par ${par}. ${tap()} the G pin, then drag it closer.` : '';
}
const rating = (c: Ctx) => c.e.verdict()[0] ?? null;
const lessonText = (c: Ctx, par: LessonPar): string => {
  const t = tap(), L = LESSON[par], s = spots(c, par);
  switch (stage(c, par)) {
    case 0: return `${L.open} ${t} New hole.`;
    case 1: return s ? `${t} the glowing spot for the tee, ${L.tee}.` : `${t} open ground for the tee, or choose Suggest a hole.`;
    case 2: return s ? `Now ${t.toLowerCase()} the glowing spot for ${par === 3 ? L.green : `the green, ${L.green}`}.` : `Now ${t.toLowerCase()} where the green goes.`;
    case 4: return `Your par ${par} is built.`;
  }
  if (c.e.par !== par) return `This lesson is a par ${par}. ${t} ${par} beside Par.`;
  const long = lengthTip(c, par);
  if (long) return long;
  if (c.e.proposal!.cost > c.g.cash) return 'That costs more than you have. Clearing trees is dear: try open ground, or a narrower fairway.';
  const v = rating(c), q = v ? `It rates ${v.after} out of 100. ` : '';
  const end = c.g.tutorial.replay ? `Then ${t.toLowerCase()} Next.` : `Then ${t.toLowerCase()} Build.`;
  if (v?.problem) return `${v.problem.split(/(?<=\.) /)[0]} Try moving a pin.`;
  if (par === 3) return `${q}To adjust it, ${t.toLowerCase()} the G pin and drag. ${end}`;
  if (par === 4) return `${q}Pick a fairway: wide is forgiving, narrow is a test. ${end}`;
  return `${q}${tap()} ${c.g.tutorial.replay ? 'Next' : 'Build'} when you like it.`;
};
const lessonTarget = (c: Ctx, par: LessonPar): string[] => {
  const s = stage(c, par);
  if (s === 0) return ['#tools .ph-tools [data-tool="build"]', '#tools [data-tool="build"]'];
  if (s !== 3) return [];
  return c.e.par !== par ? [`#confirm [data-par="${par}"]`] : c.g.tutorial.replay || rating(c)?.problem ? [] : ['#cfOk'];
};
/** The tray must be up while the hole is being placed, including after a reload or a tap on Done. */
const lessonEnsure = (c: Ctx, par: LessonPar) => {
  const st = stage(c, par);
  if (st >= 4) return;
  const s = spots(c, par);
  // the lesson's par is chosen for the player once; they can still change it
  if (st >= 1 && !c.mark[`par${par}`]) { c.mark[`par${par}`] = true; if (st < 3) c.e.setNewPar(par); }
  if (c.ui.tab !== 'build') {
    trayOpen(c, !c.mark[`framed${par}`] && s && st < 3 ? [s.tee, s.cup] : undefined);
    c.mark[`framed${par}`] = true;
  } else if (s && (st === 1 || st === 2)) {
    // a glowing spot that has slid off screen (the player panned or zoomed) is brought back, once for each stage, before they need it
    const key = `seen${par}${st}`;
    const spot = st === 1 ? s.tee : s.cup;
    const p = c.r.toScreen(spot.x + 0.5, spot.y + 0.5), ins = c.r.insets;
    const inside = p.x > ins.l + 24 && p.x < c.r.cw - ins.r - 24 && p.y > ins.t + 24 && p.y < c.r.ch - ins.b - 24;
    const tries = (c.mark[key] as number) ?? 0;
    if (!inside && tries < 2 && !c.r.cameraMoving && !c.e.interacting) {
      c.mark[key] = tries + 1;
      // both ends if they fit; a long hole on a small screen shows the end that is wanted now
      if (tries || st === 2) c.e.focusPoint(spot, c.r.cam.zoom); else c.e.focusPoints([s.tee, s.cup]);
    }
  }
};
const lessonHint = (c: Ctx, par: LessonPar) => {
  const s = spots(c, par), st = stage(c, par);
  if (!s || (st !== 1 && st !== 2)) return null;
  return st === 1 ? { tee: s.tee } : { cup: s.cup };
};
/** The steps of one lesson: pick New hole, tee, green, then whatever this par teaches, then Build. */
function lesson(par: LessonPar, phase: number, next: string): Step[] {
  const base = { phase, more: LESSON[par].more, short: (c: Ctx) => lessonText(c, par), target: (c: Ctx) => lessonTarget(c, par), ensure: (c: Ctx) => lessonEnsure(c, par), hint: (c: Ctx) => lessonHint(c, par), skipTo: next };
  const steps: Step[] = [
    {
      ...base,
      id: `p${par}`,
      check: (c) => stage(c, par) >= 1,
      enter: (c) => {
        c.g.exitDesign();
        if (c.e.isPaint) c.e.setTool('pan');
        const s = spots(c, par);
        if (!lessonHole(c, par)) { trayOpen(c, s ? [s.tee, s.cup] : undefined); c.mark[`framed${par}`] = true; }
      },
    },
    { ...base, id: `p${par}-tee`, check: (c) => stage(c, par) >= 2 },
    { ...base, id: `p${par}-green`, check: (c) => stage(c, par) >= 3 },
  ];
  if (par === 4) steps.push({
    ...base,
    id: 'p4-shape',
    more: 'A dogleg turns partway, so golfers choose between the safe way round and a bold cut across the corner. You can also tap a plus sign on the hole to add a bend, then tap the bend and drag it.',
    short: (c) => (stage(c, 4) !== 3 || c.e.par !== 4 || lengthTip(c, 4) ? lessonText(c, 4) : `Straight holes get dull. Give this one a bend: ${tap().toLowerCase()} a dogleg beside Shape.`),
    target: (c) => { if (stage(c, 4) !== 3 || c.e.par !== 4) return lessonTarget(c, 4); const h = c.e.proposal!.newHole!; return [`#confirm [data-shape="${bendSide(c, h.tee, h.cup, 4) ?? 'right'}"]`]; },
    check: (c) => stage(c, 4) === 4 || (stage(c, 4) === 3 && c.e.par === 4 && c.e.shapingBends.length > 0),
    skipTo: 'p4-build',
  });
  steps.push({
    ...base,
    id: `p${par}-build`,
    check: (c) => stage(c, par) === 4,
    // a replay looks but does not build: the preview is put away and the course stays as it was
    manual: (c) => !!c.g.tutorial.replay && stage(c, par) === 3,
    action: (c) => { c.e.discard(); return true; },
  });
  return steps;
}

// ---- hazards: a little sand beside a green ----
const greenHole = (c: Ctx): Hole | undefined => { const hs = c.g.world.holes; return [...hs].reverse().find((h) => h.par === 5) ?? hs[hs.length - 1]; };
/** Open rough just off the green, clear of the line in: where the sand goes. */
function sandSpot(c: Ctx): Pt | null {
  if (!('sand' in c.mark)) {
    const h = greenHole(c), w = c.g.world;
    let best: Pt | null = null, score = -1;
    if (h) for (let a = 0; a < 16; a++) {
      const at = { x: h.cup.x + 0.5 + Math.cos((a / 8) * Math.PI) * 4.6, y: h.cup.y + 0.5 + Math.sin((a / 8) * Math.PI) * 4.6 };
      let n = 0;
      for (let y = Math.floor(at.y - 1); y <= at.y + 1; y++) for (let x = Math.floor(at.x - 1); x <= at.x + 1; x++) if (inBounds(w, x, y) && isOwned(w, x, y) && w.terrain[idx(w, x, y)] === T.ROUGH) n += w.tree[idx(w, x, y)] ? 0.7 : 1;
      if (n > score) { score = n; best = at; }
    }
    c.mark.sand = best;
  }
  return c.mark.sand as Pt | null;
}
const sandCount = (c: Ctx) => { let n = 0; const t = c.g.world.terrain; for (let i = 0; i < t.length; i++) if (t[i] === T.BUNKER) n++; return n; };
/** 0 pick Bunker, 1 switch Paint on (touch only), 2 draw, 3 drawn but not built, 4 built. */
const sandStage = (c: Ctx) => (c.e.proposal ? 3 : (c.mark.sandAt as number) < sandCount(c) ? 4 : c.e.tool !== 'bunker' ? 0 : usesTouch() && !c.e.pen ? 1 : 2);

// ---- shared ----
const trayOpen = (c: Ctx, focus?: Pt[]) => {
  c.ui.tab = 'build';
  c.ui.traySet = 'course';
  c.ui.refresh(true);
  c.ui.onInsets();
  if (focus) c.e.focusPoints(focus);
};
const hideSheet = (c: Ctx) => {
  if (c.ui.tab !== 'none') { c.ui.tab = 'none'; c.ui.refresh(true); c.ui.onInsets(); }
};

/**
 * The tutorial: design a par 3, a par 4 and a par 5 on open land with the game's own tools, each adding one idea (placing a
 * hole, shaping it, using hazards), then place the clubhouse and open. Every step advances on what the player actually did.
 * Time is held throughout: a new course is paused and closed until "Open for business".
 */
export const STEPS: Step[] = [
  {
    id: 'look',
    phase: 1,
    more: 'One finger only ever moves the map, so looking around never changes anything. The + and − buttons zoom too. The dashed line marks the land you own; you can buy more later.',
    short: () => (usesTouch() ? 'This land is yours to design. Drag to look around. Pinch to zoom in and out.' : 'This land is yours to design. Drag to look around. Scroll to zoom in and out.'),
    enter: (c) => { hideSheet(c); c.e.setTool('inspect'); },
    manual: true,
    nextLabel: 'Design your first hole',
  },
  ...lesson(3, 2, 'p4'),
  ...lesson(4, 3, 'p5'),
  ...lesson(5, 4, 'sand'),
  {
    id: 'sand',
    phase: 4,
    more: 'Hazards beside the way in make golfers think: play safe, or go for the flag. Sand, water and trees all work. Leave a clear route, because hazards right across a hole only frustrate people. Paint is a switch: while it is on one finger draws, and Move turns it off again.',
    short: (c) => [
      `Now make it interesting. ${tap()} Bunker to add some sand.`,
      `${tap()} Paint, so one finger draws instead of moving the map.`,
      'Draw a little sand beside the green, in the glowing ring.',
      c.g.tutorial.replay ? 'Sand by the green makes golfers choose: safe, or bold.' : `Nice. Sand makes golfers choose: safe, or bold. ${tap()} Build to keep it.`,
      'Your bunker is in.',
    ][sandStage(c)],
    enter: (c) => {
      c.mark.sandAt = sandCount(c);
      const h = greenHole(c), s = sandSpot(c);
      if (!h || !s) return;
      c.e.selectHole(h.id);
      if (c.e.tool === 'build') c.e.setTool('pan');
      trayOpen(c, [{ x: h.cup.x - 7, y: h.cup.y - 7 }, { x: h.cup.x + 7, y: h.cup.y + 7 }]);
    },
    ensure: (c) => { if (greenHole(c) && c.ui.tab !== 'build') trayOpen(c); },
    target: (c) => [['#tools .ph-tools [data-tool="bunker"]', '#tools [data-tool="bunker"]'], ['#brushbar [data-pen="1"]'], [], c.g.tutorial.replay ? [] : ['#cfOk'], []][sandStage(c)],
    hint: (c) => { const s = sandSpot(c); return s && sandStage(c) < 3 ? { marks: [{ at: s, r: 1.7, text: 'Sand here' }] } : null; },
    check: (c) => !greenHole(c) || sandStage(c) === 4,
    manual: (c) => !!c.g.tutorial.replay && sandStage(c) === 3,
    action: (c) => { c.e.discard(); return true; },
    leave: (c) => { if (c.e.proposal) c.e.discard(); c.e.setTool('inspect'); },
    skipTo: 'club',
  },
  {
    id: 'club',
    phase: 5,
    more: 'Golfers arrive, pay and leave here, so a short walk to the first tee is best. An entrance road comes with it, and it is free. You can move the clubhouse later from the Buildings tray.',
    short: (c) => {
      const s = c.e.clubSpot;
      return !c.e.placingClub ? 'Next, give your golfers a clubhouse.' : !s ? `Now your clubhouse. ${tap()} open ground near your first tee.` : s.problem ? s.problem : `Now your clubhouse. Here is a good spot; ${tap().toLowerCase()} elsewhere to move it, then ${tap().toLowerCase()} Build here.`;
    },
    enter: (c) => { hideSheet(c); c.e.startPlaceClub(); },
    // put away by the player (a tool picked, Cancel tapped): a button brings it back
    manual: (c) => !c.g.world.clubhouse && !c.e.placingClub && !c.e.proposal,
    nextLabel: 'Place clubhouse',
    action: (c) => { hideSheet(c); c.e.startPlaceClub(); return false; },
    target: (c) => (c.e.clubSpot && !c.e.clubSpot.problem ? ['#clubOk'] : []),
    check: (c) => !!c.g.world.clubhouse,
  },
  {
    id: 'finish',
    phase: 6,
    more: 'Opening for business starts the clock. Guests arrive, pay green fees and play your holes. You can pause or keep designing at any time.',
    short: (c) => (c.g.world.holes.length ? 'Your course is ready. Open for business and welcome your first golfers.' : 'Your course needs a hole before golfers can come.'),
    enter: (c) => { c.e.setTool('inspect'); c.g.exitDesign(); hideSheet(c); },
    manual: true,
    nextLabel: 'Open for business',
    regressTo: (c) => (!c.g.world.holes.length ? 'p3' : !c.g.world.clubhouse ? 'club' : null),
    action: (c) => { c.g.openReadyHoles(); return c.g.openForBusiness(); },
  },
];

const indexOf = (id: string) => STEPS.findIndex((s) => s.id === id);

/** The coach: one short instruction at a time, docked under the status bar, with a ring on the control or glow on the map spot to use. */
export class Tutorial {
  private card = document.createElement('div');
  private ctx: Ctx;
  private entered = -1;
  private ring: HTMLElement | null = null;
  private html = '';
  /** The strip is one line; expanded, it adds a little help and the Exit option. */
  private expanded = false;
  /** When the step last changed: a second tap that lands just after a step advances must not advance another. */
  private stepAt = 0;
  private inUpdate = false;
  private shownStep = -1;

  constructor(private g: Game, e: Editor, r: Renderer, private ui: UI) {
    this.ctx = { g, e, r, ui, mark: {} };
    this.card.id = 'coach';
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-live', 'polite');
    document.getElementById('app')!.append(this.card);
    this.card.onclick = (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-coach]');
      if (!b) return;
      const act = b.dataset.coach;
      if (act === 'more') { this.expanded = !this.expanded; this.update(true); this.ui.onInsets(); return; }
      if (performance.now() - this.stepAt < 400) return; // a double tap must not run two steps
      if (act === 'next') this.next();
      else if (act === 'skip') this.skip();
      else if (act === 'exit') this.exit();
      this.update(true);
      this.ui.onInsets();
    };
    // Touches on the card never reach the course underneath.
    this.card.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    if (this.active) g.settings.introSeen = true;
    window.addEventListener('resize', () => this.update(true));
  }

  private poked = false;
  /** Bring the guidance up to date on the very next frame: called whenever the game or the editor changes, so an instruction never lags the action. */
  poke() {
    if (this.poked || !this.active) return;
    this.poked = true;
    requestAnimationFrame(() => { this.poked = false; this.update(); });
  }
  static reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  get active() {
    return !this.g.tutorial.done;
  }

  private goTo(i: number) {
    const cur = STEPS[this.g.tutorial.step];
    cur?.leave?.(this.ctx);
    // a replay is only the lessons: it ends where the clubhouse would come
    if (this.g.tutorial.replay && STEPS[i]?.id === 'club') i = STEPS.length;
    this.g.tutorial.step = i;
    this.stepAt = performance.now();
    this.expanded = false;
    this.g.dirtySave = true;
    if (i >= STEPS.length) this.finish();
  }
  private advance() { this.goTo(this.g.tutorial.step + 1); }
  private next() {
    const step = STEPS[this.g.tutorial.step];
    if (!step) return;
    if (step.action && !step.action(this.ctx)) return;
    // opening for business is the end of the tutorial
    if (step.action && this.g.settings.open && !this.g.tutorial.replay) { this.finish(); return; }
    this.advance();
  }
  private skip() {
    const step = STEPS[this.g.tutorial.step];
    if (step?.skipTo) this.goTo(indexOf(step.skipTo));
  }
  /** Time was running when the replay began, so it runs again afterwards. */
  private wasRunning = false;
  /** Replay from the menu: the three lessons again. On an open course nothing is built or charged; one that has not opened carries on for real. */
  replay() {
    if (this.ctx.e.proposal) this.ctx.e.discard();
    this.wasRunning = this.g.businessRunning;
    this.g.tutorial = { step: 0, done: false, v: this.g.tutorial.v ?? TUTORIAL_VERSION, replay: this.g.settings.open };
    this.entered = -1;
    this.ctx.mark = {};
    this.card.hidden = false;
    this.g.dirtySave = true;
    this.update(true);
    this.ui.onInsets();
  }
  /** Leave the walkthrough. The course stays exactly as it is, and the status bar offers Open for business. */
  exit() {
    STEPS[this.g.tutorial.step]?.leave?.(this.ctx);
    if (this.ctx.e.siting) this.ctx.e.cancelClub();
    if (this.g.tutorial.replay && this.ctx.e.proposal) this.ctx.e.discard();
    this.finish();
    if (!this.g.settings.open) this.g.notify('info', this.g.world.clubhouse ? 'Tutorial closed. Finish your course, then tap Open for business at the top of the screen.' : 'Tutorial closed. Design your holes, then tap Place clubhouse at the top of the screen.');
  }
  private finish() {
    const replay = !!this.g.tutorial.replay;
    this.g.tutorial.done = true;
    this.g.tutorial.replay = false;
    this.g.dirtySave = true;
    this.g.followGolfer = 0;
    this.clearRing();
    this.ctx.e.overlay.hint = null;
    this.card.hidden = true;
    document.body.classList.remove('coaching');
    document.documentElement.style.setProperty('--coach-h', '0px');
    if (replay) {
      // hand the course back just as it was, clock included
      this.ctx.e.setTool('inspect');
      this.g.exitDesign();
      this.ui.tab = 'none';
      if (this.wasRunning) this.g.resume();
      this.wasRunning = false;
      this.ui.refresh(true);
      this.g.notify('good', 'Tutorial finished. Your course is just as you left it.');
    }
    this.ui.onInsets();
  }

  /** Close panels the step doesn't use. */
  private arrange() {
    const ui = this.ui;
    if (ui.tab !== 'none' && ui.tab !== 'build' && ui.tab !== 'course') { ui.tab = 'none'; ui.refresh(true); ui.onInsets(); }
  }

  /** Called a few times a second from the main loop. */
  update(force = false): void {
    if (this.inUpdate) return; // steps call the interface, which may ask for an update: never re-enter
    this.inUpdate = true;
    try { this.updateNow(force); } finally { this.inUpdate = false; }
  }
  private updateNow(force: boolean): void {
    if (!this.active) {
      if (!this.card.hidden) { this.card.hidden = true; this.clearRing(); document.body.classList.remove('coaching'); }
      return;
    }
    // Opening for business by any route (the status bar, say) ends the tutorial (a replay runs on an open course).
    if (this.g.settings.open && !this.g.tutorial.replay) { this.finish(); return; }
    document.body.classList.add('coaching');
    this.card.hidden = this.ui.modalOpen;
    const t = this.g.tutorial;
    const step = STEPS[t.step];
    if (!step) { this.finish(); return; }
    const entering = this.entered !== t.step;
    if (entering) {
      this.entered = t.step;
      step.enter?.(this.ctx);
      this.arrange();
    }
    const back = step.regressTo?.(this.ctx);
    if (back && !entering) { this.goTo(indexOf(back)); this.updateNow(true); return; }
    step.ensure?.(this.ctx);
    if (!entering && step.check && step.check(this.ctx)) {
      this.advance();
      this.updateNow(true);
      return;
    }
    const manual = typeof step.manual === 'function' ? step.manual(this.ctx) : step.manual ?? !step.check;
    const text = step.short(this.ctx);
    // the strip's frame only changes when its controls do; the instruction itself is swapped in place, at once
    const first = t.step === 0;
    const frame = `<div class="coach-strip ${manual && text.length > 70 ? 'stack' : ''}"><span class="coach-step" aria-label="Step ${step.phase} of ${PHASES}">${step.phase}/${PHASES}</span><p class="coach-short"></p>${manual ? `<button class="btn primary coach-next" data-coach="next">${step.nextLabel ?? 'Next'}</button>` : ''}${step.skipTo ? '<button class="coach-x" data-coach="skip">Skip</button>' : ''}<button class="coach-more-btn" data-coach="more" aria-expanded="${this.expanded}" aria-label="${this.expanded ? 'Less help' : 'More help and options'}">${this.expanded ? '▴' : '▾'}</button></div>${first && !this.expanded ? '<div class="coach-foot coach-first"><button class="coach-x" data-coach="exit">Skip tutorial</button><span>Replay it any time from the menu.</span></div>' : ''}${this.expanded ? `<div class="coach-more"><p>${step.more ?? 'Follow the highlighted control or the glowing spot on the map.'}</p><div class="coach-foot">${step.skipTo ? '<button class="coach-x" data-coach="skip">Skip this step</button>' : ''}<button class="coach-x" data-coach="exit">Skip tutorial</button></div></div>` : ''}`;
    if (force || entering || frame !== this.html) {
      this.html = frame;
      this.card.innerHTML = frame;
      this.ui.onInsets();
    }
    const p = this.card.querySelector<HTMLElement>('.coach-short');
    if (p && p.textContent !== text) {
      p.textContent = text;
      // a new step eases its words in; the strip itself stays put
      if (this.shownStep !== t.step && !Tutorial.reduced) p.animate([{ opacity: 0.15, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
    }
    this.shownStep = t.step;
    this.dock();
    document.documentElement.style.setProperty('--coach-h', `${Math.round(this.card.getBoundingClientRect().height)}px`);
    this.ctx.e.overlay.hint = step.hint?.(this.ctx) ?? null;
    this.pointAt(step.target?.(this.ctx) ?? []);
  }

  /** Phones: the top of the screen is free, so the coach sits under the status bar and the bottom stays for building. */
  private dock() {
    if (!this.ui.mobile) { this.card.style.top = ''; this.card.style.bottom = ''; this.card.classList.remove('ontop'); return; }
    const hdr = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hdr')) || 56;
    const top = `${Math.round(hdr + 8)}px`;
    this.card.classList.add('ontop');
    if (this.card.style.top !== top || this.card.style.bottom !== 'auto') {
      this.card.style.top = top;
      this.card.style.bottom = 'auto';
      this.ui.onInsets();
    }
  }

  private pointAt(selectors: string[]) {
    let el: HTMLElement | null = null;
    for (const s of selectors) {
      const found = [...document.querySelectorAll<HTMLElement>(s)].find((x) => x.getClientRects().length > 0 && x.getBoundingClientRect().width > 0 && getComputedStyle(x).visibility !== 'hidden');
      if (found) { el = found; break; }
    }
    if (el && el.closest('#side') && this.ui.portraitSheet && this.ui.sheet === 'peek') this.ui.setSheet('half');
    if (el) {
      // Keep the ring's target inside the panel's visible scroll area.
      const body = el.closest<HTMLElement>('#sidebody');
      if (body) {
        const er = el.getBoundingClientRect(), br = body.getBoundingClientRect();
        if (er.bottom > br.bottom - 8 || er.top < br.top + 8) body.scrollTop += er.top - br.top - br.height / 2 + er.height / 2;
      }
    }
    if (el === this.ring) return;
    this.clearRing();
    if (el) { el.classList.add('coach-target'); this.ring = el; }
  }
  private clearRing() {
    this.ring?.classList.remove('coach-target');
    this.ring = null;
  }
}

export const TUTORIAL_STEPS = STEPS.length;
