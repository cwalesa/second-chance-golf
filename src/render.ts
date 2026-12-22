import { ISO_X, ISO_Y, projectGround, unprojectGround } from './isometric';
import { drawClubGround, drawCountryClub, drawVillageAmenities } from './classic-art';
import { makeDeckTexture, makePavingTexture, makeSandTexture, makeStripeTexture, makeTurfTexture, makeWaterTexture, makeWearNoise, TurfKind } from './art/textures';
import { placedSprites, paintLilyPad, makeShrub, makeRock, makeFlowers, makeReeds, makeBench, makeBallWasher, makeGlint, Sprite } from './art/props';
import { drawCar, drawCart, drawFacility, isFacilityKind } from './art/facilities';
import { makeTree, makeTreeShadow, SHADOW_AX, SHADOW_AY, SHADOW_H, SHADOW_W, TREE_BASE, TREE_H, TREE_VARIANTS, TREE_W } from './art/trees';
import { CFG } from './config';
import { Game } from './game';
import { facilityPeople } from './facilities';
import { Golfer, cartDriving, cartOut, inCar } from './sim';
import { drawAmenity, drawLot } from './art/amenities';
import { LOT_LABEL, LotKind } from './lots';
import { clubDims, Pt, T, World, center, hash2, holePath, inBounds, parcelCols, vnoise } from './terrain';
import { landOf, clubLot, landmarksOf } from './wilderness';
import { ITEMS, ItemKind } from './items';
import type { Painter } from './art/buildings';
import type { EditPlan, TileEdit, ToolId } from './editing';
import { Palette, REGIONS, RGB } from './progression';
import { chunky, INK_RGB } from './art/ink';
import { SHAPES, curveAt } from './owner';
import { profile } from './profile';
import { WINTER_SNOW, lightAt, seasonPalette, snowCap } from './art/season';

interface Decor { x: number; y: number; kind: 'shrub' | 'rock' | 'flowers' | 'reeds'; v: number; i: number }
type Tex = { w: number; h: number; d: Uint8ClampedArray };
type Lay = { rgb: RGB } | { cmap: string } | { tex: Tex | null; a: number };

/** Signed distance to a surface contour (tiles, positive inside) over one chunk plus margin; x0..y1 bound where it matters. */
interface DistMap { d: Float32Array; DW: number; x0: number; y0: number; x1: number; y1: number }
/** Coverage 0..1 at index `k` of a distance map. */
type Shape = (d: Float32Array, k: number) => number;
interface Rect { x: number; y: number; w: number; h: number }

/** Top-left tile the clubhouse art in art/buildings.ts was drawn for; everything is shifted from here to the real spot. */
const CLUB_ART_ORIGIN = { x: 3, y: 41 };

/** The line around mown turf: a deep green rather than black, so edges read as cut grass. */
const EDGE: RGB = [26, 72, 40];
export const TS = 32; // tile size in the cached terrain canvas

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
/** Anti-aliased step (1.5 terrain px wide, so magnified edges stay smooth instead of stair-stepped): coverage of a contour at distance `o` (tiles) for a pixel at distance `d`. */
const aa = (d: number, o: number) => clamp01((d - o) * (TS / 1.5) + 0.5);
const css = (c: RGB, j = 0) => `rgb(${Math.max(0, Math.min(255, Math.round(c[0] + j)))},${Math.max(0, Math.min(255, Math.round(c[1] + j)))},${Math.max(0, Math.min(255, Math.round(c[2] + j)))})`;

const chunkyPalette = (p: Palette): Palette => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, k === 'sandRim' || k === 'dirt' ? v : chunky(v as RGB, 1.2, 4)])) as unknown as Palette;
const COL: Palette = chunkyPalette(REGIONS.parkland.palette);

/** Everything the map needs to draw the bend handles, route, yardage and cost while a hole is being shaped. */
export interface BendUi {
  tee: Pt;
  cup: Pt;
  bends: Pt[];
  par: number;
  /** What Build would charge for the layout shown. */
  cost: number;
  legs: number[];
  total: number;
  selected: number;
  /** The pin picked up with a tap, ready to drag. */
  held?: { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number } | null;
  /** Where a bend can be pulled out of the route: the middle of each leg long enough for one. */
  mids: { i: number; at: Pt }[];
  drag: { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number; engaged: boolean; tip: Pt; tile: Pt; problem: string | null; attempt: Pt | null; touch: boolean; since: number } | null;
  settle: { kind: 'tee' | 'cup' | 'bend' | 'mid'; i: number; from: Pt; to: Pt; t0: number; dur: number } | null;
}

export interface Overlay {
  /** Set while a route is being shaped; read fresh each frame. */
  bendUi: BendUi | null;
  tool: ToolId;
  hoverTiles: number[];
  changed: Set<number>;
  blocked: Set<number>;
  staged: Set<number>;
  /** Tool that staged each tile, so unbuilt strokes preview in the colour of what they will become. */
  stagedKind: Map<number, ToolId>;
  tooExpensive: boolean;
  hoverPt: Pt | null;
  parcel: { col: number; row: number } | null;
  buildTee: Pt | null;
  buildLine: { from: Pt; to: Pt } | null;
  /** Pins an unbuilt tee/cup/dogleg/new-hole plan would move. */
  ghost: { tee?: Pt; cup?: Pt; bend?: Pt; bends?: Pt[]; /** whole route as tile corners, tee to cup */ route?: Pt[]; par: number; notes?: string[] } | null;
  /** The clubhouse the player is about to place, with the reason it cannot stand there (null = fine). */
  club: { x: number; y: number; problem: string | null; flip?: boolean } | null;
  /** Where the tutorial suggests putting a tee and a green. */
  hint: { tee?: Pt; cup?: Pt; club?: Pt; /** tutorial marks: a ring of radius r tiles around a spot, with a short label */ marks?: { at: Pt; r: number; text: string }[] } | null;
  /** Everything waiting for Build. The ground is drawn as if it were already built. */
  plan: EditPlan | null;
  /** The brush in use, as a ring on the ground: centre and radius in tiles. */
  ring: { x: number; y: number; r: number } | null;
  /** Where a finger is covering the map: a magnified view of it is shown beside the finger. */
  loupe: Pt | null;
  /** A building about to be placed or sold: its top-left tile and whether it can stand there. */
  bGhost: { x: number; y: number; k: string; ok: boolean; sell: boolean; move?: number } | null;
  /** While placing a hole: the areas around other holes' tees and greens where a new tee or green cannot go. */
  exclude?: { x: number; y: number; r: number }[] | null;
}

export class Renderer {
  ctx: CanvasRenderingContext2D;
  tctx2: CanvasRenderingContext2D; // the page context the chunk compositor is currently drawing into
  cam = { x: 40 * TS, y: 26 * TS, zoom: 0.62 };
  cw = 800;
  ch = 600;
  dpr = 1;
  private trees: HTMLCanvasElement[] = [];
  private treesSmall: HTMLCanvasElement[] = [];
  private treeShadow = makeTreeShadow();
  private glint = makeGlint();
  private shrubs = [0, 1, 2, 3].map(makeShrub);
  private rocks = [0, 1].map(makeRock);
  private flowers = [0, 1, 2].map(makeFlowers);
  private reeds = [0, 1].map(makeReeds);
  private placed: Record<string, Sprite> | null = null;
  private cloudCv: HTMLCanvasElement | null = null;
  private bench = makeBench();
  private washer = makeBallWasher();
  private decor: Decor[] = [];
  private builtFor: World | null = null;
  private regionKey = '';
  private cmaps: Record<string, HTMLCanvasElement> = {};
  private cmapData: Record<string, Uint8ClampedArray> = {};
  private cmapImg: Record<string, ImageData> = {};
  /** Tiles whose colours changed since the colour maps were last built; null when none, 'all' for everything. */
  private colorRect: { x0: number; y0: number; x1: number; y1: number } | 'all' | null = null;
  private texCache = new Map<string, Tex | null>();

  constructor(public canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.tctx2 = this.pageFor(0, 0).ctx;
    for (let v = 0; v < TREE_VARIANTS; v++) {
      const big = makeTree(v);
      const small = document.createElement('canvas');
      small.width = TREE_W / 2;
      small.height = TREE_H / 2;
      const sc = small.getContext('2d')!;
      sc.imageSmoothingQuality = 'high';
      sc.drawImage(big, 0, 0, small.width, small.height);
      this.trees.push(big);
      this.treesSmall.push(small);
    }
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const want = Math.min(this.quality === 'light' ? 1.25 : this.quality === 'balanced' ? 2 : 3, window.devicePixelRatio || 1);
    // keep the backing store under ~4.2M pixels (iPhone Pro Max at 3x is about 3.9M)
    this.dpr = Math.max(1, Math.min(want, Math.sqrt(4.2e6 / Math.max(1, r.width * r.height))));
    this.cw = Math.max(200, r.width);
    this.ch = Math.max(200, r.height);
    this.canvas.width = Math.round(this.cw * this.dpr);
    this.canvas.height = Math.round(this.ch * this.dpr);
  }

  get ts() {
    return TS * this.cam.zoom;
  }
  toScreen(wx: number, wy: number): Pt {
    const p = projectGround(wx * TS, wy * TS);
    return { x: (p.x - this.cam.x) * this.cam.zoom + this.cw / 2, y: (p.y - this.cam.y) * this.cam.zoom + this.ch / 2 };
  }
  toWorld(sx: number, sy: number): Pt {
    const p = unprojectGround((sx - this.cw / 2) / this.cam.zoom + this.cam.x, (sy - this.ch / 2) / this.cam.zoom + this.cam.y);
    return { x: p.x / TS, y: p.y / TS };
  }
  /**
   * Keep the view on the map. The centre may go no closer to an edge than the visible half-extent of the screen
   * (in ground tiles), so the empty background beyond the map never fills more than a sliver at a corner.
   */
  private clampedCenter(px: number, py: number, zoom: number, w: World): { x: number; y: number } {
    // half the screen, measured along the ground axes: a screen corner sits (du + dv) / 2 tiles from the centre on x or y
    const du = this.cw / 2 / zoom / (ISO_X * TS);
    const dv = this.ch / 2 / zoom / (ISO_Y * TS);
    const reach = ((du + dv) / 2) * 0.82;
    const mx = Math.min(w.w / 2, Math.max(2, reach)), my = Math.min(w.h / 2, Math.max(2, reach));
    return { x: Math.max(mx, Math.min(w.w - mx, px / TS)) * TS, y: Math.max(my, Math.min(w.h - my, py / TS)) * TS };
  }
  clampCam(w: World) {
    const p = unprojectGround(this.cam.x, this.cam.y);
    const c = this.clampedCenter(p.x, p.y, this.cam.zoom, w);
    const q = projectGround(c.x, c.y);
    this.cam.x = q.x; this.cam.y = q.y;
  }
  zoomAt(sx: number, sy: number, factor: number, w: World) {
    this.cancelCamera();
    const before = this.toWorld(sx, sy);
    this.cam.zoom = Math.max(this.minZoom(w), Math.min(Renderer.MAX_ZOOM, this.cam.zoom * factor));
    const after = this.toWorld(sx, sy);
    const delta = projectGround((before.x - after.x) * TS, (before.y - after.y) * TS);
    this.cam.x += delta.x; this.cam.y += delta.y;
    this.clampCam(w);
  }
  /** As far out as shows the whole map on screen, or the floor below which tiles are too small to read. */
  minZoom(w: World) {
    const fit = Math.min(this.cw / ((w.w + w.h) * TS * ISO_X), this.ch / ((w.w + w.h) * TS * ISO_Y));
    return Math.max(Renderer.MIN_ZOOM, fit * 0.95);
  }
  insets = { l: 12, r: 12, t: 70, b: 118 };
  /** Where the camera must be for a ground point to sit in the middle of the free map area at this zoom. */
  private camFor(tx: number, ty: number, zoom: number, w: World) {
    const z = Math.max(this.minZoom(w), Math.min(Renderer.MAX_ZOOM, zoom));
    const sx = (this.insets.l + (this.cw - this.insets.r)) / 2;
    const sy = (this.insets.t + (this.ch - this.insets.b)) / 2;
    const p = projectGround(tx * TS, ty * TS);
    const cx = p.x - (sx - this.cw / 2) / z, cy = p.y - (sy - this.ch / 2) / z;
    const u = unprojectGround(cx, cy), c = this.clampedCenter(u.x, u.y, z, w), q = projectGround(c.x, c.y);
    return { x: q.x, y: q.y, zoom: z };
  }
  /** A camera move in progress: eased toward a ground point, re-aimed every frame so panels opening mid-way are allowed for. */
  private camAnim: { tx: number; ty: number; zoom: number; from: { x: number; y: number; zoom: number }; t0: number; dur: number; w: World } | null = null;
  static reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Move the camera to a ground point. Eased unless `instant` (direct manipulation, first frame) or the player prefers reduced motion. */
  focus(tx: number, ty: number, zoom: number, w: World, instant = false) {
    if (instant || Renderer.reducedMotion) {
      this.camAnim = null;
      const c = this.camFor(tx, ty, zoom, w);
      this.cam.x = c.x; this.cam.y = c.y; this.cam.zoom = c.zoom;
      return;
    }
    const c = this.camFor(tx, ty, zoom, w);
    const dist = Math.hypot(c.x - this.cam.x, c.y - this.cam.y) * this.cam.zoom + Math.abs(Math.log(c.zoom / this.cam.zoom)) * 300;
    if (dist < 1) { this.camAnim = null; this.cam.x = c.x; this.cam.y = c.y; this.cam.zoom = c.zoom; return; }
    this.camAnim = { tx, ty, zoom, from: { ...this.cam }, t0: performance.now(), dur: Math.min(1100, 500 + dist * 0.4), w };
  }
  // ---------- construction feedback: short, quiet, never over the controls ----------
  private buildFx: { kind: 'settle' | 'rise' | 'pulse' | 'cost'; t0: number; dur: number; tiles?: number[]; key?: string; x?: number; y?: number; text?: string; good?: boolean }[] = [];
  private addFx(f: { kind: 'settle' | 'rise' | 'pulse' | 'cost'; dur: number; tiles?: number[]; key?: string; x?: number; y?: number; text?: string; good?: boolean }) {
    if (Renderer.reducedMotion && f.kind !== 'cost') return;
    this.buildFx = this.buildFx.filter((o) => !(o.kind === f.kind && o.key && o.key === f.key));
    this.buildFx.push({ ...f, t0: performance.now() });
    if (this.buildFx.length > 24) this.buildFx.shift();
  }
  /** Freshly built ground: a pale wash that fades as the new surface settles in. */
  settle(tiles: number[]) { if (tiles.length) this.addFx({ kind: 'settle', dur: 380, tiles }); }
  /** A building or object rising into place. */
  rise(key: string) { this.addFx({ kind: 'rise', dur: 340, key }); }
  /** A tee or green marker landing. */
  pulse(x: number, y: number) { this.addFx({ kind: 'pulse', dur: 380, x, y }); }
  /** What it cost (or refunded), shown where it happened. One at a time, so tags never stack. */
  cost(x: number, y: number, amount: number, refund = false) {
    if (!amount) return;
    this.addFx({ kind: 'cost', dur: 1000, x, y, text: `${refund ? '+' : '\u2212'}$${Math.round(amount).toLocaleString('en-US')}`, good: refund, key: 'cost' });
  }
  /** Draw `draw` scaled up from the ground at (ax, ay) while its rise effect runs. */
  /** Buildings and objects shrink a little when the map is zoomed far out, so they stay small against the trees and ground instead of dominating the view. */
  private farScale() {
    const z = this.cam.zoom;
    return z >= Renderer.OVERVIEW_ZOOM ? 1 : 0.58 + 0.42 * Math.max(0, (z - 0.06) / (Renderer.OVERVIEW_ZOOM - 0.06));
  }
  private withRise(key: string, ax: number, ay: number, draw0: () => void) {
    const fs = this.farScale();
    const draw = fs >= 1 ? draw0 : () => { const c = this.ctx; c.save(); c.translate(ax, ay); c.scale(fs, fs); c.translate(-ax, -ay); draw0(); c.restore(); };
    const f = this.buildFx.find((o) => o.kind === 'rise' && o.key === key);
    if (!f) { draw(); return; }
    const k = Math.min(1, (performance.now() - f.t0) / f.dur), e = 1 - Math.pow(1 - k, 3);
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.25 + k * 1.4);
    ctx.translate(ax, ay); ctx.scale(1, 0.8 + 0.2 * e); ctx.translate(-ax, -ay);
    draw();
    ctx.restore();
  }
  private drawGroundFx(w: World) {
    const now = performance.now(), ctx = this.ctx;
    this.buildFx = this.buildFx.filter((f) => now - f.t0 < f.dur);
    for (const f of this.buildFx) {
      const k = (now - f.t0) / f.dur;
      if (f.kind === 'settle' && f.tiles) {
        ctx.fillStyle = `rgba(255,248,214,${0.42 * (1 - k) * (1 - k)})`;
        for (const i of f.tiles) { this.groundPolygon(i % w.w, Math.floor(i / w.w)); ctx.fill(); }
      } else if (f.kind === 'pulse') {
        const p = this.toScreen(f.x!, f.y!), r = this.ts * (0.45 + 1.0 * (1 - Math.pow(1 - k, 2)));
        ctx.strokeStyle = `rgba(255,246,200,${0.95 * (1 - k)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.ellipse(p.x, p.y, r * 0.95, r * 0.55, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  private drawCostFx() {
    const now = performance.now(), ctx = this.ctx;
    for (const f of this.buildFx) {
      if (f.kind !== 'cost') continue;
      const k = (now - f.t0) / f.dur;
      const p = this.toScreen(f.x!, f.y!);
      const y = p.y - this.ts * 1.2 - 22 * (1 - Math.pow(1 - k, 2));
      ctx.globalAlpha = k < 0.6 ? 1 : Math.max(0, 1 - (k - 0.6) / 0.4);
      ctx.font = '700 12px system-ui, sans-serif';
      const tw = ctx.measureText(f.text!).width + 14;
      ctx.fillStyle = 'rgba(30,40,30,0.82)';
      ctx.beginPath(); ctx.roundRect(p.x - tw / 2, y - 10, tw, 20, 10); ctx.fill();
      ctx.fillStyle = f.good ? '#bfeec4' : '#fff3d6';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(f.text!, p.x, y + 0.5);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.globalAlpha = 1;
    }
  }

  /** The player took the camera: any automatic move stops where it is. */
  cancelCamera() { this.camAnim = null; }
  get cameraMoving() { return !!this.camAnim; }
  /** Called once per frame before drawing. */
  stepCamera(now: number) {
    const a = this.camAnim;
    if (!a) return;
    const k = Math.min(1, (now - a.t0) / a.dur);
    const e = 1 - Math.pow(1 - k, 3);
    const c = this.camFor(a.tx, a.ty, a.zoom, a.w);
    // zoom eases in log space so zooming in and out feel the same
    this.cam.zoom = Math.exp(Math.log(a.from.zoom) + (Math.log(c.zoom) - Math.log(a.from.zoom)) * e);
    this.cam.x = a.from.x + (c.x - a.from.x) * e;
    this.cam.y = a.from.y + (c.y - a.from.y) * e;
    if (k >= 1) this.camAnim = null;
  }
  /** Follow a moving golfer softly: the camera closes most of the gap in about half a second, without snapping. */
  follow(tx: number, ty: number, dt: number, w: World) {
    if (this.camAnim) return; // let a framing move finish first
    const c = this.camFor(tx, ty, this.cam.zoom, w);
    const f = Renderer.reducedMotion ? 1 : 1 - Math.exp(-Math.min(0.1, dt) * 5);
    this.cam.x += (c.x - this.cam.x) * f;
    this.cam.y += (c.y - this.cam.y) * f;
  }
  fit(w: World) {
    let right = 1, bottom = 1;
    // frame the land the club owns (the whole map is still there to pan to)
    let left = Infinity, top = Infinity;
    const cols = parcelCols(w);
    w.parcels.forEach((owned, i) => { if (owned) { const c = i % cols, r = Math.floor(i / cols); left = Math.min(left, c * CFG.land.pw); top = Math.min(top, r * CFG.land.ph); right = Math.max(right, (c + 1) * CFG.land.pw); bottom = Math.max(bottom, (r + 1) * CFG.land.ph); } });
    if (!Number.isFinite(left)) { left = 0; top = 0; right = w.w; bottom = w.h; }
    right = Math.min(right, w.w); bottom = Math.min(bottom, w.h);
    const span = right - left + (bottom - top);
    const zoom = Math.max(Renderer.MIN_ZOOM, Math.min((this.cw - this.insets.l - this.insets.r - 40) / (span * TS * ISO_X), (this.ch - this.insets.t - this.insets.b - 40) / (span * TS * ISO_Y)));
    this.focus((left + right) / 2, (top + bottom) / 2, zoom, w);
  }
  private groundPolygon(x: number, y: number, width = 1, depth = 1) {
    const points = [[x,y],[x+width,y],[x+width,y+depth],[x,y+depth]].map(([x,y]) => this.toScreen(x,y));
    this.ctx.beginPath(); points.forEach((p,i) => i ? this.ctx.lineTo(p.x,p.y) : this.ctx.moveTo(p.x,p.y)); this.ctx.closePath();
    return points;
  }

  // ---------- terrain cache ----------
  // The ground is composed into one top-down canvas (TS px per tile) that the frame projects with a single
  // affine draw. It is built in CH x CH tile chunks, and an edit or wear change only recomposes the chunks
  // it touches.
  //
  // Surface shapes come from per-surface distance fields: the tile mask is blurred (a rounded, organic
  // contour that still follows the tiles) and converted to an approximate signed distance from that
  // contour, in tiles. Every edge, rim and inner shade is then a function of distance, rasterised at full
  // terrain resolution with a one-pixel anti-aliased edge. That gives crisp, smooth outlines and bands of
  // constant width (collars, lips, shorelines) instead of thresholded blur.
  private time = 0;
  static readonly MIN_ZOOM = 0.012;
  /** Closer than this and the ground texture would look soft on a 3x screen. */
  static readonly MAX_ZOOM = 2.0;
  /** Milliseconds per frame the ground builder may spend on unbuilt chunks. */
  frameBudget = 10;
  private prevTerrain: Uint8Array | null = null;
  private composeAt = 0;
  /** The season being drawn (0 spring to 3 winter) and the one the painted ground was made for. */
  season = 0;
  private groundSeason = -1;
  private needCompose = false;

  private syncTerrain(w: World) {
    const now = performance.now();
    if (this.builtFor === w && this.regionKey === w.region && this.groundSeason !== this.season) {
      // the season turned: the same ground in new colours. Shapes are kept; only colours and the painted pages are redone.
      this.groundSeason = this.season;
      Object.assign(COL, chunkyPalette(seasonPalette(REGIONS[w.region].palette, w.region, this.season)));
      this.pages.clear(); this.patterns.clear(); this.queue.length = 0; this.dirtyChunks.clear(); this.batch.length = 0;
      this.built.fill(0);
      this.groundGen++;
      this.ovFor = null;
      this.colorRect = null;
      this.buildColorMaps(w);
    }
    if (this.builtFor !== w || this.regionKey !== w.region) {
      this.groundSeason = this.season;
      this.builtFor = w;
      this.regionKey = w.region;
      Object.assign(COL, chunkyPalette(seasonPalette(REGIONS[w.region].palette, w.region, this.season)));
      this.fields.clear();
      this.patterns.clear();
      this.pages.clear();
      this.groundGen++;
      this.queue.length = 0;
      this.dirtyChunks.clear();
      this.buildWarp(w);
      this.fieldW = w.w * Renderer.R;
      this.fieldH = w.h * Renderer.R;
      for (const key of Object.keys(Renderer.FIELD_PRED)) this.fields.set(key, new Uint8Array(this.fieldW * this.fieldH));
      const n = Math.ceil(w.w / Renderer.CH) * Math.ceil(w.h / Renderer.CH);
      this.fieldReady = new Uint8Array(n);
      this.built = new Uint8Array(n);
      this.buildColorMaps(w);
      this.buildDecor(w);
      this.prevTerrain = Uint8Array.from(w.terrain);
      w.dirty.clear();
      return;
    }
    if (w.dirty.size) {
      const nDirty = w.dirty.size;
      let typeChanged = false;
      const region = { x0: w.w, y0: w.h, x1: 0, y1: 0 };
      const keys = new Set<string>();
      if (this.colorRect === null) this.colorRect = { x0: w.w, y0: w.h, x1: 0, y1: 0 };
      const cr = this.colorRect === 'all' ? null : this.colorRect;
      for (const i of w.dirty) {
        const x = i % w.w;
        const y = (i - x) / w.w;
        if (cr) { if (x < cr.x0) cr.x0 = x; if (y < cr.y0) cr.y0 = y; if (x + 1 > cr.x1) cr.x1 = x + 1; if (y + 1 > cr.y1) cr.y1 = y + 1; }
        if (this.prevTerrain![i] !== w.terrain[i]) {
          typeChanged = true;
          region.x0 = Math.min(region.x0, x);
          region.y0 = Math.min(region.y0, y);
          region.x1 = Math.max(region.x1, x + 1);
          region.y1 = Math.max(region.y1, y + 1);
          for (const k of Renderer.fieldsFor(this.prevTerrain![i])) keys.add(k);
          for (const k of Renderer.fieldsFor(w.terrain[i])) keys.add(k);
        }
        this.markChunk(w, i);
      }
      if (typeChanged) {
        this.invalidateFields(w, region);
        this.buildDecor(w);
        this.prevTerrain = Uint8Array.from(w.terrain);
      }
      w.dirty.clear();
      this.needCompose = true;
      // edits and big changes show immediately; gradual wear is batched
      if (typeChanged) this.composeUrgent = true;
      if (typeChanged || nDirty > 150) this.composeAt = 1;
      else if (this.composeAt === 0) this.composeAt = now + 2500;
    }
    if (this.needCompose && (this.composeAt === 1 || now >= this.composeAt)) {
      // An edit shows at once. Wear, repairs and the like are composed a few chunks per frame, so a busy course never stalls on them.
      if (this.compose(w, this.composeUrgent ? Infinity : Renderer.COMPOSE_SLICE_MS)) {
        this.needCompose = this.dirtyChunks.size > 0;
        this.composeAt = this.needCompose ? now + 2500 : 0;
        this.composeUrgent = false;
      }
    }
  }
  private composeUrgent = false;
  private static readonly COMPOSE_SLICE_MS = 4;

  /**
   * Surface colour maps: one pixel per tile, upscaled with smoothing. They carry only broad, gentle colour
   * (condition, water depth); all fine detail comes from the textures, so there are no cloudy blotches.
   */
  private buildColorMaps(w: World, rect?: { x0: number; y0: number; x1: number; y1: number }) {
    const mk = (key: string, color: (x: number, y: number, i: number) => RGB) => {
      // always a fresh canvas: rewriting one that has already been drawn can leave iPhone Safari using a stale copy
      const prev = this.cmaps[key];
      if (prev) prev.width = prev.height = 0;
      const cv = (this.cmaps[key] = document.createElement('canvas'));
      cv.width = w.w;
      cv.height = w.h;
      const cx = cv.getContext('2d')!;
      // After an edit or some turf wear only the tiles near the change are recoloured (the picture is kept between rebuilds)
      const kept = this.cmapImg[key];
      const partial = !!rect && !!kept && kept.width === w.w && kept.height === w.h;
      const img = partial ? kept : new ImageData(w.w, w.h);
      this.cmapImg[key] = img;
      const ry0 = partial ? rect!.y0 : 0, ry1 = partial ? rect!.y1 : w.h, rx0 = partial ? rect!.x0 : 0, rx1 = partial ? rect!.x1 : w.w;
      for (let y = ry0; y < ry1; y++)
        for (let x = rx0; x < rx1; x++) {
          const i = y * w.w + x;
          const [r, g, b] = color(x, y, i);
          const o = i * 4;
          img.data[o] = r;
          img.data[o + 1] = g;
          img.data[o + 2] = b;
          img.data[o + 3] = 255;
        }
      cx.putImageData(img, 0, 0);
      this.cmapData[key] = img.data;
    };
    // very low-frequency, low-amplitude variation so large lawns are not perfectly flat
    const jit = (x: number, y: number) => (vnoise(x / 9, y / 9, 40) - 0.5) * 7;
    const add = (c: RGB, j: number): RGB => [c[0] + j, c[1] + j, c[2] + j];
    const wearOf = (cond: number) => Math.max(0, Math.min(1, (64 - cond) / 54));
    // Valleys and ridges: low ground is deeper green, high ground is sunnier, and slopes facing the light are brighter.
    const seed = w.landSeed;
    const land = seed ? landOf(seed, w).relief : null;
    const rel = (x: number, y: number) => land![Math.max(0, Math.min(w.h - 1, Math.floor(y))) * w.w + Math.max(0, Math.min(w.w - 1, Math.floor(x)))];
    const lit = (c: RGB, x: number, y: number, k: number): RGB => {
      if (!land) return c;
      const r = rel(x, y);
      const slope = rel(x - 1, y) - rel(x + 1, y) + rel(x, y - 1) - rel(x, y + 1);
      const j = ((r - 0.5) * 46 + slope * 120) * k;
      return [c[0] + j * 1.05, c[1] + j * 0.9, c[2] + j * 0.45 - (0.5 - r) * 14 * k];
    };
    // rough colour follows condition averaged over the 3x3 neighbourhood: overgrown areas read as areas
    const roughCond = (x: number, y: number) => {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!inBounds(w, x + dx, y + dy)) continue;
          const j = (y + dy) * w.w + x + dx;
          s += w.terrain[j] === T.ROUGH ? w.cond[j] : 62;
          n++;
        }
      return s / n;
    };
    mk('rough', (x, y) => lit(add(mix(COL.roughGood, COL.roughBad, 0.75 * (1 - Math.max(0, Math.min(1, (roughCond(x, y) - 8) / 56)))), jit(x, y)), x, y, 1));
    // broad wear only tints a little; the actual damage is drawn as crisp patches (see wearStamp)
    // tiles off the fairway borrow their fairway neighbours' wear, so a worn fairway has no fresh-looking rim
    const fairWear = (x: number, y: number, i: number) => {
      if (w.terrain[i] === T.FAIRWAY) return wearOf(w.cond[i]);
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!inBounds(w, x + dx, y + dy)) continue;
          const j = (y + dy) * w.w + x + dx;
          if (w.terrain[j] !== T.FAIRWAY) continue;
          s += wearOf(w.cond[j]);
          n++;
        }
      return n ? s / n : 0;
    };
    mk('grass', (x, y, i) => lit(add(mix(COL.fairGood, COL.fairWorn, fairWear(x, y, i) * 0.45), jit(x, y)), x, y, 0.55));
    mk('green', (x, y, i) => lit(add(w.terrain[i] === T.GREEN ? mix(COL.greenGood, COL.greenWorn, wearOf(w.cond[i]) * 0.4) : COL.greenGood, jit(x, y) * 0.4), x, y, 0.4));
    mk('tee', (x, y, i) => lit(add(w.terrain[i] === T.TEE ? mix(COL.teeGood, COL.fairWorn, wearOf(w.cond[i]) * 0.4) : COL.teeGood, jit(x, y) * 0.4), x, y, 0.4));
    mk('sand', (x, y) => add(COL.sand, jit(x, y) * 0.5));
    // water darkens with distance from the shore: light shallows, restrained deep centre
    mk('water', (x, y, i) => {
      if (w.terrain[i] !== T.WATER) return COL.water;
      let best = 3.5;
      for (let dy = -3; dy <= 3; dy++)
        for (let dx = -3; dx <= 3; dx++) {
          const tx = x + dx;
          const ty = y + dy;
          if (inBounds(w, tx, ty) && w.terrain[ty * w.w + tx] !== T.WATER) best = Math.min(best, Math.hypot(dx, dy));
        }
      const t = Math.max(0, Math.min(1, (best - 1) / 2.5));
      const base = mix(COL.water, COL.waterDeep, t * t * (3 - 2 * t) * 0.85);
      const n = (vnoise(x / 7, y / 7, 91) - 0.5) * 14, m = (vnoise(x / 3, y / 3, 92) - 0.5) * 5;
      return [base[0] + n * 0.5 + m, base[1] + n * 0.8 + m, base[2] + n + m];
    });
  }
  private drawSmooth(c: CanvasRenderingContext2D, key: string, tx0: number, ty0: number, tx1: number, ty1: number, w: World) {
    c.save();
    c.beginPath();
    c.rect(tx0 * TS, ty0 * TS, (tx1 - tx0) * TS, (ty1 - ty0) * TS);
    c.clip();
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    // draw a few tiles beyond the chunk so smoothing near its border sees the real neighbours (no seams).
    // Only that window is drawn: scaling the whole map into a small canvas silently fails on iPhone Safari,
    // which left fairways as blank white shapes.
    const sx0 = Math.max(0, tx0 - 3);
    const sy0 = Math.max(0, ty0 - 3);
    const sx1 = Math.min(w.w, tx1 + 3);
    const sy1 = Math.min(w.h, ty1 + 3);
    c.drawImage(this.cmaps[key], sx0, sy0, sx1 - sx0, sy1 - sy0, sx0 * TS, sy0 * TS, (sx1 - sx0) * TS, (sy1 - sy0) * TS);
    c.restore();
  }
  // Seamless material overlays are generated once (see art/textures.ts) and stamped into the terrain cache.
  private patterns = new Map<string, CanvasPattern>();
  private pattern(c: CanvasRenderingContext2D, key: string, make: () => HTMLCanvasElement): CanvasPattern {
    let p = this.patterns.get(key);
    if (!p) {
      p = c.createPattern(make(), 'repeat')!;
      this.patterns.set(key, p);
    }
    return p;
  }
  private turfPattern(c: CanvasRenderingContext2D, kind: TurfKind) {
    return this.pattern(c, 'turf-' + kind, () => makeTurfTexture(kind));
  }

  // ---- distance fields ----
  private static readonly R = 16; // field pixels per tile
  /**
   * Two blur radii (Gaussian sigma, tiles) per surface. The broad one rounds large shapes into flowing
   * contours; the tight one keeps single tiles and 1-tile strips readable. A surface is the union of both,
   * with the tight shape pulled in by SHRINK so it only shows where the broad one would lose a small feature.
   */
  private static readonly SIGMA: Record<string, [broad: number, tight: number]> = {
    grass: [0.65, 0.3],
    green: [0.72, 0.3],
    tee: [0.3, 0.3],
    bunker: [0.66, 0.3],
    water: [0.82, 0.3],
    bridge: [0.3, 0.3],
    path: [0.36, 0.3],
  };
  private static readonly SHRINK = 0.09;
  /** Stored field byte = 128 + distance(tiles) * ENC, so the field spans about +-0.85 tiles. */
  private static readonly ENC = 150;
  /** How far outside a contour any rim or shade reaches, in tiles. */
  private static readonly REACH = 0.5;
  private static readonly CH = 8; // chunk size in tiles
  private static readonly MP = 12; // margin (terrain px) around a chunk's distance map, for shifted lookups
  private fields = new Map<string, Uint8Array>();
  private fieldW = 0;
  private fieldH = 0;
  /** blurred coverage byte -> encoded signed distance, per sigma */
  private static distLuts = new Map<number, Uint8Array>();
  /** low-frequency edge wobble on a 4-per-tile grid, about -1..1 */
  private warp = new Float32Array(0);
  private warpW = 0;
  private wearNoise = makeWearNoise();

  private static readonly FIELD_PRED: Record<string, (t: number) => boolean> = {
    grass: (t) => t === T.FAIRWAY || t === T.GREEN || t === T.TEE,
    green: (t) => t === T.GREEN,
    tee: (t) => t === T.TEE,
    bunker: (t) => t === T.BUNKER,
    water: (t) => t === T.WATER || t === T.BRIDGE, // the water runs on beneath a bridge
    bridge: (t) => t === T.BRIDGE,
    path: (t) => t === T.PATH || t === T.BUILDING,
  };
  /** How far each surface's contour may wander, in tiles. Tees and paving stay geometric. */
  private static readonly WARP: Record<string, number> = { grass: 0.3, green: 0.2, tee: 0, bunker: 0.2, water: 0.34, bridge: 0, path: 0 };

  /** Which distance fields a terrain type feeds. */
  private static fieldsFor(t: number): string[] {
    return t === T.FAIRWAY ? ['grass'] : t === T.GREEN ? ['grass', 'green'] : t === T.TEE ? ['grass', 'tee'] : t === T.BUNKER ? ['bunker'] : t === T.WATER ? ['water'] : t === T.BRIDGE ? ['bridge', 'water'] : t === T.PATH || t === T.BUILDING ? ['path'] : [];
  }

  /** Coverage -> signed distance for a straight edge blurred by `sigma`: d = sigma * probit(coverage). */
  private static lut(sigma: number, shrink = 0): Uint8Array {
    const id = sigma * 1000 + shrink;
    const cached = Renderer.distLuts.get(id);
    if (cached) return cached;
    // inverse normal CDF (Acklam's rational approximation)
    const probit = (p: number) => {
      const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
      const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
      const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
      const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
      const lo = 0.02425;
      if (p < lo) {
        const q = Math.sqrt(-2 * Math.log(p));
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
      }
      if (p > 1 - lo) {
        const q = Math.sqrt(-2 * Math.log(1 - p));
        return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
      }
      const q = p - 0.5;
      const r = q * q;
      return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    };
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const p = Math.max(0.3 / 255, Math.min(1 - 0.3 / 255, v / 255));
      const dist = sigma * probit(p) - shrink;
      lut[v] = Math.max(0, Math.min(255, Math.round(128 + dist * Renderer.ENC)));
    }
    Renderer.distLuts.set(id, lut);
    return lut;
  }

  private buildWarp(w: World) {
    const G = 4;
    this.warpW = w.w * G + 2;
    const wh = w.h * G + 3;
    this.warp = new Float32Array(this.warpW * wh);
    for (let j = 0; j < wh; j++)
      for (let i = 0; i < this.warpW; i++) {
        const tx = i / G;
        const ty = j / G;
        this.warp[j * this.warpW + i] = (vnoise(tx / 2.6, ty / 2.6, 6) - 0.5) * 1.6 + (vnoise(tx / 1.2, ty / 1.2, 7) - 0.5) * 0.5;
      }
  }

  /**
   * Blur the tile mask for one surface and store it as an encoded distance field. With a region (in
   * tiles) only that part is recomputed, so painting a few tiles does not re-blur the whole map.
   */
  private updateField(w: World, key: string, region?: { x0: number; y0: number; x1: number; y1: number }) {
    const R = Renderer.R;
    const pred = Renderer.FIELD_PRED[key];
    const FW = w.w * R;
    let field = this.fields.get(key);
    if (!field || field.length !== FW * w.h * R) {
      field = new Uint8Array(FW * w.h * R);
      this.fields.set(key, field);
      region = undefined;
    }
    const grow = (r: { x0: number; y0: number; x1: number; y1: number }, n: number) => ({ x0: Math.max(0, r.x0 - n), y0: Math.max(0, r.y0 - n), x1: Math.min(w.w, r.x1 + n), y1: Math.min(w.h, r.y1 + n) });
    const full = { x0: 0, y0: 0, x1: w.w, y1: w.h };
    const copy = region ? grow(region, 2) : full;
    const src = grow(copy, 3);
    const sw = (src.x1 - src.x0) * R;
    const sh = (src.y1 - src.y0) * R;
    const cv = document.createElement('canvas');
    cv.width = sw;
    cv.height = sh;
    const sc = cv.getContext('2d')!;
    sc.fillStyle = '#fff';
    const has = (x: number, y: number) => inBounds(w, x, y) && pred(w.terrain[y * w.w + x]);
    for (let y = src.y0; y < src.y1; y++) {
      let x = src.x0;
      while (x < src.x1) {
        if (!pred(w.terrain[y * w.w + x])) { x++; continue; }
        let x2 = x;
        while (x2 < src.x1 && pred(w.terrain[y * w.w + x2])) x2++;
        sc.fillRect((x - src.x0) * R, (y - src.y0) * R, (x2 - x) * R, R);
        x = x2;
      }
    }
    if (key === 'path') {
      // paths drawn as diagonal staircases touch only at corners: bridge those so the walk stays continuous
      for (let y = src.y0; y < src.y1 - 1; y++)
        for (let x = src.x0; x < src.x1 - 1; x++) {
          const a = has(x, y);
          const b = has(x + 1, y);
          const c = has(x, y + 1);
          const d = has(x + 1, y + 1);
          if ((a && d && !b && !c) || (b && c && !a && !d)) {
            sc.beginPath();
            sc.arc((x + 1 - src.x0) * R, (y + 1 - src.y0) * R, R * 0.5, 0, Math.PI * 2);
            sc.fill();
          }
        }
    }
    const [broad, tight] = Renderer.SIGMA[key];
    // The blur is done here in plain code, not with the canvas `filter`: Safari on iPhone ignores that
    // filter, which left every surface with hard, square, tile-shaped edges.
    const srcAlpha = (() => {
      const rgba = sc.getImageData(0, 0, sw, sh).data;
      const al = new Float32Array(sw * sh);
      for (let k = 0; k < al.length; k++) al[k] = rgba[k * 4 + 3];
      return al;
    })();
    const blurred = (sigma: number) => {
      const out = gaussBlur(srcAlpha, sw, sh, R * sigma);
      const ox = (copy.x0 - src.x0) * R;
      const oy = (copy.y0 - src.y0) * R;
      const cw2 = (copy.x1 - copy.x0) * R;
      const ch2 = (copy.y1 - copy.y0) * R;
      const alpha = new Uint8Array(cw2 * ch2);
      for (let j = 0; j < ch2; j++) {
        const row = (oy + j) * sw + ox;
        for (let i = 0; i < cw2; i++) alpha[j * cw2 + i] = Math.max(0, Math.min(255, Math.round(out[row + i])));
      }
      return alpha;
    };
    const cw = (copy.x1 - copy.x0) * R;
    const ch = (copy.y1 - copy.y0) * R;
    const pa = blurred(broad);
    const lutA = Renderer.lut(broad);
    const pb = broad !== tight ? blurred(tight) : null;
    // local amount of surface at a wide scale: small for lone tiles and tiny groups, large next to big shapes
    const pc = pb ? blurred(1) : null;
    cv.width = cv.height = 0;
    const lutB = Renderer.lut(tight, Renderer.SHRINK);
    const lutT = Renderer.lut(tight);
    // accuracy guard: however much the broad shape is smoothed or wobbled, it stays within a fixed band
    // around the tile-accurate tight shape (no bleeding into neighbouring tiles, no eaten corners)
    const over = 0.22 * Renderer.ENC;
    const under = 0.3 * Renderer.ENC;
    // Edge wobble: only on contours of broad shapes (where the broad coverage is near one half), so it
    // never erodes a single tile or a thin strip, which are carried by the tight shape.
    const amp = Renderer.WARP[key] * Renderer.ENC;
    const G = 4 / R; // warp cells per field px
    const WW = this.warpW;
    for (let j = 0; j < ch; j++) {
      const fy = copy.y0 * R + j;
      const row = fy * FW + copy.x0 * R;
      const wy = (fy + 0.5) * G;
      const wy0 = wy | 0;
      const wfy = wy - wy0;
      for (let i = 0; i < cw; i++) {
        const o = j * cw + i;
        let a = lutA[pa[o]];
        if (amp) {
          const cov = pa[o] / 255;
          const wt = cov <= 0.26 ? 0 : cov >= 0.44 ? 1 : ((cov - 0.26) / 0.18) ** 2 * (3 - 2 * ((cov - 0.26) / 0.18));
          if (wt > 0) {
            const wx = (copy.x0 * R + i + 0.5) * G;
            const wx0 = wx | 0;
            const wfx = wx - wx0;
            const k0 = wy0 * WW + wx0;
            const p = this.warp[k0] + (this.warp[k0 + 1] - this.warp[k0]) * wfx;
            const q = this.warp[k0 + WW] + (this.warp[k0 + WW + 1] - this.warp[k0 + WW]) * wfx;
            a = Math.max(0, Math.min(255, Math.round(a + (p + (q - p) * wfy) * amp * wt)));
          }
        }
        if (pb) {
          const exact = lutT[pb[o]];
          a = Math.min(Math.max(a, exact - under), exact + over);
        }
        if (pb && pc) {
          // the tight shape only stands in for features the broad blur would lose (lone tiles, tiny groups);
          // next to a large shape it is pulled in, so it cannot add slivers at the stair-steps of its edge
          const area = pc[o] / 255;
          const t = area <= 0.2 ? 0 : area >= 0.36 ? 1 : (area - 0.2) / 0.16;
          a = Math.max(a, lutB[pb[o]] - t * t * (3 - 2 * t) * 0.4 * Renderer.ENC);
        }
        field[row + i] = a;
      }
    }
  }

  /** Fields are computed per chunk, on demand. An edit only has to mark the chunks it can reach as stale. */
  private fieldReady = new Uint8Array(0);
  private built = new Uint8Array(0);
  private queue: number[] = [];
  private chunksX(w: World) {
    return Math.ceil(w.w / Renderer.CH);
  }
  private invalidateFields(w: World, region: { x0: number; y0: number; x1: number; y1: number }) {
    const C = Renderer.CH;
    const cx0 = Math.max(0, Math.floor((region.x0 - 5) / C));
    const cy0 = Math.max(0, Math.floor((region.y0 - 5) / C));
    const cx1 = Math.min(this.chunksX(w) - 1, Math.floor((region.x1 + 5) / C));
    const cy1 = Math.min(Math.ceil(w.h / C) - 1, Math.floor((region.y1 + 5) / C));
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) this.fieldReady[cy * this.chunksX(w) + cx] = 0;
  }
  /** Distance fields for one chunk (plus margin). Surfaces that are nowhere near are zero-filled instead of blurred. */
  private ensureFields(w: World, cx: number, cy: number) {
    const C = Renderer.CH;
    const ci = cy * this.chunksX(w) + cx;
    if (this.fieldReady[ci]) return;
    const region = { x0: cx * C, y0: cy * C, x1: Math.min(w.w, (cx + 1) * C), y1: Math.min(w.h, (cy + 1) * C) };
    const reach = { x0: Math.max(0, region.x0 - 5), y0: Math.max(0, region.y0 - 5), x1: Math.min(w.w, region.x1 + 5), y1: Math.min(w.h, region.y1 + 5) };
    const R = Renderer.R;
    for (const key of Object.keys(Renderer.FIELD_PRED)) {
      const pred = Renderer.FIELD_PRED[key];
      let near = false;
      for (let y = reach.y0; y < reach.y1 && !near; y++) for (let x = reach.x0; x < reach.x1; x++) if (pred(w.terrain[y * w.w + x])) { near = true; break; }
      if (near) this.updateField(w, key, region);
      else {
        const f = this.fields.get(key)!;
        const c = { x0: Math.max(0, region.x0 - 2), y0: Math.max(0, region.y0 - 2), x1: Math.min(w.w, region.x1 + 2), y1: Math.min(w.h, region.y1 + 2) };
        for (let fy = c.y0 * R; fy < c.y1 * R; fy++) f.fill(0, fy * this.fieldW + c.x0 * R, fy * this.fieldW + c.x1 * R);
      }
    }
    this.fieldReady[ci] = 1;
  }

  /** Scatter shrubs, rocks, flower patches and shore reeds. Placement depends only on terrain and hashes, so it is stable. */
  private buildDecor(w: World) {
    const list: Decor[] = [];
    const at = (x: number, y: number) => (inBounds(w, x, y) ? w.terrain[y * w.w + x] : T.ROUGH);
    for (let y = 1; y < w.h - 1; y++)
      for (let x = 1; x < w.w - 1; x++) {
        const i = y * w.w + x;
        const t = w.terrain[i];
        const h = hash2(x, y, 950);
        const jx = x + 0.15 + hash2(x, y, 951) * 0.7;
        const jy = y + 0.15 + hash2(x, y, 952) * 0.7;
        const near = (pred: (n: number) => boolean) => pred(at(x - 1, y)) || pred(at(x + 1, y)) || pred(at(x, y - 1)) || pred(at(x, y + 1));
        if (t === T.WATER) {
          const shoreRough = near((n) => n === T.ROUGH);
          if (shoreRough && h < 0.2) list.push({ x: jx, y: jy, kind: 'reeds', v: Math.floor(hash2(x, y, 953) * 2), i });
          else if (near((n) => n !== T.WATER) && h > 0.95) list.push({ x: jx, y: jy, kind: 'rock', v: Math.floor(hash2(x, y, 953) * 2), i });
        } else if (t === T.ROUGH && !w.tree[i]) {
          const edge = near((n) => n !== T.ROUGH && n !== T.PATH && n !== T.BUILDING);
          const wooded = w.tree[i - 1] || w.tree[i + 1] || w.tree[i - w.w] || w.tree[i + w.w];
          const kind = hash2(x, y, 954);
          if (edge) {
            if (h < 0.04) list.push({ x: jx, y: jy, kind: 'shrub', v: Math.floor(kind * 4), i });
            else if (h < 0.055) list.push({ x: jx, y: jy, kind: 'rock', v: Math.floor(kind * 2), i });
            else if (h < 0.07) list.push({ x: jx, y: jy, kind: 'flowers', v: Math.floor(kind * 3), i });
          } else if (wooded) {
            // undergrowth belongs to the woods, not to open lawn
            if (h < 0.05) list.push({ x: jx, y: jy, kind: 'shrub', v: Math.floor(kind * 4), i });
            else if (h < 0.06) list.push({ x: jx, y: jy, kind: 'flowers', v: Math.floor(kind * 3), i });
          } else if (h > 0.996) list.push({ x: jx, y: jy, kind: 'rock', v: Math.floor(kind * 2), i });
        }
      }
    this.decor = list;
  }

  private dirtyChunks = new Set<number>();
  // The composed ground lives in fixed-size pages instead of one map-sized canvas: a 240x160 map would be
  // 7680x5120 px, past what phones allow. Each page's context is translated so chunk code keeps using
  // whole-map terrain pixel coordinates. Only pages near the screen stay resident (MAX_PAGES), and a page is
  // filled chunk by chunk, nearest the screen centre first, so nothing stalls a frame.
  private static readonly PAGE = 32; // tiles per page side
  private static readonly MAX_PAGES = 14;
  private pages = new Map<number, { cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; used: number }>();
  private frameNo = 0;
  private pageFor(px: number, py: number) {
    const key = py * 1000 + px;
    let pg = this.pages.get(key);
    if (!pg) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = Renderer.PAGE * TS;
      const ctx = cv.getContext('2d')!;
      ctx.translate(-px * Renderer.PAGE * TS, -py * Renderer.PAGE * TS);
      pg = { cv, ctx, used: this.frameNo };
      this.groundGen++;
      this.pages.set(key, pg);
    }
    return pg;
  }
  private pageOfChunk(cx: number, cy: number) {
    const per = Renderer.PAGE / Renderer.CH;
    return { px: Math.floor(cx / per), py: Math.floor(cy / per) };
  }
  /** Drop the pages furthest from the screen once too many are resident. */
  private evictPages(w: World, visible: Set<number>) {
    if (this.pages.size <= Renderer.MAX_PAGES) return;
    const per = Renderer.PAGE / Renderer.CH;
    const cx = this.chunksX(w);
    const old = [...this.pages.entries()].filter(([k]) => !visible.has(k)).sort((a, b) => a[1].used - b[1].used);
    for (const [key, pg] of old) {
      if (this.pages.size <= Renderer.MAX_PAGES) break;
      pg.cv.width = pg.cv.height = 0;
      this.groundGen++;
      this.pages.delete(key);
      const px = key % 1000;
      const py = Math.floor(key / 1000);
      for (let y = py * per; y < (py + 1) * per && y * Renderer.CH < w.h; y++) for (let x = px * per; x < (px + 1) * per && x * Renderer.CH < w.w; x++) this.built[y * cx + x] = 0;
    }
  }
  allChunks(w: World) {
    for (let cy = 0; cy * Renderer.CH < w.h; cy++) for (let cx = 0; cx * Renderer.CH < w.w; cx++) this.dirtyChunks.add(cy * 1000 + cx);
    this.colorRect = 'all';
  }
  private markChunk(w: World, i: number) {
    const x = i % w.w;
    const y = (i - x) / w.w;
    const C = Renderer.CH;
    for (let dy = -2; dy <= 2; dy += 2) for (let dx = -2; dx <= 2; dx += 2) {
      const tx = x + dx;
      const ty = y + dy;
      if (tx >= 0 && ty >= 0 && tx < w.w && ty < w.h) this.dirtyChunks.add(Math.floor(ty / C) * 1000 + Math.floor(tx / C));
    }
  }

  /** Pages the screen can see, as keys. */
  private visiblePages(w: World, margin = Renderer.BUILD_MARGIN): number[] {
    const P = Renderer.PAGE;
    const corners = [[0, 0], [this.cw, 0], [0, this.ch], [this.cw, this.ch]].map(([x, y]) => this.toWorld(x, y));
    // a margin of tiles around the screen, so ground just beyond the edge is already built when the camera drifts or follows a golfer
    const px0 = Math.max(0, Math.floor((Math.min(...corners.map((p) => p.x)) - margin) / P));
    const py0 = Math.max(0, Math.floor((Math.min(...corners.map((p) => p.y)) - margin) / P));
    const px1 = Math.min(Math.ceil(w.w / P) - 1, Math.floor((Math.max(...corners.map((p) => p.x)) + margin) / P));
    const py1 = Math.min(Math.ceil(w.h / P) - 1, Math.floor((Math.max(...corners.map((p) => p.y)) + margin) / P));
    const out: number[] = [];
    for (let py = py0; py <= py1; py++) for (let px = px0; px <= px1; px++) out.push(py * 1000 + px);
    return out;
  }
  /** Tiles of ground built beyond each screen edge. */
  private static readonly BUILD_MARGIN = 8;
  /** Pages around where a camera move is heading, so they are built while the camera travels. */
  private pagesNear(w: World, tx: number, ty: number, r: number): number[] {
    const P = Renderer.PAGE;
    const out: number[] = [];
    for (let py = Math.max(0, Math.floor((ty - r) / P)); py <= Math.min(Math.ceil(w.h / P) - 1, Math.floor((ty + r) / P)); py++)
      for (let px = Math.max(0, Math.floor((tx - r) / P)); px <= Math.min(Math.ceil(w.w / P) - 1, Math.floor((tx + r) / P)); px++) out.push(py * 1000 + px);
    return out;
  }

  /** Milliseconds a frame may spend building ground that is on screen right now. */
  private static readonly CATCH_UP_MS = 28;
  /** Queue the unbuilt chunks of visible pages, then build the ones nearest the screen centre within a time budget. */
  private pumpChunks(w: World, visible: number[], budgetMs: number) {
    this.frameNo++;
    const per = Renderer.PAGE / Renderer.CH;
    const cxN = this.chunksX(w);
    const vis = new Set(visible);
    for (const key of visible) {
      const px = key % 1000;
      const py = Math.floor(key / 1000);
      this.pageFor(px, py).used = this.frameNo;
      for (let cy = py * per; cy < (py + 1) * per && cy * Renderer.CH < w.h; cy++)
        for (let cx = px * per; cx < (px + 1) * per && cx * Renderer.CH < w.w; cx++) {
          const ci = cy * cxN + cx;
          if (!this.built[ci] && !this.queue.includes(ci)) this.queue.push(ci);
        }
    }
    this.evictPages(w, vis);
    if (!this.queue.length) return;
    const c = this.toWorld(this.cw / 2, this.ch / 2);
    const mid = (ci: number) => Math.hypot(((ci % cxN) + 0.5) * Renderer.CH - c.x, (Math.floor(ci / cxN) + 0.5) * Renderer.CH - c.y);
    const t0 = performance.now();
    let did = false;
    // Ground on the screen itself must not stay missing for long: when the nearest unbuilt chunk is within sight, spend more of the frame on it.
    const corner = this.toWorld(0, 0);
    const sight = Math.hypot(corner.x - c.x, corner.y - c.y) + Renderer.CH;
    let nearest = Infinity;
    for (const q of this.queue) nearest = Math.min(nearest, mid(q));
    const limit = nearest < sight ? Math.max(budgetMs, Renderer.CATCH_UP_MS) : budgetMs;
    while (this.queue.length && (performance.now() - t0 < limit || !did)) {
      let bi = 0;
      for (let k = 1; k < this.queue.length; k++) if (mid(this.queue[k]) < mid(this.queue[bi])) bi = k;
      const ci = this.queue.splice(bi, 1)[0];
      const cx = ci % cxN;
      const cy = Math.floor(ci / cxN);
      const pg = this.pageOfChunk(cx, cy);
      if (!vis.has(pg.py * 1000 + pg.px)) continue;
      did = true;
      this.ensureFields(w, cx, cy);
      this.composeChunk(w, cx, cy);
      this.built[ci] = 1;
    }
  }

  // A flat copy of the projected ground, for frames where nothing about it changed (see render()). groundGen counts every change to the ground pictures.
  private groundCv: HTMLCanvasElement | null = null;
  private groundKey = '';
  private groundKeyGen = -1;
  private groundSeen = '';
  private groundSeenGen = -1;
  private groundGen = 0;
  /** Draw the ground pages that touch the screen, in the already-projected transform. */
  private drawPages(visible: number[]) {
    const P = Renderer.PAGE;
    for (const key of visible) {
      const px = key % 1000;
      const py = Math.floor(key / 1000);
      this.ctx.drawImage(this.pageFor(px, py).cv, px * P * TS, py * P * TS);
    }
  }

  // Zoomed far out, individual surfaces are too small to read: one flat-colour tile map stands in for the
  // detailed ground, and trees and props are skipped. It is one pixel per tile, rebuilt when the world changes.
  static readonly OVERVIEW_ZOOM = 0.3;
  private ovCv = document.createElement('canvas');
  private ovBig = document.createElement('canvas');
  private static readonly OV_SCALE = 6;
  private ovVersion = -1;
  private ovFor: World | null = null;
  private ovAt = 0;
  private drawOverview(w: World, underlay = false) {
    const now = performance.now();
    // as an underlay it only has to be roughly right, so it is rebuilt less often
    if (this.ovFor !== w || (this.ovVersion !== w.version && now - this.ovAt > (underlay ? 4000 : 400))) {
      this.ovFor = w;
      this.ovVersion = w.version;
      this.ovAt = now;
      this.ovCv.width = this.ovCv.height = 0;
      this.ovCv = document.createElement('canvas');
      this.ovCv.width = w.w;
      this.ovCv.height = w.h;
      const c = this.ovCv.getContext('2d')!;
      const img = c.createImageData(w.w, w.h);
      const pal: RGB[] = [COL.roughGood, COL.fairGood, COL.greenGood, COL.teeGood, COL.sand, COL.water, COL.path, [150, 138, 112], [150, 112, 72]];
      const canopy: RGB = [42, 92, 56];
      for (let i = 0; i < w.terrain.length; i++) {
        let col = pal[w.terrain[i]] ?? COL.roughGood;
        if (w.tree[i]) col = mix(col, canopy, 0.3);
        else if (w.terrain[i] === T.ROUGH) col = mix(col, COL.roughBad, 0.25 * (1 - Math.min(1, w.cond[i] / 70)));
        img.data[i * 4] = col[0];
        img.data[i * 4 + 1] = col[1];
        img.data[i * 4 + 2] = col[2];
        img.data[i * 4 + 3] = 255;
      }
      c.putImageData(img, 0, 0);
      // A finer picture on top of the tile colours: soft surface edges and a rounded crown for every tree,
      // so the far view reads as a painted map and not as blurred squares.
      const S = Renderer.OV_SCALE;
      if (this.ovBig.width !== w.w * S) { this.ovBig.width = w.w * S; this.ovBig.height = w.h * S; }
      const b = this.ovBig.getContext('2d')!;
      b.imageSmoothingEnabled = true;
      b.imageSmoothingQuality = 'high';
      b.drawImage(this.ovCv, 0, 0, w.w * S, w.h * S);
    }
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'medium';
    this.ctx.drawImage(this.ovBig, 0, 0, w.w * TS, w.h * TS);
  }


  // ---- far trees ----
  // Zoomed far out the real tree sprites would be thousands of tiny draws every frame, so they are painted once onto a
  // transparent layer at a fixed scale (the same look as the detailed view) and that picture is shrunk to fit. It is repainted
  // only when the trees change, so the far view keeps the forest instead of turning into flat colour.
  private static readonly FAR_BAKE = 0.3;
  private farCv: HTMLCanvasElement | null = null;
  private farSig = '';
  private farAt = 0;
  private farSigAt = 0;
  private farCam = { x: 0, y: 0, cw: 0, ch: 0 };
  private farTreeSig(game: Game) {
    const w = game.world;
    let a = 0, b = 0, n = 0;
    for (let i = 0; i < w.tree.length; i++) if (w.tree[i]) { n++; a = (a + i * 31 + w.tree[i]) | 0; b = (b ^ (i * 2654435761)) | 0; }
    return `${w.w}x${w.h}:${n}:${a}:${b}:${game.season.index}`;
  }
  private drawFarTrees(game: Game, w: World) {
    const now = performance.now();
    if (!this.farCv || (now - this.farSigAt > 600)) {
      this.farSigAt = now;
      const sig = this.farTreeSig(game);
      if (!this.farCv || (sig !== this.farSig && now - this.farAt > 1500)) { this.farSig = sig; this.farAt = now; this.bakeFarTrees(game, w); }
    }
    const L = this.farCv;
    if (!L) return;
    const z = this.cam.zoom, k = z / Renderer.FAR_BAKE, c = this.farCam;
    const dx = (-c.cw / 2 / Renderer.FAR_BAKE + c.x - this.cam.x) * z + this.cw / 2;
    const dy = (-c.ch / 2 / Renderer.FAR_BAKE + c.y - this.cam.y) * z + this.ch / 2;
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(L, dx, dy, c.cw * k, c.ch * k);
  }
  private bakeFarTrees(game: Game, w: World) {
    const Z = Renderer.FAR_BAKE;
    const corners = [projectGround(0, 0), projectGround(w.w * TS, 0), projectGround(0, w.h * TS), projectGround(w.w * TS, w.h * TS)];
    const x0 = Math.min(...corners.map((p) => p.x)), x1 = Math.max(...corners.map((p) => p.x));
    const y0 = Math.min(...corners.map((p) => p.y)) - 90, y1 = Math.max(...corners.map((p) => p.y)) + 20;
    const pad = 40;
    const cw = Math.ceil(((x1 - x0) * Z) + pad * 2), ch = Math.ceil(((y1 - y0) * Z) + pad * 2);
    const dpr = Math.min(this.dpr, 1.5);
    if (!this.farCv) this.farCv = document.createElement('canvas');
    const L = this.farCv;
    L.width = Math.round(cw * dpr);
    L.height = Math.round(ch * dpr);
    const saved = { ctx: this.ctx, cam: this.cam, cw: this.cw, ch: this.ch, dpr: this.dpr, built: this.builtFor };
    this.farCam = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, cw, ch };
    this.ctx = L.getContext('2d')!;
    this.cam = { x: this.farCam.x, y: this.farCam.y, zoom: Z };
    this.cw = cw; this.ch = ch; this.dpr = dpr; this.builtFor = w;
    try {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.clearRect(0, 0, cw, ch);
      // back to front along the diagonals, so a tree in front covers the one behind it
      for (let d = 0; d <= w.w + w.h - 2; d++) {
        const xa = Math.max(0, d - (w.h - 1)), xb = Math.min(w.w - 1, d);
        for (let x = xa; x <= xb; x++) {
          const y = d - x, i = y * w.w + x;
          if (!w.tree[i]) continue;
          const hh = hash2(x, y, 400);
          this.drawTree(x, y, this.treeVariant(game, x, y, i, hh), hh);
        }
      }
    } finally {
      this.ctx = saved.ctx; this.cam = saved.cam; this.cw = saved.cw; this.ch = saved.ch; this.dpr = saved.dpr; this.builtFor = saved.built;
    }
  }

  /** Compose the chunks an edit touched. Chunks on pages that are not resident are simply marked unbuilt. */
  /** The chunks being composed in the current round. Chunks that go stale meanwhile wait for the next round, so a round always ends. */
  private batch: number[] = [];
  compose(w: World, budgetMs = Infinity): boolean {
    const cxN = this.chunksX(w);
    const per = Renderer.PAGE / Renderer.CH;
    if (!this.batch.length) {
      if (this.colorRect) {
        const r = this.colorRect === 'all' ? undefined : { x0: Math.max(0, this.colorRect.x0 - 4), y0: Math.max(0, this.colorRect.y0 - 4), x1: Math.min(w.w, this.colorRect.x1 + 4), y1: Math.min(w.h, this.colorRect.y1 + 4) };
        this.buildColorMaps(w, r);
        this.colorRect = null;
      }
      this.batch = [...this.dirtyChunks];
      this.dirtyChunks.clear();
    }
    const t0 = performance.now();
    while (this.batch.length) {
      const key = this.batch.pop()!;
      const cx = key % 1000;
      const cy = Math.floor(key / 1000);
      const ci = cy * cxN + cx;
      if (this.pages.has(Math.floor(cy / per) * 1000 + Math.floor(cx / per)) && this.built[ci]) {
        this.ensureFields(w, cx, cy);
        this.composeChunk(w, cx, cy);
        if (performance.now() - t0 > budgetMs) break;
      } else this.built[ci] = 0;
    }
    return this.batch.length === 0;
  }

  // ---- chunk compositor ----
  /** The chunk being composed, as RGBA pixels (null outside composeChunk). */
  private chunkBuf: Uint8ClampedArray | null = null;
  /** Source-over blend of the mask image's covered pixels in a rect into the chunk buffer. */
  private blendMask(CW: number, x: number, y: number, rw: number, rh: number) {
    const b = this.chunkBuf;
    if (!b) return;
    const m = this.maskImg!.data;
    for (let j = y; j < y + rh; j++) {
      let o = (j * CW + x) * 4;
      for (let i = 0; i < rw; i++, o += 4) {
        const a = m[o + 3];
        if (!a) continue;
        if (a === 255) {
          b[o] = m[o];
          b[o + 1] = m[o + 1];
          b[o + 2] = m[o + 2];
          continue;
        }
        const k = a / 255;
        b[o] += (m[o] - b[o]) * k;
        b[o + 1] += (m[o + 1] - b[o + 1]) * k;
        b[o + 2] += (m[o + 2] - b[o + 2]) * k;
      }
    }
  }
  private maskImg: ImageData | null = null;
  private distBufs = new Map<string, Float32Array>();

  /**
   * Signed distance (tiles, positive inside) for one surface over a chunk plus margin, at terrain
   * resolution (bilinear from the field). Returns null when the surface is nowhere near.
   */
  private chunkDist(key: string, X: number, Y: number, CW: number, CHH: number): DistMap | null {
    const MP = Renderer.MP;
    const ENC = Renderer.ENC;
    const field = this.fields.get(key)!;
    const FW = this.fieldW;
    const FH = this.fieldH;
    const cut = 128 - Renderer.REACH * ENC;
    // quick reject at field resolution
    const fx0 = Math.max(0, Math.floor((X - MP) / 2));
    const fx1 = Math.min(FW, Math.ceil((X + CW + MP) / 2));
    const fy0 = Math.max(0, Math.floor((Y - MP) / 2));
    const fy1 = Math.min(FH, Math.ceil((Y + CHH + MP) / 2));
    let any = false;
    for (let fy = fy0; fy < fy1 && !any; fy++) {
      const row = fy * FW;
      for (let fx = fx0; fx < fx1; fx++)
        if (field[row + fx] > cut) {
          any = true;
          break;
        }
    }
    if (!any) return null;
    const DW = CW + 2 * MP;
    const DH = CHH + 2 * MP;
    let d = this.distBufs.get(key);
    if (!d || d.length !== DW * DH) {
      d = new Float32Array(DW * DH);
      this.distBufs.set(key, d);
    }
    const inv = 1 / ENC;
    const reach = -Renderer.REACH;
    let x0 = DW;
    let y0 = DH;
    let x1 = 0;
    let y1 = 0;
    for (let j = 0; j < DH; j++) {
      const py = Y - MP + j;
      // field pixel centres sit at 2k+1 in terrain px
      const v = Math.max(0, Math.min(FH - 1.001, py / 2 - 0.25));
      const v0 = v | 0;
      const fv = v - v0;
      const ra = v0 * FW;
      const rb = Math.min(FH - 1, v0 + 1) * FW;
      for (let i = 0; i < DW; i++) {
        const px = X - MP + i;
        const u = Math.max(0, Math.min(FW - 1.001, px / 2 - 0.25));
        const u0 = u | 0;
        const fu = u - u0;
        const u1 = u0 + 1 < FW ? u0 + 1 : u0;
        const top = field[ra + u0] + (field[ra + u1] - field[ra + u0]) * fu;
        const bot = field[rb + u0] + (field[rb + u1] - field[rb + u0]) * fu;
        const dist = (top + (bot - top) * fv - 128) * inv;
        d[j * DW + i] = dist;
        if (dist > reach) {
          if (i < x0) x0 = i;
          if (i >= x1) x1 = i + 1;
          if (j < y0) y0 = j;
          if (j >= y1) y1 = j + 1;
        }
      }
    }
    if (x1 <= x0) return null;
    return { d, DW, x0, y0, x1, y1 };
  }

  /**
   * Rasterise an alpha shape over the chunk into the shared mask image, coloured `rgb` with opacity
   * `alpha`. Returns the chunk-local rect that has any coverage, or null.
   */
  private rasterise(D: DistMap, CW: number, CHH: number, shape: Shape, rgb: RGB, alpha: number): Rect | null {
    const MP = Renderer.MP;
    const img = this.maskImg!;
    const px = img.data;
    const i0 = Math.max(D.x0, MP);
    const i1 = Math.min(D.x1, MP + CW);
    const j0 = Math.max(D.y0, MP);
    const j1 = Math.min(D.y1, MP + CHH);
    if (i0 >= i1 || j0 >= j1) return null;
    const [r, g, b] = rgb;
    const k255 = alpha * 255;
    let bx0 = CW;
    let by0 = CHH;
    let bx1 = 0;
    let by1 = 0;
    const d = D.d;
    for (let j = j0; j < j1; j++) {
      let o = ((j - MP) * CW + (i0 - MP)) * 4;
      let k = j * D.DW + i0;
      let rowHit = false;
      for (let i = i0; i < i1; i++, k++, o += 4) {
        const a = shape(d, k);
        if (a > 0.003) {
          px[o] = r;
          px[o + 1] = g;
          px[o + 2] = b;
          px[o + 3] = a * k255;
          if (i - MP < bx0) bx0 = i - MP;
          if (i - MP >= bx1) bx1 = i - MP + 1;
          rowHit = true;
        } else px[o + 3] = 0;
      }
      if (rowHit) {
        if (j - MP < by0) by0 = j - MP;
        by1 = j - MP + 1;
      }
    }
    if (bx1 <= bx0 || by1 <= by0) return null;
    return { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 };
  }

  /** A generated texture's pixels, read once. A texture that fails to build is simply skipped. */
  private texture(key: string, make: () => HTMLCanvasElement): Tex | null {
    if (this.texCache.has(key)) return this.texCache.get(key)!;
    let tx: Tex | null = null;
    try {
      const cv = make();
      const c = cv.getContext('2d');
      if (c && cv.width && cv.height) tx = { w: cv.width, h: cv.height, d: c.getImageData(0, 0, cv.width, cv.height).data };
    } catch {
      tx = null;
    }
    this.texCache.set(key, tx);
    return tx;
  }

  /**
   * Colour the covered pixels of the mask image (alpha already set by rasterise) by stacking layers:
   * a flat colour, a smoothly interpolated colour map, or a world-aligned repeating texture.
   */
  private shadeRect(w: World, r: Rect, X: number, Y: number, CW: number, lays: Lay[]) {
    const px = this.maskImg!.data;
    const MW = w.w;
    const MH = w.h;
    // flatten the layer stack once: the last flat colour or colour map is the base, textures blend on top
    let base: RGB = [0, 0, 0];
    let cm: Uint8ClampedArray | null = null;
    const texs: { t: Tex; a: number }[] = [];
    for (const L of lays) {
      if ('rgb' in L) {
        base = L.rgb;
        cm = null;
        texs.length = 0;
      } else if ('cmap' in L) {
        if (this.cmapData[L.cmap]) {
          cm = this.cmapData[L.cmap];
          texs.length = 0;
        }
      } else if (L.tex) texs.push({ t: L.tex, a: L.a / 255 });
    }
    // colour-map columns: left index and weight per pixel column
    const cx0 = new Int32Array(r.w);
    const cx1 = new Int32Array(r.w);
    const cfx = new Float32Array(r.w);
    if (cm)
      for (let i = 0; i < r.w; i++) {
        let u = (X + r.x + i + 0.5) / TS - 0.5;
        u = u < 0 ? 0 : u > MW - 1 ? MW - 1 : u;
        const a = Math.floor(u);
        cx0[i] = a * 4;
        cx1[i] = (a + 1 < MW ? a + 1 : a) * 4;
        cfx[i] = u - a;
      }
    const [bR, bG, bB] = base;
    for (let j = r.y; j < r.y + r.h; j++) {
      const wy = Y + j;
      let row0 = 0;
      let row1 = 0;
      let fy = 0;
      if (cm) {
        let v = (wy + 0.5) / TS - 0.5;
        v = v < 0 ? 0 : v > MH - 1 ? MH - 1 : v;
        const b = Math.floor(v);
        row0 = b * MW * 4;
        row1 = (b + 1 < MH ? b + 1 : b) * MW * 4;
        fy = v - b;
      }
      let o = (j * CW + r.x) * 4;
      for (let i = 0; i < r.w; i++, o += 4) {
        if (px[o + 3] === 0) continue;
        let R = bR;
        let G = bG;
        let B = bB;
        if (cm) {
          const fx = cfx[i];
          const a = row0 + cx0[i];
          const b = row0 + cx1[i];
          const c = row1 + cx0[i];
          const e = row1 + cx1[i];
          const t0 = cm[a] + (cm[b] - cm[a]) * fx;
          const t1 = cm[c] + (cm[e] - cm[c]) * fx;
          R = t0 + (t1 - t0) * fy;
          const g0 = cm[a + 1] + (cm[b + 1] - cm[a + 1]) * fx;
          const g1 = cm[c + 1] + (cm[e + 1] - cm[c + 1]) * fx;
          G = g0 + (g1 - g0) * fy;
          const h0 = cm[a + 2] + (cm[b + 2] - cm[a + 2]) * fx;
          const h1 = cm[c + 2] + (cm[e + 2] - cm[c + 2]) * fx;
          B = h0 + (h1 - h0) * fy;
        }
        const wx = X + r.x + i;
        for (let k = 0; k < texs.length; k++) {
          const T2 = texs[k].t;
          const d = T2.d;
          const q = ((wy % T2.h) * T2.w + (wx % T2.w)) * 4;
          const a = d[q + 3] * texs[k].a;
          R += (d[q] - R) * a;
          G += (d[q + 1] - G) * a;
          B += (d[q + 2] - B) * a;
        }
        px[o] = R;
        px[o + 1] = G;
        px[o + 2] = B;
      }
    }
  }

  private composeChunk(w: World, cx: number, cy: number) {
    this.groundGen++;
    const C = Renderer.CH;
    const tx0 = cx * C;
    const ty0 = cy * C;
    const tx1 = Math.min(w.w, tx0 + C);
    const ty1 = Math.min(w.h, ty0 + C);
    const X = tx0 * TS;
    const Y = ty0 * TS;
    const CW = (tx1 - tx0) * TS;
    const CHH = (ty1 - ty0) * TS;
    const page = this.pageFor(Math.floor(tx0 / Renderer.PAGE), Math.floor(ty0 / Renderer.PAGE)).ctx;
    // The chunk is built on its own brand-new canvas, read back once, finished in JS and written once.
    // iPhone Safari can draw a canvas that was reused and rewritten with putImageData from a stale copy,
    // which painted chunks with another surface's colours (white tees, teal fairways, orange water), so
    // no scratch canvas is ever reused here.
    const cc = document.createElement('canvas');
    cc.width = CW;
    cc.height = CHH;
    const t = cc.getContext('2d')!;
    t.translate(-X, -Y);
    this.tctx2 = t;
    if (!this.maskImg || this.maskImg.width !== CW || this.maskImg.height !== CHH) this.maskImg = new ImageData(CW, CHH);
    const DW = CW + 2 * Renderer.MP;
    /** index offset for a lookup shifted by (sx, sy) terrain px */
    const off = (sx: number, sy: number) => sy * DW + sx;

    // ---- rough base: broad colour, coarse texture, per-tile tufts
    t.globalCompositeOperation = 'source-over';
    t.globalAlpha = 1;
    this.drawSmooth(t, 'rough', tx0, ty0, tx1, ty1, w);
    t.save();
    t.beginPath();
    t.rect(X, Y, CW, CHH);
    t.clip();
    t.fillStyle = this.turfPattern(t, 'rough');
    t.globalAlpha = 0.5; // flatter ground: the cartoon look keeps the texture quiet
    t.fillRect(X, Y, CW, CHH);
    t.globalAlpha = 1;
    for (let y = ty0; y < ty1; y++) for (let x = tx0; x < tx1; x++) if (w.terrain[y * w.w + x] === T.ROUGH) this.roughTufts(t, w, x, y);
    t.restore();
    const buf = t.getImageData(0, 0, CW, CHH);
    this.chunkBuf = buf.data;

    const flatStamp = (D: DistMap | null, shape: Shape, rgb: RGB, alpha: number) => {
      if (!D) return;
      const r = this.rasterise(D, CW, CHH, shape, rgb, alpha);
      if (!r) return;
      this.blendMask(CW, r.x, r.y, r.w, r.h);
    };
    // Textured surfaces are shaded pixel by pixel in JS and stamped exactly like the flat stamps above.
    // The old route (fill a layer canvas, then mask it with 'destination-in') came out as solid white
    // shapes on iPhone Safari, so it is not used for the ground any more.
    const shadeStamp = (D: DistMap | null, shape: Shape, lays: Lay[]) => {
      if (!D) return;
      const r = this.rasterise(D, CW, CHH, shape, [0, 0, 0], 1);
      if (!r) return;
      this.shadeRect(w, r, X, Y, CW, lays);
      this.blendMask(CW, r.x, r.y, r.w, r.h);
    };
    const tex = (key: string, make: () => HTMLCanvasElement, a = 1): Lay => ({ tex: this.texture(key, make), a });
    const turf = (kind: TurfKind, a = 1) => tex('turf-' + kind, () => makeTurfTexture(kind), a);

    const dist = (key: string) => this.chunkDist(key, X, Y, CW, CHH);

    // Shapes. `d[k]` is the signed distance at this pixel; shifted lookups read d[k - offset].
    const inside: Shape = (d, k) => aa(d[k], 0);
    const band = (a: number, b: number): Shape => (d, k) => aa(d[k], a) - aa(d[k], b);
    /** darkening just outside an edge, strongest at the edge and fading out over `width` */
    const falloff = (width: number): Shape => (d, k) => {
      const v = d[k];
      return v < -width ? 0 : (1 - aa(v, 0)) * clamp01((v + width) / width);
    };
    /** inner side of a depression that faces away from the sun (-x): `shift` px toward +x, fading over `width` */
    const innerShade = (sx: number, sy: number, width: number, gamma: number): Shape => {
      const o = off(sx, sy);
      return (d, k) => {
        const v = d[k];
        if (v <= -0.03) return 0;
        const s = clamp01(-d[k - o] / width);
        return s > 0 ? aa(v, 0) * Math.pow(s, gamma) : 0;
      };
    };

    // ---- fairway family (fairway, plus the ground under greens and tees)
    const grass = dist('grass');
    flatStamp(grass, falloff(0.1), [14, 50, 26], 0.17);
    shadeStamp(grass, inside, [{ rgb: COL.fairGood }, { cmap: 'grass' }, turf('fairway', 0.5), tex('stripe-fw', () => makeStripeTexture(64, 0.13, 'x'))]);
    // a fine pale cut line just inside the edge of the mown area
    flatStamp(grass, band(0, 0.045), [216, 242, 156], 0.2);
    flatStamp(grass, band(-0.05, 0), EDGE, 0.5);

    // ---- green: fringe collar with its own cut line, crisp perimeter, finest turf
    const green = dist('green');
    if (green) {
      const collar = mix(COL.fairGood, COL.greenGood, 0.45);
      shadeStamp(green, band(-0.24, 0), [{ rgb: collar }, turf('green')]);
      shadeStamp(green, inside, [{ rgb: COL.greenGood }, { cmap: 'green' }, turf('green', 0.5), tex('stripe-green', () => makeStripeTexture(32, 0.08, 'y'))]);
      flatStamp(green, band(-0.045, 0.0), EDGE, 0.42);
    }

    // ---- tee box: geometric, tight, with a lit rim
    const tee = dist('tee');
    if (tee) {
      flatStamp(tee, falloff(0.07), [14, 50, 26], 0.2);
      // plain colour first, through the same path as the soft shadow above (known to draw everywhere),
      // then the grain and mowing stripes on top, so a failed texture can never leave a blank white box
      shadeStamp(tee, inside, [{ rgb: COL.teeGood }, turf('tee', 0.9), tex('stripe-tee', () => makeStripeTexture(16, 0.05, 'y'))]);
      flatStamp(tee, band(0, 0.04), [228, 248, 176], 0.3);
      flatStamp(tee, band(-0.045, 0), EDGE, 0.5);
    }

    // ---- worn turf: crisp patches that grow from where condition is lowest
    if (grass) this.wearStamp(w, grass, tx0, ty0, tx1, ty1, X, Y, CW, CHH);

    // ---- bunkers: turf lip, warm sand, crisp edge, shaded inner wall on the side away from the sun
    const bunker = dist('bunker');
    if (bunker) {
      flatStamp(bunker, falloff(0.07), [28, 66, 30], 0.28);
      shadeStamp(bunker, inside, [{ rgb: COL.sand }, tex('sand-' + css(COL.sand), () => makeSandTexture(128, COL.sand))]);
      flatStamp(bunker, innerShade(10, 4, 0.32, 1.15), [150, 108, 60], 0.62);
      flatStamp(bunker, innerShade(-6, -2, 0.18, 1), [255, 251, 234], 0.45);
      flatStamp(bunker, band(-0.05, 0.0), [92, 70, 38], 0.6);
    }

    // ---- water: wet bank, a thin pale shoreline, depth from the colour map, bank shadow on the sun side
    const water = dist('water');
    if (water) {
      flatStamp(water, falloff(0.18), [58, 74, 38], 0.22);
      flatStamp(water, band(-0.055, 0.0), [38, 62, 50], 0.6);
      shadeStamp(water, inside, [{ rgb: COL.water }, { cmap: 'water' }, tex('water', () => makeWaterTexture())]);
      flatStamp(water, (d, k) => aa(d[k], 0) * clamp01(1 - d[k] / 0.34), [150, 210, 196], 0.24);
      // a thin lighter line just inside the water's edge: the shore catching the light
      flatStamp(water, band(0.035, 0.07), [226, 240, 228], 0.14);
      flatStamp(water, innerShade(7, 3, 0.22, 1.2), [10, 46, 72], 0.4);
    }

    // ---- paths and paving: contact shadow, flagstones at a fixed scale, a kerb of constant width
    const path = dist('path');
    if (path) {
      flatStamp(path, falloff(0.06), [24, 40, 22], 0.2);
      shadeStamp(path, inside, [{ rgb: COL.path }, tex('paving', () => makePavingTexture(COL.path))]);
      flatStamp(path, band(-0.045, 0.0), [70, 64, 48], 0.6);
      flatStamp(path, band(0, 0.05), mix(COL.path, [70, 62, 50], 0.3), 0.7);
    }

    // ---- bridges: a plank deck over the water with a shadow below and a rail along each edge
    const bridge = dist('bridge');
    if (bridge) {
      flatStamp(bridge, falloff(0.1), [10, 30, 44], 0.45);
      shadeStamp(bridge, inside, [{ rgb: [150, 112, 72] }, tex('deck', () => makeDeckTexture())]);
      flatStamp(bridge, band(-0.05, 0.08), INK_RGB, 0.9);
      flatStamp(bridge, band(0.12, 0.17), [236, 208, 160], 0.35);
    }

    // write the finished chunk back once, add the lily pads, then copy it onto its page
    t.putImageData(buf, 0, 0);
    this.chunkBuf = null;
    if (water) for (let y = ty0; y < ty1; y++) for (let x = tx0; x < tx1; x++) if (w.terrain[y * w.w + x] === T.WATER) this.waterDetail(t, w, x, y);
    page.drawImage(cc, X, Y);
    cc.width = cc.height = 0;
  }

  /**
   * Worn turf as localized damage: per-tile wear is interpolated smoothly, compared against a patch noise,
   * and drawn as thin yellowed turf with bare earth at the core. Healthy turf gets nothing at all.
   */
  private wearStamp(w: World, grass: DistMap, tx0: number, ty0: number, tx1: number, ty1: number, X: number, Y: number, CW: number, CHH: number) {
    const gw = tx1 - tx0 + 2;
    const gh = ty1 - ty0 + 2;
    const wear = new Float32Array(gw * gh);
    let any = false;
    for (let y = ty0 - 1; y <= ty1; y++)
      for (let x = tx0 - 1; x <= tx1; x++) {
        if (!inBounds(w, x, y)) continue;
        const i = y * w.w + x;
        const t = w.terrain[i];
        if (t !== T.FAIRWAY && t !== T.GREEN && t !== T.TEE) continue;
        const v = Math.max(0, Math.min(1, (58 - w.cond[i]) / 46));
        wear[(y - ty0 + 1) * gw + (x - tx0 + 1)] = v;
        if (v > 0) any = true;
      }
    if (!any) return;
    // cells off the turf borrow their turf neighbours' wear, so worn turf stays worn right up to its edge
    const own = wear.slice();
    for (let gy = 0; gy < gh; gy++)
      for (let gx = 0; gx < gw; gx++) {
        const x = tx0 - 1 + gx;
        const y = ty0 - 1 + gy;
        if (inBounds(w, x, y)) {
          const t = w.terrain[y * w.w + x];
          if (t === T.FAIRWAY || t === T.GREEN || t === T.TEE) continue;
        }
        let sum = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const xx = x + dx;
            const yy = y + dy;
            if (!inBounds(w, xx, yy)) continue;
            const t = w.terrain[yy * w.w + xx];
            if (t !== T.FAIRWAY && t !== T.GREEN && t !== T.TEE) continue;
            sum += own[ny * gw + nx];
            n++;
          }
        wear[gy * gw + gx] = n ? sum / n : 0;
      }
    const MP = Renderer.MP;
    const img = this.maskImg!;
    const px = img.data;
    const noise = this.wearNoise;
    const thin = COL.fairWorn;
    const dirt = mix(COL.dirt, COL.fairWorn, 0.3);
    const d = grass.d;
    let bx0 = CW;
    let by0 = CHH;
    let bx1 = 0;
    let by1 = 0;
    for (let j = 0; j < CHH; j++) {
      // tile-centre interpolation: wear fades out halfway into healthy neighbours
      const gy = (j + 0.5) / TS + 0.5;
      const gy0 = Math.min(gh - 2, gy | 0);
      const fy = gy - gy0;
      for (let i = 0; i < CW; i++) {
        const o = (j * CW + i) * 4;
        const gx = (i + 0.5) / TS + 0.5;
        const gx0 = Math.min(gw - 2, gx | 0);
        const fx = gx - gx0;
        const a = wear[gy0 * gw + gx0];
        const b = wear[gy0 * gw + gx0 + 1];
        const c = wear[(gy0 + 1) * gw + gx0];
        const e = wear[(gy0 + 1) * gw + gx0 + 1];
        const lv = a + (b - a) * fx + (c - a) * fy + (a - b - c + e) * fx * fy;
        if (lv <= 0.01) {
          px[o + 3] = 0;
          continue;
        }
        const n = noise[((Y + j) & 127) * 128 + ((X + i) & 127)];
        const L = lv * 1.15;
        const cover = aa(d[(j + MP) * grass.DW + i + MP], 0.04);
        const fade = Math.min(1, lv * 6);
        const a1 = clamp01((L + 0.05 - n) * 8) * 0.42 * fade * cover;
        const a2 = clamp01((L - 0.35 - n) * 10) * 0.72 * fade * cover;
        const oa = a2 + a1 * (1 - a2);
        if (oa < 0.004) {
          px[o + 3] = 0;
          continue;
        }
        const k1 = (a1 * (1 - a2)) / oa;
        const k2 = a2 / oa;
        px[o] = thin[0] * k1 + dirt[0] * k2;
        px[o + 1] = thin[1] * k1 + dirt[1] * k2;
        px[o + 2] = thin[2] * k1 + dirt[2] * k2;
        px[o + 3] = oa * 255;
        if (i < bx0) bx0 = i;
        if (i >= bx1) bx1 = i + 1;
        if (j < by0) by0 = j;
        by1 = j + 1;
      }
    }
    if (bx1 <= bx0) return;
    this.blendMask(CW, bx0, by0, bx1 - bx0, by1 - by0);
  }

  /** Occasional lily pads on open water, painted flat into the terrain. */
  private waterDetail(c: CanvasRenderingContext2D, w: World, x: number, y: number) {
    if (hash2(x, y, 930) > 0.06) return;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) if (!inBounds(w, x + dx, y + dy) || w.terrain[(y + dy) * w.w + x + dx] !== T.WATER) return;
    const n = 1 + Math.floor(hash2(x, y, 931) * 3);
    const cx = x * TS + 8 + hash2(x, y, 932) * 16;
    const cy = y * TS + 8 + hash2(x, y, 933) * 16;
    for (let k = 0; k < n; k++) paintLilyPad(c, cx + (hash2(x, y, 934 + k) - 0.5) * 12, cy + (hash2(x, y, 938 + k) - 0.5) * 9, 4 + hash2(x, y, 942 + k) * 2.5, x * 7 + y * 13 + k);
  }

  /** A few coarse grass tufts per rough tile; overgrown rough grows taller, paler seed heads. */
  private roughTufts(c: CanvasRenderingContext2D, w: World, x: number, y: number) {
    const cond = w.cond[y * w.w + x];
    const px = x * TS;
    const py = y * TS;
    const tall = cond < 40;
    const n = tall ? 3 : 2;
    c.lineWidth = 1.1;
    c.lineCap = 'round';
    for (let k = 0; k < n; k++) {
      const bx = px + 3 + hash2(x, y, 140 + k) * (TS - 6);
      const by = py + 3 + hash2(x, y, 150 + k) * (TS - 6);
      const len = tall ? 4 + hash2(x, y, 170 + k) * 3 : 2.5 + hash2(x, y, 170 + k) * 1.5;
      // shaded blades lean away from the sun (+x), a lit blade toward it
      c.strokeStyle = tall ? 'rgba(150,150,86,0.3)' : 'rgba(20,70,34,0.26)';
      c.beginPath();
      c.moveTo(bx, by);
      c.lineTo(bx - len * 0.4, by - len);
      c.moveTo(bx, by);
      c.lineTo(bx - len * 0.7, by - len * 0.7);
      c.stroke();
      c.strokeStyle = tall ? 'rgba(206,196,128,0.28)' : 'rgba(132,186,96,0.2)';
      c.beginPath();
      c.moveTo(bx, by);
      c.lineTo(bx - len * 0.95, by - len * 0.35);
      c.stroke();
    }
  }

  // ---------- frame ----------
  private shown: { w: World; plan: EditPlan; at: number; tiles: Map<number, TileEdit>; edge: Pt[][] } | null = null;
  /** Whether the selected hole could open, judged on the real ground before the preview is laid over it. */
  private selValid: ReturnType<Game['validate']> | null = null;
  /** Take up the newest plan. Relaying ground costs real time, so while a finger is dragging it is refreshed a few times a second. */
  private syncPreview(w: World, plan: EditPlan | null) {
    const was = this.shown && this.shown.w === w ? this.shown : null;
    const now = performance.now();
    if (plan === (was?.plan ?? null) || (plan && was && now - was.at < 70)) return;
    const tiles = new Map<number, TileEdit>();
    if (plan) for (const e of plan.tiles) tiles.set(e.i, e);
    const view = (m: Map<number, TileEdit> | undefined, i: number) => m?.get(i)?.after ?? { t: w.terrain[i], tr: w.tree[i], c: w.cond[i] };
    for (const i of new Set([...(was?.tiles.keys() ?? []), ...tiles.keys()])) {
      const a = view(was?.tiles, i), b = view(tiles, i);
      if (a.t !== b.t || a.tr !== b.tr || Math.abs(a.c - b.c) > 0.01) w.dirty.add(i);
    }
    if (!plan) { this.shown = null; this.ovVersion = -1; return; }
    // walk round the changed ground (kept on the right hand), corner to corner
    const next = new Map<number, number[]>();
    const W = w.w + 1, add = (ax: number, ay: number, bx: number, by: number) => { const k = ay * W + ax; const l = next.get(k); if (l) l.push(by * W + bx); else next.set(k, [by * W + bx]); };
    for (const i of tiles.keys()) {
      const x = i % w.w, y = (i - x) / w.w;
      if (!tiles.has(i - w.w)) add(x, y, x + 1, y);
      if (!tiles.has(i + 1)) add(x + 1, y, x + 1, y + 1);
      if (!tiles.has(i + w.w)) add(x + 1, y + 1, x, y + 1);
      if (!tiles.has(i - 1)) add(x, y + 1, x, y);
    }
    const edge: Pt[][] = [];
    for (const [start, outs] of next) while (outs.length) {
      const loop: Pt[] = [];
      let at = start;
      do { loop.push({ x: at % W, y: Math.floor(at / W) }); const l = next.get(at)!; at = l.pop()!; } while (at !== start && next.get(at)?.length);
      // halfway points of the steps, so a staircase reads as the slanted edge it will become
      edge.push(loop.map((p, k) => { const q = loop[(k + 1) % loop.length]; return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; }));
    }
    this.shown = { w, plan, at: now, tiles, edge };
  }
  /** Draw a frame. Unbuilt work is laid into the world only while the frame is drawn, and always taken out again. */
  render(game: Game, ov: Overlay, time: number, alpha = 1) {
    const w = game.world;
    this.syncPreview(w, ov.plan);
    const sel = w.holes.find((h) => h.id === game.selectedHole);
    this.selValid = sel && !sel.open ? game.validate(sel.id) : null;
    const s = this.shown;
    if (!s) { this.renderFrame(game, ov, time, alpha); return; }
    const real: [number, number, number, number][] = [];
    for (const [i, e] of s.tiles) { real.push([i, w.terrain[i], w.tree[i], w.cond[i]]); w.terrain[i] = e.after.t; w.tree[i] = e.after.tr; w.cond[i] = e.after.c; }
    const holes = w.holes;
    const { newHole, hole } = s.plan;
    if (newHole && !holes.some((h) => h.id === newHole.id)) w.holes = [...holes, newHole];
    else if (hole) w.holes = holes.map((h) => (h.id === hole.id ? { ...h, tee: hole.after.tee, cup: hole.after.cup, bend: hole.after.bend, bends: hole.after.bends, par: hole.after.par } : h));
    try { this.renderFrame(game, ov, time, alpha); } finally {
      w.holes = holes;
      for (const [i, t, tr, c] of real) { w.terrain[i] = t; w.tree[i] = tr; w.cond[i] = c; }
    }
  }
  private renderFrame(game: Game, ov: Overlay, time: number, alpha: number) {
    const w = game.world;
    this.time = time;
    this.stepCamera(performance.now());
    for (const g of game.sim.golfers) {
      g.rx = g.px + (g.x - g.px) * alpha;
      g.ry = g.py + (g.y - g.py) * alpha;
      g.rbx = g.pbx + (g.ball.x - g.pbx) * alpha;
      g.rby = g.pby + (g.ball.y - g.pby) * alpha;
      g.rbz = g.pbz + (g.ballZ - g.pbz) * alpha;
    }
    this.season = game.season.index;
    this.syncTerrain(w);
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#243d2a';
    ctx.fillRect(0, 0, this.cw, this.ch);
    const z = this.cam.zoom;
    const o = this.toScreen(0, 0);
    ctx.imageSmoothingEnabled = true;
    // magnified ground uses cubic filtering so anti-aliased contours stay smooth instead of showing the pixel grid
    ctx.imageSmoothingQuality = 'low';
    // Only the ground is projected. Trees, people, roofs and signs stay upright.
    const far = z < Renderer.OVERVIEW_ZOOM;
    ctx.save();
    ctx.transform(ISO_X * z, ISO_Y * z, -ISO_X * z, ISO_Y * z, o.x, o.y);
    if (far) this.drawOverview(w);
    else {
      // The flat map of the whole property always sits under the detailed ground, so a chunk that is still being built (a fast camera move,
      // a new world, a slow phone) shows plain ground colour for a moment and never a hole in the map.
      const visible = this.visiblePages(w);
      // while the camera travels, also build around where it is going
      const a = this.camAnim;
      const ahead = a ? this.pagesNear(w, a.tx, a.ty, 22).filter((k) => !visible.includes(k)) : [];
      this.pumpChunks(w, [...visible, ...ahead], this.frameBudget);
      // While the camera is still and the ground is finished, the projected ground is the same picture every frame: keep it and copy it flat.
      const key = `${this.cam.x}|${this.cam.y}|${z}|${this.cw}|${this.ch}|${this.dpr}`;
      const still = !this.queue.length && this.groundSeen === key && this.groundSeenGen === this.groundGen;
      if (this.groundCv && this.groundKey === key && this.groundKeyGen === this.groundGen && !this.queue.length) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this.groundCv, 0, 0);
      } else {
        this.drawOverview(w, true);
        ctx.imageSmoothingQuality = 'low';
        this.drawPages(visible);
        if (still) {
          const cv = this.groundCv ?? (this.groundCv = document.createElement('canvas'));
          if (cv.width !== this.canvas.width || cv.height !== this.canvas.height) { cv.width = this.canvas.width; cv.height = this.canvas.height; }
          const g = cv.getContext('2d')!;
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.drawImage(this.canvas, 0, 0); // at this point the canvas holds the background and the ground, nothing else
          this.groundKey = key;
          this.groundKeyGen = this.groundGen;
        }
      }
      this.groundSeen = key;
      this.groundSeenGen = this.groundGen;
    }
    ctx.restore();
    if (far) this.drawFarTrees(game, w);
    ctx.imageSmoothingQuality = 'low';
    this.drawGroundFx(w);
    const ts = this.ts;
    const corners = [[0,0],[this.cw,0],[0,this.ch],[this.cw,this.ch]].map(([x,y]) => this.toWorld(x,y));
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x))) - 5);
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y))) - 5);
    const x1 = Math.min(w.w - 1, Math.ceil(Math.max(...corners.map(p => p.x))) + 5);
    const y1 = Math.min(w.h - 1, Math.ceil(Math.max(...corners.map(p => p.y))) + 5);

    // restrained water glints: one pre-rendered sprite, slowly twinkling
    const gw = Math.max(8, ts * 0.9);
    const gh = gw * 0.3;
    if (!far) for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (w.terrain[y * w.w + x] !== T.WATER || hash2(x, y, 300) > 0.4) continue;
        const ph = Math.sin(time * 0.7 + hash2(x, y, 301) * 40);
        if (ph < 0.2) continue;
        const p = this.toScreen(x + 0.2 + hash2(x, y, 302) * 0.6, y + 0.2 + hash2(x, y, 303) * 0.6);
        ctx.globalAlpha = (ph - 0.2) * 0.9;
        ctx.drawImage(this.glint, p.x - gw / 2, p.y - gh / 2, gw, gh);
      }
    ctx.globalAlpha = 1;
    // slow ripples that slide across open water and close up again
    if (!far && this.ambient && ts >= 14 && !Renderer.reducedMotion) {
      ctx.strokeStyle = this.season === 3 ? 'rgba(255,255,255,.4)' : 'rgba(226,247,250,.42)';
      ctx.lineWidth = Math.max(0.8, ts * 0.035);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = y * w.w + x;
        if (w.terrain[i] !== T.WATER || hash2(x, y, 330) > 0.3 || w.terrain[i + 1] !== T.WATER || w.terrain[i - 1] !== T.WATER) continue;
        const t = (time * 0.16 + hash2(x, y, 331)) % 1, open = Math.sin(t * Math.PI);
        const p = this.toScreen(x + 0.5 + (t - 0.5) * 0.9, y + 0.5 - (t - 0.5) * 0.9);
        const L = ts * (0.15 + 0.4 * hash2(x, y, 332)) * open;
        if (L < 1.5) continue;
        ctx.moveTo(p.x - L, p.y); ctx.quadraticCurveTo(p.x - L / 2, p.y - ts * 0.09 * open, p.x, p.y); ctx.quadraticCurveTo(p.x + L / 2, p.y + ts * 0.09 * open, p.x + L, p.y);
      }
      ctx.stroke();
    }

    // grid while editing
    if (ov.tool !== 'inspect' && ov.tool !== 'pan' && ts >= 14) {
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = x0; x <= x1 + 1; x++) {
        const a = this.toScreen(x,y0), b = this.toScreen(x,y1+1);ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
      }
      for (let y = y0; y <= y1 + 1; y++) {
        const a = this.toScreen(x0,y), b = this.toScreen(x1+1,y);ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
      }
      ctx.stroke();
    }

    this.drawHoleMarkers(game, time);
    this.drawClubEnhancements(game, time);
    const club = game.world.clubhouse;
    if (club && this.nearScreen(club.x + 4, club.y + 3, 16)) { const fl = !!w.clubFlip; this.withClubFlip(club, fl, () => drawClubGround(this.clubPainter(club, fl), game)); }

    // y-sorted: trees + golfers
    type Item = { y: number; draw: () => void };
    const items: Item[] = club
      ? [
          // depth keys are x + y like everything else, so golfers and trees behind the clubhouse stay behind it
          { y: club.x + club.y + 8, draw: () => this.faintIf(!!ov.club, () => this.drawBuilding(game, time)) },
          { y: club.x + club.y + 14, draw: () => this.faintIf(!!ov.club, () => this.drawStructures(game, time)) },
        ]
      : [];
    // trees that would hide a marker, a handle or ground being edited fade out while the edit is open, and come back after
    const zone = this.fadeZone(ov, w);
    const dtF = Math.min(0.1, Math.max(0, time - this.fadeAt));
    this.fadeAt = time;
    const settle = (a: number, target: number) => (Renderer.reducedMotion ? target : target < a ? Math.max(target, a - dtF * 5) : Math.min(target, a + dtF * 4));
    for (const [i, a] of this.treeFade) {
      const n = settle(a, zone?.has(i) ? Renderer.FADE_TO : 1);
      if (n >= 1) this.treeFade.delete(i); else this.treeFade.set(i, n);
    }
    if (!far) for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = y * w.w + x;
        if (!w.tree[i]) continue;
        const hh = hash2(x, y, 400);
        const variant = this.treeVariant(game, x, y, i, hh);
        let fade = this.treeFade.get(i) ?? 1;
        if (zone?.has(i)) { const n = settle(fade, Renderer.FADE_TO); if (n < 1) this.treeFade.set(i, n); fade = n; }
        if (fade < 1) { const f = fade; items.push({ y: x + y + 1, draw: () => { const pa = this.ctx.globalAlpha; this.ctx.globalAlpha = pa * f; this.drawTree(x, y, variant, hh); this.ctx.globalAlpha = pa; } }); continue; }
        items.push({ y: x + y + 1, draw: () => this.drawTree(x, y, variant, hh) });
      }
    if (!far) for (const d of this.decor) {
      if (d.x < x0 || d.x > x1 + 1 || d.y < y0 || d.y > y1 + 1 || w.tree[d.i]) continue;
      items.push({ y: d.x + d.y, draw: () => this.drawDecor(d) });
    }
    if (!far) this.teeFurniture(game, items);
    // carts out on the course are not in the barn
    const cartsOut = game.sim.golfers.filter(cartOut).length;
    const cartsHome = Math.max(0, game.fleet - cartsOut);
    // the marked lots for the putting green and the range, until they are built (hidden while placing, when the preview shows the spot)
    if (w.lots && !far) for (const k of ['puttingGreen', 'range'] as LotKind[]) {
      const lot = w.lots[k];
      if (!lot || (w.items ?? []).some((i) => i.k === k) || (ov.bGhost && ov.bGhost.k === k)) continue;
      if (lot.x < x0 - 8 || lot.x > x1 + 1 || lot.y < y0 - 4 || lot.y > y1 + 1) continue;
      const lw = ITEMS[k].w ?? 1, lh = ITEMS[k].h ?? 1;
      items.push({ y: -1e9 + lot.x + lot.y - 1, draw: () => drawLot(this.facilityPainter(), LOT_LABEL[k], lot.x, lot.y, lw, lh) });
    }
    for (const [ii, it] of (w.items ?? []).entries()) {
      if (ov.bGhost?.move === ii) continue; // picked up: only the ghost shows
      if (it.x < x0 - 4 || it.x > x1 + 1 || it.y < y0 - 3 || it.y > y1 + 1) continue;
      const d = ITEMS[it.k];
      // the putting green and the range are ground, so people and trees are drawn over them
      const flat = it.k === 'puttingGreen' || it.k === 'range';
      items.push({ y: flat ? -1e9 + it.x + it.y : it.x + it.y + (d.w ?? 1) / 2 + (d.h ?? 1) / 2 + 0.6, draw: () => { const a = this.toScreen(it.x + (d.w ?? 1) / 2, it.y + (d.h ?? 1)); this.withRise(`item:${it.x},${it.y}`, a.x, a.y, () => this.drawPlaced(it.k, it.x, it.y, 1, it.k === 'barn' ? Math.min(3, cartsHome) : it.k === 'academy' || it.k === 'restaurant' || it.k === 'tourney' ? game.fac[it.k].level * 10 + facilityPeople(game, it.k) : 0)); } });
      // the fleet: three carts in the bays (drawn with the barn), up to eight more nose-in along striped rows in front
      if (it.k === 'barn') {
        const out = Math.max(0, Math.min(cartsHome, 11) - 3);
        for (let c = 0; c < out; c++) {
          const row = Math.floor(c / 4), col = c % 4;
          const cx = it.x + 0.55 + col * 0.95, cy = it.y + (d.h ?? 2) + 0.95 + row * 1.6;
          items.push({ y: cx + cy, draw: () => {
            const P = this.facilityPainter();
            const a = P.toScreen(cx - 0.4, cy - 0.7), b = P.toScreen(cx - 0.4, cy + 0.72);
            this.ctx.strokeStyle = 'rgba(250,246,232,0.7)'; this.ctx.lineWidth = Math.max(0.8, this.ts * 0.03);
            this.ctx.beginPath(); this.ctx.moveTo(a.x, a.y); this.ctx.lineTo(b.x, b.y); this.ctx.stroke();
            drawCart(P, cx, cy, -Math.PI / 2, (c + 1) % 4);
          } });
        }
      }
    }
    for (const g of game.sim.golfers) {
      // on the entrance road they are in their car: it is the car that is drawn, not the golfer
      if (inCar(g)) {
        const h = g.heading ?? 0;
        items.push({ y: g.rx + g.ry, draw: () => drawCar(this.facilityPainter(), g.rx, g.ry, h, g.id) });
        continue;
      }
      // a renter's cart: carrying them while they drive, parked beside them while they play the shot
      if (cartOut(g)) {
        const driving = cartDriving(g), h = g.heading ?? 0;
        const cx = driving ? g.rx : g.rx + 0.85, cy = driving ? g.ry : g.ry - 0.2;
        items.push({ y: cx + cy - 0.02, draw: () => drawCart(this.facilityPainter(), cx, cy, h, g.cart ?? 0) });
      }
      items.push({ y: g.rx + g.ry, draw: () => this.drawGolfer(g, g.id === game.selectedGolfer, game.sim.now, this.puttingSpot(game, g), this.aimSide(game, g)) });
    }
    for (const o of this.ownerFigures(game)) items.push(o);
    items.sort((a, b) => a.y - b.y);
    for (const it of items) it.draw();

    // balls and trails above everything
    for (const g of game.sim.golfers) this.drawBall(g, game.sim.now);
    for (const g of game.sim.golfers) if (g.bubble) this.drawBubble(g);
    for (const g of game.sim.golfers) this.drawChips(g);

    this.drawFx(game);
    this.drawParcels(game, ov);
    this.drawQueues(game);
    this.drawOverlay(game, ov, time);
    this.drawCostFx();
    this.drawAtmosphere(time, game.season.index, game.region, game.weather);

    if (this.lighting) this.drawLight(game, x0, y0, x1, y1);
    this.drawStudio(game);
    if (ov.loupe) this.drawLoupe(ov.loupe);
  }

  /** Options from the player's graphics settings (see setGraphics). */
  quality: 'high' | 'balanced' | 'light' = 'high';
  lighting = true;
  ambient = true;
  /** Apply the graphics settings: how finely the picture is drawn, the light through the day, and moving weather and sky. */
  setGraphics(quality: 'high' | 'balanced' | 'light', lighting: boolean, ambient: boolean) {
    const redo = quality !== this.quality;
    this.quality = quality; this.lighting = lighting; this.ambient = ambient;
    if (redo) this.resize();
  }
  private glow: HTMLCanvasElement | null = null;
  /** The light of the hour over the whole scene, then lamps and lit windows once it is getting dark. */
  private drawLight(game: Game, x0: number, y0: number, x1: number, y1: number) {
    const ctx = this.ctx, w = game.world;
    const L = lightAt(CFG.day.startHour + (game.clock / CFG.day.seconds) * CFG.day.hours, game.season.index);
    // a round of the player's own is always played in fair light
    const ease = game.owner.active ? 0.45 : 1;
    const m = (v: number) => Math.round(255 - (255 - v) * ease);
    if (L.rgb[0] + L.rgb[1] + L.rgb[2] < 760) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgb(${m(L.rgb[0])},${m(L.rgb[1])},${m(L.rgb[2])})`;
      ctx.fillRect(0, 0, this.cw, this.ch);
      ctx.restore();
    }
    if (L.gold > 0.02 && game.weather !== 'rain' && game.weather !== 'storm') {
      // low sun from the upper left: a wide warm wash that fades across the course
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const g = ctx.createLinearGradient(0, 0, this.cw * 0.9, this.ch * 0.9);
      g.addColorStop(0, `rgba(255,190,96,${0.3 * L.gold * ease})`);
      g.addColorStop(0.55, `rgba(255,160,80,${0.1 * L.gold * ease})`);
      g.addColorStop(1, 'rgba(255,150,80,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.cw, this.ch);
      ctx.restore();
    }
    const dark = (L.dark - 0.15) / 0.85;
    if (dark <= 0) return;
    if (!this.glow) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const c = cv.getContext('2d')!, g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0, 'rgba(255,226,160,1)'); g.addColorStop(0.18, 'rgba(255,196,104,.62)'); g.addColorStop(0.5, 'rgba(255,160,70,.2)'); g.addColorStop(1, 'rgba(255,140,60,0)');
      c.fillStyle = g; c.fillRect(0, 0, 128, 128);
      this.glow = cv;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const ts = this.ts;
    const lamp = (wx: number, wy: number, up: number, r: number, a: number) => {
      const p = this.toScreen(wx, wy), R = r * ts;
      if (p.x < -R || p.y < -R * 2 || p.x > this.cw + R || p.y > this.ch + R * 2) return;
      ctx.globalAlpha = Math.min(1, a * dark);
      // the light on the ground, then the lamp itself
      ctx.drawImage(this.glow!, p.x - R, p.y - R * 0.5, R * 2, R);
      const k = R * 0.55;
      ctx.drawImage(this.glow!, p.x - k, p.y - up * ts - k, k * 2, k * 2);
    };
    const c = w.clubhouse;
    if (c) {
      const spots: [number, number, number, number, number][] = [[2.2, 6.2, 1.5, 3.4, 0.85], [5, 6.2, 1.5, 3.4, 0.85], [7.6, 5.6, 1.4, 3, 0.8], [8.2, 2.6, 1.6, 3, 0.7], [3.6, 8.4, 0.4, 4.4, 0.5]];
      for (const [dx, dy, up, r, a] of spots) lamp(c.x + (w.clubFlip ? dy : dx), c.y + (w.clubFlip ? dx : dy), up, r, a);
    }
    const LIT: Record<string, [number, number, number]> = { lamp: [2.1, 3.2, 0.95], halfway: [0.7, 3, 0.7], restaurant: [0.8, 4, 0.8], academy: [0.8, 3.4, 0.7], tourney: [0.9, 3.6, 0.7], barn: [0.8, 2.6, 0.5], shed: [0.7, 2.2, 0.45], restroom: [0.6, 2, 0.5], fountain: [0.4, 2.4, 0.5] };
    for (const it of w.items ?? []) {
      const l = LIT[it.k];
      if (!l || it.x < x0 - 4 || it.x > x1 + 2 || it.y < y0 - 4 || it.y > y1 + 2) continue;
      const d = ITEMS[it.k];
      lamp(it.x + (d.w ?? 1) / 2 + ((d.w ?? 1) > 1 ? 0.6 : 0), it.y + (d.h ?? 1) / 2 + ((d.h ?? 1) > 1 ? 0.6 : 0), l[0], l[1], l[2]);
    }
    // small lights at each tee marker so the course can still be read at dusk
    if (ts > 12) for (const h of w.holes) if (h.open) lamp(h.tee.x + 0.5, h.tee.y + 0.5, 0.2, 1.3, 0.4);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  private drawClubEnhancements(game: Game, time: number) {
    if (!game.experience.site.irrigation || game.clock % game.hourLen >= 5) return;
    const ctx = this.ctx, ts = this.ts, w = game.world;
    ctx.strokeStyle='rgba(191,226,224,.5)';ctx.lineWidth=Math.max(.7,ts*.035);
    for(let i=0;i<w.terrain.length;i+=47){
      if(w.terrain[i]!==T.FAIRWAY || !w.zone[i])continue;
      const p=this.toScreen(i%w.w+.5,Math.floor(i/w.w)+.5), phase=(time*.6+i*.03)%1;
      ctx.beginPath();ctx.ellipse(p.x,p.y,ts*(.3+phase),ts*(.1+phase*.35),0,Math.PI,Math.PI*2);ctx.stroke();
    }
  }

  /** The player standing over their ball in a round of their own, and the rival they are playing, as figures to sort in with everything else. */
  private ownerFigures(game: Game): { y: number; draw: () => void }[] {
    const o = game.owner;
    if (!o.active || (o.completed && !o.flight && !o.trail.length)) return [];
    const now = performance.now() / 1000, since = now - o.struckAt;
    const base = o.flight ? o.flight.from : o.ball;
    const figure = (id: number, x: number, y: number, phase: string, outfit: string, extra: object) => ({ id, name: '', type: 'skilled', x, y, rx: x, ry: y, px: x, py: y, dir: 1, walkT: 0, phase, phaseTime: 9, timer: 0, ball: base, ballVisible: true, flight: null, swingT: 0, outfit, stats: {}, ...extra }) as unknown as Golfer;
    const out: { y: number; draw: () => void }[] = [];
    const putt = o.flight ? o.flight.putt : o.club === 'putter';
    const target = o.flight ? o.flight.shot.end : o.aim ?? { x: base.x + 1, y: base.y - 1 };
    const side = (target.x - base.x) - (target.y - base.y) < -0.2 ? -1 : 1;
    const x = base.x - 0.45, y = base.y + 0.15;
    if (!o.completed || o.flight) {
      const swinging = o.swing.active;
      // the club is drawn back as the marker moves and waits at the top; after the strike it goes through
      const phase = o.flight ? (since < 0.12 ? 'swing' : 'flight') : swinging ? 'swing' : 'address';
      const g = figure(900001, x, y, phase, '#2c6b4f', { swingT: o.flight ? 0.28 + since : Math.min(0.27, 0.27 * Math.min(1, o.swing.elapsed / 0.35)), flight: o.flight ? { from: base, t: Math.max(0, since - 0.12), tAir: 9, tRoll: 9, putt } : null });
      this.stance.set(g.id, { m: 1, side, t: now });
      out.push({ y: x + y, draw: () => this.drawGolfer(g, false, now, putt, side) });
    }
    if (o.rival && o.rival.colors) {
      const rx = base.x - 1.9 * side, ry = base.y + 1.5;
      const r = figure(900100 + o.rival.id.length * 7 + o.rival.id.charCodeAt(0), rx, ry, 'queue', o.rival.colors[0], { ballVisible: false });
      out.push({ y: rx + ry, draw: () => this.drawGolfer(r, false, now, false, side) });
    }
    return out;
  }
  /** Small chevrons on the green around the cup, pointing the way the ground falls: longer and brighter where it falls faster. */
  private drawGreenRead(game: Game, slope: Pt) {
    const o = game.owner, h = game.world.holes.find((x) => x.id === o.holeId), k = Math.hypot(slope.x, slope.y);
    if (!h || k < 0.05) return;
    const ctx = this.ctx, w = game.world, ts = this.ts, ux = slope.x / k, uy = slope.y / k;
    const cx = (o.ball.x + h.cup.x + 0.5) / 2, cy = (o.ball.y + h.cup.y + 0.5) / 2, R = Math.max(2, Math.hypot(o.ball.x - cx, o.ball.y - cy) + 1);
    const drift = Renderer.reducedMotion ? 0.5 : (this.time * 0.5 * k) % 1;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(1.4, ts * 0.045);
    for (let gy = Math.floor(cy - R); gy <= cy + R; gy++) for (let gx = Math.floor(cx - R); gx <= cx + R; gx++) {
      if (!inBounds(w, gx, gy) || w.terrain[gy * w.w + gx] !== T.GREEN) continue;
      const mx = gx + 0.5 + ux * (drift - 0.5) * 0.7, my = gy + 0.5 + uy * (drift - 0.5) * 0.7, L = 0.12 + 0.12 * k;
      const a = this.toScreen(mx - ux * L - uy * L * 0.7, my - uy * L + ux * L * 0.7), b = this.toScreen(mx, my), c = this.toScreen(mx - ux * L + uy * L * 0.7, my - uy * L - ux * L * 0.7);
      ctx.strokeStyle = `rgba(20,66,42,${(0.22 + 0.34 * k) * Math.sin(Math.max(0.05, drift) * Math.PI)})`;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.stroke();
    }
  }
  private drawStudio(game: Game) {
    const ctx = this.ctx, ts = this.ts;
    ctx.save();
    const mode = game.overlay;
    if (mode === 'queues') {
      // how many are waiting on each tee, and how long they have been waiting lately
      for (const h of game.openHoles) {
        const n = game.sim.queueFor(h.id).length;
        const plays = (h.log ?? []).slice(-10);
        const wait = plays.length ? plays.reduce((a, p) => a + p.t, 0) / plays.length : 0;
        const p = this.toScreen(h.tee.x + 0.5, h.tee.y + 0.5);
        const hot = n >= 3 || wait > 30, warm = n >= 1 || wait > 12;
        ctx.fillStyle = hot ? 'rgba(230,80,60,.85)' : warm ? 'rgba(236,180,70,.85)' : 'rgba(90,170,100,.8)';
        const r = Math.max(9, ts * (0.45 + Math.min(4, n) * 0.12));
        ctx.beginPath(); ctx.arc(p.x, p.y - ts * 0.6, r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#102238'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(10, Math.round(r * 0.9))}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(n), p.x, p.y - ts * 0.6);
        ctx.font = `bold ${Math.max(9, Math.round(ts * 0.3))}px system-ui`; ctx.fillStyle = '#102238';
        ctx.fillText(`${Math.round(wait)}s avg`, p.x, p.y - ts * 0.6 + r + 8);
      }
    }
    if (mode === 'quality') {
      // a score flag by every tee: green is strong, amber middling, red needs work
      for (const h of game.openHoles) {
        const q = game.holeReport(h).overall;
        const p = this.toScreen(h.tee.x + 0.5, h.tee.y + 0.5);
        ctx.fillStyle = q >= 70 ? '#3f9a52' : q >= 55 ? '#d99b2b' : '#d2503a';
        ctx.beginPath(); ctx.roundRect(p.x - 16, p.y - ts - 12, 32, 18, 6); ctx.fill();
        ctx.strokeStyle = '#102238'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(q), p.x, p.y - ts - 3);
      }
    }
    if (mode === 'landings' || mode === 'trouble') {
      for (const dot of game.landings) {
        if (dot.hole !== game.selectedHole) continue;
        if (mode === 'trouble' && !dot.bad) continue;
        const p = this.toScreen(dot.x, dot.y);
        ctx.fillStyle = dot.bad ? 'rgba(246,111,78,.65)' : 'rgba(250,221,139,.4)';
        ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(3, ts * .35), 0, Math.PI * 2); ctx.fill();
      }
    }
    if (mode === 'landings' || mode === 'trouble') {
      const h = game.hole(game.selectedHole);
      if (h) {
        const pts = [h.tee, h.bend, h.cup].map(p => this.toScreen(p.x + .5, p.y + .5));
        ctx.strokeStyle = '#fff1b8'; ctx.lineWidth = 2; ctx.setLineDash([7, 5]);
        ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#e5b958'; ctx.beginPath(); ctx.arc(pts[1].x, pts[1].y, 6, 0, Math.PI * 2); ctx.fill();
      }
    }
    const owner = game.owner;
    if (owner.active) {
      const f = owner.flight, at = owner.ballAt();
      const p = this.toScreen(at.x, at.y);
      const putting = owner.club === 'putter';
      if (!owner.guided && !f && !owner.completed && putting) this.drawGreenRead(game, owner.slope(game));
      if (owner.aim && !f && !owner.completed) {
        const land = owner.landingPoint(game)!;
        const aim = this.toScreen(land.x, land.y);
        ctx.lineCap = 'round';
        if (putting && !owner.guided) {
          // the start of the line the putt will take; the end of it is for the player to read (a better touch shows more)
          const path = owner.puttPath(game), show = Math.min(path.length, Math.round(path.length * (0.5 + profile().golfer.skills.touch * 0.07)));
          for (const [w, col] of [[5, 'rgba(16,40,28,.45)'], [2.5, '#fff6d6']] as const) {
            ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath();
            for (let i = 0; i < show; i++) { const q = this.toScreen(path[i].x, path[i].y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); }
            ctx.stroke();
          }
          ctx.strokeStyle = '#ffe08a'; ctx.lineWidth = 2; const r = Math.max(5, ts * 0.12);
          ctx.beginPath(); ctx.moveTo(aim.x - r, aim.y - r * 0.6); ctx.lineTo(aim.x + r, aim.y + r * 0.6); ctx.moveTo(aim.x + r, aim.y - r * 0.6); ctx.lineTo(aim.x - r, aim.y + r * 0.6); ctx.stroke();
        } else {
          const drift = owner.guided || putting ? { x: 0, y: 0 } : owner.drift(Math.hypot(land.x - owner.ball.x, land.y - owner.ball.y));
          const end = { x: land.x + drift.x, y: land.y + drift.y };
          const D = Math.hypot(end.x - owner.ball.x, end.y - owner.ball.y), sh = SHAPES[owner.shape];
          const bow = owner.guided || putting ? 0 : sh.bow * Math.min(1, D / 22);
          // the flight as it would go, drawn in the air, with its shadow line along the ground
          const apex = putting ? 0 : (0.6 + D * 0.17) * (owner.guided ? 0 : sh.apex);
          const line = (lift: number) => { ctx.beginPath(); for (let i = 0; i <= 36; i++) { const t = i / 36, c = curveAt(owner.ball, end, t, bow), q = this.toScreen(c.x, c.y), y = q.y - Math.sin(Math.pow(t, 0.85) * Math.PI) * apex * ts * lift; if (i) ctx.lineTo(q.x, y); else ctx.moveTo(q.x, y); } ctx.stroke(); };
          ctx.strokeStyle = apex ? 'rgba(16,40,28,.4)' : 'rgba(255,240,177,.95)'; ctx.lineWidth = 2; ctx.setLineDash([5, 6]); line(0); ctx.setLineDash([]);
          if (apex) { ctx.strokeStyle = 'rgba(255,246,214,.95)'; ctx.lineWidth = 2.5; line(1); }
          const e = this.toScreen(end.x, end.y), R = Math.max(9, ts * (0.7 + D * 0.035));
          if (Math.hypot(e.x - aim.x, e.y - aim.y) > 5) {
            // where it is aimed, and the breeze carrying it from there
            ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.5; ctx.setLineDash([3, 4]);
            ctx.beginPath(); ctx.moveTo(aim.x, aim.y); ctx.lineTo(e.x, e.y); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(aim.x, aim.y, 3, 0, Math.PI * 2); ctx.fill();
          }
          ctx.fillStyle = 'rgba(255,240,177,.22)'; ctx.strokeStyle = '#fff6d6'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(e.x, e.y, R, R * 0.58, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          const label = `${Math.round(Math.hypot(land.x - owner.ball.x, land.y - owner.ball.y) * 10)} yards`;
          ctx.font = '800 12px Figtree, system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          const lw = ctx.measureText(label).width + 16, ly = e.y + R * 0.58 + 15;
          ctx.fillStyle = 'rgba(18,45,33,.9)'; ctx.beginPath(); ctx.roundRect(e.x - lw / 2, ly - 11, lw, 22, 11); ctx.fill();
          ctx.fillStyle = '#fff2d1'; ctx.fillText(label, e.x, ly + 0.5); ctx.textBaseline = 'alphabetic';
        }
      }
      // the tracer, then the ball: its shadow on the ground and the ball itself at its height
      const tr = owner.trail;
      if (tr.length > 1 && (f || (owner.landing && performance.now() - owner.landing.t < 1400))) {
        const fade = f ? 1 : 1 - (performance.now() - owner.landing!.t) / 1400;
        ctx.lineCap = 'round';
        for (let i = 1; i < tr.length; i++) {
          const a = this.toScreen(tr[i - 1].x, tr[i - 1].y), b = this.toScreen(tr[i].x, tr[i].y), k = i / tr.length;
          ctx.strokeStyle = `rgba(255,248,222,${(0.15 + 0.75 * k) * fade})`; ctx.lineWidth = 1 + 2.6 * k;
          ctx.beginPath(); ctx.moveTo(a.x, a.y - tr[i - 1].z * ts); ctx.lineTo(b.x, b.y - tr[i].z * ts); ctx.stroke();
        }
      }
      const br = Math.max(3.2, Math.min(6, ts * 0.11)), z = at.z * ts;
      if (!(owner.completed && !f)) {
        ctx.fillStyle = `rgba(6,24,14,${0.4 / (1 + at.z * 0.25)})`; ctx.beginPath(); ctx.ellipse(p.x + z * 0.06, p.y + 2, br * (1 + at.z * 0.05), br * 0.5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#29483a'; ctx.lineWidth = 1.2; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y - z, br * (1 + at.z * 0.03), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      // turf, sand, water or leaves thrown up where it came down
      if (f && !f.putt && f.t >= f.air) {
        const k = (f.t - f.air) / Math.max(0.12, 1 - f.air), q = this.toScreen(f.shot.air.x, f.shot.air.y);
        if (k < 1) {
          const tt = game.world.terrain[Math.floor(f.shot.air.y) * game.world.w + Math.floor(f.shot.air.x)];
          ctx.fillStyle = f.shot.kind === 'water' || tt === T.WATER ? 'rgba(214,240,246,.9)' : tt === T.BUNKER ? 'rgba(240,222,170,.95)' : 'rgba(150,184,96,.9)';
          for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2, r = ts * (0.15 + 0.5 * k); ctx.globalAlpha = 1 - k; ctx.beginPath(); ctx.arc(q.x + Math.cos(a) * r, q.y + Math.sin(a) * r * 0.5 - Math.sin(k * Math.PI) * ts * (0.3 + (i % 3) * 0.14), Math.max(1.5, ts * 0.06), 0, Math.PI * 2); ctx.fill(); }
          ctx.globalAlpha = 1;
        }
      }
      // where the shot finished: a flag of words over the ball for a few seconds (and for good while the round waits on the player)
      const L = owner.landing;
      if (L && !f && !owner.completed && (performance.now() - L.t < 3500 || game.owner.guided)) {
        const where = L.lie === 'cup' ? 'In the hole' : L.penalty ? 'Penalty: dropped here' : L.lie === 'green' ? 'On the green' : L.lie === 'fairway' ? 'Fairway' : L.lie === 'bunker' ? 'In the sand' : L.lie === 'rough' ? 'Light rough' : L.lie;
        const text = `${where} · ${L.lie === 'green' && !owner.guided ? `${Math.max(1, Math.round(Math.hypot(game.hole(owner.holeId).cup.x + 0.5 - L.at.x, game.hole(owner.holeId).cup.y + 0.5 - L.at.y) * 30))} ft` : `${L.left} yd`} to the pin`;
        ctx.font = '800 12px system-ui, sans-serif';
        const wd = ctx.measureText(text).width + 18, lx = Math.max(wd / 2 + 8, Math.min(this.cw - wd / 2 - 8, p.x));
        ctx.fillStyle = 'rgba(16,45,34,.92)'; ctx.beginPath(); ctx.roundRect(lx - wd / 2, p.y - 44, wd, 24, 12); ctx.fill();
        ctx.strokeStyle = '#f8e1a1'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#fff4d4'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, lx, p.y - 31.5); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        ctx.strokeStyle = 'rgba(248,225,161,.9)'; ctx.beginPath(); ctx.moveTo(p.x, p.y - 20); ctx.lineTo(p.x, p.y - 8); ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawSprite(sp: Sprite, x: number, y: number, scale: number, alpha = 1) {
    const ctx = this.ctx;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.drawImage(sp.cv, x - sp.ax * scale, y - sp.ay * scale, sp.cv.width * scale, sp.cv.height * scale);
    if (alpha !== 1) ctx.globalAlpha = 1;
  }

  /** Something the player placed: flowers, a shrub, a bench, a lamp, a ball wash, a fountain or a statue. */
  drawPlaced(k: string, x: number, y: number, alpha = 1, inside = 0) {
    if (k === 'puttingGreen' || k === 'range') {
      drawAmenity(this.facilityPainter(), k, x, y, alpha);
      return;
    }
    if (isFacilityKind(k)) {
      drawFacility(this.facilityPainter(), k, x, y, alpha, inside);
      return;
    }
    this.placed ??= placedSprites();
    const sp = this.placed[k];
    if (!sp) return;
    const p = this.toScreen(x + 0.5, y + 0.5);
    const big = k === 'fountain' || k === 'statue' || k === 'arch' || k === 'flagpole';
    this.drawSprite(sp, p.x, p.y, (this.ts / 52) * (big ? 1.25 : k === 'flowers' ? 1.3 : 1), alpha);
  }
  private facilityPainter(): Painter {
    return { ctx: this.ctx, ts: this.ts, toScreen: (x: number, y: number) => this.toScreen(x, y) };
  }
  private drawDecor(d: Decor) {
    if (d.kind === 'flowers' && this.season === 3 && this.builtFor && WINTER_SNOW[this.builtFor.region]) return; // no flowers in the snow
    const p = this.toScreen(d.x, d.y);
    const scale = this.ts / 52;
    const sp = d.kind === 'shrub' ? this.shrubs[d.v % this.shrubs.length] : d.kind === 'rock' ? this.rocks[d.v % this.rocks.length] : d.kind === 'flowers' ? this.flowers[d.v % this.flowers.length] : this.reeds[d.v % this.reeds.length];
    this.drawSprite(sp, p.x, p.y, scale);
  }

  /** Bench and ball washer beside each tee box, on the side away from the fairway. */
  private teeFurniture(game: Game, items: Array<{ y: number; draw: () => void }>) {
    const w = game.world;
    for (const h of game.world.holes) {
      const dir = Math.atan2(h.bend.y - h.tee.y, h.bend.x - h.tee.x);
      const tc = center(h.tee);
      const px = -Math.sin(dir);
      const py = Math.cos(dir);
      const place = (side: number, back: number, sp: Sprite, scale: number) => {
        const wx = tc.x + px * side - Math.cos(dir) * back;
        const wy = tc.y + py * side - Math.sin(dir) * back;
        const tx = Math.floor(wx);
        const ty = Math.floor(wy);
        if (!inBounds(w, tx, ty)) return;
        const tt = w.terrain[ty * w.w + tx];
        if (tt === T.WATER || tt === T.BUNKER || tt === T.BUILDING || w.tree[ty * w.w + tx]) return;
        items.push({ y: wx + wy, draw: () => { const s = this.toScreen(wx, wy); this.drawSprite(sp, s.x, s.y, this.ts / 52 * scale); } });
      };
      place(2.6, 0.4, this.bench, 1);
      place(-2.5, 0.8, this.washer, 1);
    }
  }

  // Tree species are chosen from low-frequency noise so neighbouring trees share a species and woods read
  // as stands (oak wood, pine belt, birch grove) rather than confetti. Accent species are placed on purpose:
  // blossom only near the clubhouse and tees, red maples as rare small groups. Only the per-tile health
  // (dry or dead trees on neglected ground) is read live; the species itself is cached per world version.
  private species = new Int8Array(0);
  private speciesFor: World | null = null;
  private speciesVersion = -1;
  private speciesRegion = '';

  private treeSpecies(game: Game, x: number, y: number, i: number): number {
    const w = game.world;
    if (this.speciesFor !== w || this.speciesVersion !== w.version || this.speciesRegion !== w.region || this.species.length !== w.terrain.length) {
      this.speciesFor = w;
      this.speciesVersion = w.version;
      this.speciesRegion = w.region;
      if (this.species.length !== w.terrain.length) this.species = new Int8Array(w.terrain.length);
      this.species.fill(-1);
    }
    if (this.species[i] >= 0) return this.species[i];
    const wts = REGIONS[w.region].trees;
    const sum = wts.reduce((a, b) => a + b, 0) || 1;
    // value noise clusters around 0.5: stretch and wrap it so each species gets its share of stands
    const n = vnoise(x / 7, y / 7, 410);
    let r = (((n - 0.5) * 2.6 + 0.5 + (hash2(x, y, 401) - 0.5) * 0.12) % 1 + 1) % 1;
    r *= sum;
    let v = 0;
    for (let k = 0; k < wts.length; k++) if ((r -= wts[k]) <= 0) { v = k; break; }
    if (v === 0 && game.region !== 'desert') {
      const hh = hash2(x, y, 402);
      const cl = w.clubhouse;
      const club = cl ? Math.hypot(x - cl.x - 3, y - cl.y - 2) : 99;
      let nearTee = 99;
      for (const h of w.holes) nearTee = Math.min(nearTee, Math.hypot(x - h.tee.x, y - h.tee.y));
      if ((club < 14 || nearTee < 5) && hh > 0.62) v = 7; // ornamental blossom framing the clubhouse and tees
      else if (vnoise(x / 5, y / 5, 420) > 0.66) v = 8; // birch groves
      else if (vnoise(x / 4, y / 4, 430) > 0.74 && hh > 0.55 && this.treeNeighbours(w, x, y) >= 2) v = 9; // a few maples inside a stand, never a lone red tree
    }
    this.species[i] = v;
    return v;
  }

  private treeNeighbours(w: World, x: number, y: number): number {
    let n = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && inBounds(w, x + dx, y + dy) && w.tree[(y + dy) * w.w + x + dx]) n++;
    return n;
  }

  private treeVariant(game: Game, x: number, y: number, i: number, hh: number): number {
    const w = game.world;
    const cond = w.cond[i];
    // neglected ground: some trees dead, more of them dry, both following the overgrown patches
    if (cond < 20 && hh < 0.12) return 3;
    if (cond < 32 && hh < 0.34) return 4;
    const v = this.treeSpecies(game, x, y, i);
    // autumn turns whole stands of broadleaves, not single trees
    const season = game.season.index;
    if (v === 7 && season !== 0) return season === 1 ? 0 : season === 2 ? 11 : WINTER_SNOW[game.region] ? 3 : 0; // blossom is for spring
    if (season === 2 && game.region !== 'desert') {
      const n = vnoise(x / 6, y / 6, 440) + (hh - 0.5) * 0.22;
      if (v === 0) return n > 0.62 ? 11 : n > 0.42 ? 10 : n > 0.34 ? 9 : 0;
      if (v === 8) return n > 0.3 ? 12 : 8;
      if (v === 1) return n > 0.66 ? 9 : n > 0.52 ? 11 : 1;
    }
    // where it snows, half the broadleaves stand bare
    if (season === 3 && WINTER_SNOW[game.region] && (v === 0 || v === 8 || v === 9) && hh > 0.45) return 3;
    // a little more blossom in spring
    if (season === 0 && v === 0 && hh > 0.93 && game.region === 'parkland') return 7;
    return v;
  }

  private shaded(x: number, y: number): boolean {
    const w = this.builtFor;
    if (!w) return false;
    return x + 1 < w.w && y + 1 < w.h && w.tree[(y + 1) * w.w + x + 1] === 1 && w.tree[y * w.w + x + 1] === 1;
  }
  /** How see-through a faded tree gets. */
  private static readonly FADE_TO = 0.26;
  private treeFade = new Map<number, number>();
  private fadeAt = 0;
  /**
   * The tiles whose trees should fade: around the markers, handles and clubhouse spot being placed, and over ground waiting to be built.
   * Markers also clear the few tiles in front of them, since that is where a tree stands to hide one. Null when nothing is being edited.
   */
  private fadeZone(ov: Overlay, w: World): Set<number> | null {
    const marks: Pt[] = [];
    const ui = ov.bendUi;
    if (ui) { marks.push(ui.tee, ui.cup, ...ui.bends); if (ui.drag?.engaged) marks.push({ x: Math.floor(ui.drag.tip.x), y: Math.floor(ui.drag.tip.y) }); }
    if (ov.buildTee) marks.push(ov.buildTee);
    if (ov.buildLine) marks.push(ov.buildLine.to);
    if (ov.hint) for (const p of [ov.hint.tee, ov.hint.cup]) if (p) marks.push(p);
    const area: number[] = [];
    for (const i of ov.staged) area.push(i);
    for (const i of ov.changed) area.push(i);
    if (ov.tool !== 'inspect' && ov.tool !== 'pan' && ov.hoverTiles.length > 0 && ov.hoverTiles.length <= 40) for (const i of ov.hoverTiles) area.push(i);
    const foot: { x: number; y: number; w: number; h: number }[] = [];
    if (ov.club) { const dm = clubDims(ov.club.flip); foot.push({ x: ov.club.x, y: ov.club.y, w: dm.w, h: dm.h }); }
    if (ov.bGhost) { const d = ITEMS[ov.bGhost.k as ItemKind]; foot.push({ x: ov.bGhost.x, y: ov.bGhost.y, w: d.w ?? 1, h: d.h ?? 1 }); }
    if (!marks.length && !area.length && !foot.length) return null;
    const zone = new Set<number>();
    const add = (x: number, y: number) => { if (x >= 0 && y >= 0 && x < w.w && y < w.h) zone.add(y * w.w + x); };
    for (const m of marks) for (let dy = -1; dy <= 3; dy++) for (let dx = -1; dx <= 3; dx++) add(m.x + dx, m.y + dy);
    for (const f of foot) for (let dy = -1; dy <= f.h + 1; dy++) for (let dx = -1; dx <= f.w + 1; dx++) add(f.x + dx, f.y + dy);
    for (const i of area.length > 3000 ? area.slice(0, 3000) : area) { const x = i % w.w, y = (i - x) / w.w; for (let dy = -1; dy <= 2; dy++) for (let dx = -1; dx <= 2; dx++) add(x + dx, y + dy); }
    return zone;
  }
  /** The sprite for a tree this season: in snowy regions winter's trees carry snow, made the first time they are needed. */
  private snowTrees: { key: string; big: HTMLCanvasElement[]; small: HTMLCanvasElement[] } | null = null;
  private treeSprite(v: number, small: boolean): HTMLCanvasElement {
    const amount = this.season === 3 && this.builtFor ? WINTER_SNOW[this.builtFor.region] : 0;
    if (!amount) return small ? this.treesSmall[v] : this.trees[v];
    const key = String(amount);
    if (this.snowTrees?.key !== key) this.snowTrees = { key, big: [], small: [] };
    const S = this.snowTrees;
    if (!S.big[v]) {
      const cv = document.createElement('canvas'); cv.width = TREE_W; cv.height = TREE_H;
      cv.getContext('2d')!.drawImage(this.trees[v], 0, 0);
      S.big[v] = snowCap(cv, 0.5 + amount * 0.5);
      const sm = document.createElement('canvas'); sm.width = TREE_W / 2; sm.height = TREE_H / 2;
      const sc = sm.getContext('2d')!; sc.imageSmoothingQuality = 'high'; sc.drawImage(cv, 0, 0, sm.width, sm.height);
      S.small[v] = sm;
    }
    return small ? S.small[v] : S.big[v];
  }
  private drawTree(x: number, y: number, v: number, hh: number) {
    const ctx = this.ctx;
    const ts = this.ts;
    const p = this.toScreen(x + 0.5, y + 0.5);
    const size = ts * (1.5 + hh * 0.55);
    const s = size / TREE_W;
    // sun is upper left: the cast shadow stretches toward the lower right, with a tight contact shadow at the trunk
    const reach = v === 2 ? 1.05 : v === 6 ? 0.5 : 0.85;
    const k = s * reach;
    // In a dense stand a neighbour's canopy to the lower right already covers this shadow: skip it when zoomed out
    if (ts >= 22 || !this.shaded(x, y)) ctx.drawImage(this.treeShadow, p.x - SHADOW_AX * k, p.y - SHADOW_AY * k, SHADOW_W * k, SHADOW_H * k);
    const small = size * this.dpr < 80;
    const spr = this.treeSprite(v, small);
    const h = size * (TREE_H / TREE_W);
    const baseY = h * TREE_BASE;
    // Swaying costs a save/rotate/restore per tree, so it is only worth it when trees are big enough to see it
    if (v === 3 || ts < 26) {
      ctx.drawImage(spr, p.x - size / 2, p.y - baseY, size, h);
      return;
    }
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(Math.sin(this.time * 1.1 + hh * 40) * 0.018);
    ctx.drawImage(spr, -size / 2, -baseY, size, h);
    ctx.restore();
  }

  /** How each golfer looks: skin, hair, top, bottoms and headwear come from their id, so a player is recognisable and keeps their outfit. */
  private static readonly SKIN = ['#f2cba8', '#dfae83', '#b07d56', '#7d5236'];
  private static readonly HAIR = ['#2b2118', '#5a3a22', '#b5772f', '#8f8f8f', '#d8b45a'];
  private static readonly PANTS = ['#c9b48a', '#34425c', '#6b6f73', '#8a6d4a'];
  private golferLook(g: Golfer) {
    const h = (k: number) => hash2(g.id, k, 777);
    return {
      skin: Renderer.SKIN[Math.floor(h(1) * 4)],
      hair: Renderer.HAIR[Math.floor(h(2) * 5)],
      pants: Renderer.PANTS[Math.floor(h(3) * 4)],
      top: Math.floor(h(4) * 3), // 0 polo, 1 striped polo, 2 vest
      bottoms: h(5) < 0.28 ? 1 : h(5) > 0.9 ? 2 : 0, // trousers, shorts, skirt
      head: Math.floor(h(6) * 4), // cap, visor, bucket hat, bare
      long: h(7) < 0.3,
    };
  }
  /** True when this golfer's next stroke is a putt: on the green and close to the cup, the same test the simulation uses. */
  private puttingSpot(game: Game, g: Golfer): boolean {
    if (g.flight) return g.flight.putt;
    const h = game.world.holes.find((x) => x.id === g.holeId);
    if (!h || !g.ballVisible) return false;
    const bx = Math.floor(g.ball.x), by = Math.floor(g.ball.y);
    return inBounds(game.world, bx, by) && game.world.terrain[by * game.world.w + bx] === T.GREEN && Math.hypot(h.cup.x + 0.5 - g.ball.x, h.cup.y + 0.5 - g.ball.y) < 6;
  }
  /**
   * Draw one golfer. `now` is simulation time, so every pose pauses with the game and runs at the game's speed;
   * `putt` says whether the stroke at hand is a putt.
   */
  /**
   * Which side of the ball a golfer should stand on so the shot goes away from them: +1 when the target lies to the right
   * on screen (stand on the left, face right), -1 when it lies to the left. Judged in the isometric view, from the cup for a putt
   * and otherwise from the next turn of the hole that is still ahead.
   */
  private aimSide(game: Game, g: Golfer): number {
    const h = game.world.holes.find((x) => x.id === g.holeId);
    if (!h) return 1;
    const path = holePath(h);
    let t = path[path.length - 1];
    if (!this.puttingSpot(game, g)) for (let k = 1; k < path.length; k++) if (Math.hypot(path[k].x - g.ball.x, path[k].y - g.ball.y) > 3) { t = path[k]; break; }
    // screen x grows with (x - y) in the isometric ground projection
    return (t.x - g.ball.x) - (t.y - g.ball.y) < -0.5 ? -1 : 1;
  }
  /** Per golfer, which side they stand on and how far they have moved there (0 = where the simulation put them). */
  private stance = new Map<number, { m: number; side: number; t: number }>();
  private drawGolfer(g: Golfer, selected: boolean, now: number, putt: boolean, aim: number) {
    const ctx = this.ctx;
    const calm = Renderer.reducedMotion; // no waggles, hops or gestures; the swing itself stays
    const u = this.ts >= 18 ? this.ts : 4.5 + this.ts * 0.75; // shrinks with the map instead of staying at phone size when zoomed out
    const k = u * 1.32; // figure scale: a little larger than a tile so people read at phone zoom
    const rides = cartDriving(g);
    // When the target is to the left on screen the golfer stands on the right of the ball and faces left, so the ball never
    // runs back through them. The simulation keeps them on one side; this shifts the figure over as it arrives and back as it leaves.
    let st = this.stance.get(g.id);
    if (!st) { if (this.stance.size > 400) this.stance.clear(); this.stance.set(g.id, (st = { m: 0, side: 1, t: now })); }
    const atBallPhase = g.phase === 'address' || g.phase === 'swing' || g.phase === 'flight';
    const arriving = g.phase === 'toBall' && Math.hypot(g.rx - (g.ball.x - 0.45), g.ry - (g.ball.y + 0.15)) < 1.8;
    const nearBall = atBallPhase || arriving;
    if (nearBall && (st.m < 0.02 || g.phase === 'toBall')) st.side = aim;
    const dtS = Math.max(0, Math.min(0.2, now - st.t));
    st.t = now;
    st.m = Renderer.reducedMotion ? (nearBall ? 1 : 0) : Math.max(0, Math.min(1, st.m + ((nearBall ? 1 : -1) * dtS) / 0.3));
    const swap = st.side < 0 ? st.m : 0;
    const p0 = this.toScreen(g.rx + 0.9 * swap, g.ry - 0.3 * swap);
    // seated: lifted onto the seat, legs behind the cart's body
    const p = rides ? { x: p0.x, y: p0.y - k * 0.13 } : p0;
    const gt = CFG.golfers.types[g.type];
    const look = this.golferLook(g);
    const walking = !rides && (g.phase === 'arrive' || g.phase === 'toTee' || g.phase === 'toBall' || g.phase === 'toExit' || g.phase === 'leave');
    const f = g.flight;
    const putting = putt;
    const sw = walking ? Math.sin(g.walkT) : 0;
    const stride = walking ? Math.cos(g.walkT) : 0;
    // soft shadow toward the lower right, same sun as the trees, plus a tight contact shadow (a cart casts its own)
    if (!rides) {
    ctx.fillStyle = 'rgba(8,26,16,0.22)';
    ctx.beginPath();
    ctx.ellipse(p.x + k * 0.17, p.y + k * 0.03, k * 0.3, k * 0.08, 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(4,16,10,0.32)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, k * 0.16, k * 0.055, 0, 0, Math.PI * 2);
    ctx.fill();
    }
    if (selected) {
      ctx.strokeStyle = '#ffe27a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, k * 0.34, k * 0.14, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    // ---- pose, in the golfer's own frame: facing +x, feet on the ground at the origin, units of k
    // where the ball is, in that frame (the club head must meet it at impact)
    // the golfer faces the ball while playing it, whichever way the last step happened to point
    let dir = g.dir >= 0 ? 1 : -1;
    if (atBallPhase && st.side < 0) dir = -1;
    let ball: Pt | null = null;
    if (g.ballVisible || (g.phase === 'flight' && f)) {
      const src = g.phase === 'flight' && f ? f.from : g.ball;
      const bp = this.toScreen(src.x, src.y);
      if (atBallPhase && Math.abs(bp.x - p.x) > 2) dir = bp.x > p.x ? 1 : -1;
      ball = { x: ((bp.x - p.x) * dir) / k, y: (bp.y - p.y) / k };
    }
    // address -> swing -> contact -> follow-through is held through the ball's flight, then eased into the carry before walking starts
    const atBall = g.phase === 'address' || g.phase === 'swing' || (g.phase === 'flight' && !!f);
    let lean = 0; // forward lean of the torso
    let crouch = 0; // knees bent
    let ang = 0; // club angle (screen, y down; 0 = pointing forward)
    let hands: Pt = { x: 0.12, y: -0.3 };
    let twist = 0; // shoulder turn: narrows or widens the shoulder line
    let lift = 0; // hop
    let armUp = 0;
    let droop = 0; // head bowed after a poor shot
    let shake = 0; // and shaken
    const strike = 0.4; // the simulation launches the ball exactly this far into the swing
    const ease = (t: number) => t * t * (3 - 2 * t);
    const idle = calm ? 0 : now; // small idle motion runs on game time, so it stops when the game is paused
    const carry = { lean: 0.03, hx: 0.07, hy: -0.26, ang: 1.25 };
    let relax = 0; // 0 = still in the finish, 1 = back to the carry
    if (atBall && ball) {
      lean = putting ? 0.2 : 0.14;
      crouch = lean * 0.7;
      const hy = -0.36 + crouch * 0.1;
      hands = { x: 0.1 + lean * 0.7, y: hy };
      const dx = ball.x - hands.x, dy = ball.y - hands.y;
      const base = Math.atan2(dy, dx);
      const t = g.phase === 'swing' ? g.swingT : g.phase === 'flight' ? strike + (f ? f.t : 0) : 0;
      if (g.phase === 'address') {
        // the walk ends, the club settles behind the ball, then a little waggle
        const a = ease(Math.min(1, g.phaseTime / 0.2));
        ang = carry.ang + (base - carry.ang) * a;
        hands = { x: carry.hx + (hands.x - carry.hx) * a, y: carry.hy + (hands.y - carry.hy) * a };
        lean = carry.lean + (lean - carry.lean) * a;
        crouch *= a;
        twist = 0.04 * Math.sin(idle * 6 + g.id) * a;
        hands.x += 0.012 * Math.sin(idle * 7 + g.id) * a;
      } else if (!putting) {
        const back = base + 3.0;
        const top = 0.27;
        if (t < top) { const e = ease(t / top); ang = base + (back - base) * e; twist = -e; lean -= 0.1 * e; }
        else if (t < strike) { const e = (t - top) / (strike - top); const q = e * e; ang = back + (base - back) * q; twist = -1 + 2 * q; lean -= 0.1 * (1 - q); }
        else { const e = Math.min(1, (t - strike) / 0.5); const q = 1 - (1 - e) * (1 - e); ang = base - 3.1 * q; twist = 1; lean = lean * (1 - q) - 0.04 * q; crouch *= 1 - q; hands = { x: hands.x - 0.12 * q, y: hands.y - 0.2 * q }; }
      } else {
        // a putt: a short, even pendulum from the shoulders, the head still
        const back = base + 0.75;
        if (t < strike) { const e = ease(t / strike); ang = e < 0.5 ? base + (back - base) * (e / 0.5) : back - (back - base) * ((e - 0.5) / 0.5); }
        else { const e = Math.min(1, (t - strike) / 0.35); ang = base - 0.55 * (1 - (1 - e) * (1 - e)); }
        twist = 0;
      }
      if (g.phase === 'flight' && f) {
        // in the last moments of the ball's travel the golfer straightens up, so walking starts from a standing pose
        const rem = f.tAir + f.tRoll - f.t;
        relax = ease(Math.max(0, Math.min(1, 1 - rem / 0.25)));
        if (relax > 0) {
          lean += (carry.lean - lean) * relax; crouch *= 1 - relax; twist *= 1 - relax;
          hands = { x: hands.x + (carry.hx - hands.x) * relax, y: hands.y + (carry.hy - hands.y) * relax };
          ang += (carry.ang - ang) * relax;
        }
      }
    } else if (walking) {
      const a = g.phase === 'toBall' ? ease(Math.min(1, g.phaseTime / 0.18)) : 1; // easing out of the stance
      lean = 0.03;
      hands = { x: 0.07 + sw * 0.05 * a, y: -0.26 };
      ang = 1.25 + (-sw * 0.25) * a;
    } else if (g.phase === 'holed') {
      armUp = 1;
      lift = Math.abs(Math.sin(Math.min(1.2, g.timer ?? 0) * 6)) * 0.05;
      ang = 1.2;
    } else {
      // waiting: standing, club resting, a gentle breath
      lean = 0.02;
      hands = { x: 0.08, y: -0.28 + 0.006 * Math.sin(idle * 2 + g.id) };
      ang = 1.35;
    }
    // the first paying guest cheers on the way home: an arm up and a couple of small hops, for under two seconds
    if (g.cheer !== undefined && !calm && now >= g.cheer && now - g.cheer < 1.8 && (g.phase === 'toExit' || g.phase === 'leave')) {
      lift = 0.035 * Math.abs(Math.sin((now - g.cheer) * 9));
      armUp = 1;
      ang = 1.2;
    }
    // a small reaction to how the last shot turned out, in the first moments of the walk to the ball
    const rt = g.react && !calm && g.phase === 'toBall' ? now - g.react.t0 : -1;
    if (g.react && rt >= 0 && rt < 0.9) {
      const bell = Math.sin(Math.PI * (rt / 0.9));
      if (g.react.kind === 'good') {
        lift = 0.03 * Math.abs(Math.sin(rt * 11)) * bell;
        if (g.react.v < 0.3) { armUp = 1; ang = 1.2; } // fist pump
        else { hands = { x: hands.x + 0.02, y: hands.y - 0.1 * bell }; ang = carry.ang - 2 * bell; } // club raised in salute
      } else {
        droop = 0.025 * bell;
        shake = Math.sin(rt * 24) * 0.012 * bell;
        lean += 0.04 * bell;
        if (g.react.v >= 0.5) ang = carry.ang + 0.5 * bell; // club tip to the ground
      }
    }
    const bobY = (walking ? Math.abs(stride) * 0.03 : 0) + lift;
    ctx.save();
    if (rides) { ctx.beginPath(); ctx.rect(p.x - 2 * k, p.y - 4 * k, 4 * k, 3.72 * k); ctx.clip(); }
    ctx.translate(p.x, p.y);
    ctx.scale(dir >= 0 ? k : -k, k);
    // A cartoon person with believable joints: a round head with ear, nose and eye, a neck, rounded shoulders, arms that bend at the
    // elbow and end in hands on the grip, a waist and belt, legs that bend at the knee, and shoes. Outlined like the rest of the interface.
    const line = 1.8 / k;
    const ink = 'rgba(28,26,46,0.88)';
    const hipY = -0.34 + crouch * 0.12 - bobY;
    const hip = { x: -lean * 0.1, y: hipY };
    const shoulder = { x: hip.x + lean * 0.55, y: hipY - 0.25 + crouch * 0.05 };
    const shoulderW = 0.115 * (1 - 0.4 * Math.abs(twist));
    const HR = 0.1; // head radius
    const headC = { x: shoulder.x + lean * 0.25 + twist * 0.012 + shake, y: shoulder.y - 0.135 + droop };
    const shirt = g.outfit ?? (look.top === 2 ? '#f4efe0' : gt.shirt);
    const skinShade = 'rgba(120,70,40,0.28)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const limb = (x1: number, y1: number, x2: number, y2: number, w: number, col: string) => {
      ctx.strokeStyle = ink; ctx.lineWidth = w + line * 2;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.strokeStyle = col; ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    };
    /** Two equal bones from shoulder to hand; the elbow bows toward `bend`. */
    const arm = (sx: number, sy: number, hx: number, hy: number, bx: number, by: number) => {
      const l = 0.14, dx = hx - sx, dy = hy - sy, d = Math.hypot(dx, dy) || 1e-6, dd = Math.min(d, 2 * l - 0.002), a = dd / 2;
      const h = Math.sqrt(Math.max(0, l * l - a * a)), ux = dx / d, uy = dy / d;
      let px = -uy, py = ux;
      if (px * bx + py * by < 0) { px = -px; py = -py; }
      const ex = sx + ux * a + px * h, ey = sy + uy * a + py * h, hx2 = sx + ux * dd, hy2 = sy + uy * dd;
      limb(sx, sy, ex, ey, 0.072, shirt); // sleeve
      limb(ex, ey, hx2, hy2, 0.056, look.skin); // forearm
      ctx.fillStyle = look.skin; ctx.strokeStyle = ink; ctx.lineWidth = line;
      ctx.beginPath(); ctx.arc(hx2, hy2, 0.04, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); // hand
      return { x: hx2, y: hy2 };
    };
    // legs: back leg first. Walking swings them; at the ball they plant apart and the knees flex.
    const plant = atBall ? 1 - relax : 0;
    const leg = (side: number) => {
      const swing = walking ? sw * side * 0.12 : 0;
      const spread = (0.04 + 0.04 * plant) * side;
      const hx = hip.x + side * 0.045;
      const fx = hip.x + spread + swing + (atBall && twist > 0.5 ? -0.02 * side : 0);
      const fy = -(walking ? Math.max(0, -sw * side) * 0.04 : 0);
      const kneeX = (hx + fx) / 2 + 0.02 + 0.02 * plant + crouch * 0.12;
      const kneeY = (hip.y + fy) / 2 + 0.01;
      const short = look.bottoms === 1;
      const skirt = look.bottoms === 2;
      limb(hx, hip.y, kneeX, kneeY, 0.088, skirt ? look.skin : look.pants);
      limb(kneeX, kneeY, fx, fy - 0.03, 0.074, short || skirt ? look.skin : look.pants);
      // a white shoe with a dark sole
      ctx.fillStyle = '#fbfaf4'; ctx.strokeStyle = ink; ctx.lineWidth = line;
      ctx.beginPath(); ctx.ellipse(fx + 0.04, fy - 0.017, 0.07, 0.036, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = 'rgba(28,26,46,0.7)'; ctx.lineWidth = line * 1.6;
      ctx.beginPath(); ctx.moveTo(fx - 0.02, fy - 0.003); ctx.lineTo(fx + 0.105, fy - 0.003); ctx.stroke();
    };
    leg(-1);
    // back arm (behind the torso)
    const grip = { x: hands.x, y: hands.y };
    if (armUp) arm(shoulder.x - shoulderW, shoulder.y + 0.03, shoulder.x - 0.12, shoulder.y + 0.17, -0.4, 0.8);
    else if (atBall) arm(shoulder.x - shoulderW * 0.5, shoulder.y + 0.03, grip.x - 0.012, grip.y + 0.012, 0.15, 1);
    else arm(shoulder.x - shoulderW, shoulder.y + 0.03, shoulder.x - shoulderW - sw * 0.08, shoulder.y + 0.27, -0.35, 0.3);
    // torso: tapered from broad rounded shoulders to the waist
    const tw = 0.125, hw = 0.095;
    const torso = () => {
      ctx.beginPath();
      ctx.moveTo(hip.x - hw, hip.y + 0.02);
      ctx.quadraticCurveTo(hip.x - hw - 0.012, (hip.y + shoulder.y) / 2, shoulder.x - tw, shoulder.y + 0.035);
      ctx.quadraticCurveTo(shoulder.x - tw, shoulder.y - 0.02, shoulder.x - tw * 0.55, shoulder.y - 0.03);
      ctx.lineTo(shoulder.x + tw * 0.55, shoulder.y - 0.03);
      ctx.quadraticCurveTo(shoulder.x + tw, shoulder.y - 0.02, shoulder.x + tw, shoulder.y + 0.035);
      ctx.quadraticCurveTo(hip.x + hw + 0.012, (hip.y + shoulder.y) / 2, hip.x + hw, hip.y + 0.02);
      ctx.closePath();
    };
    torso();
    ctx.fillStyle = shirt;
    ctx.fill();
    ctx.save();
    ctx.clip();
    if (look.top === 1) {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 0.034;
      for (let yy = shoulder.y + 0.04; yy < hip.y + 0.03; yy += 0.075) { ctx.beginPath(); ctx.moveTo(shoulder.x - 0.2, yy); ctx.lineTo(shoulder.x + 0.2, yy); ctx.stroke(); }
    } else if (look.top === 2) {
      ctx.fillStyle = gt.cap; // the vest
      ctx.fillRect(shoulder.x - tw - 0.02, shoulder.y - 0.02, 0.08, 0.34);
      ctx.fillRect(shoulder.x + tw - 0.06, shoulder.y - 0.02, 0.08, 0.34);
    }
    ctx.fillStyle = 'rgba(28,26,46,0.14)'; // the shaded side, away from the sun
    ctx.fillRect(shoulder.x - tw, shoulder.y - 0.04, 0.055, 0.4);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(shoulder.x + tw - 0.05, shoulder.y - 0.04, 0.045, 0.4);
    ctx.restore();
    torso();
    ctx.strokeStyle = ink; ctx.lineWidth = line * 1.2; ctx.stroke();
    // collar: a small V of skin and a placket line
    ctx.fillStyle = look.skin;
    ctx.beginPath(); ctx.moveTo(shoulder.x + 0.015 - 0.05, shoulder.y - 0.03); ctx.lineTo(shoulder.x + 0.015 + 0.05, shoulder.y - 0.03); ctx.lineTo(shoulder.x + 0.015, shoulder.y + 0.045); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = ink; ctx.lineWidth = line * 0.8; ctx.stroke();
    // belt, or a skirt hem
    ctx.fillStyle = look.bottoms === 2 ? look.pants : 'rgba(40,34,28,0.85)';
    ctx.fillRect(hip.x - hw, hip.y - 0.012, hw * 2, look.bottoms === 2 ? 0.085 : 0.03);
    leg(1);
    // neck and head
    ctx.fillStyle = look.skin;
    ctx.fillRect(shoulder.x - 0.03 + lean * 0.1, shoulder.y - 0.075, 0.06, 0.09);
    ctx.strokeStyle = ink; ctx.lineWidth = line;
    ctx.beginPath(); ctx.arc(headC.x, headC.y, HR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // ear
    ctx.fillStyle = look.skin; ctx.beginPath(); ctx.arc(headC.x - 0.02, headC.y + 0.012, 0.03, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = skinShade; ctx.beginPath(); ctx.arc(headC.x - 0.02, headC.y + 0.012, 0.014, 0, Math.PI * 2); ctx.fill();
    // hair: long hair falls behind, short hair caps the back and top
    ctx.fillStyle = look.hair;
    if (look.long) { ctx.beginPath(); ctx.ellipse(headC.x - 0.065, headC.y + 0.045, 0.06, 0.1, 0.12, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(headC.x - 0.008, headC.y - 0.012, HR + 0.004, Math.PI * 0.82, Math.PI * 2.02); ctx.fill();
    const hat = g.event ? '#f2c53d' : gt.cap;
    ctx.strokeStyle = ink; ctx.lineWidth = line;
    if (look.head === 0 || g.event) { // cap with a forward peak
      ctx.fillStyle = hat; ctx.beginPath(); ctx.arc(headC.x, headC.y - 0.022, HR + 0.006, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.roundRect(headC.x + 0.02, headC.y - 0.04, 0.125, 0.03, 0.015); ctx.fill(); ctx.stroke();
    } else if (look.head === 1) { // visor
      ctx.fillStyle = hat; ctx.beginPath(); ctx.roundRect(headC.x - HR, headC.y - 0.055, HR * 2, 0.03, 0.015); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.roundRect(headC.x + 0.02, headC.y - 0.04, 0.125, 0.026, 0.013); ctx.fill(); ctx.stroke();
    } else if (look.head === 2) { // bucket hat
      ctx.fillStyle = hat; ctx.beginPath(); ctx.arc(headC.x, headC.y - 0.035, HR - 0.004, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(headC.x, headC.y - 0.04, 0.15, 0.032, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // face: eye, nose and mouth (a smile when pleased)
    ctx.fillStyle = 'rgba(28,26,46,0.95)';
    ctx.beginPath(); ctx.arc(headC.x + 0.055, headC.y + 0.0, 0.0145, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = look.skin; ctx.strokeStyle = ink; ctx.lineWidth = line * 0.9;
    ctx.beginPath(); ctx.arc(headC.x + HR - 0.004, headC.y + 0.016, 0.02, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = 'rgba(28,26,46,0.8)'; ctx.lineWidth = line;
    ctx.beginPath();
    if (armUp || (g.react && g.react.kind === 'good' && rt >= 0 && rt < 0.9)) ctx.arc(headC.x + 0.052, headC.y + 0.045, 0.026, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (droop > 0.005) ctx.arc(headC.x + 0.052, headC.y + 0.066, 0.02, 1.15 * Math.PI, 1.85 * Math.PI);
    else { ctx.moveTo(headC.x + 0.038, headC.y + 0.052); ctx.lineTo(headC.x + 0.07, headC.y + 0.052); }
    ctx.stroke();
    // front arm and club
    let hx2: number, hy3: number;
    if (armUp) { const h = arm(shoulder.x + shoulderW, shoulder.y + 0.03, shoulder.x + 0.15, shoulder.y - 0.13, 0.4, 0.5); hx2 = h.x; hy3 = h.y; }
    else if (atBall) { const h = arm(shoulder.x + shoulderW * 0.5, shoulder.y + 0.03, grip.x, grip.y, 0.2, 1); hx2 = h.x; hy3 = h.y; }
    else { const h = arm(shoulder.x + shoulderW, shoulder.y + 0.03, shoulder.x + shoulderW + sw * 0.08, shoulder.y + 0.27, 0.45, 0.3); hx2 = h.x; hy3 = h.y; }
    // at the ball the club is as long as the reach to it, so the head meets the ball at contact; a putter is shorter and its head flat
    const L = atBall && ball ? Math.max(putting ? 0.24 : 0.28, Math.min(putting ? 0.5 : 0.85, Math.hypot(ball.x - hands.x, ball.y - hands.y))) : 0.42;
    const ex = hx2 + Math.cos(ang) * L, ey = hy3 + Math.sin(ang) * L;
    ctx.strokeStyle = 'rgba(28,26,46,0.85)'; ctx.lineWidth = 0.036 + line;
    ctx.beginPath(); ctx.moveTo(hx2, hy3); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.strokeStyle = '#eceae2'; ctx.lineWidth = 0.022;
    ctx.beginPath(); ctx.moveTo(hx2, hy3); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.strokeStyle = '#2a2a38'; ctx.lineWidth = 0.04; // the grip
    ctx.beginPath(); ctx.moveTo(hx2, hy3); ctx.lineTo(hx2 + Math.cos(ang) * 0.08, hy3 + Math.sin(ang) * 0.08); ctx.stroke();
    ctx.fillStyle = '#4a4d62'; ctx.strokeStyle = ink; ctx.lineWidth = line; // club head
    ctx.beginPath(); ctx.ellipse(ex, ey, atBall && putting ? 0.048 : 0.036, atBall && putting ? 0.016 : 0.024, ang, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  /**
   * The ball: a dashed flight line, a shadow that stays on the ground and fades as the ball climbs, a small bounce and a decelerating
   * roll after landing, and a brief flash at contact. The path and timing come from the simulation; only the easing along it is drawn here.
   */
  private drawBall(g: Golfer, _now: number) {
    if (!g.ballVisible) return;
    const ctx = this.ctx;
    const calm = Renderer.reducedMotion;
    const u = Math.max(this.ts, 22);
    const f = g.flight;
    let bx = g.rbx, by = g.rby, bz = g.rbz;
    if (f && f.t >= f.tAir) {
      // rolling: same endpoints and same duration, but it runs out of speed instead of stopping dead
      const dx = f.end.x - f.air.x, dy = f.end.y - f.air.y;
      const len2 = dx * dx + dy * dy;
      if (len2 > 1e-6) {
        const lin = Math.max(0, Math.min(1, ((bx - f.air.x) * dx + (by - f.air.y) * dy) / len2));
        const eased = 1 - (1 - lin) * (1 - lin);
        bx = f.air.x + dx * eased;
        by = f.air.y + dy * eased;
        // one low hop as a lofted ball lands
        if (!f.putt && !calm && f.apex > 0.8 && lin < 0.4) bz += Math.min(0.5, f.apex * 0.1) * 4 * (lin / 0.4) * (1 - lin / 0.4);
      }
    }
    const p = this.toScreen(bx, by);
    if (f && g.trail.length > 1 && !f.putt) {
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = Math.max(1, u * 0.05);
      ctx.setLineDash([u * 0.12, u * 0.1]);
      ctx.beginPath();
      g.trail.forEach((t, k) => {
        const s = this.toScreen(t.x, t.y);
        if (k === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // landing: a faint ring of dust where it came down (not into water, which splashes by itself)
    if (f && !f.putt && !calm && f.shot && f.shot.kind !== 'water' && f.t >= f.tAir && f.t - f.tAir < 0.3) {
      const k = (f.t - f.tAir) / 0.3;
      const a = this.toScreen(f.air.x, f.air.y);
      ctx.strokeStyle = `rgba(245,240,220,${0.4 * (1 - k)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(a.x, a.y, u * (0.1 + 0.28 * k), u * (0.05 + 0.14 * k), 0, 0, Math.PI * 2); ctx.stroke();
    }
    const r = Math.max(2.2, u * 0.085) * (1 + bz * 0.08);
    // the shadow stays on the ground, to the lower right like the trees' shadows, smaller and fainter the higher the ball is
    ctx.fillStyle = `rgba(0,0,0,${(0.3 / (1 + bz * 0.35)).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(p.x + bz * u * 0.1, p.y, r * 0.9 / (1 + bz * 0.12), r * 0.45 / (1 + bz * 0.12), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(p.x, p.y - bz * u * 0.5 - r * 0.4, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // contact: a tiny burst on the ball in the instant the club meets it
    if (f && !f.putt && !calm && f.t < 0.1) {
      const k = f.t / 0.1;
      ctx.strokeStyle = `rgba(255,252,235,${0.85 * (1 - k)})`;
      ctx.lineWidth = 1.6;
      const cy = p.y - bz * u * 0.5 - r * 0.4, rr = r * (1.4 + 2.2 * k);
      ctx.beginPath();
      for (let n = 0; n < 6; n++) { const a = (n / 6) * Math.PI * 2 + 0.4; ctx.moveTo(p.x + Math.cos(a) * rr * 0.6, cy + Math.sin(a) * rr * 0.6); ctx.lineTo(p.x + Math.cos(a) * rr, cy + Math.sin(a) * rr); }
      ctx.stroke();
    }
  }

  private drawBubble(g: Golfer) {
    const ctx = this.ctx;
    const b = g.bubble!;
    const p = this.toScreen(g.rx, g.ry);
    const u = Math.max(this.ts, 22);
    ctx.font = '600 12px system-ui, sans-serif';
    const maxW = 170;
    const words = b.text.split(' ');
    const lines: string[] = [];
    let cur = '';
    for (const wd of words) {
      const t = cur ? cur + ' ' + wd : wd;
      if (ctx.measureText(t).width > maxW && cur) {
        lines.push(cur);
        cur = wd;
      } else cur = t;
    }
    lines.push(cur);
    const wpx = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14;
    const hpx = lines.length * 15 + 8;
    const bx = p.x - wpx / 2;
    const by = p.y - u * 0.95 - hpx - 4;
    ctx.globalAlpha = Math.min(1, b.t / 0.6);
    ctx.fillStyle = 'rgba(255,252,244,0.96)';
    ctx.strokeStyle = 'rgba(40,40,30,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, wpx, hpx, 7);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x - 4, by + hpx);
    ctx.lineTo(p.x, by + hpx + 5);
    ctx.lineTo(p.x + 4, by + hpx);
    ctx.fillStyle = 'rgba(255,252,244,0.96)';
    ctx.fill();
    ctx.fillStyle = '#2a2a22';
    ctx.textBaseline = 'middle';
    lines.forEach((l, k) => ctx.fillText(l, bx + 7, by + 4 + 7.5 + k * 15));
    ctx.globalAlpha = 1;
  }

  private drawChips(g: Golfer) {
    const ctx = this.ctx;
    const u = Math.max(this.ts, 22);
    const p = this.toScreen(g.rx, g.ry);
    const chip = (text: string, y: number, bg: string, fg = '#fff') => {
      ctx.font = '700 11px system-ui, sans-serif';
      const w = ctx.measureText(text).width + 10;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(p.x - w / 2, y - 7, w, 14, 7);
      ctx.fill();
      ctx.fillStyle = fg;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, p.x - w / 2 + 5, y + 0.5);
    };
    if (g.scoreFlash) {
      ctx.globalAlpha = Math.min(1, g.scoreFlash.t / 0.5);
      chip(g.scoreFlash.text, p.y - u * 0.95 - (2.2 - g.scoreFlash.t) * 6, '#f7e08a', '#3a3000');
      ctx.globalAlpha = 1;
    } else if (g.hs.strokes > 0 && (g.phase === 'toBall' || g.phase === 'address' || g.phase === 'swing' || g.phase === 'flight') && !g.bubble && u > 14) {
      chip(String(g.hs.strokes), p.y - u * 0.92, 'rgba(25,32,28,0.78)');
    }
  }

  private drawQueues(game: Game) {
    const ctx = this.ctx;
    for (const h of game.world.holes) {
      if (!h.open) continue;
      const n = game.sim.queueFor(h.id).length;
      if (!n) continue;
      const slot = game.sim.queueSlot(h, 0);
      const p = this.toScreen(slot.x, slot.y);
      const text = n === 1 ? '1 waiting' : `${n} waiting`;
      ctx.font = '700 11px system-ui, sans-serif';
      const w = ctx.measureText(text).width + 12;
      ctx.fillStyle = n >= 3 ? '#c2552d' : '#d79a2f';
      ctx.beginPath();
      ctx.roundRect(p.x - w / 2, p.y + this.ts * 0.2, w, 16, 8);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, p.x - w / 2 + 6, p.y + this.ts * 0.2 + 8.5);
    }
  }

  private drawHoleMarkers(game: Game, time: number) {
    const ctx = this.ctx;
    const u = this.ts;
    for (const h of game.world.holes) {
      const cup = this.toScreen(h.cup.x + 0.5, h.cup.y + 0.5);
      const tee = center(h.tee);
      const dir = Math.atan2(h.bend.y - h.tee.y, h.bend.x - h.tee.x);
      // cup + flag
      ctx.fillStyle = '#1b2a1b';
      ctx.beginPath();
      ctx.ellipse(cup.x, cup.y, u * 0.1, u * 0.05, 0, 0, Math.PI * 2);
      ctx.fill();
      if (h.open) {
        ctx.fillStyle = 'rgba(0,0,0,0.2)';
        ctx.beginPath();
        ctx.ellipse(cup.x + u * 0.25, cup.y + u * 0.04, u * 0.3, u * 0.05, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#f2f2ee';
        ctx.lineWidth = Math.max(1.4, u * 0.05);
        ctx.beginPath();
        ctx.moveTo(cup.x, cup.y);
        ctx.lineTo(cup.x, cup.y - u * 1.25);
        ctx.stroke();
        const wave = Math.sin(time * 4 + h.id) * u * 0.05;
        ctx.fillStyle = h.id === 2 ? '#e4c13a' : h.id === 3 ? '#3a73d1' : '#d2432f';
        ctx.beginPath();
        ctx.moveTo(cup.x, cup.y - u * 1.25);
        ctx.lineTo(cup.x + u * 0.55, cup.y - u * 1.1 + wave);
        ctx.lineTo(cup.x, cup.y - u * 0.92);
        ctx.fill();
      } else {
        ctx.strokeStyle = '#a89870';
        ctx.lineWidth = Math.max(1.4, u * 0.05);
        ctx.beginPath();
        ctx.moveTo(cup.x, cup.y);
        ctx.lineTo(cup.x + u * 0.3, cup.y - u * 0.55);
        ctx.stroke();
        ctx.fillStyle = '#7a6a48';
        ctx.fillRect(cup.x + u * 0.28, cup.y - u * 0.62, u * 0.28, u * 0.16);
      }
      // tee markers
      const t = this.toScreen(tee.x, tee.y);
      const px = -Math.sin(dir) * u * 1.05;
      const py = Math.cos(dir) * u * 1.05;
      for (const s of [-1, 1]) {
        ctx.fillStyle = h.open ? (s < 0 ? '#2d6ccb' : '#f3f3ee') : '#8a8068';
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(t.x + px * s, t.y + py * s - u * 0.08, Math.max(2.5, u * 0.1), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      // sign
      const sx = t.x - Math.cos(dir) * u * 1.5 - px * 1.2;
      const sy = t.y - Math.sin(dir) * u * 1.5 - py * 1.2;
      ctx.strokeStyle = '#5a3f26';
      ctx.lineWidth = Math.max(1.5, u * 0.06);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - u * 0.65);
      ctx.stroke();
      ctx.fillStyle = h.open ? '#f4ead0' : '#cfc7b0';
      ctx.strokeStyle = '#5a3f26';
      ctx.beginPath();
      ctx.roundRect(sx - u * 0.34, sy - u * 1.0, u * 0.68, u * 0.4, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#2b2218';
      ctx.font = `700 ${Math.max(9, u * 0.28)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${h.id}`, sx - u * 0.12, sy - u * 0.8);
      ctx.font = `600 ${Math.max(7, u * 0.18)}px system-ui, sans-serif`;
      ctx.fillText(`P${h.par}`, sx + u * 0.15, sy - u * 0.8);
      ctx.textAlign = 'left';
      if (!h.open) {
        // rope and CLOSED sign
        ctx.strokeStyle = '#c24a2c';
        ctx.lineWidth = Math.max(1.5, u * 0.05);
        ctx.beginPath();
        ctx.moveTo(t.x - px * 1.2 + u * 1.3 * Math.cos(dir), t.y - py * 1.2 + u * 1.3 * Math.sin(dir));
        ctx.quadraticCurveTo(t.x + u * 1.5 * Math.cos(dir), t.y + u * 1.5 * Math.sin(dir) + u * 0.2, t.x + px * 1.2 + u * 1.3 * Math.cos(dir), t.y + py * 1.2 + u * 1.3 * Math.sin(dir));
        ctx.stroke();
        const bx = t.x + u * 1.6 * Math.cos(dir);
        const by = t.y + u * 1.6 * Math.sin(dir) - u * 0.5;
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(-0.08);
        ctx.fillStyle = '#b8402a';
        ctx.beginPath();
        ctx.roundRect(-u * 0.55, -u * 0.18, u * 1.1, u * 0.36, 3);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `800 ${Math.max(8, u * 0.22)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('CLOSED', 0, 1);
        ctx.restore();
        ctx.textAlign = 'left';
      }
    }
  }

  /** True when a ground point (with a radius in tiles) could be on screen; lets static scenery skip off-screen work. */
  private nearScreen(wx: number, wy: number, radiusTiles: number) {
    const p = this.toScreen(wx, wy);
    const r = radiusTiles * this.ts * 1.2;
    return p.x > -r && p.x < this.cw + r && p.y > -r * 1.4 && p.y < this.ch + r;
  }
  /** The clubhouse art is drawn for the classic course's spot; this shifts it to wherever the player put the clubhouse. The art is drawn for the unturned clubhouse. Turned, the same picture is drawn with the origin shifted so its centre lands on the turned footprint's centre, then mirrored left to right about that centre: in the ground plan that is a mirror across the diagonal. */
  private clubPainter(at: Pt, flip = false): Painter {
    const o = flip ? { x: at.x - 1, y: at.y + 1 } : at;
    const dx = o.x - CLUB_ART_ORIGIN.x;
    const dy = o.y - CLUB_ART_ORIGIN.y;
    return { ctx: this.ctx, ts: this.ts, toScreen: (x: number, y: number) => this.toScreen(x + dx, y + dy), mirror: flip };
  }
  private withClubFlip(at: Pt, flip: boolean, draw: () => void) {
    if (!flip) { draw(); return; }
    const ctx = this.ctx, X0 = this.toScreen(at.x + 2.5, at.y + 3.5).x;
    ctx.save();
    ctx.translate(X0, 0);
    ctx.scale(-1, 1);
    ctx.translate(-X0, 0);
    draw();
    ctx.restore();
  }
  /** While the clubhouse is picked up the standing one is drawn faint, and the ghost shows where it will go. */
  private faintIf(on: boolean, draw: () => void) {
    if (!on) { draw(); return; }
    const c = this.ctx;
    c.save();
    c.globalAlpha *= 0.3;
    draw();
    c.restore();
  }
  private drawBuilding(game: Game, time: number) {
    const c = game.world.clubhouse;
    if (c && this.nearScreen(c.x + 4, c.y + 3, 16)) { const fl = !!game.world.clubFlip; const a = this.toScreen(c.x + (fl ? 2.5 : 3.5), c.y + (fl ? 7 : 5)); this.withRise('club', a.x, a.y, () => this.withClubFlip(c, fl, () => drawCountryClub(this.clubPainter(c, fl), game, time))); }
  }
  private drawStructures(game: Game, time: number) {
    const c = game.world.clubhouse;
    if (c && this.nearScreen(c.x + 12, c.y, 14)) { const fl = !!game.world.clubFlip; const a = this.toScreen(c.x + (fl ? 2.5 : 3.5), c.y + (fl ? 7 : 5)); this.withRise('amenities', a.x, a.y, () => this.withClubFlip(c, fl, () => drawVillageAmenities(this.clubPainter(c, fl), game))); }
    void time;
  }
  /** The clubhouse the player is placing: a translucent building on a coloured lot, red when the ground will not do. */
  private drawClubGhost(game: Game, spot: { x: number; y: number; problem: string | null; flip?: boolean }, time: number) {
    const ctx = this.ctx;
    const fl = !!spot.flip, dim = clubDims(fl);
    const bad = !!spot.problem;
    const poly = (x0: number, y0: number, x1: number, y1: number) => {
      const a = this.toScreen(x0, y0), b = this.toScreen(x1, y0), c = this.toScreen(x1, y1), d = this.toScreen(x0, y1);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.lineTo(d.x, d.y);
      ctx.closePath();
    };
    const lot = clubLot(spot, fl);
    poly(lot.x0, lot.y0, lot.x1 + 1, lot.y1 + 1);
    ctx.fillStyle = bad ? 'rgba(220,70,50,.10)' : 'rgba(250,236,170,.10)';
    ctx.fill();
    ctx.setLineDash([8, 7]);
    ctx.strokeStyle = bad ? 'rgba(255,150,120,.7)' : 'rgba(255,238,170,.75)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    poly(spot.x, spot.y, spot.x + dim.w, spot.y + dim.h);
    ctx.fillStyle = bad ? 'rgba(220,70,50,.5)' : 'rgba(255,226,140,.45)';
    ctx.fill();
    ctx.strokeStyle = bad ? '#ff8a6a' : '#ffe27a';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (!bad) {
      ctx.save();
      ctx.globalAlpha = 0.72 + 0.1 * Math.sin(time * 4);
      this.withClubFlip(spot, fl, () => drawCountryClub(this.clubPainter(spot, fl), game, time));
      ctx.restore();
    }
    const label = this.toScreen(spot.x + dim.w / 2, spot.y + dim.h / 2);
    ctx.font = '700 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = bad ? spot.problem! : 'Clubhouse';
    const wd = ctx.measureText(text).width + 18;
    const ly = label.y - this.ts * (bad ? 0.2 : 4.4);
    ctx.fillStyle = bad ? 'rgba(80,24,14,.9)' : 'rgba(18,42,30,.88)';
    ctx.beginPath();
    ctx.roundRect(label.x - wd / 2, ly - 12, wd, 24, 12);
    ctx.fill();
    ctx.fillStyle = bad ? '#ffd2c4' : '#f6ecc9';
    ctx.fillText(text, label.x, ly + 0.5);
    ctx.textAlign = 'left';
  }

  private drawFx(game: Game) {
    const ctx = this.ctx;
    const u = Math.max(this.ts, 22);
    const now = game.sim.now;
    game.sim.fx.forEach((f, n) => {
      const age = now - f.t0;
      const p = this.toScreen(f.x, f.y);
      if (f.kind === 'splash') {
        const k = Math.min(1, age / 1.2);
        ctx.strokeStyle = `rgba(235,248,255,${0.8 * (1 - k)})`;
        ctx.lineWidth = Math.max(1.5, u * 0.06);
        for (let r = 0; r < 2; r++) {
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, u * (0.15 + 0.55 * k + r * 0.2), u * (0.07 + 0.25 * k + r * 0.1), 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = `rgba(235,248,255,${0.9 * (1 - k)})`;
        for (let d = 0; d < 8; d++) {
          const a = (d / 8) * Math.PI * 2 + n;
          const t = Math.min(1, age / 0.7);
          ctx.beginPath();
          ctx.arc(p.x + Math.cos(a) * u * 0.4 * t, p.y - Math.sin(t * Math.PI) * u * 0.5 + Math.sin(a) * u * 0.1 * t, Math.max(1.2, u * 0.04), 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (f.kind === 'sand' || f.kind === 'divot') {
        const k = Math.min(1, age / 0.8);
        ctx.fillStyle = f.kind === 'sand' ? `rgba(226,204,150,${0.9 * (1 - k)})` : `rgba(88,66,38,${0.8 * (1 - k)})`;
        const cnt = f.kind === 'sand' ? 12 : 6;
        for (let d = 0; d < cnt; d++) {
          const a = (d / cnt) * Math.PI * 2 + n * 0.7;
          const sp = 0.3 + ((d * 37) % 10) / 20;
          ctx.beginPath();
          ctx.arc(p.x + Math.cos(a) * u * sp * k, p.y - Math.sin(k * Math.PI) * u * 0.45 * sp * 2 + Math.sin(a) * u * 0.1 * k, Math.max(1, u * 0.035), 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (f.kind === 'coin' || f.kind === 'cheer') {
        // a word that pops up, floats and fades: money in at the clubhouse, a cheer at the green
        const life = f.kind === 'coin' ? 1.6 : 2.4;
        const k = Math.min(1, age / life);
        const pop = Math.min(1, age / 0.18);
        const scale = (f.kind === 'coin' ? 0.9 : 1.15) * (0.6 + 0.4 * pop) * (1 + 0.15 * Math.sin(Math.min(1, age / 0.3) * Math.PI));
        const y = p.y - u * (0.6 + 1.1 * k);
        ctx.save();
        ctx.globalAlpha = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
        ctx.translate(p.x, y);
        ctx.scale(scale, scale);
        const fs = Math.max(11, Math.min(22, u * 0.42));
        ctx.font = `800 ${fs}px ui-rounded, 'SF Pro Rounded', system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const text = f.text ?? '';
        const tw = ctx.measureText(text).width;
        if (f.kind === 'coin') {
          // a little gold coin beside the amount
          const r = fs * 0.42;
          ctx.fillStyle = '#e9a92a';
          ctx.beginPath(); ctx.arc(-tw / 2 - r - 2, 0, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#ffd969';
          ctx.beginPath(); ctx.arc(-tw / 2 - r - 2, -r * 0.12, r * 0.72, 0, Math.PI * 2); ctx.fill();
        } else {
          ctx.fillStyle = 'rgba(38,56,31,0.85)';
          const w = tw + fs * 1.1, h = fs * 1.5;
          ctx.beginPath();
          ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
          ctx.fill();
        }
        ctx.lineWidth = Math.max(2, fs * 0.22);
        ctx.strokeStyle = f.kind === 'coin' ? 'rgba(60,40,0,0.75)' : 'rgba(0,0,0,0)';
        if (f.kind === 'coin') ctx.strokeText(text, 0, 0);
        ctx.fillStyle = f.kind === 'coin' ? '#ffe27a' : '#fff3c4';
        ctx.fillText(text, 0, 0);
        ctx.restore();
      } else if (f.kind === 'leaf') {
        const k = Math.min(1, age / 1.6);
        for (let d = 0; d < 7; d++) {
          ctx.fillStyle = `rgba(${90 + d * 12},${150 + d * 8},60,${0.9 * (1 - k)})`;
          const a = d * 0.9 + n;
          ctx.beginPath();
          ctx.ellipse(p.x + Math.sin(k * 5 + a) * u * 0.3, p.y - u * 0.6 + k * u * 0.7, Math.max(1.5, u * 0.05), Math.max(1, u * 0.03), a, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const k = Math.min(1, age / 1.1);
        ctx.strokeStyle = `rgba(255,236,150,${1 - k})`;
        ctx.lineWidth = Math.max(1.5, u * 0.05);
        ctx.beginPath();
        ctx.arc(p.x, p.y, u * (0.1 + 0.6 * k), 0, Math.PI * 2);
        ctx.stroke();
        for (let d = 0; d < 8; d++) {
          const a = (d / 8) * Math.PI * 2;
          ctx.fillStyle = `rgba(255,240,170,${1 - k})`;
          ctx.fillRect(p.x + Math.cos(a) * u * 0.8 * k - 1, p.y - u * 0.3 * k + Math.sin(a) * u * 0.5 * k - 1, 2.5, 2.5);
        }
      }
    });
  }

  private vignette: CanvasGradient | null = null;
  private vigSize = '';
  /** Locked land is dimmed and hatched; the Land tool shows prices. */
  private drawParcels(game: Game, ov: Overlay) {
    const ctx = this.ctx, L = CFG.land, G = game.parcelGrid;
    for(let row=0;row<G.rows;row++)for(let col=0;col<G.cols;col++){
      const owned=game.isParcelOwned(col,row), sel=!!ov.parcel && ov.parcel.col===col && ov.parcel.row===row;
      if(owned && !(ov.tool==='land' && sel))continue;
      this.groundPolygon(col*L.pw,row*L.ph,L.pw,L.ph);
      if(!owned){ctx.fillStyle=sel?'rgba(25,45,35,.2)':'rgba(16,32,20,.3)';ctx.fill();}
      ctx.strokeStyle=sel?'#f2dc93':'rgba(232,233,191,.28)';ctx.lineWidth=sel?2:1;ctx.setLineDash([6,5]);ctx.stroke();ctx.setLineDash([]);
      if(!owned && (ov.tool==='land'||sel)){
        const p=this.toScreen((col+.5)*L.pw,(row+.5)*L.ph),label=`For sale ${fmtMoneyShort(game.parcelPrice)}`;
        ctx.font='bold 12px Georgia';const width=ctx.measureText(label).width+18;
        ctx.fillStyle=sel?'#e0c987':'#324632';ctx.beginPath();ctx.roundRect(p.x-width/2,p.y-12,width,25,4);ctx.fill();
        ctx.fillStyle=sel?'#30422e':'#f0e5bf';ctx.textAlign='center';ctx.fillText(label,p.x,p.y+4);ctx.textAlign='left';
      }
    }
    // the map's landmarks are named when you look out over the land, or when you are buying it
    if (ov.tool === 'land' || this.cam.zoom < 0.55) {
      for (const s of landmarksOf(game.world)) {
        const p = this.toScreen(s.x, s.y);
        if (p.x < -80 || p.y < -40 || p.x > this.cw + 80 || p.y > this.ch + 40) continue;
        ctx.font = 'bold 13px Georgia, serif';
        const tw = ctx.measureText(s.name).width + 22;
        ctx.fillStyle = 'rgba(28,40,30,.82)'; ctx.beginPath(); ctx.roundRect(p.x - tw / 2, p.y - 13, tw, 26, 13); ctx.fill();
        ctx.strokeStyle = '#e6d39a'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#f4ead0'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.name, p.x, p.y + 1); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      }
    }
  }

  private drawAtmosphere(time: number, season: number, region: string, weather = 'clear') {
    const ctx = this.ctx;
    const snowy = season === 3 && WINTER_SNOW[region as keyof typeof WINTER_SNOW] > 0;
    if (snowy && this.ambient && !Renderer.reducedMotion) {
      // snow: a light flurry on most winter days, a real fall when the forecast calls for rain or a storm
      const n = weather === 'storm' ? 190 : weather === 'rain' ? 120 : 34;
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      for (let k = 0; k < n; k++) {
        const near = 0.5 + hash2(k, 5, 820), r0 = near * 1.9;
        const x = ((hash2(k, 1, 820) * (this.cw + 60) + Math.sin(time * 0.7 + k * 1.7) * 18 - time * (weather === 'storm' ? 120 : 16) * near) % (this.cw + 60) + this.cw + 60) % (this.cw + 60) - 30;
        const y = (hash2(k, 2, 820) * (this.ch + 20) + time * (weather === 'storm' ? 150 : 46) * near) % (this.ch + 20) - 10;
        ctx.moveTo(x + r0, y); ctx.arc(x, y, r0, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    // the day's weather: grey light and slanting rain, a storm's heavier rain and the odd flash, or a heatwave's glare
    if (weather === 'rain' || weather === 'storm') {
      const storm = weather === 'storm';
      ctx.fillStyle = storm ? 'rgba(30,40,60,0.26)' : 'rgba(60,80,100,0.15)';
      ctx.fillRect(0, 0, this.cw, this.ch);
      if (!Renderer.reducedMotion && this.ambient && !snowy) {
        const n = storm ? 150 : 80, len = storm ? 20 : 14, fall = storm ? 950 : 700;
        ctx.strokeStyle = storm ? 'rgba(232,240,250,0.75)' : 'rgba(232,240,250,0.6)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        for (let k = 0; k < n; k++) {
          const x = ((hash2(k, 1, 810) * (this.cw + 80) - time * fall * 0.28) % (this.cw + 80) + this.cw + 80) % (this.cw + 80) - 40;
          const y = (hash2(k, 2, 810) * (this.ch + 40) + time * fall * (0.8 + hash2(k, 3, 810) * 0.4)) % (this.ch + 40) - 20;
          ctx.moveTo(x, y); ctx.lineTo(x - len * 0.3, y + len);
        }
        ctx.stroke();
        if (storm && time % 9 < 0.12) { ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(0, 0, this.cw, this.ch); }
      }
    } else if (weather === 'heat') {
      ctx.fillStyle = 'rgba(255,190,90,0.10)';
      ctx.fillRect(0, 0, this.cw, this.ch);
    }
    // seasonal light and falling leaves / snow
    const tint = ['rgba(150,230,140,0.035)', 'rgba(255,225,120,0.05)', 'rgba(235,125,40,0.11)', region === 'mountain' ? 'rgba(190,215,245,0.2)' : 'rgba(170,200,240,0.12)'][season];
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, this.cw, this.ch);
    // falling leaves in autumn; no snow in winter (just the cool tint)
    if (season === 2 && this.ambient && !Renderer.reducedMotion && region !== 'desert') {
      const n = 28;
      for (let k = 0; k < n; k++) {
        const sp = 24 + (k % 4) * 8;
        const x = ((hash2(k, 1, 600) * (this.cw + 100) + Math.sin(time * 0.8 + k) * 30 + time * 18) % (this.cw + 100)) - 50;
        const y = ((hash2(k, 2, 600) * this.ch + time * sp) % (this.ch + 20)) - 10;
        ctx.fillStyle = ['rgba(214,120,40,0.8)', 'rgba(196,150,50,0.8)', 'rgba(170,70,40,0.8)'][k % 3];
        ctx.beginPath();
        ctx.ellipse(x, y, 3.2, 1.8, time + k, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // drifting cloud shadows: a few big soft patches that cross the course slowly
    if (!this.cloudCv) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 256;
      const c = cv.getContext('2d')!;
      for (let k = 0; k < 7; k++) {
        const x = 60 + hash2(k, 1, 900) * 136, y = 70 + hash2(k, 2, 900) * 116, r = 38 + hash2(k, 3, 900) * 34;
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, 'rgba(20,40,60,0.20)');
        g.addColorStop(1, 'rgba(20,40,60,0)');
        c.fillStyle = g;
        c.fillRect(0, 0, 256, 256);
      }
      this.cloudCv = cv;
    }
    if (this.ambient && !Renderer.reducedMotion) {
      const S = Math.max(this.cw, this.ch) * 1.5;
      const ox = ((time * 9) % S), oy = ((time * 4) % S);
      ctx.globalAlpha = 0.9;
      for (let ty = -1; ty <= Math.ceil(this.ch / S); ty++)
        for (let tx = -1; tx <= Math.ceil(this.cw / S); tx++) ctx.drawImage(this.cloudCv, tx * S + ox, ty * S + oy, S, S);
      ctx.globalAlpha = 1;
    }
    // now and then a small flock crosses the sky: five birds in a loose V, wings beating, with faint shadows on the ground below
    if (this.ambient && !Renderer.reducedMotion) {
      const every = 38, cross = 13, t = time % every;
      if (t < cross) {
        const flight = Math.floor(time / every);
        const dir = flight % 2 ? -1 : 1;
        const p = t / cross;
        const baseX = dir > 0 ? -60 + (this.cw + 120) * p : this.cw + 60 - (this.cw + 120) * p;
        const baseY = this.ch * (0.2 + 0.45 * hash2(flight, 3, 700)) - p * this.ch * 0.12;
        const size = Math.max(4, Math.min(9, this.cw / 90));
        ctx.lineCap = 'round';
        for (let k = 0; k < 5; k++) {
          const rank = Math.ceil(k / 2), side = k % 2 ? 1 : -1;
          const x = baseX - dir * rank * size * 2.6, y = baseY + side * rank * size * 1.5 + Math.sin(time * 1.3 + k) * 2;
          const flap = Math.sin(time * 9 + k * 1.7) * size * 0.55;
          ctx.strokeStyle = 'rgba(10,30,20,0.13)';
          ctx.lineWidth = size * 0.5;
          ctx.beginPath(); ctx.moveTo(x - size + 26, y + 34); ctx.lineTo(x + size + 26, y + 34); ctx.stroke();
          ctx.strokeStyle = 'rgba(28,26,46,0.85)';
          ctx.lineWidth = Math.max(1.6, size * 0.28);
          ctx.beginPath(); ctx.moveTo(x - size, y - flap); ctx.quadraticCurveTo(x - size * 0.4, y - size * 0.25, x, y); ctx.quadraticCurveTo(x + size * 0.4, y - size * 0.25, x + size, y - flap); ctx.stroke();
        }
      }
    }
    const key = `${this.cw}x${this.ch}`;
    if (!this.vignette || this.vigSize !== key) {
      const g = ctx.createRadialGradient(this.cw / 2, this.ch / 2, Math.min(this.cw, this.ch) * 0.45, this.cw / 2, this.ch / 2, Math.max(this.cw, this.ch) * 0.75);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(5,15,10,0.16)');
      this.vignette = g;
      this.vigSize = key;
    }
    ctx.fillStyle = this.vignette;
    ctx.fillRect(0, 0, this.cw, this.ch);
  }

  /** Yardage chips along a route: one per leg when it turns, plus par and the total length at the green. */
  private drawYardage(route: Pt[], par: number, ghost = false, raise = 4) {
    const ctx = this.ctx;
    const yd = (a: Pt, b: Pt) => Math.round(Math.hypot(b.x - a.x, b.y - a.y) * CFG.grid.yardsPerTile);
    const chip = (text: string, wx: number, wy: number, lift: number) => {
      const s = this.toScreen(wx, wy);
      ctx.font = '700 11px system-ui, sans-serif';
      const tw = ctx.measureText(text).width + 12;
      ctx.fillStyle = ghost ? 'rgba(58,45,12,.92)' : 'rgba(10,28,44,.88)';
      ctx.strokeStyle = ghost ? '#ffe27a' : 'rgba(176,222,232,.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(s.x - tw / 2, s.y - lift - 10, tw, 20, 10);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ghost ? '#ffe9a6' : '#eef7f4';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, s.x, s.y - lift + 0.5);
      ctx.textAlign = 'left';
    };
    const tee = route[0];
    const cup = route[route.length - 1];
    const dev = (p: Pt) => Math.abs((cup.x - tee.x) * (tee.y - p.y) - (tee.x - p.x) * (cup.y - tee.y)) / (Math.hypot(cup.x - tee.x, cup.y - tee.y) || 1);
    const turns = route.length > 2 && route.slice(1, -1).some((p) => dev(p) > 1.5);
    if (turns) for (let k = 0; k + 1 < route.length; k++) chip(`${yd(route[k], route[k + 1])} y`, (route[k].x + route[k + 1].x) / 2, (route[k].y + route[k + 1].y) / 2, raise);
    let total = 0;
    for (let k = 0; k + 1 < route.length; k++) total += Math.hypot(route[k + 1].x - route[k].x, route[k + 1].y - route[k].y);
    // a straight hole wears its total at the middle; one with turns wears it above the green so it never sits on a leg chip
    if (turns) chip(`Par ${par} · ${Math.round(total * CFG.grid.yardsPerTile)} y`, cup.x, cup.y, ghost ? Math.max(this.ts * 1.9, 34) + 34 : 36);
    else chip(`Par ${par} · ${Math.round(total * CFG.grid.yardsPerTile)} y`, (tee.x + cup.x) / 2, (tee.y + cup.y) / 2, raise);
  }

  private drawOverlay(game: Game, ov: Overlay, time: number) {
    const ctx = this.ctx;
    const w = game.world;
    const ts = this.ts;
    const COLS: Record<string, string> = { fairway:'110,200,80', green:'180,220,130', path:'210,200,160', rough:'70,140,60', bunker:'240,214,140', water:'70,150,230', treeAdd:'40,120,50', treeDel:'230,140,60', repair:'120,230,160' };
    const col = COLS[ov.tool] ?? '255,255,255';
    const tile = (i:number,staged=false) => {
      this.groundPolygon(i%w.w,Math.floor(i/w.w));
      const blocked=ov.blocked.has(i),changed=ov.changed.has(i)||staged;
      const rgb = staged ? COLS[ov.stagedKind.get(i) ?? ov.tool] ?? col : col;
      if(blocked||changed){ctx.fillStyle=blocked||ov.tooExpensive?'rgba(220,70,50,.45)':`rgba(${rgb},${staged ? .58 : .48})`;ctx.fill();}
      ctx.strokeStyle=blocked?'#e08e70':staged?'rgba(255,226,140,.95)':changed?'rgba(250,245,213,.9)':'rgba(244,241,211,.4)';ctx.lineWidth=changed?1.3:.7;ctx.stroke();
    };
    if (ov.exclude?.length) {
      // where a new tee or green cannot go: the tees and greens of the other holes, with the margin planNewHole keeps
      ctx.save();
      for (const e of ov.exclude) {
        const p = this.toScreen(e.x + 0.5, e.y + 0.5);
        ctx.fillStyle = 'rgba(214,72,52,.22)'; ctx.strokeStyle = 'rgba(214,72,52,.75)'; ctx.lineWidth = 1.4; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.ellipse(p.x, p.y, ts * e.r * 1.0, ts * e.r * 0.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }
    const far = this.cam.zoom < Renderer.OVERVIEW_ZOOM;
    if (this.shown) {
      // the ground already shows the change; a fine outline marks what is not built yet
      if (far) for (const i of this.shown.tiles.keys()) tile(i, true);
      ctx.beginPath();
      for (const loop of this.shown.edge) {
        const p = loop.map((q) => this.toScreen(q.x, q.y)), n = p.length;
        const mid = (k: number) => ({ x: (p[k % n].x + p[(k + 1) % n].x) / 2, y: (p[k % n].y + p[(k + 1) % n].y) / 2 });
        const m0 = mid(n - 1);
        ctx.moveTo(m0.x, m0.y);
        for (let k = 0; k < n; k++) { const m = mid(k); ctx.quadraticCurveTo(p[k].x, p[k].y, m.x, m.y); }
      }
      ctx.strokeStyle = ov.tooExpensive ? 'rgba(236,90,64,.95)' : 'rgba(255,232,160,.9)';
      ctx.lineWidth = 1.5; ctx.lineCap = 'round'; ctx.stroke(); ctx.lineCap = 'butt';
      for (const i of ov.blocked) tile(i);
    } else if (!ov.ring) for(const i of ov.hoverTiles)tile(i);
    if (ov.ring) {
      const p = this.toScreen(ov.ring.x, ov.ring.y), R = ov.ring.r * ts * Math.SQRT2;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, R * ISO_X, R * ISO_Y, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(18,40,28,.55)'; ctx.lineWidth = 4; ctx.stroke();
      ctx.strokeStyle = ov.tooExpensive ? '#ff7a62' : '#fff'; ctx.lineWidth = 2; ctx.stroke();
    }
    if (ov.club) this.drawClubGhost(game, ov.club, time);
    if (ov.bGhost) {
      const gh = ov.bGhost, d = ITEMS[gh.k as ItemKind];
      const fw = d.w ?? 1, fh = d.h ?? 1;
      for (let yy = gh.y; yy < gh.y + fh; yy++) for (let xx = gh.x; xx < gh.x + fw; xx++) {
        this.groundPolygon(xx, yy);
        ctx.fillStyle = gh.sell ? 'rgba(200,149,42,0.4)' : gh.ok ? 'rgba(70,160,80,0.42)' : 'rgba(210,60,40,0.45)';
        ctx.fill();
        ctx.strokeStyle = gh.sell ? '#c8952a' : gh.ok ? '#f5edd8' : '#e08e70';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      this.drawPlaced(gh.k, gh.x, gh.y, gh.ok ? 0.7 : 0.4);
    }
    if (ov.hint?.marks) {
      // tutorial highlights: a soft pulsing ring on the ground (the landing area, the green, the ball) with a label above it
      for (const m of ov.hint.marks) {
        const s = this.toScreen(m.at.x, m.at.y);
        const pulse = 1 + 0.06 * Math.sin(time * 3.2);
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.lineDashOffset = -time * 14;
        ctx.strokeStyle = '#ffe27a';
        ctx.fillStyle = 'rgba(255,226,122,.16)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(s.x, s.y, Math.max(14, ts * m.r * ISO_X * 2 * pulse / 1), Math.max(8, ts * m.r * ISO_Y * 2 * pulse), 0, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.restore();
        ctx.font = '800 13px system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const wd = ctx.measureText(m.text).width + 18;
        const ly = s.y - Math.max(8, ts * m.r * ISO_Y * 2) - 16;
        // the label stays on screen even when its spot is near an edge
        const lx = Math.max(wd / 2 + 8, Math.min(this.cw - wd / 2 - 8, s.x));
        ctx.fillStyle = 'rgba(40,32,10,.9)';
        ctx.beginPath(); ctx.roundRect(lx - wd / 2, ly - 12, wd, 24, 12); ctx.fill();
        ctx.fillStyle = '#ffe9a6'; ctx.fillText(m.text, lx, ly + 0.5);
        ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      }
    }
    if (ov.hint) {
      for (const [p, label] of [[ov.hint.tee, 'Tee here'], [ov.hint.cup, 'Green here'], [ov.hint.club, 'Clubhouse here']] as const) {
        if (!p) continue;
        const s = this.toScreen(p.x + 0.5, p.y + 0.5);
        const pulse = 1 + 0.12 * Math.sin(time * 4);
        ctx.strokeStyle = '#ffe27a';
        ctx.fillStyle = 'rgba(255,226,122,.22)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(s.x, s.y, ts * 1.7 * pulse, ts * 0.9 * pulse, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.font = '700 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const wd = ctx.measureText(label).width + 16;
        ctx.fillStyle = 'rgba(40,32,10,.9)';
        ctx.beginPath();
        ctx.roundRect(s.x - wd / 2, s.y - ts * 1.9 - 12, wd, 24, 12);
        ctx.fill();
        ctx.fillStyle = '#ffe9a6';
        ctx.fillText(label, s.x, s.y - ts * 1.9 + 0.5);
        ctx.textAlign = 'left';
      }
    }

    // new-hole placement guide
    if (ov.buildLine && !ov.bendUi) {
      const f = this.toScreen(ov.buildLine.from.x + 0.5, ov.buildLine.from.y + 0.5);
      const t2 = this.toScreen(ov.buildLine.to.x + 0.5, ov.buildLine.to.y + 0.5);
      ctx.setLineDash([10, 8]);
      ctx.strokeStyle = '#ffe27a';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(f.x, f.y);
      ctx.lineTo(t2.x, t2.y);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const [p, label] of [[f, 'T'], [t2, 'G']] as const) {
        ctx.fillStyle = '#ffe27a';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2a2110';
        ctx.font = '800 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, p.x, p.y + 0.5);
        ctx.textAlign = 'left';
      }
    }

    // selected hole routing line
    const h = game.world.holes.find((x) => x.id === game.selectedHole);
    if (h) {
      const shaping = !!ov.bendUi;
      const pts = holePath(h).map((p) => this.toScreen(p.x, p.y));
      if (!shaping) {
      ctx.setLineDash([8, 7]);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
      ctx.setLineDash([]);
      const mk = (p: Pt, label: string, color: string) => {
        const s = this.toScreen(p.x, p.y);
        ctx.fillStyle = color;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(s.x, s.y - ts * 1.9, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, s.x, s.y - ts * 1.9 + 0.5);
        ctx.textAlign = 'left';
      };
      mk(center(h.tee), 'T', '#2d6ccb');
      mk(center(h.cup), String(h.id), '#c2552d');
      this.drawYardage(holePath(h), h.par);
      }
      if (!h.open) {
        const v = this.selValid;
        if (v?.breakAt && !this.shown) {
          const s = this.toScreen(v.breakAt.x + 0.5, v.breakAt.y + 0.5);
          const pulse = 1 + 0.15 * Math.sin(time * 5);
          ctx.strokeStyle = '#ff5a40';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(s.x, s.y, ts * 1.3 * pulse, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = '#ff5a40';
          ctx.font = '700 11px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(v.issues[0]?.fix === 'path' ? 'needs a bridge' : 'fairway breaks here', s.x, s.y - ts * 1.6);
          ctx.textAlign = 'left';
        }
      }
    }
    if (ov.bendUi) this.drawBendUi(ov.bendUi);
    else this.drawGhost(ov, h);
  }

  /** The ground under a fingertip, magnified, above the finger (or beside it near the top edge). */
  private drawLoupe(at: Pt) {
    const R = 46, zoom = 1.35, ctx = this.ctx;
    let x = at.x, y = at.y - 104;
    if (y - R < this.insets.t + 4) { y = Math.max(this.insets.t + R + 4, at.y - 20); x = at.x + (at.x > this.cw / 2 ? -104 : 104); }
    x = Math.max(R + 6, Math.min(this.cw - R - 6, x));
    const src = R / zoom, d = this.dpr;
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fillStyle = '#4f8a3f'; ctx.fill(); ctx.clip();
    ctx.drawImage(this.canvas, (at.x - src) * d, (at.y - src) * d, src * 2 * d, src * 2 * d, x - R, y - R, R * 2, R * 2);
    ctx.restore();
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(18,40,28,.5)'; ctx.lineWidth = 6; ctx.stroke();
    ctx.strokeStyle = '#fffaf0'; ctx.lineWidth = 3; ctx.stroke();
  }

  /** A route pin on screen: where its round head and its tip are. Hit-testing uses this same shape, so what is drawn is what can be grabbed. */
  pinGeom(tip: Pt): { head: Pt; base: Pt; r: number } {
    const base = this.toScreen(tip.x, tip.y);
    return { base, head: { x: base.x, y: base.y - Math.max(this.ts * 1.9, 34) }, r: 13 };
  }

  /** The route being shaped: dashed line, leg and total yardage, numbered pins, the held handle and a live readout beside it. */
  private drawBendUi(ui: BendUi) {
    const ctx = this.ctx;
    const now = performance.now();
    const reduced = Renderer.reducedMotion;
    const ease = (t: number) => t * t * (3 - 2 * t);
    type P = { kind: 'tee' | 'cup' | 'bend'; i: number; label: string; tile: Pt; w: Pt };
    const pins: P[] = [
      { kind: 'tee', i: 0, label: 'T', tile: ui.tee, w: center(ui.tee) },
      ...ui.bends.map((b, i) => ({ kind: 'bend' as const, i, label: String(i + 1), tile: b, w: center(b) })),
      { kind: 'cup', i: 0, label: 'G', tile: ui.cup, w: center(ui.cup) },
    ];
    const d = ui.drag && ui.drag.engaged ? ui.drag : null;
    const st = ui.settle && !reduced && now - ui.settle.t0 < ui.settle.dur ? ui.settle : null;
    for (const p of pins) {
      if (d && d.kind === p.kind && d.i === p.i) p.w = d.tip;
      else if (st && st.kind === p.kind && st.i === p.i) {
        const k = ease((now - st.t0) / st.dur);
        p.w = { x: st.from.x + (st.to.x - st.from.x) * k, y: st.from.y + (st.to.y - st.from.y) * k };
      }
    }
    const held = d ? pins.find((p) => p.kind === d.kind && p.i === d.i) : undefined;
    const bad = !!d?.problem;
    // the route: through the pins, so it follows the handle smoothly while the numbers use the snapped tiles
    ctx.lineCap = 'round';
    ctx.setLineDash([3, 6]);
    ctx.strokeStyle = '#ffe27a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    pins.forEach((p, k) => { const s = this.toScreen(p.w.x, p.w.y); if (k) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
    // pull a plus sign to bend the hole there
    if (!ui.drag?.engaged || ui.drag.kind === 'mid') for (const m of ui.mids) {
      const s = this.toScreen(m.at.x, m.at.y);
      const on = ui.drag?.kind === 'mid' && ui.drag.i === m.i;
      ctx.beginPath(); ctx.arc(s.x, s.y, on ? 15 : 12, 0, Math.PI * 2);
      ctx.fillStyle = on ? '#fff' : 'rgba(255,250,232,.94)'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = '#3a2d0c'; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(s.x - 5, s.y); ctx.lineTo(s.x + 5, s.y); ctx.moveTo(s.x, s.y - 5); ctx.lineTo(s.x, s.y + 5);
      ctx.lineWidth = 2.4; ctx.stroke();
    }
    // the tile the handle will land on; red, with the neighbours' legs, when the hole is not allowed there
    if (d && held) {
      const t = d.problem && d.attempt ? d.attempt : d.tile;
      ctx.beginPath();
      this.groundPolygon(t.x, t.y);
      ctx.fillStyle = bad ? 'rgba(236,72,52,.38)' : 'rgba(255,226,122,.30)';
      ctx.strokeStyle = bad ? '#ff5a40' : '#ffe27a';
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      if (bad && d.attempt) {
        const at = this.toScreen(d.attempt.x + 0.5, d.attempt.y + 0.5);
        const k = pins.indexOf(held);
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = '#ff5a40';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (const o of [pins[k - 1], pins[k + 1]]) if (o) { const s = this.toScreen(o.tile.x + 0.5, o.tile.y + 0.5); ctx.moveTo(s.x, s.y); ctx.lineTo(at.x, at.y); }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    this.drawYardage(pins.map((p) => center(p.tile)), ui.par, true, ui.mids.length ? 28 : 4);
    // pins: the selected and the held one last, so nothing hides them
    const order = [...pins].sort((a, b) => Number(a === held || (ui.selected >= 0 && a.kind === 'bend' && a.i === ui.selected)) - Number(b === held || (ui.selected >= 0 && b.kind === 'bend' && b.i === ui.selected)));
    for (const p of order) {
      const isHeld = p === held;
      const ready = ui.held?.kind === p.kind && ui.held.i === p.i;
      const selected = ready || (p.kind === 'bend' && p.i === ui.selected);
      const g = this.pinGeom(p.w);
      const r = isHeld ? 17 : selected ? 15 : g.r;
      const head = isHeld ? { x: g.head.x, y: g.head.y - 3 } : g.head;
      const warn = isHeld && bad;
      if (isHeld || selected) {
        ctx.fillStyle = 'rgba(8,26,16,.28)';
        ctx.beginPath(); ctx.ellipse(g.base.x, g.base.y, 9, 4.5, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = warn ? '#7a1608' : '#3a2d0c';
      ctx.lineWidth = isHeld ? 2.5 : 2;
      ctx.beginPath(); ctx.moveTo(head.x, head.y + r); ctx.lineTo(g.base.x, g.base.y); ctx.stroke();
      if (ready && !isHeld) { // four small arrows: this one can be dragged now
        ctx.fillStyle = '#fff6d6'; ctx.strokeStyle = '#3a2d0c'; ctx.lineWidth = 1;
        for (let q = 0; q < 4; q++) {
          const a = (q * Math.PI) / 2, cx = Math.cos(a), sy = Math.sin(a), o = r + 8;
          ctx.beginPath(); ctx.moveTo(head.x + cx * (o + 8), head.y + sy * (o + 8)); ctx.lineTo(head.x + cx * o - sy * 6, head.y + sy * o + cx * 6); ctx.lineTo(head.x + cx * o + sy * 6, head.y + sy * o - cx * 6); ctx.closePath(); ctx.fill(); ctx.stroke();
        }
        ctx.strokeStyle = '#3a2d0c'; ctx.lineWidth = 2;
      }
      if (selected || isHeld) { ctx.fillStyle = warn ? '#ff5a40' : '#fff6d6'; ctx.beginPath(); ctx.arc(head.x, head.y, r + 4, 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = warn ? '#ff7a62' : p.kind === 'bend' ? '#ffe27a' : '#ffd24a';
      ctx.beginPath(); ctx.arc(head.x, head.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = warn ? '#3a0a04' : '#2a2110';
      ctx.font = '800 12px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(p.label, head.x, head.y + 0.5);
      ctx.textAlign = 'left';
    }
    // live readout, above the handle (below it when there is no room), never under the finger
    if (d && held) {
      const g = this.pinGeom(held.w);
      const k = pins.indexOf(held);
      const legs = held.kind === 'bend' ? `${ui.legs[k - 1]} y + ${ui.legs[k]} y` : held.kind === 'tee' ? `${ui.legs[0]} y to the first turn` : `${ui.legs[ui.legs.length - 1]} y to the green`;
      const title = held.kind === 'bend' ? `Bend ${held.i + 1}` : held.kind === 'tee' ? 'Tee' : 'Green';
      const lines = d.problem ? [d.problem] : [`${title}: ${legs}`, `Hole ${ui.total} y · par ${ui.par} · ${ui.cost > 0 ? '$' + ui.cost.toLocaleString('en-US') : 'no charge'}`];
      ctx.font = '700 12px system-ui, sans-serif';
      const w = Math.min(this.cw - 16, Math.max(...lines.map((t) => ctx.measureText(t).width)) + 18);
      const h = 10 + lines.length * 16;
      let x = Math.max(8, Math.min(this.cw - 8 - w, g.head.x - w / 2));
      let y = g.head.y - 17 - 8 - h;
      if (y < this.insets.t - 30) y = g.base.y + 14;
      ctx.fillStyle = bad ? 'rgba(96,18,8,.94)' : 'rgba(58,45,12,.94)';
      ctx.strokeStyle = bad ? '#ff5a40' : '#ffe27a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.roundRect(x, y, w, h, 9); ctx.fill(); ctx.stroke();
      ctx.fillStyle = bad ? '#ffd9d0' : '#ffe9a6';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      lines.forEach((t, n) => ctx.fillText(t, x + w / 2, y + 5 + 8 + n * 16, w - 10));
      ctx.textAlign = 'left';
    }
  }

  /** The unbuilt tee, green and turning points a pending hole plan would create, with its route and length. */
  private drawGhost(ov: Overlay, h?: { tee: Pt; cup: Pt; bend: Pt }) {
    const g = ov.ghost;
    if (!g) return;
    const ctx = this.ctx;
    const ts = this.ts;
    const route = g.route ? g.route.map(center) : h ? [center(g.tee ?? h.tee), center(g.bend ?? h.bend), center(g.cup ?? h.cup)] : [];
    if (route.length < 2) return;
    const pts2 = route.map((p) => this.toScreen(p.x, p.y));
    ctx.setLineDash([3, 6]);
    ctx.strokeStyle = '#ffe27a';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    pts2.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
    const pin = (p: Pt | undefined, label: string) => {
      if (!p) return;
      const s = this.toScreen(p.x + 0.5, p.y + 0.5);
      ctx.fillStyle = '#ffe27a';
      ctx.strokeStyle = '#3a2d0c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(s.x, s.y - ts * 1.9, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - ts * 1.9 + 11);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      ctx.fillStyle = '#2a2110';
      ctx.font = '800 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, s.x, s.y - ts * 1.9 + 0.5);
      ctx.textAlign = 'left';
    };
    pin(g.tee, 'T');
    pin(g.cup, 'G');
    (g.bends ?? (g.bend ? [g.bend] : [])).forEach((b, k) => pin(b, String(k + 1)));
    this.drawYardage(route, g.par, true);
  }
}

const fmtMoneyShort = (n: number) => (n >= 10000 ? `$${(n / 1000).toFixed(1)}k` : `$${n.toLocaleString('en-US')}`);



/** Gaussian blur of a single-channel image (three box passes each way). Outside the image counts as empty. */
function gaussBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  // box widths whose three-fold convolution approximates a Gaussian of this sigma
  const wi = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let wl = Math.floor(wi);
  if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4));
  let a = Float32Array.from(src);
  let b = new Float32Array(w * h);
  for (let pass = 0; pass < 3; pass++) {
    const r = ((pass < m ? wl : wl + 2) - 1) / 2;
    const norm = 1 / (2 * r + 1);
    // horizontal: a -> b
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let acc = 0;
      for (let x = 0; x <= r && x < w; x++) acc += a[o + x];
      for (let x = 0; x < w; x++) {
        b[o + x] = acc * norm;
        const add = x + r + 1;
        const sub = x - r;
        if (add < w) acc += a[o + add];
        if (sub >= 0) acc -= a[o + sub];
      }
    }
    // vertical: b -> a
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = 0; y <= r && y < h; y++) acc += b[y * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc * norm;
        const add = y + r + 1;
        const sub = y - r;
        if (add < h) acc += b[add * w + x];
        if (sub >= 0) acc -= b[sub * w + x];
      }
    }
  }
  return a;
}
