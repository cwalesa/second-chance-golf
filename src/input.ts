import { projectGround } from './isometric';
import { Game, fmtMoney } from './game';
import { Renderer, Overlay, BendUi } from './render';
import { ITEMS, ItemKind, buildingProblem, isAmenity, isBuilding, itemAt, moveItem, moveProblem, toggleItem } from './items';
import { lotFor } from './lots';
import { BRUSH_RADII, FAIRWAY_HALF, MIN_BEND_GAP, Reshape, ShapeId, fairwayHalf, planReshape, sameBends, shapeBends, touchedHoles, worldWith, EditPlan, PAINT_TOOLS, TOOL_INFO, TileEdit, ToolId, blockReason, brushTiles, mergeEdit, bendProblem, moveBendTo, removeBendAt, suggestBend, routeStats, planMoveCup, planMoveTee, planNewHole, planPaint, planTile, stagedState, endpointProblem, exclusionZones } from './editing';
import { CFG } from './config';
import { suggestHole } from './layout';
import { holeQuality } from './quality';
import { clubDims, Hole, MAX_BENDS, Pt, holeBends, idx, inBounds, validateHole } from './terrain';
import { firstClubhouseProblem, relocateProblem, suggestClubhouse } from './wilderness';

export interface Preview {
  tool: ToolId;
  label: string;
  tiles: number;
  cost: number;
  affordable: boolean;
  message: string;
  stroking: boolean;
  limited: boolean;
}

type Mode = 'none' | 'pan' | 'inspect' | 'paint' | 'place' | 'pinch' | 'hold' | 'handle';

/** Touch gestures: a finger must stay within SLOP pixels to count as a tap or a hold. */
const SLOP = 10;
/** With painting switched on, a finger rests this long before the brush starts, so a second finger can land first for a pinch. */
export const PAINT_WAIT_MS = 180;
/** A second finger landing this long after a stroke began keeps the stroke; sooner, it was the start of a pinch and is taken back. */
const KEEP_STROKE_MS = 350;
/** On touch a pin moves less than the finger does, so it can be set down exactly. */
const PIN_GAIN = 0.65;
/** Pinching zooms a little less than the fingers spread: 1 would follow them exactly. */
const PINCH_GAIN = 0.75;
/** The fastest a flicked map may drift, in pixels per millisecond, and how much of that is left after a second. */
const GLIDE_MAX = 0.5, GLIDE_KEEP = 0.0004;
type PinRef = { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number };

/** Everything not yet built, so a step can be taken back or done again. */
interface Snap {
  tool: ToolId; pending: EditPlan | null; newBends: Pt[]; tee: Pt | null; cup: Pt | null; par: number; auto: boolean; fw: number;
  batch: Map<number, TileEdit>; kinds: Map<number, ToolId>; tools: Map<ToolId, number>; cost: number;
}
interface BendDrag {
  kind: 'tee' | 'cup' | 'bend' | 'mid';
  i: number;
  touch: boolean;
  engaged: boolean;
  moved: boolean;
  /** The layout changed during this drag, so aborting must restore it. */
  dirty: boolean;
  t0: number;
  moveAt: number;
  /** The pin tip in map coordinates, following the pointer continuously. */
  tip: Pt;
  /** The last tile that made a valid layout. */
  tile: Pt;
  /** The tile under the tip now, and the last one checked. */
  cur: Pt;
  tried: Pt;
  attempt: Pt | null;
  problem: string | null;
  ptr: Pt;
  grabOff: Pt;
  snap: Snap;
  panAt?: number;
}

/** Distance from a point to the capsule of a pin: its round head, its stem and its tip. */
function distToSegment(p: Pt, a: Pt, b: Pt, r: number): number {
  const vx = b.x - a.x, vy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1)));
  return Math.max(0, Math.hypot(p.x - (a.x + vx * t), p.y - (a.y + vy * t)) - r);
}

export class Editor {
  tool: ToolId;
  brush: number;
  overlay: Overlay = { bendUi: null, tool: 'inspect', hoverTiles: [], changed: new Set(), blocked: new Set(), staged: new Set(), stagedKind: new Map(), tooExpensive: false, hoverPt: null, parcel: null, buildTee: null, buildLine: null, ghost: null, club: null, hint: null, bGhost: null, plan: null, ring: null, loupe: null };
  /** Parcel picked with the Land tool. */
  parcel: { col: number; row: number } | null = null;
  /** A tee, cup, dogleg or new-hole plan waiting for the player to confirm. */
  pending: EditPlan | null = null;
  /** Terrain strokes painted so far but not yet built. They stack until the player builds or cancels. */
  readonly batch = new Map<number, TileEdit>();
  private batchCost = 0;
  private batchTools = new Map<ToolId, number>();
  private strokeUndo = new Map<number, TileEdit | undefined>();
  private proposalCache: { rev: number; plan: EditPlan | null } = { rev: -1, plan: null };
  private rev = 0;
  private buildTee: Pt | null = null;
  private buildCup: Pt | null = null;
  /** The par chosen for the next new hole, picked before or after placing it. */
  newPar = 4;
  /** Until a par is picked by hand, a new hole takes the par that suits its length. */
  parAuto = true;
  /** Fairway half-width for the next new hole. */
  newFw = FAIRWAY_HALF.normal;
  /** Steps taken since the last Build, and steps taken back: Undo and Redo walk these before touching built work. */
  private steps: Snap[] = [];
  private undone: Snap[] = [];
  /** Turning points on the new hole being planned. */
  newBends: Pt[] = [];
  /** Called after a plan is built, so the interface can offer a quick Undo. */
  onBuilt: (label: string, cost: number) => void = () => {};
  /** A building waiting for Build (or Sell, when tapping one already standing). */
  bGhost: { x: number; y: number; k: ItemKind; sell: boolean; /** index of the placed thing being moved */ move?: number; from?: Pt } | null = null;
  bProblem: string | null = null;
  syncGhost() {
    const g = this.bGhost;
    if (g && g.move !== undefined) this.bProblem = moveProblem(this.game.world, g.move, g.x, g.y);
    else if (g && !g.sell) this.bProblem = buildingProblem(this.game.world, g.x, g.y, g.k) ?? (this.game.cash < ITEMS[g.k].cost ? `You need $${(ITEMS[g.k].cost - this.game.cash).toLocaleString('en-US')} more.` : null);
    else this.bProblem = null;
    this.overlay.bGhost = g ? { x: g.x, y: g.y, k: g.k, ok: g.sell || !this.bProblem, sell: g.sell, move: g.move } : null;
    this.onChange();
  }
  cancelGhost() { this.bGhost = null; this.syncGhost(); }
  /** Pick the putting green or the range and show it on its lot straight away. Returns where it goes, or null when there is no space left. */
  previewAmenity(kind: ItemKind): { x: number; y: number } | null {
    this.decorKind = kind;
    this.setTool('decor');
    const lot = isAmenity(kind) ? lotFor(this.game.world, kind) : null;
    this.bGhost = lot ? { x: lot.x, y: lot.y, k: kind, sell: false } : null;
    this.syncGhost();
    return lot;
  }
  /** Pick a placed thing up: the ghost starts where it stands and follows each tap until the player drops it. */
  pickUp(i: number) {
    const it = this.game.world.items?.[i];
    if (!it) return;
    this.decorKind = it.k;
    this.bGhost = { x: it.x, y: it.y, k: it.k, sell: false, move: i, from: { x: it.x, y: it.y } };
    this.syncGhost();
  }
  /** Sell the thing being moved back for what it cost. */
  sellPicked() {
    const g = this.bGhost;
    if (!g || g.move === undefined || !g.from) return;
    const r = toggleItem(this.game, g.from, g.k);
    if (!r.ok) { this.game.notify('bad', r.message ?? 'Not there.'); return; }
    this.game.onFeedback('build');
    this.r.cost(g.from.x + (ITEMS[g.k].w ?? 1) / 2, g.from.y + (ITEMS[g.k].h ?? 1) / 2, ITEMS[g.k].cost, true);
    this.game.notify('good', `${ITEMS[g.k].label} sold.`);
    this.bGhost = null;
    this.syncGhost();
  }
  confirmGhost() {
    const g = this.bGhost;
    if (!g || this.bProblem) return;
    if (g.move !== undefined) {
      if (g.from && g.from.x === g.x && g.from.y === g.y) return;
      const r = moveItem(this.game, g.move, { x: g.x, y: g.y });
      if (!r.ok) { this.game.notify('bad', r.message ?? 'Not there.'); return; }
      this.game.onFeedback('build');
      this.r.rise(`item:${g.x},${g.y}`);
      this.game.notify('good', `${ITEMS[g.k].label} moved.`);
      this.bGhost = null;
      this.syncGhost();
      return;
    }
    const r = toggleItem(this.game, { x: g.x, y: g.y }, g.k);
    if (!r.ok) { this.game.notify('bad', r.message ?? 'Not there.'); return; }
    this.game.onFeedback('build');
    const d = ITEMS[g.k];
    if (!g.sell) this.r.rise(`item:${g.x},${g.y}`);
    this.r.cost(g.x + (d.w ?? 1) / 2, g.y + (d.h ?? 1) / 2, d.cost, g.sell);
    this.game.notify('good', g.sell ? `${ITEMS[g.k].label} sold.` : `${ITEMS[g.k].label} built.`);
    this.bGhost = null;
    this.syncGhost();
  }
  /** What the Decorate tool places. */
  decorKind: ItemKind = 'flowers';
  /** The bend picked by tapping it, shown with a Remove bend action. -1 when none. */
  selBend = -1;
  /** A handle being held or dragged right now (read by the renderer). */
  drag: BendDrag | null = null;
  /** A released handle gliding to its tile, or back to its last valid one. */
  settle: BendUi['settle'] = null;
  preview: Preview | null = null;
  /** Where the clubhouse would stand (top-left tile) and why it cannot, while the player is choosing. */
  clubSpot: { x: number; y: number; problem: string | null } | null = null;
  /** True once the player has clicked or tapped a spot, so wandering the mouse to the Build button does not move it. */
  clubLocked = false;
  inspectTile: Pt | null = null;
  /** A facility the player just tapped: the Clubhouse panel scrolls to its card. */
  focusFacility: string | null = null;
  onChange: () => void = () => {};
  onSelect: (what: 'golfer' | 'hole' | 'club') => void = () => {};

  private mode: Mode = 'none';
  /** A marker of the planned new hole being dragged: its tee, its green or one of its turning points. */
  private pointers = new Map<number, Pt>();
  private start: Pt = { x: 0, y: 0 };
  /** The tile under the pointer when it went down: a tap places there even if the camera has moved since. */
  private startTile: Pt = { x: 0, y: 0 };
  private moved = false;
  private limited = false;
  private skipCost = 0;
  private lastTile: Pt | null = null;
  private pinch = { dist: 0, cx: 0, cy: 0 };
  private lastPan: Pt | null = null;
  private panVx = 0;
  private panVy = 0;
  private panT = 0;
  private glide = 0;
  private lastTap = { t: 0, x: 0, y: 0 };
  /** Let the map drift a little after a flick. While designing it stops exactly where the finger leaves it. */
  private startGlide() {
    cancelAnimationFrame(this.glide);
    const v = Math.hypot(this.panVx, this.panVy), cap = Math.min(1, GLIDE_MAX / (v || 1));
    this.panVx *= cap; this.panVy *= cap;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(40, now - last);
      last = now;
      this.r.cam.x -= (this.panVx * dt) / this.r.cam.zoom;
      this.r.cam.y -= (this.panVy * dt) / this.r.cam.zoom;
      this.r.clampCam(this.game.world);
      const f = Math.pow(GLIDE_KEEP, dt / 1000);
      this.panVx *= f;
      this.panVy *= f;
      if (Math.hypot(this.panVx, this.panVy) > 0.02) this.glide = requestAnimationFrame(step);
    };
    this.glide = requestAnimationFrame(step);
  }
  private holdTimer: number | null = null;
  private touch = false;
  private space = false;
  private hover: Pt | null = null;
  private lastMsg = '';

  constructor(private canvas: HTMLCanvasElement, private game: Game, private r: Renderer) {
    this.tool = game.settings.tool;
    this.brush = game.settings.brush;
    // the bend handles are read fresh every frame, so they can never fall out of step with the plan
    Object.defineProperty(this.overlay, 'plan', { get: () => this.proposal, enumerable: true, configurable: true });
    Object.defineProperty(this.overlay, 'bendUi', { get: () => this.bendUi(), enumerable: true, configurable: true });
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    // messages step aside while a finger is on the map
    canvas.addEventListener('pointerdown', () => document.body.classList.add('map-touched'));
    for (const n of ['pointerup', 'pointercancel']) window.addEventListener(n, () => document.body.classList.toggle('map-touched', this.pointers.size > 0));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.cancelPointer(e));
    canvas.addEventListener('pointerleave', () => {
      if (this.mode === 'none') this.clearHover();
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const b = canvas.getBoundingClientRect();
        this.r.zoomAt(e.clientX - b.left, e.clientY - b.top, Math.exp(-e.deltaY * 0.0015), this.game.world);
      },
      { passive: false },
    );
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === ' ') {
        this.space = true;
        e.preventDefault();
      } else if (e.key === 'Escape') {
        if (this.drag) { this.abortDrag(); return; }
        this.cancelStroke();
        if (this.proposal) this.discard();
        else this.setTool('inspect');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.redo();
      } else if (e.key === 'Enter' && this.proposal) this.confirm();
      else if (e.key === '[') this.setBrush(Math.max(0, this.brush - 1));
      else if (e.key === ']') this.setBrush(Math.min(BRUSH_RADII.length - 1, this.brush + 1));
      else if (e.key.toLowerCase() === 'p') { if (this.game.settings.paused) this.game.resume(); else this.game.pause(); }
      else if (e.key.startsWith('Arrow')) {
        // arrow keys pan the map, a screen-fifth at a time
        e.preventDefault();
        const step = Math.min(this.r.cw, this.r.ch) * 0.2 / this.r.cam.zoom;
        this.r.cancelCamera();
        if (e.key === 'ArrowLeft') this.r.cam.x -= step; else if (e.key === 'ArrowRight') this.r.cam.x += step;
        else if (e.key === 'ArrowUp') this.r.cam.y -= step; else this.r.cam.y += step;
        this.r.clampCam(this.game.world);
      } else if (e.key === '+' || e.key === '=') this.r.zoomAt(this.r.cw / 2, this.r.ch / 2, 1.25, this.game.world);
      else if (e.key === '-') this.r.zoomAt(this.r.cw / 2, this.r.ch / 2, 0.8, this.game.world);
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ') this.space = false;
    });
    window.addEventListener('blur', () => this.cancelStroke());
  }

  /** Bring a spot (a problem marker, say) into the middle of the free map area. */
  focusPoint(p: Pt, zoom = 0.9) {
    this.r.focus(p.x + 0.5, p.y + 0.5, zoom, this.game.world);
  }
  focusHole() {
    const h = this.game.hole(this.game.selectedHole);
    if (h) this.focusPoints([h.tee, h.cup, ...holeBends(h)]);
  }
  /** Zoom and centre so every given tile is on screen, clear of the panels. */
  focusPoints(pts: Pt[], maxZoom = 0.95) {
    // on a phone the zoom buttons sit over the right edge: keep pins clear of them
    const width = this.r.cw - this.r.insets.l - this.r.insets.r - (this.r.cw < 700 ? 110 : 40);
    const height = this.r.ch - this.r.insets.t - this.r.insets.b - 30;
    const points = pts.map((p) => projectGround(p.x * 32, p.y * 32));
    const spanX = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x)) + 240;
    const spanY = Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y)) + 130;
    // never so far out that the ground switches to the flat overview while building
    // (unless the player is already further out than that)
    const zoom = Math.max(Math.min(Renderer.OVERVIEW_ZOOM + 0.01, maxZoom), Math.min(maxZoom, width / spanX, Math.max(120, height) / spanY));
// the middle of what is seen, not of the map square: across the screen runs x - y, down it x + y
    const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
    const across = mid(pts.map((p) => p.x - p.y)), down = mid(pts.map((p) => p.x + p.y));
    this.r.focus((down + across) / 2 + 0.5, (down - across) / 2 + 0.5, zoom, this.game.world);
  }
  setTool(t: ToolId) {
    if (this.batch.size && (t === 'build' || t === 'bend' || t === 'tee' || t === 'cup')) {
      this.game.notify('info', 'Build or cancel your painting first, then work on the hole.');
      return;
    }
    if (t !== this.tool && !this.batch.size) { this.steps = []; this.undone = []; }
    // Picking anything that edits the course starts designing: the business clock holds until the player resumes.
    // Decorating, placing buildings and repairing turf are not design changes: guests keep playing while you do them.
    if (t !== 'inspect' && t !== 'pan' && t !== 'decor' && t !== 'repair') this.game.enterDesign();
    if (t !== 'decor' && this.bGhost) { this.bGhost = null; this.syncGhost(); }
    if (t !== 'decor' && this.placingClub) this.cancelClub();
    this.cancelStroke();
    if (this.pending && !(t === 'build' && this.tool === 'build')) { this.clearPending(); this.steps = []; this.undone = []; }
    if (t === 'build' && this.tool !== 'build') { this.parAuto = true; this.newFw = FAIRWAY_HALF.normal; }
    if (t !== 'build') { this.buildTee = null; this.buildCup = null; this.newBends = []; this.overlay.buildTee = null; this.overlay.buildLine = null; this.overlay.exclude = null; this.moveEnd = null; }
    else if (!this.buildTee) this.overlay.exclude = exclusionZones(this.game.world, 'tee');
    this.selBend = -1;
    this.held = null;
    if (!PAINT_TOOLS.includes(t)) this.pen = false;
    this.tool = t;
    this.game.settings.tool = t;
    this.overlay.tool = t;
    this.updateHover();
    this.onChange();
    if (t === 'bend') this.keepInView(this.routePoints()); // the hole to shape comes to the player
  }
  /** On touch, painting is a switch: until it is on, one finger only ever moves the map. */
  pen = false;
  setPen(on: boolean) {
    this.cancelStroke();
    this.pen = on && this.isPaint;
    this.onChange();
  }
  /** The pin picked up with a tap. Only this one can be dragged by touch; the rest of the map moves the view. */
  held: PinRef | null = null;
  /** Zoom one step in or out around the middle of the free map area. */
  zoomStep(factor: number) {
    const r = this.r, ins = r.insets;
    const c = r.toWorld((ins.l + r.cw - ins.r) / 2, (ins.t + r.ch - ins.b) / 2);
    r.focus(c.x, c.y, r.cam.zoom * factor, this.game.world);
  }
  setBrush(b: number) {
    this.brush = b;
    this.game.settings.brush = b;
    this.updateHover();
    this.onChange();
  }
  get isPaint() {
    return PAINT_TOOLS.includes(this.tool);
  }
  /** New hole: true once the tee spot has been tapped. */
  get buildStarted() {
    return !!this.buildTee;
  }
  /** While a new hole is placed: which end the next tap moves (Move tee / Move green), or null. */
  moveEnd: 'tee' | 'cup' | null = null;
  startMoveEnd(which: 'tee' | 'cup' | null) {
    this.moveEnd = which;
    this.overlay.exclude = which ? exclusionZones(this.game.world, which === 'tee' ? 'tee' : 'green') : null;
    this.onChange();
  }
  get isPlacement() {
    return this.tool === 'tee' || this.tool === 'cup' || this.tool === 'bend' || this.tool === 'build';
  }

  // ---- the proposal: what Build would do right now ----
  /** Pending placement, or the stacked paint strokes. Null when there is nothing to confirm. */
  get proposal(): EditPlan | null {
    if (this.pending) return this.pending;
    if (!this.batch.size) return null;
    if (this.proposalCache.rev !== this.rev) {
      const tools = [...this.batchTools.keys()];
      this.proposalCache = {
        rev: this.rev,
        plan: { tool: tools[0] ?? this.tool, label: tools.map((t) => TOOL_INFO[t].label).join(' + ') || 'Terrain', tiles: [...this.batch.values()], cost: Math.ceil(this.batchCost - 1e-9) },
      };
    }
    return this.proposalCache.plan;
  }
  /** Build the proposal, charging once. */
  confirm() {
    const p = this.proposal;
    if (!p) return;
    const res = this.game.commitEdit(p);
    this.lastMsg = res.message;
    if (res.ok) {
      // the new ground settles in, and the price shows where the work was done
      this.r.settle(p.tiles.map((t) => t.i));
      const at = planCentre(this.game.world, p);
      if (at) this.r.cost(at.x, at.y, p.cost);
      this.discard();
      // the hole just worked on stays in hand, and the tools come back
      if (p.newHole) this.selectHole(p.newHole.id);
      if (p.newHole || p.hole) this.setTool('pan');
      this.onBuilt(p.label, p.cost);
    }
    else this.onChange();
  }
  /** Throw away everything not yet built. Nothing is charged. */
  discard() {
    this.abortDrag(); // a handle in the air is put down first, so nothing it changed can come back
    this.batch.clear();
    this.stageKinds.clear();
    this.batchTools.clear();
    this.strokeUndo.clear();
    this.batchCost = 0;
    this.steps = [];
    this.undone = [];
    this.limited = false;
    this.rev++;
    this.clearPending();
    this.buildTee = null;
    this.buildCup = null;
    this.newBends = [];
    this.selBend = -1;
    this.held = null;
    this.pen = false;
    this.moveEnd = null;
    this.overlay.buildTee = null;
    this.overlay.buildLine = null;
    this.overlay.exclude = this.tool === 'build' ? exclusionZones(this.game.world, 'tee') : null;
    this.syncStagedOverlay();
    this.updateHover();
    this.onChange();
  }
  private snap(): Snap {
    return { tool: this.tool, pending: this.pending, newBends: this.newBends.map((b) => ({ ...b })), tee: this.buildTee, cup: this.buildCup, par: this.newPar, auto: this.parAuto, fw: this.newFw,
      batch: new Map(this.batch), kinds: new Map(this.stageKinds), tools: new Map(this.batchTools), cost: this.batchCost };
  }
  /** Remember how things stand, just before a step changes them. */
  private mark(s: Snap = this.snap()) {
    this.steps.push(s);
    if (this.steps.length > 60) this.steps.shift();
    this.undone = [];
  }
  private restore(s: Snap) {
    this.batch.clear();
    for (const [i, e] of s.batch) this.batch.set(i, e);
    this.stageKinds = new Map(s.kinds);
    this.batchTools = new Map(s.tools);
    this.batchCost = s.cost;
    this.newPar = s.par; this.parAuto = s.auto; this.newFw = s.fw;
    this.restoreRoute(s);
    this.selBend = -1;
    this.held = null;
    this.moveEnd = null;
    this.overlay.buildTee = this.buildTee;
    if (this.tool === 'build') this.overlay.exclude = this.pending ? null : exclusionZones(this.game.world, this.buildTee ? 'green' : 'tee');
    this.syncStagedOverlay();
    this.updateHover();
    this.onChange();
  }
  get canUndo() { return this.steps.length > 0 || !!this.proposal || (!this.buildStarted && this.game.undoStack.length > 0); }
  get canRedo() { return this.undone.length > 0 || (!this.proposal && !this.buildStarted && this.game.redoStack.length > 0); }
  /** Undo: steps back through unbuilt work first, one stroke or move at a time, then through built work. */
  undo(): boolean {
    this.cancelStroke();
    const step = this.steps.pop();
    if (step) {
      this.undone.push(this.snap());
      this.restore(step);
      return true;
    }
    if (this.proposal) {
      this.discard();
      this.game.notify('info', 'Unbuilt changes discarded.');
      return true;
    }
    const last = this.game.undoStack[this.game.undoStack.length - 1];
    const ok = this.game.undo();
    if (ok && last) {
      // undo is answered the same way as building: the ground settles back and the refund shows where it happened
      this.r.settle(last.plan.tiles.map((t) => t.i));
      const at = planCentre(this.game.world, last.plan);
      if (at) this.r.cost(at.x, at.y, last.cost, true);
    }
    this.onChange();
    return ok;
  }
  redo(): boolean {
    const step = this.undone.pop();
    if (step) {
      this.steps.push(this.snap());
      this.restore(step);
      return true;
    }
    if (this.proposal) return false;
    const ok = this.game.redo();
    this.onChange();
    return ok;
  }
  cancelBuild() {
    this.discard();
  }
  confirmBuild() {
    this.confirm();
  }
  private newHolePlan(tee: Pt, cup: Pt) {
    return planNewHole(this.game.world, this.game.nextHoleId(), tee, cup, { par: this.parAuto ? undefined : this.newPar, bends: this.newBends, fw: this.newFw, rate: this.game.newHoleRate });
  }
  /** Re-plan the pending new hole after its par or turning points changed. */
  private replanNew() {
    if (!this.buildTee || !this.buildCup) return; // nothing placed yet: the par just waits for the tee and green
    const why = this.tryReplan();
    if (why) this.game.notify('bad', why);
  }
  /** Re-plan the new hole with the markers where they are now. Null on success, otherwise why that layout is not allowed (nothing changes then). */
  private tryReplan(): string | null {
    if (!this.buildTee || !this.buildCup) return 'Place the tee and green first.';
    const plan = this.newHolePlan(this.buildTee, this.buildCup);
    if (typeof plan === 'string') return plan;
    this.pending = plan;
    this.rev++;
    this.showPlan(plan, []);
    this.overlay.buildTee = this.buildTee;
    this.overlay.buildLine = { from: this.buildTee, to: this.buildCup };
    this.preview = { tool: 'build', label: plan.label, tiles: plan.tiles.length, cost: plan.cost, affordable: plan.cost <= this.game.cash, message: '', stroking: false, limited: false };
    this.onChange();
    return null;
  }

  // ---- bend editing: grab, drag, release, Build ----
  /** The hole whose route is being shaped: the new hole being planned, or the selected hole with the Dogleg tool. Bends come from the plan, so cancel and undo need no bookkeeping. */
  private routeCtx(): { hole: Hole | null; tee: Pt; cup: Pt; bends: Pt[] } | null {
    if (this.placingClub) return null;
    if (this.tool === 'build' && this.pending?.newHole && this.buildTee && this.buildCup) return { hole: null, tee: this.buildTee, cup: this.buildCup, bends: this.newBends };
    if (this.tool === 'bend') {
      const hole = this.game.hole(this.game.selectedHole);
      if (!hole) return null;
      const at = this.pending?.hole?.after ?? hole;
      return { hole, tee: at.tee, cup: at.cup, bends: holeBends(at) };
    }
    return null;
  }
  /** Make these the bends of the route being shaped. Returns why not (and changes nothing) if the layout is not allowed. */
  private applyBends(bends: Pt[]): string | null {
    const c = this.routeCtx();
    if (!c) return 'Nothing to shape.';
    if (!c.hole) {
      const prev = this.newBends;
      this.newBends = bends;
      const why = this.tryReplan();
      if (why) this.newBends = prev;
      return why;
    }
    return this.reshape({ bends });
  }
  /** Change the standing hole being shaped, on top of what is already proposed for it. Returns why not, or null. */
  private reshape(to: Reshape): string | null {
    const hole = this.game.hole(this.game.selectedHole);
    if (!hole) return 'Build a hole first.';
    const at = this.pending?.hole?.after ?? hole;
    const plan = planReshape(this.game.world, hole, { tee: at.tee, cup: at.cup, bends: holeBends(at), fw: fairwayHalf(at), par: at.par, ...to });
    if (typeof plan === 'string') return plan;
    if (!plan) this.clearPending();
    else { this.pending = plan; this.showPlan(plan, []); }
    this.rev++;
    this.preview = null;
    this.onChange();
    return null;
  }
  /** What the interface needs to draw the handles, yardage and cost for the route being shaped. */
  private bendUi(): BendUi | null {
    const c = this.routeCtx();
    if (!c) return null;
    const stats = routeStats(c.tee, c.bends, c.cup);
    const d = this.drag;
    return {
      tee: c.tee, cup: c.cup, bends: c.bends,
      par: this.pending?.hole?.after.par ?? this.pending?.newHole?.par ?? c.hole?.par ?? this.newPar,
      cost: this.pending?.cost ?? 0,
      legs: stats.legs, total: stats.total,
      selected: this.selBend, held: this.held, mids: this.mids(c),
      drag: d ? { kind: d.kind, i: d.i, engaged: d.engaged, tip: d.tip, tile: d.tile, problem: d.problem, attempt: d.attempt, touch: d.touch, since: d.t0 } : null,
      settle: this.settle,
    };
  }
  /** The middle of every leg long enough to take another bend. */
  private mids(c: { tee: Pt; cup: Pt; bends: Pt[] }): { i: number; at: Pt }[] {
    if (c.bends.length >= MAX_BENDS) return [];
    const pts = [c.tee, ...c.bends, c.cup];
    const out: { i: number; at: Pt }[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) >= MIN_BEND_GAP * 3) out.push({ i, at: { x: (a.x + b.x) / 2 + 0.5, y: (a.y + b.y) / 2 + 0.5 } });
    }
    return out;
  }
  /** The tee, green or bend whose visible pin is under this screen point, using the same geometry the renderer draws. */
  private handleAt(p: Pt): { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number; tile: Pt } | null {
    const c = this.routeCtx();
    if (!c) return null;
    const reach = this.touch ? 34 : 20;
    const pts: { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number; tile: Pt }[] = c.bends.map((b, i) => ({ kind: 'bend' as const, i, tile: b }));
    pts.push({ kind: 'tee', i: 0, tile: c.tee }, { kind: 'cup', i: 0, tile: c.cup });
    let best: (typeof pts)[number] | null = null;
    let bestD = reach;
    for (const q of pts) {
      const g = this.r.pinGeom({ x: q.tile.x + 0.5, y: q.tile.y + 0.5 });
      const d = distToSegment(p, g.head, g.base, g.r);
      if (d < bestD) { bestD = d; best = q; }
    }
    for (const m of this.mids(c)) {
      const g = this.r.toScreen(m.at.x, m.at.y);
      const d = Math.hypot(p.x - g.x, p.y - g.y);
      if (d < (this.touch ? 28 : 16) && d - 12 < bestD) { bestD = d - 12; best = { kind: 'mid', i: m.i, tile: { x: Math.floor(m.at.x), y: Math.floor(m.at.y) } }; }
    }
    return best ? { ...best, tile: { ...best.tile } } : null;
  }
  private beginDrag(p: Pt, h: { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number; tile: Pt }, touch: boolean) {
    const base = this.r.toScreen(h.tile.x + 0.5, h.tile.y + 0.5);
    const t0 = performance.now();
    this.settle = null;
    this.drag = {
      kind: h.kind, i: h.i, touch, engaged: false, moved: false, dirty: false, t0, moveAt: 0,
      tip: { x: h.tile.x + 0.5, y: h.tile.y + 0.5 }, tile: { ...h.tile }, cur: { ...h.tile }, tried: { ...h.tile }, attempt: null, problem: null,
      ptr: p, grabOff: { x: base.x - p.x, y: base.y - p.y },
      snap: this.snap(),
    };
    this.engageDrag(); // a pin is picked up the moment it is touched: with a hole in hand, two fingers move the map
  }
  private engageDrag() {
    const d = this.drag;
    if (!d || d.engaged) return;
    d.engaged = true;
    d.t0 = performance.now();
    if (d.kind === 'bend') this.selBend = d.i;
    if (this.game.preferences.haptics) navigator.vibrate?.(14);
    this.onChange();
    const tick = () => {
      if (this.drag !== d) return;
      this.retarget();
      this.edgePan(d);
      this.evalDrag();
      this.dragRaf = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(this.dragRaf);
    this.dragRaf = requestAnimationFrame(tick);
  }
  private dragRaf = 0;
  /** Where the pin tip is for the finger's position: it keeps the offset it was grabbed with, and on touch moves slower than the finger. */
  private retarget() {
    const d = this.drag;
    if (!d || !d.engaged) return;
    const k = d.touch ? PIN_GAIN : 1;
    d.tip = this.r.toWorld(this.start.x + (d.ptr.x - this.start.x) * k + d.grabOff.x, this.start.y + (d.ptr.y - this.start.y) * k + d.grabOff.y);
    d.cur = { x: Math.floor(d.tip.x), y: Math.floor(d.tip.y) };
  }
  /** Check the tile under the pin tip, once per frame and only when it changed. A bad spot is shown, not refused silently. */
  private evalDrag() {
    const d = this.drag;
    if (!d || !d.engaged || (d.cur.x === d.tried.x && d.cur.y === d.tried.y)) return;
    d.tried = { ...d.cur };
    const c = this.routeCtx();
    if (!c) return;
    const t = d.cur;
    let why: string | null;
    if (d.tile.x === t.x && d.tile.y === t.y) why = null;
    else if (!inBounds(this.game.world, t.x, t.y)) why = 'That is off the property.';
    else if (d.kind === 'mid') {
      // the plus sign becomes a real bend as soon as it reaches ground that takes one
      const next = c.bends.map((b) => ({ ...b }));
      next.splice(d.i, 0, { ...t });
      why = bendProblem(this.game.world, c.tee, c.cup, next, d.i, t) ?? this.applyBends(next);
      if (!why) { d.kind = 'bend'; this.selBend = d.i; }
    }
    else if (d.kind === 'bend') why = bendProblem(this.game.world, c.tee, c.cup, c.bends, d.i, t) ?? this.applyBends(moveBendTo(c.bends, d.i, t));
    else if (c.hole) why = this.reshape(d.kind === 'tee' ? { tee: t } : { cup: t });
    else {
      const was = { tee: this.buildTee, cup: this.buildCup };
      if (d.kind === 'tee') this.buildTee = t; else this.buildCup = t;
      why = this.tryReplan();
      if (why) { this.buildTee = was.tee; this.buildCup = was.cup; }
    }
    if (why) { d.attempt = { ...t }; d.problem = why; }
    else { d.attempt = null; d.problem = null; if (d.tile.x !== t.x || d.tile.y !== t.y) d.dirty = true; d.tile = { ...t }; }
  }
  /** While a handle is held near a screen edge nothing blocks, the map drifts that way, gently and faster the closer it gets. */
  private edgePan(d: BendDrag) {
    const now = performance.now();
    const dt = Math.min(0.05, (now - (d.panAt ?? now)) / 1000);
    d.panAt = now;
    if (!d.moved || dt <= 0) return;
    const ins = this.r.insets;
    const zone = 48;
    // an open edge reacts near the screen edge; an edge under a panel only once the finger has gone under it
    const depth = (fromEdge: number, inset: number) => (inset <= 24 ? Math.max(0, zone - fromEdge) : Math.max(0, inset - fromEdge)) / zone;
    const q = d.ptr;
    const vx = Math.min(1, depth(this.r.cw - q.x, ins.r)) - Math.min(1, depth(q.x, ins.l));
    const vy = Math.min(1, depth(this.r.ch - q.y, ins.b)) - Math.min(1, depth(q.y, ins.t));
    if (!vx && !vy) return;
    const speed = 170; // px per second right at the edge
    this.r.cancelCamera();
    cancelAnimationFrame(this.glide);
    this.r.cam.x += (vx * speed * dt) / this.r.cam.zoom;
    this.r.cam.y += (vy * speed * dt) / this.r.cam.zoom;
    this.r.clampCam(this.game.world);
    this.retarget();
  }
  /** Put everything back as it was when the handle was picked up (a second finger, a lost pointer, Escape). Never commits. */
  private abortDrag() {
    const d = this.drag;
    if (!d) return;
    this.stopHold();
    cancelAnimationFrame(this.dragRaf);
    if (d.engaged && d.dirty) this.restoreRoute(d.snap);
    this.drag = null;
    this.settle = null;
    if (this.mode === 'handle') this.mode = 'none';
    this.onChange();
  }
  private restoreRoute(s: Snap) {
    this.buildTee = s.tee;
    this.buildCup = s.cup;
    this.newBends = s.newBends.map((b) => ({ ...b }));
    this.pending = s.pending;
    this.rev++;
    if (s.pending) this.showPlan(s.pending, []);
    else { this.overlay.ghost = null; this.overlay.hoverTiles = []; this.overlay.changed = new Set(); }
    this.overlay.buildLine = s.pending?.newHole && s.tee && s.cup ? { from: s.tee, to: s.cup } : null;
  }
  /** Finger or mouse released. A drag keeps the proposed layout (or glides back from an invalid spot); a plain tap only selects. */
  private finishDrag() {
    const d = this.drag;
    this.stopHold();
    cancelAnimationFrame(this.dragRaf);
    this.drag = null;
    if (!d) return;
    if (d.dirty) this.mark(d.snap);
    if (d.kind === 'mid' && !d.moved) { this.bendAt(d.i, d.tile); return; }
    if (d.engaged && (d.moved || d.dirty)) {
      const to = { x: d.tile.x + 0.5, y: d.tile.y + 0.5 };
      this.settle = { kind: d.kind, i: d.i, from: d.tip, to, t0: performance.now(), dur: d.problem ? 300 : 150 };
      if (d.problem) this.game.notify('bad', `${d.problem} The handle went back.`);
      else if (this.game.preferences.haptics) navigator.vibrate?.(6);
    } else if (d.kind === 'bend') this.selBend = d.i;
    this.onChange();
  }
  /** Put a bend into leg `i` at this tile, selected and ready to drag. */
  private bendAt(i: number, t: Pt) {
    const c = this.routeCtx();
    if (!c) return;
    const next = c.bends.map((b) => ({ ...b }));
    next.splice(i, 0, { ...t });
    const s = this.snap();
    const why = bendProblem(this.game.world, c.tee, c.cup, next, i, t) ?? this.applyBends(next);
    if (why) { this.game.notify('bad', why); return; }
    this.mark(s);
    this.selBend = i;
    this.held = { kind: 'bend', i };
    this.r.pulse(t.x + 0.5, t.y + 0.5);
    this.onChange();
  }
  /** Tap on empty ground: the Dogleg tool adds a bend there; anywhere else it just lets go of the selection. */
  private tapRoute(t: Pt): boolean {
    const c = this.routeCtx();
    if (!c) return false;
    // another hole's ground: shape that one instead, unless this one has unbuilt changes
    const w = this.game.world, z = w.zone[idx(w, t.x, t.y)];
    if (c.hole && z && z !== c.hole.id && !this.pending) { this.selectHole(z); this.r.pulse(t.x + 0.5, t.y + 0.5); this.keepInView(this.routePoints()); return true; }
    this.held = null;
    this.selBend = -1;
    this.onChange();
    return true;
  }
  private routePoints(): Pt[] {
    const c = this.routeCtx();
    return c ? [c.tee, ...c.bends, c.cup] : [];
  }
  /** True while a finger or the mouse is down on the map, or a handle is held: the camera must not move then. */
  get interacting() {
    return this.mode !== 'none' || !!this.drag || this.pointers.size > 0;
  }
  /** If any pin of the route is hidden (off screen, or under the Build bar once it has grown), frame the route. Waits a moment for the bar to settle. */
  private keepInView(pts: Pt[], tries = 0) {
    window.setTimeout(() => {
      // never move the camera under a placement or a drag: try again once the pointer is up
      if (this.interacting) { if (tries < 8) this.keepInView(pts, tries + 1); return; }
      const ins = this.r.insets;
      const hidden = pts.some((q) => {
        const g = this.r.pinGeom({ x: q.x + 0.5, y: q.y + 0.5 });
        return g.base.x < ins.l + 14 || g.base.x > this.r.cw - ins.r - 14 || g.head.y - g.r < ins.t || g.base.y > this.r.ch - ins.b - 6;
      });
      if (hidden && (this.shaping || this.buildTee)) this.focusPoints(pts, Math.min(0.95, this.r.cam.zoom));
    }, 280);
  }
  /** The build bar has just risen over the last stroke: lift the map by exactly that much. Otherwise the map is the player's to move. */
  private keepStrokeInView(at: Pt, tries = 0) {
    window.setTimeout(() => {
      if (this.interacting) { if (tries < 8) this.keepStrokeInView(at, tries + 1); return; }
      const r = this.r, ins = r.insets;
      const over = r.toScreen(at.x + 0.5, at.y + 0.5).y - (r.ch - ins.b - 30);
      if (!this.batch.size || over <= 0) return;
      const cx = (ins.l + r.cw - ins.r) / 2, cy = (ins.t + r.ch - ins.b) / 2;
      const c = r.toWorld(cx, cy + over);
      r.focus(c.x, c.y, r.cam.zoom, this.game.world);
    }, 300);
  }
  /** Add a bend in the middle of the longest leg, ready to drag. */
  addBend() {
    const c = this.routeCtx();
    if (!c) return;
    const r = suggestBend(this.game.world, c.tee, c.cup, c.bends);
    if (typeof r === 'string') { this.game.notify('bad', r); return; }
    const s = this.snap();
    const fail = this.applyBends(r.bends);
    if (fail) { this.game.notify('bad', fail); return; }
    this.mark(s);
    this.selBend = r.index;
    this.held = { kind: 'bend', i: r.index };
    const p = r.bends[r.index];
    this.r.pulse(p.x + 0.5, p.y + 0.5);
    this.keepInView([c.tee, ...r.bends, c.cup]);
    this.onChange();
  }
  /** The Remove bend action for the selected bend. Only changes the preview; Build keeps it, Cancel brings it back. */
  removeSelectedBend() {
    const c = this.routeCtx();
    if (!c || this.selBend < 0 || this.selBend >= c.bends.length) return;
    const s = this.snap();
    const fail = this.applyBends(removeBendAt(c.bends, this.selBend));
    if (fail) { this.game.notify('bad', fail); return; }
    this.mark(s);
    this.held = null;
    this.selBend = -1;
    this.onChange();
  }
  private ideas = 0;
  /** New hole: lay out a good one on open land, ready to adjust. Asking again gives another idea. */
  suggest() {
    if (this.tool !== 'build') return;
    // a tee the player put down is kept; one that came from the last idea is not
    const own = this.buildTee && !this.buildCup ? this.buildTee : null;
    const f = suggestHole(this.game.world, this.game.nextHoleId(), { par: this.parAuto ? undefined : this.newPar, tee: own, fw: this.newFw, seed: this.ideas++, upright: this.r.ch > this.r.cw });
    if (!f) { this.game.notify('bad', own ? 'No good hole starts from that tee. Try another spot for it.' : 'No room for that hole on your land. Try a shorter par, or buy land.'); return; }
    const s = this.snap(), was = { tee: this.buildTee, cup: this.buildCup, bends: this.newBends };
    this.buildTee = f.tee; this.buildCup = f.cup; this.newBends = f.bends;
    const why = this.tryReplan();
    if (why) { this.buildTee = was.tee; this.buildCup = was.cup; this.newBends = was.bends; this.game.notify('bad', why); return; }
    this.mark(s);
    this.overlay.exclude = null;
    this.held = null;
    this.selBend = -1;
    this.focusPoints([f.tee, ...f.bends, f.cup]);
    this.onChange();
  }
  /** Give the hole a ready-made shape between its tee and green. */
  setShape(shape: ShapeId) {
    const c = this.routeCtx();
    if (!c) return;
    const bends = shapeBends(this.game.world, c.tee, c.cup, shape);
    if (!bends) { this.game.notify('bad', 'No room for that shape here. Move the tee or green, or try the other way.'); return; }
    if (sameBends(bends, c.bends)) return;
    const s = this.snap();
    const fail = this.applyBends(bends);
    if (fail) { this.game.notify('bad', fail); return; }
    this.mark(s);
    this.held = null;
    this.selBend = -1;
    this.keepInView(this.routePoints());
    this.onChange();
  }
  /** Which ready-made shape the hole has now, if any. */
  get shape(): ShapeId | null {
    const c = this.routeCtx();
    if (!c) return null;
    return (['straight', 'left', 'right', 's'] as ShapeId[]).find((k) => { const b = shapeBends(this.game.world, c.tee, c.cup, k); return !!b && sameBends(b, c.bends); }) ?? null;
  }
  /** Fairway half-width of the hole in hand. */
  get width(): number {
    const c = this.routeCtx();
    return c?.hole ? fairwayHalf(this.pending?.hole?.after ?? c.hole) : this.newFw;
  }
  setWidth(fw: number) {
    const c = this.routeCtx();
    if (fw === this.width) return;
    const s = this.snap();
    if (c?.hole) { const why = this.reshape({ fw }); if (why) { this.game.notify('bad', why); return; } }
    else { this.newFw = fw; this.replanNew(); }
    this.mark(s);
    this.onChange();
  }
  /** The par of the hole in hand: the one picked, or the one its length suggests. */
  get par(): number | null {
    const c = this.routeCtx();
    if (c?.hole) return (this.pending?.hole?.after ?? c.hole).par;
    return this.pending?.newHole?.par ?? (this.parAuto ? null : this.newPar);
  }
  private verdictFor: { plan: EditPlan; v: { id: number; before: number | null; after: number; tip: string; problem: string | null }[] } | null = null;
  /** What the unbuilt work does to the holes it touches: each one's rating before and after. Held back while a finger is dragging. */
  verdict(): { id: number; before: number | null; after: number; tip: string; problem: string | null }[] {
    const plan = this.proposal;
    if (!plan) { this.verdictFor = null; return []; }
    if (this.verdictFor?.plan === plan || this.interacting) return this.verdictFor?.v ?? [];
    const g = this.game, w = worldWith(g.world, plan);
    const ids = plan.newHole ? [plan.newHole.id] : plan.hole ? [plan.hole.id] : touchedHoles(g.world, plan).slice(0, 2);
    const v = ids.flatMap((id) => {
      const h = w.holes.find((x) => x.id === id), old = g.world.holes.find((x) => x.id === id);
      if (!h) return [];
      const q = holeQuality(w, h, g.qualityCtx);
      return [{ id, before: old ? g.holeReport(old).overall : null, after: q.overall, tip: q.suggestion, problem: validateHole(w, h).problems[0] ?? null }];
    });
    this.verdictFor = { plan, v };
    return v;
  }
  /** True while a route is being shaped (the Dogleg tool, or a new hole with its tee and green placed). */
  get shaping() {
    return !!this.routeCtx();
  }
  get shapingBends(): Pt[] {
    return this.routeCtx()?.bends ?? [];
  }
  setNewPar(par: number) {
    const s = this.snap();
    if (this.tool === 'bend') { const why = this.reshape({ par }); if (why) { this.game.notify('bad', why); return; } }
    else { this.newPar = par; this.parAuto = false; this.replanNew(); }
    if (this.pending || this.tool === 'bend') this.mark(s);
    this.onChange();
  }
  /** Choose which hole the hole tools work on; unbuilt placements belonged to the old one. */
  selectHole(id: number) {
    if (this.game.selectedHole !== id) { this.abortDrag(); if (this.pending) { this.clearPending(); this.steps = []; this.undone = []; } this.selBend = -1; this.held = null; }
    this.game.selectedHole = id;
    this.onChange();
  }
  private clearPending() {
    this.pending = null;
    this.overlay.ghost = null;
    this.rev++;
  }
  private syncStagedOverlay() {
    this.overlay.staged = new Set(this.batch.keys());
    this.overlay.stagedKind = new Map([...this.batch.keys()].map((i) => [i, this.stageKinds.get(i) ?? this.tool]));
  }
  private stageKinds = new Map<number, ToolId>();

  /** Roll back the stroke in progress (a second finger landed, or the pointer was lost). */
  private cancelStroke() {
    this.stopHold();
    this.abortDrag();
    if (this.mode === 'hold') this.mode = 'none';
    if (this.mode === 'paint') {
      for (const [i, prev] of this.strokeUndo) {
        const now = this.batch.get(i);
        this.batchCost += (prev?.cost ?? 0) - (now?.cost ?? 0);
        if (prev) this.batch.set(i, prev);
        else this.batch.delete(i);
      }
      this.rev++;
    }
    this.before = null;
    this.overlay.ring = null;
    this.overlay.loupe = null;
    this.strokeUndo.clear();
    this.limited = false;
    this.syncStagedOverlay();
    if (this.mode === 'paint' || this.mode === 'place') this.mode = 'none';
    this.updateHover();
  }

  private local(e: PointerEvent): Pt {
    const b = this.canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  }
  private tileAt(p: Pt): Pt {
    const w = this.r.toWorld(p.x, p.y);
    return { x: Math.floor(w.x), y: Math.floor(w.y) };
  }
  private overCanvas(e: PointerEvent): boolean {
    return document.elementFromPoint(e.clientX, e.clientY) === this.canvas;
  }

  private down(e: PointerEvent) {
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    cancelAnimationFrame(this.glide);
    this.panVx = this.panVy = 0;
    this.panT = performance.now();
    if (this.pointers.size >= 2) {
      // A second finger means pinch or two-finger pan. Never an edit: roll back anything the first finger started.
      this.stopHold();
      if (this.mode === 'paint' && performance.now() - this.strokeAt > KEEP_STROKE_MS) { this.endStroke(); this.mode = 'none'; }
      this.cancelStroke();
      this.clearHover();
      this.mode = 'pinch';
      const [a, b] = [...this.pointers.values()];
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      return;
    }
    if (this.mode === 'pinch') return; // a finger left over from a pinch must lift before anything else happens
    this.start = p;
    this.startTile = this.tileAt(p); // the tile the finger actually landed on, whatever the camera does next
    this.moved = false;
    this.touch = e.pointerType !== 'mouse';
    this.game.followGolfer = 0;
    const handle = this.handleAt(p);
    this.pressed = null;
    if (handle && this.touch && !(this.held?.kind === handle.kind && this.held.i === handle.i)) this.pressed = handle; // a tap picks it up; a drag still moves the map
    else if (handle && !(e.button === 1 || e.button === 2 || this.space)) {
      this.mode = 'handle';
      this.beginDrag(p, handle, this.touch);
      return;
    }
    // While the camera is gliding to frame something, the ground under a finger is moving: a tap then must not place anything on it.
    // The touch still pans (and stops the glide); a placement tap is simply not taken.
    if ((this.placingClub || this.isPlacement || this.tool === 'land' || this.tool === 'decor') && this.r.cameraMoving) {
      this.mode = 'pan';
      return;
    }
    const panByButton = e.button === 1 || e.button === 2 || this.space || this.tool === 'pan';
    if (panByButton) {
      this.mode = 'pan';
      return;
    }
    if (this.tool === 'inspect' || this.placingClub) this.mode = 'inspect';
    else if (this.touch && (this.isPaint || this.isPlacement || this.tool === 'land' || this.tool === 'decor')) {
      // Touch: a tap uses the tool and a drag moves the map. Only the Paint switch lets a drag change the ground.
      this.mode = 'hold';
      this.hover = this.tileAt(p);
      if (this.isPaint && this.pen) {
        this.holdTimer = window.setTimeout(() => {
          this.holdTimer = null;
          if (this.mode === 'hold' && this.pointers.size === 1) this.startStroke(this.start);
        }, PAINT_WAIT_MS);
      }
    } else if (this.isPaint) this.startStroke(p);
    else {
      this.mode = 'place';
      this.hover = this.tileAt(p);
      this.updateHover();
    }
  }

  /** An idle pin or plus sign the finger landed on. */
  private pressed: (PinRef & { tile: Pt }) | null = null;
  private before: Snap | null = null;
  private strokeAt = 0;
  private startStroke(p: Pt) {
    if (this.pending) this.clearPending();
    this.before = this.snap();
    this.strokeAt = performance.now();
    this.mode = 'paint';
    this.strokeUndo.clear();
    this.limited = false;
    this.skipCost = 0;
    this.lastTile = null;
    this.hover = this.tileAt(p);
    this.showBrush(p);
    this.paintTo(this.hover);
  }
  /** The brush as a ring under the finger, and on touch a magnified view of what the finger hides. */
  private showBrush(p: Pt) {
    const t = this.r.toWorld(p.x, p.y);
    this.overlay.ring = { x: t.x, y: t.y, r: BRUSH_RADII[this.brush] + 0.35 };
    this.overlay.loupe = this.touch ? { ...p } : null;
  }
  private stopHold() {
    if (this.holdTimer !== null) window.clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }
  /** True while a finger is resting, waiting to see whether it will tap, hold or drag. */
  get holding() {
    return this.mode === 'hold';
  }

  private move(e: PointerEvent) {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (this.mode === 'pinch') {
      if (this.pointers.size < 2) return;
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      this.r.cancelCamera();
      this.r.cam.x -= (cx - this.pinch.cx) / this.r.cam.zoom;
      this.r.cam.y -= (cy - this.pinch.cy) / this.r.cam.zoom;
      if (this.pinch.dist > 0) this.r.zoomAt(cx, cy, Math.pow(d / this.pinch.dist, PINCH_GAIN), this.game.world);
      this.r.clampCam(this.game.world);
      this.pinch = { dist: d, cx, cy };
      return;
    }
    if (this.mode === 'handle') {
      const d = this.drag;
      if (!d || !d.engaged) return;
      d.ptr = p;
      if (!d.moved && Math.hypot(p.x - this.start.x, p.y - this.start.y) > (d.touch ? 6 : 3)) { d.moved = true; d.moveAt = performance.now(); }
      this.retarget(); // the handle follows at once; checking the ground waits for the next frame
      return;
    }
    if (!this.pointers.has(e.pointerId) && this.mode === 'none' && !this.overCanvas(e)) return;
    if (this.mode === 'none' && e.pointerType !== 'mouse') return; // no hover on touch screens
    const over = this.overCanvas(e);
    const far = Math.hypot(p.x - this.start.x, p.y - this.start.y) > SLOP;
    if (this.mode === 'hold' && far) {
      this.stopHold();
      if (this.isPaint && this.pen) this.startStroke(this.start);
      else {
        this.mode = 'pan';
        this.lastPan = p; // the map starts from here, without a jump
        this.overlay.hoverTiles = [];
        this.preview = null;
        this.onChange();
      }
    }
    if (this.mode === 'hold') return;
    if (this.mode === 'pan' && this.touch && !this.moved && !far && !this.lastPan) return; // a finger that only trembles moves nothing
    if (this.mode === 'pan' || (this.mode === 'inspect' && (this.touch ? far : Math.hypot(p.x - this.start.x, p.y - this.start.y) > 6))) {
      if (this.mode === 'inspect') this.mode = 'pan';
      if (this.touch && !this.moved && !this.lastPan) this.lastPan = p;
      const prev = this.lastPan ?? this.start;
      const nowT = performance.now(), dtv = Math.max(8, nowT - this.panT);
      this.panVx = 0.6 * this.panVx + 0.4 * ((p.x - prev.x) / dtv);
      this.panVy = 0.6 * this.panVy + 0.4 * ((p.y - prev.y) / dtv);
      this.panT = nowT;
      // direct manipulation: the map follows the finger exactly, and any automatic move stops
      this.r.cancelCamera();
      this.r.cam.x -= (p.x - prev.x) / this.r.cam.zoom;
      this.r.cam.y -= (p.y - prev.y) / this.r.cam.zoom;
      this.r.clampCam(this.game.world);
      this.lastPan = p;
      this.moved = true;
      return;
    }
    this.lastPan = null;
    if (Math.hypot(p.x - this.start.x, p.y - this.start.y) > 4) this.moved = true;
    if (this.mode === 'paint') {
      if (over) {
        const t = this.tileAt(p);
        this.hover = t;
        this.showBrush(p);
        if (!this.lastTile || t.x !== this.lastTile.x || t.y !== this.lastTile.y) this.paintTo(t);
      }
      return;
    }
    if (over) {
      this.hover = this.tileAt(p);
      this.overlay.hoverPt = this.r.toWorld(p.x, p.y);
      this.updateHover();
    } else if (this.mode === 'none') this.clearHover();
  }

  private up(e: PointerEvent) {
    const p = this.local(e);
    this.pointers.delete(e.pointerId);
    this.lastPan = null;
    if (this.mode === 'pinch') {
      if (this.pointers.size === 0) {
        this.mode = 'none';
      }
      return;
    }
    if (this.mode === 'handle') {
      // a drag keeps the proposed layout; a tap only selects the bend
      if (this.drag) { this.drag.ptr = p; this.retarget(); this.evalDrag(); }
      this.finishDrag();
      this.mode = 'none';
      this.onChange();
      return;
    }
    const pin = this.pressed;
    this.pressed = null;
    if (pin && !this.moved && this.mode !== 'paint' && this.overCanvas(e)) {
      this.stopHold();
      this.mode = 'none';
      if (pin.kind === 'mid') this.bendAt(pin.i, pin.tile);
      else { this.held = { kind: pin.kind, i: pin.i }; this.selBend = pin.kind === 'bend' ? pin.i : -1; }
      if (this.game.preferences.haptics) navigator.vibrate?.(14);
      this.onChange();
      return;
    }
    if (this.mode === 'pan' && !this.moved && this.tool === 'pan' && e.button !== 1 && e.button !== 2 && this.overCanvas(e)) {
      // the hand tool: tap any hole to shape it
      const t = this.tileAt(p), w = this.game.world;
      const id = inBounds(w, t.x, t.y) ? w.zone[idx(w, t.x, t.y)] : 0;
      if (id && !this.proposal) { this.selectHole(id); this.setTool('bend'); this.keepInView(this.routePoints()); }
    }
    if (this.mode === 'pan' && this.moved && e.pointerType !== 'mouse' && performance.now() - this.panT < 60 && this.tool === 'inspect' && Math.hypot(this.panVx, this.panVy) > 0.25) this.startGlide();
    const over = this.overCanvas(e);
    if (this.mode === 'inspect' && !this.moved && e.pointerType !== 'mouse') {
      // double-tap the map to step in; a second double-tap steps out again
      const now = performance.now();
      if (now - this.lastTap.t < 320 && Math.hypot(p.x - this.lastTap.x, p.y - this.lastTap.y) < 28) {
        const zoomOut = this.r.cam.zoom > 1.3;
        const at = this.r.toWorld(p.x, p.y);
        this.r.focus(at.x, at.y, this.r.cam.zoom * (zoomOut ? 0.65 : 1.45), this.game.world);
        this.lastTap.t = 0;
        this.mode = 'none';
        return;
      }
      this.lastTap = { t: now, x: p.x, y: p.y };
    }
    if (this.mode === 'hold') {
      // A clean tap: stamp the brush once, or drop the tee/cup/dogleg/new-hole marker for review.
      this.stopHold();
      if (over && this.isPaint && !this.pen) this.game.notify('info', 'Tap Paint first, then draw with one finger.');
      else if (over && this.isPaint) {
        this.startStroke(this.start);
        this.endStroke();
      } else if (over) this.commitPlace(this.startTile);
    } else if (this.mode === 'inspect' && !this.moved) this.inspectAt(p);
    else if (this.mode === 'paint') this.endStroke();
    else if (this.mode === 'place' && over) this.commitPlace(this.moved ? this.tileAt(p) : this.startTile);
    this.mode = 'none';
    if (e.pointerType === 'mouse') this.updateHover();
    else this.clearHover();
  }

  private cancelPointer(e: PointerEvent) {
    this.pointers.delete(e.pointerId);
    this.lastPan = null;
    this.stopHold();
    this.cancelStroke();
    this.mode = this.pointers.size ? 'pinch' : 'none';
  }

  private clearHover() {
    this.hover = null;
    this.overlay.hoverTiles = [];
    this.overlay.changed = new Set();
    this.overlay.blocked = new Set();
    this.overlay.hoverPt = null;
    this.preview = null;
    this.onChange();
  }

  /** Recompute the footprint, affected tiles and cost for the tile under the pointer. */
  updateHover() {
    const world = this.game.world;
    const h = this.hover;
    if (this.placingClub) {
      if (h) this.aimClub(h, false);
      return;
    }
    this.overlay.tool = this.tool;
    if (this.pending && this.mode !== 'place' && this.isPlacement) {
      this.onChange();
      return;
    }
    if (!h || !inBounds(world, h.x, h.y) || (!this.isPaint && this.tool !== 'tee' && this.tool !== 'cup' && this.tool !== 'bend' && this.tool !== 'build' && this.tool !== 'land')) {
      this.overlay.hoverTiles = [];
      this.overlay.changed = new Set();
      this.overlay.blocked = new Set();
      this.preview = null;
      this.onChange();
      return;
    }
    if (this.tool === 'land') {
      this.overlay.hoverTiles = [];
      this.overlay.changed = new Set();
      this.overlay.blocked = new Set();
      const col = Math.floor(h.x / CFG.land.pw);
      const row = Math.floor(h.y / CFG.land.ph);
      this.overlay.parcel = { col, row };
      this.preview = null;
      this.onChange();
      return;
    }
    if (this.tool === 'build') {
      const foot = boxTiles(world, h);
      this.overlay.hoverTiles = foot;
      this.overlay.changed = new Set();
      const placingEnd: 'tee' | 'green' | null = this.moveEnd ? (this.moveEnd === 'tee' ? 'tee' : 'green') : !this.buildTee ? 'tee' : !this.pending ? 'green' : null;
      this.overlay.exclude = placingEnd ? exclusionZones(world, placingEnd) : null;
      const endWhy = placingEnd ? endpointProblem(world, h, placingEnd) : null;
      this.overlay.blocked = endWhy ? new Set(foot) : new Set();
      this.overlay.buildTee = this.buildTee;
      this.overlay.buildLine = this.buildTee ? { from: this.buildTee, to: h } : null;
      if (this.buildTee && !this.pending) {
        const plan = this.newHolePlan(this.buildTee, h);
        if (typeof plan === 'string') this.preview = { tool: 'build', label: '', tiles: 0, cost: 0, affordable: false, message: plan, stroking: false, limited: false };
        else this.preview = { tool: 'build', label: plan.label, tiles: plan.tiles.length, cost: plan.cost, affordable: plan.cost <= this.game.cash, message: '', stroking: false, limited: false };
      } else if (!this.buildTee) this.preview = { tool: 'build', label: '', tiles: 0, cost: 0, affordable: !endWhy, message: endWhy ?? 'Step 1 of 2: tap where the tee box goes. Keep clear of the red rings.', stroking: false, limited: false };
      this.onChange();
      return;
    }
    if (this.isPaint) {
      const foot = brushTiles(world, h.x, h.y, this.brush);
      const plan = planPaint(world, this.tool, foot.filter((i) => !this.batch.has(i)));
      const changed = new Set(plan.tiles.map((t) => t.i));
      const blocked = new Set(foot.filter((i) => !changed.has(i) && blockReason(world, this.tool, i, stagedState(world, i, this.batch)) !== null));
      this.overlay.hoverTiles = foot;
      this.overlay.changed = changed;
      this.overlay.blocked = blocked;
      if (this.mode === 'paint') return;
      const afford = plan.cost <= this.game.cash;
      this.overlay.tooExpensive = !afford;
      this.preview = {
        tool: this.tool,
        label: plan.label,
        tiles: plan.tiles.length,
        cost: plan.cost,
        affordable: afford,
        message: plan.tiles.length ? '' : blocked.size ? 'This ground cannot be changed with this tool.' : this.tool === 'repair' ? 'Nothing here needs repair.' : 'No change here.',
        stroking: false,
        limited: false,
      };
    } else {
      const hole = this.game.hole(this.game.selectedHole);
      if (!hole) {
        this.overlay.hoverTiles = [];
        this.preview = { tool: this.tool, label: '', tiles: 0, cost: 0, affordable: false, message: 'Build a hole first, then you can move its tee, cup or bend.', stroking: false, limited: false };
        this.onChange();
        return;
      }
      if (this.tool === 'bend') {
        const c = this.routeCtx();
        const why = !c ? null : c.bends.length >= MAX_BENDS ? `Up to ${MAX_BENDS} bends. Drag one to move it.` : bendProblem(world, c.tee, c.cup, c.bends, -1, h);
        this.overlay.hoverTiles = [idx(world, h.x, h.y)];
        this.overlay.changed = new Set();
        this.overlay.blocked = why ? new Set(this.overlay.hoverTiles) : new Set();
        this.preview = { tool: 'bend', label: `Hole ${hole.id}`, tiles: 0, cost: why ? 0 : Math.ceil(40), affordable: !why, message: why ?? 'Click to add a bend here, or drag a bend to reshape.', stroking: false, limited: false };
        this.onChange();
        return;
      }
      const plan = this.tool === 'tee' ? planMoveTee(world, hole, h.x, h.y) : planMoveCup(world, hole, h.x, h.y);
      if (typeof plan === 'string') {
        this.overlay.hoverTiles = this.tool === 'tee' ? boxTiles(world, h) : brushTiles(world, h.x, h.y, 2);
        this.overlay.changed = new Set();
        this.overlay.blocked = new Set(this.overlay.hoverTiles);
        this.overlay.ghost = null;
        this.preview = { tool: this.tool, label: plan.length ? `Hole ${hole.id}` : '', tiles: 0, cost: 0, affordable: false, message: plan, stroking: false, limited: false };
      } else {
        const foot = this.tool === 'tee' ? boxTiles(world, h) : brushTiles(world, h.x, h.y, 2);
        this.showPlan(plan, foot);
        const afford = plan.cost <= this.game.cash;
        this.overlay.tooExpensive = !afford;
        this.preview = { tool: this.tool, label: plan.label, tiles: plan.tiles.length, cost: plan.cost, affordable: afford, message: plan.tiles.length ? '' : 'Only the cup position moves.', stroking: false, limited: false };
      }
    }
    this.onChange();
  }

  private paintTo(t: Pt) {
    const world = this.game.world;
    const from = this.lastTile ?? t;
    const steps = Math.max(Math.abs(t.x - from.x), Math.abs(t.y - from.y), 1);
    for (let s = 0; s <= steps; s++) {
      const x = Math.round(from.x + ((t.x - from.x) * s) / steps);
      const y = Math.round(from.y + ((t.y - from.y) * s) / steps);
      if (!inBounds(world, x, y)) continue;
      for (const i of brushTiles(world, x, y, this.brush)) {
        const e = planTile(world, this.tool, i, stagedState(world, i, this.batch));
        if (!e) continue;
        if (Math.ceil(this.batchCost + e.cost - 1e-9) > this.game.cash) {
          this.limited = true;
          this.skipCost = Math.max(this.skipCost, Math.ceil(e.cost));
          continue;
        }
        const prev = this.batch.get(i);
        if (!this.strokeUndo.has(i)) this.strokeUndo.set(i, prev);
        const merged = mergeEdit(prev, e);
        if (merged) {
          this.batch.set(i, merged);
          this.stageKinds.set(i, this.tool);
        } else this.batch.delete(i);
        this.batchCost += (merged?.cost ?? 0) - (prev?.cost ?? 0);
        this.batchTools.set(this.tool, (this.batchTools.get(this.tool) ?? 0) + 1);
      }
    }
    this.lastTile = t;
    this.rev++;
    this.syncStagedOverlay();
    this.overlay.hoverTiles = brushTiles(world, t.x, t.y, this.brush);
    this.overlay.changed = new Set();
    this.overlay.blocked = new Set();
    this.overlay.tooExpensive = this.limited;
    this.preview = this.stackPreview();
    this.onChange();
  }

  private stackPreview(): Preview {
    return {
      tool: this.tool,
      label: this.proposal?.label ?? '',
      tiles: this.batch.size,
      cost: Math.ceil(this.batchCost - 1e-9),
      affordable: !this.limited,
      message: this.limited ? 'Out of cash: the rest of this stroke will not be painted.' : '',
      stroking: true,
      limited: this.limited,
    };
  }

  /** Finger up: the stroke joins the stack. Nothing is charged until Build. */
  private endStroke() {
    if (!this.batch.size && this.limited) this.game.notify('bad', `Not enough cash for that. A tile costs about ${fmtMoney(this.skipCost)} here and you have ${fmtMoney(this.game.cash)}.`);
    else if (this.limited) this.game.notify('bad', 'You ran out of cash partway through. Only the affordable tiles are staged.');
    const last = this.lastTile;
    if (this.before && this.strokeUndo.size) this.mark(this.before);
    this.before = null;
    this.overlay.ring = null;
    this.overlay.loupe = null;
    this.strokeUndo.clear();
    this.limited = false;
    this.skipCost = 0;
    this.lastTile = null;
    this.preview = null;
    this.onChange();
    if (this.batch.size && last) this.keepStrokeInView(last);
  }

  /** Describe a pending or hovered hole plan on the map: footprint, changed tiles and the pins it would move. */
  private showPlan(plan: EditPlan, foot: number[]) {
    const changed = new Set(plan.tiles.map((t) => t.i));
    this.overlay.hoverTiles = [...new Set([...foot, ...changed])];
    this.overlay.changed = changed;
    this.overlay.blocked = new Set();
    const after = plan.hole?.after ?? plan.newHole;
    const before = plan.hole?.before;
    this.overlay.ghost = after
      ? {
          tee: !before || before.tee.x !== after.tee.x || before.tee.y !== after.tee.y ? after.tee : undefined,
          cup: !before || before.cup.x !== after.cup.x || before.cup.y !== after.cup.y ? after.cup : undefined,
          bends: !before || JSON.stringify(holeBends(before)) !== JSON.stringify(holeBends(after)) ? holeBends(after) : undefined,
          route: [after.tee, ...holeBends(after), after.cup],
          par: after.par,
          notes: plan.notes,
        }
      : null;
  }

  private commitPlace(t: Pt) {
    if (!inBounds(this.game.world, t.x, t.y)) return;
    if (this.tool === 'decor') {
      const w0 = this.game.world;
      const hit = itemAt(w0, t.x, t.y);
      const existing = hit >= 0 ? w0.items![hit] : null;
      // the clubhouse can be picked up and turned too
      const cl = w0.clubhouse;
      if (cl && !this.bGhost) {
        const dm = clubDims(w0.clubFlip);
        if (t.x >= cl.x && t.y >= cl.y && t.x < cl.x + dm.w && t.y < cl.y + dm.h) { this.startMoveClub(); return; }
      }
      // tapping something already standing picks it up; tap another tile to put it down, or sell it
      if (existing && hit >= 0) { this.pickUp(hit); return; }
      if (this.bGhost?.move !== undefined) {
        const mv = ITEMS[this.bGhost.k];
        this.bGhost = { ...this.bGhost, x: t.x - Math.floor((mv.w ?? 1) / 2), y: t.y - Math.floor((mv.h ?? 1) / 2) };
        this.syncGhost();
        return;
      }
      if (isBuilding(this.decorKind) || (existing && isBuilding(existing.k))) {
        // buildings are priced in thousands: preview first, then confirm or sell
        if (existing && isBuilding(existing.k)) this.bGhost = { x: existing.x, y: existing.y, k: existing.k, sell: true };
        else {
          // the putting green and the range snap to their marked lot; everything else goes where the player taps
          const lot = isAmenity(this.decorKind) ? lotFor(this.game.world, this.decorKind) : null;
          this.bGhost = lot ? { x: lot.x, y: lot.y, k: this.decorKind, sell: false } : { x: t.x - Math.floor((ITEMS[this.decorKind].w ?? 1) / 2), y: t.y - Math.floor((ITEMS[this.decorKind].h ?? 1) / 2), k: this.decorKind, sell: false };
        }
        this.syncGhost();
        return;
      }
      if (this.touch) {
        // by touch the first tap only shows it; a tap on the same spot, or Build, puts it there
        const gh = this.bGhost;
        if (gh && !gh.sell && gh.k === this.decorKind && Math.abs(gh.x - t.x) <= 1 && Math.abs(gh.y - t.y) <= 1) this.confirmGhost();
        else { this.bGhost = { x: t.x, y: t.y, k: this.decorKind, sell: false }; this.syncGhost(); }
        return;
      }
      const r = toggleItem(this.game, t, this.decorKind);
      if (!r.ok) this.game.notify('bad', r.message ?? 'Not there.');
      else this.game.onFeedback('build');
      this.onChange();
      return;
    }
    if (this.tool === 'land') {
      this.parcel = { col: Math.floor(t.x / CFG.land.pw), row: Math.floor(t.y / CFG.land.ph) };
      this.overlay.parcel = this.parcel;
      this.onChange();
      return;
    }
    if (this.batch.size) {
      this.game.notify('bad', 'Build or cancel your terrain changes first, then place the hole markers.');
      return;
    }
    if (this.tool === 'build') {
      // moving one end of a placed hole: the other end, par and bends stay as they are
      if (this.moveEnd && this.pending?.newHole && this.buildTee && this.buildCup) {
        const which = this.moveEnd;
        const why = endpointProblem(this.game.world, t, which === 'tee' ? 'tee' : 'green');
        if (why) { this.game.notify('bad', why); return; }
        const was = { tee: this.buildTee, cup: this.buildCup };
        if (which === 'tee') this.buildTee = t; else this.buildCup = t;
        const fail = this.tryReplan();
        if (fail) { this.buildTee = was.tee; this.buildCup = was.cup; this.tryReplan(); this.game.notify('bad', fail); return; }
        this.moveEnd = null;
        this.overlay.buildTee = this.buildTee;
        this.overlay.exclude = null;
        this.r.pulse(t.x + 0.5, t.y + 0.5);
        this.onChange();
        return;
      }
      if (this.pending?.newHole && this.buildTee && this.buildCup) {
        // the hole is placed: a tap on bare ground never moves it, it only lets go of the selected bend
        this.tapRoute(t);
        return;
      }
      if (!this.buildTee) {
        // the tee is checked the moment it is tapped, so a clash is never discovered only after placing the green
        const why = endpointProblem(this.game.world, t, 'tee');
        if (why) { this.game.notify('bad', why); return; }
        this.mark();
        this.buildTee = t;
        this.overlay.buildTee = t;
        this.r.pulse(t.x + 0.5, t.y + 0.5);
        this.hover = t;
        this.updateHover();
        this.keepInView([t]);
        return;
      }
      const cupWhy = endpointProblem(this.game.world, t, 'green');
      if (cupWhy) { this.game.notify('bad', cupWhy); return; }
      const plan = this.newHolePlan(this.buildTee, t);
      if (typeof plan === 'string') {
        this.game.notify('bad', plan);
        return;
      }
      this.mark();
      this.buildCup = t;
      this.overlay.exclude = null;
      this.r.pulse(t.x + 0.5, t.y + 0.5);
      this.pending = plan;
      this.rev++;
      this.showPlan(plan, []);
      this.overlay.buildLine = { from: this.buildTee, to: t };
      this.preview = { tool: 'build', label: plan.label, tiles: plan.tiles.length, cost: plan.cost, affordable: plan.cost <= this.game.cash, message: '', stroking: false, limited: false };
      this.onChange();
      this.keepInView([this.buildTee, t]);
      return;
    }
    const hole = this.game.hole(this.game.selectedHole);
    if (!hole) {
      this.game.notify('bad', 'Build a hole first, then you can move its tee, cup or bend.');
      return;
    }
    if (this.tool === 'bend') { this.tapRoute(t); return; }
    const plan = this.tool === 'tee' ? planMoveTee(this.game.world, hole, t.x, t.y) : planMoveCup(this.game.world, hole, t.x, t.y);
    if (typeof plan === 'string') {
      this.game.notify('bad', plan);
      return;
    }
    this.mark();
    this.pending = plan;
    this.rev++;
    this.showPlan(plan, this.tool === 'tee' ? boxTiles(this.game.world, t) : brushTiles(this.game.world, t.x, t.y, 2));
    this.preview = null;
    this.onChange();
  }

  /** True while the player is choosing where the first clubhouse goes, and while a standing one is picked up to be moved or turned. */
  get placingClub() {
    return this.siting || this.relocClub;
  }
  /** The first clubhouse is being placed. Holes can be built before it, so this only starts when the player asks (or the tutorial gets there). */
  siting = false;
  /** Begin placing the first clubhouse, on the best spot found; a tap elsewhere moves it. */
  startPlaceClub(): boolean {
    if (this.game.world.clubhouse || this.siting) return false;
    if (this.proposal) { this.game.notify('info', 'Build or cancel your changes first, then place the clubhouse.'); return false; }
    this.setTool('inspect');
    this.cancelGhost();
    this.siting = true;
    this.clubLocked = false;
    this.suggestClub();
    this.onChange();
    return true;
  }
  /** The standing clubhouse is lifted: the ghost is where it will go. */
  relocClub = false;
  /** Which way the clubhouse being placed is turned. */
  clubFlip = false;
  /** Centre the clubhouse footprint on a tile and check the ground. */
  private aimClub(t: Pt, lock: boolean) {
    if (this.clubLocked && !lock) return;
    const dm = clubDims(this.clubFlip);
    const c = { x: t.x - Math.floor(dm.w / 2), y: t.y - Math.floor(dm.h / 2) };
    const w = this.game.world;
    const problem = inBounds(w, c.x, c.y) && inBounds(w, c.x + dm.w, c.y + dm.h) ? (this.relocClub ? relocateProblem(w, c, this.clubFlip) : firstClubhouseProblem(w, c, this.clubFlip)) : 'Too close to the edge of the map.';
    this.clubSpot = { ...c, problem };
    if (lock) this.clubLocked = true;
    this.overlay.club = { ...this.clubSpot, flip: this.clubFlip };
    this.onChange();
  }
  /** Jump to the best-looking legal spot. */
  suggestClub() {
    let c = suggestClubhouse(this.game.world, this.clubFlip);
    if (!c) { c = suggestClubhouse(this.game.world, !this.clubFlip); if (c) this.clubFlip = !this.clubFlip; }
    if (!c) {
      this.game.notify('bad', 'No flat, dry spot found. Try scrolling to a meadow.');
      return;
    }
    const dm = clubDims(this.clubFlip);
    this.clubLocked = false;
    this.aimClub({ x: c.x + Math.floor(dm.w / 2), y: c.y + Math.floor(dm.h / 2) }, true);
    this.r.focus(c.x + dm.w / 2, c.y + dm.h / 2, Math.max(this.r.cam.zoom, 0.7), this.game.world);
  }
  /** Turn the clubhouse the other way, keeping its centre where it is. */
  rotateClub() {
    const before = clubDims(this.clubFlip);
    const spot = this.clubSpot;
    this.clubFlip = !this.clubFlip;
    if (spot) this.aimClub({ x: spot.x + Math.floor(before.w / 2), y: spot.y + Math.floor(before.h / 2) }, true);
    else this.onChange();
  }
  /** Pick the standing clubhouse up to move it or turn it. */
  startMoveClub() {
    const c = this.game.world.clubhouse;
    if (!c || this.proposal) return;
    this.game.enterDesign(); // moving the clubhouse moves the entrance golfers use, so this one does hold time
    this.cancelGhost();
    this.relocClub = true;
    this.clubFlip = !!this.game.world.clubFlip;
    this.clubLocked = false;
    const dm = clubDims(this.clubFlip);
    this.aimClub({ x: c.x + Math.floor(dm.w / 2), y: c.y + Math.floor(dm.h / 2) }, true);
  }
  /** Put the clubhouse back where it was. */
  cancelClub() {
    this.relocClub = false;
    this.siting = false;
    this.clubSpot = null;
    this.clubLocked = false;
    this.overlay.club = null;
    this.onChange();
  }
  /** Build the clubhouse where the ghost stands (or, when it was picked up, move it there). */
  confirmClub() {
    const c = this.clubSpot;
    if (!c || c.problem || !this.clubLocked) return;
    const dm = clubDims(this.clubFlip);
    const ok = this.relocClub ? this.game.moveClubhouse({ x: c.x, y: c.y }, this.clubFlip) : this.game.buildClubhouse({ x: c.x, y: c.y }, this.clubFlip);
    if (ok) {
      this.r.rise('club');
      const moved = this.relocClub;
      this.relocClub = false;
      this.siting = false;
      this.clubSpot = null;
      this.clubLocked = false;
      this.overlay.club = null;
      this.r.focus(c.x + dm.w / 2 + (moved ? 0 : 4), c.y + dm.h / 2, moved ? Math.max(this.r.cam.zoom, 0.5) : 0.7, this.game.world);
      this.onChange();
    }
  }

  private inspectAt(p: Pt) {
    if (this.placingClub) {
      this.aimClub(this.startTile, true);
      return;
    }
    const w = this.r.toWorld(p.x, p.y);
    let best: { id: number; d: number } | null = null;
    for (const g of this.game.sim.golfers) {
      const anchor=this.r.toScreen(g.x,g.y),size=Math.max(this.r.ts,16);
      const d=Math.hypot(p.x-anchor.x,(p.y-(anchor.y-size*.37))*.8);
      if (d < Math.max(10,size*.45) && (!best || d < best.d)) best = { id: g.id, d };
    }
    if (best) {
      this.game.selectedGolfer = best.id;
      this.onSelect('golfer');
      this.onChange();
      return;
    }
    const tx = Math.floor(w.x);
    const ty = Math.floor(w.y);
    if (!inBounds(this.game.world, tx, ty)) return;
    // A tap on the clubhouse opens its panel. The building stands up from the ground, so its walls and roof cover the
    // tiles just behind its footprint as well: those count too.
    const club = this.game.world.clubhouse;
    if (club) {
      const dm = clubDims(this.game.world.clubFlip);
      if (tx >= club.x - 2 && ty >= club.y - 2 && tx < club.x + dm.w && ty < club.y + dm.h) {
        this.game.selectedGolfer = 0;
        this.onSelect('club');
        this.onChange();
        return;
      }
    }
    // the academy, restaurant and tournament center open their cards in the Clubhouse panel (roofs overhang a tile behind)
    const fac = (this.game.world.items ?? []).find((it) => (it.k === 'academy' || it.k === 'restaurant' || it.k === 'tourney') && tx >= it.x - 1 && ty >= it.y - 1 && tx < it.x + (ITEMS[it.k].w ?? 1) && ty < it.y + (ITEMS[it.k].h ?? 1));
    if (fac) {
      this.game.selectedGolfer = 0;
      this.focusFacility = fac.k;
      this.onSelect('club');
      this.onChange();
      return;
    }
    this.inspectTile = { x: tx, y: ty };
    const z = this.game.world.zone[idx(this.game.world, tx, ty)];
    if (z) this.game.selectedHole = z;
    this.game.selectedGolfer = 0;
    this.onSelect('hole');
    this.onChange();
  }

  get lastMessage() {
    return this.lastMsg;
  }
}

function boxTiles(world: Game['world'], c: Pt): number[] {
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inBounds(world, c.x + dx, c.y + dy)) out.push(idx(world, c.x + dx, c.y + dy));
  return out;
}

export const terrainLabel = (t: number) => ['Rough', 'Fairway', 'Green', 'Tee box', 'Bunker', 'Water', 'Cart path', 'Clubhouse'][t] ?? 'Unknown';

/** Roughly where an edit happened, for its cost tag: the middle of a new hole, or of the changed tiles. */
function planCentre(w: Game['world'], p: { tiles: { i: number }[]; newHole?: { tee: Pt; cup: Pt } }): Pt | null {
  if (p.newHole) return { x: (p.newHole.tee.x + p.newHole.cup.x) / 2 + 0.5, y: (p.newHole.tee.y + p.newHole.cup.y) / 2 + 0.5 };
  if (!p.tiles.length) return null;
  let sx = 0, sy = 0;
  for (const t of p.tiles) { sx += t.i % w.w; sy += Math.floor(t.i / w.w); }
  return { x: sx / p.tiles.length + 0.5, y: sy / p.tiles.length + 0.5 };
}
