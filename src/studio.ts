import { Game } from './game';
import { Editor } from './input';
import { Renderer } from './render';
import { UI } from './ui';
import { CLUBS, ClubId, FIRST_CLUBS, SHAPES, ShapeId } from './owner';
import { golfMenu, roundCard, windArrow } from './extras';
import { escapeHtml } from './panels';
import { fmtMoney } from './game';
import { CLUB_H, CLUB_W, holeYards, parcelCols } from './terrain';
import { CFG } from './config';
import { usesTouch } from './device';
import { projectGround } from './isometric';
/** The bottom edge of the tutorial strip, when it is showing (the map frames itself below it). */
const coachBottom = () => { const c = document.getElementById('coach'); return c && !c.hidden ? c.getBoundingClientRect().bottom : 0; };
/** True on a touch screen: instructions say Tap there, Click with a mouse. */
const coarse = () => usesTouch();
import { landmarksOf } from './wilderness';

/** Persistent map controls and a practice HUD that stays above mobile sheets. */
export class Studio {
  private controls = document.createElement('div');
  private hud = document.createElement('div');
  private mini = document.createElement('canvas');
  private holebar = document.createElement('div');
  private editbtns = document.createElement('div');
  private barKey = '';
  private editKey = '';
  private cache = '';
  private miniTime = 0;
  private layoutKey = ''; 
  constructor(private g: Game, private editor: Editor, private r: Renderer, private ui: UI) {
    this.controls.id = 'map-controls'; this.hud.id = 'owner-hud'; this.mini.id = 'minimap';
    this.mini.width = 240; this.mini.height = 160;
    this.mini.setAttribute('aria-label', 'Course map: tap or drag to move the view');
    this.holebar.id = 'holebar';
    this.editbtns.id = 'editbtns';
    // The hole selector and undo/redo live in the header strip, so they never stack over the course.
    const top = document.getElementById('top')!;
    top.insertBefore(this.editbtns, top.querySelector('#speed'));
    top.insertBefore(this.holebar, this.editbtns);
    top.insertBefore(Object.assign(document.createElement('div'), { className: 'tbreak' }), this.holebar);
    document.getElementById('app')!.append(this.controls, this.hud, this.mini);
    const arrow = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    this.controls.innerHTML = `<button data-camera="design" title="Pause time while you plan. Edits still cost money.">Design mode</button><button data-camera="fit" title="See your property">Overview</button><button data-camera="golf" id="golfBtn" aria-label="Play golf on your course" title="Play golf on your course">${arrow('<path d="M8 21V3l10 4-10 4"/><circle cx="16.500" cy="19" r="2"/><path d="M4 21h8"/>')}</button><button data-camera="map" id="mapBtn" aria-label="Show course map" title="Course map">${arrow('<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>')}</button><button data-camera="club" aria-label="Go to clubhouse" title="Go to clubhouse">${arrow('<path d="M4 20V10l8-6 8 6v10z"/><path d="M10 20v-6h4v6"/>')}</button><button data-camera="ball" aria-label="Find your ball" title="Find your ball">${arrow('<circle cx="12" cy="12" r="5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>')}</button><button data-camera="home" aria-label="Find the active hole" title="Find the active hole">◎</button><button data-camera="in" aria-label="Zoom in">+</button><button data-camera="out" aria-label="Zoom out">−</button>`;
    this.editbtns.innerHTML = `<button data-camera="undo" id="undoBtn" aria-label="Undo">${arrow('<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 010 8"/>')}<span>Undo</span></button><button data-camera="redo" id="redoBtn" aria-label="Redo">${arrow('<path d="M15 7l5 5-5 5"/><path d="M20 12H10a6 6 0 000 8"/>')}</button>`;
    this.editbtns.onclick = e => {
      const action = (e.target as HTMLElement).closest<HTMLElement>('[data-camera]')?.dataset.camera;
      if (action === 'undo') this.editor.undo();
      else if (action === 'redo') this.editor.redo();
      this.update(0);
    };
    this.holebar.onclick = e => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-hb]')?.dataset.hb;
      if (!act) return;
      const holes = this.g.world.holes, i = Math.max(0, holes.findIndex(h => h.id === this.g.selectedHole));
      if (!holes.length) return;
      if (act === 'prev' || act === 'next') {
        this.editor.selectHole(holes[(i + (act === 'next' ? 1 : holes.length - 1)) % holes.length].id);
        this.editor.focusHole();
      } else { this.ui.tab = 'course'; this.ui.refresh(true); this.ui.onInsets(); }
      this.update(0);
    };
    this.controls.onclick = e => {
      const action = (e.target as HTMLElement).closest<HTMLElement>('[data-camera]')?.dataset.camera;
      if (action === 'design') { this.g.toggleDesignMode(); this.editor.setTool('inspect'); }
      else if (action === 'fit') { this.g.followGolfer = 0; this.r.fit(this.g.world); }
      else if (action === 'club') { this.g.followGolfer = 0; this.toClubhouse(); }
      else if (action === 'golf') golfMenu(this.ui, this.g);
      else if (action === 'map') { document.body.classList.toggle('minimap-open'); this.drawMini(); }
      else if (action === 'home') { this.g.followGolfer = 0; this.editor.focusHole(); }
      else if (action === 'ball') this.toBall();
      else if (action) this.r.zoomAt(this.r.cw / 2, this.r.ch / 2, action === 'in' ? 1.3 : 1 / 1.3, this.g.world);
      this.update(0);
    };
    // Tap or drag on the map to move the view; touches here never reach the course underneath.
    const aim = (e: PointerEvent) => {
      const b = this.mini.getBoundingClientRect(), w = this.g.world;
      this.g.followGolfer = 0;
      this.r.focus(Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * w.w, Math.max(0, Math.min(1, (e.clientY - b.top) / b.height)) * w.h, this.r.cam.zoom, w, true);
      this.drawMini();
    };
    this.mini.addEventListener('pointerdown', e => { e.stopPropagation(); this.mini.setPointerCapture(e.pointerId); aim(e); });
    this.mini.addEventListener('pointermove', e => { if (this.mini.hasPointerCapture(e.pointerId)) aim(e); });
    this.mini.style.touchAction = 'none';
    this.hud.onclick = e => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!b || (b as HTMLButtonElement).disabled) return;
      const own = this.g.owner;
      if (b.dataset.club) { const was = own.club; own.pick(this.g, b.dataset.club as ClubId); if ((was === 'putter') !== (own.club === 'putter') && !own.guided) this.frameShot(); }
      if (b.dataset.shape && !own.flight) { own.shape = b.dataset.shape as ShapeId; own.swing.cancel(); }
      if (b.dataset.turn) own.nudge(this.g, Number(b.dataset.turn));
      if (b.dataset.push) own.nudge(this.g, 0, Number(b.dataset.push));
      if (b.dataset.owner === 'again') { const id = own.rival?.id, n = own.summary?.scores.length ?? 1, first = own.summary?.scores[0]?.hole; own.stop(this.g); if (first) this.g.selectedHole = first; own.start(this.g, n > 1, false, id); this.editor.focusHole(); }
      if (b.dataset.owner === 'hit') { const o = this.g.owner; if (!o.aim) return; if (o.swing.active) o.hit(this.g, o.swing.strike()); else o.swing.start(); }
      if (b.dataset.owner === 'retry') { this.g.owner.restartHole(this.g); this.editor.focusHole(); this.onRetry(); }
      if (b.dataset.owner === 'aim') { const h = this.g.hole(this.g.owner.holeId); this.g.owner.aim = { x: h.cup.x + .5, y: h.cup.y + .5 }; this.g.owner.swing.cancel(); if (!this.g.owner.guided) this.frameShot(); }
      if (b.dataset.owner === 'next') { this.g.owner.next(this.g); this.editor.focusHole(); }
      // A practice round never changes whether time is held: a paused course stays paused afterwards.
      if (b.dataset.owner === 'stop') { this.g.owner.stop(this.g); this.ui.refresh(true); }
      this.update(0);
    };
  }
  /** Called when the player restarts a hole from the practice panel (the tutorial goes back to its aiming step). */
  onRetry: () => void = () => {};
  private flightWas = false;
  /**
   * Frame the shot at hand in a round of your own: the ball and where it is going (the aim, or the far end of what the club
   * can reach toward the pin), so both stay in the free area between the panels at a zoom where the ground can be read.
   */
  frameShot() {
    const o = this.g.owner, h = this.g.world.holes.find((x) => x.id === o.holeId);
    if (!o.active || !h) return;
    const cup = { x: h.cup.x + 0.5, y: h.cup.y + 0.5 };
    // the green stays in the frame for any shot that could reach it, whichever club is in hand (a wrong club must not hide it)
    const d = Math.hypot(cup.x - o.ball.x, cup.y - o.ball.y), reach = Math.max(o.reach(this.g), 17) + 3;
    const target = o.aim ?? (d > 30 ? { x: o.ball.x + ((cup.x - o.ball.x) * reach) / d, y: o.ball.y + ((cup.y - o.ball.y) * reach) / d } : cup);
    // fit both points in the free area between the panels, with room for the labels above them
    const ins = this.r.insets;
    const a = projectGround(o.ball.x * 32, o.ball.y * 32), b = projectGround(target.x * 32, target.y * 32);
    const freeW = Math.max(120, this.r.cw - ins.l - ins.r - 60), freeH = Math.max(120, this.r.ch - ins.t - ins.b - 70);
    const zoom = Math.max(0.3, Math.min(o.club === 'putter' && !o.guided ? 2.1 : 1.1, freeW / (Math.abs(a.x - b.x) + 60), freeH / (Math.abs(a.y - b.y) + 70)));
    this.r.focus((o.ball.x + target.x) / 2, (o.ball.y + target.y) / 2, zoom, this.g.world);
  }
  /** Bring the ball (in a round of your own) to the middle of the free map area. */
  toBall() {
    const o = this.g.owner;
    if (!o.active) { this.editor.focusHole(); return; }
    this.g.followGolfer = 0;
    this.r.focus(o.ball.x, o.ball.y, Math.max(this.r.cam.zoom, 0.8), this.g.world);
  }
  update(dt: number) {
    const g = this.g, o = g.owner;
    o.update(g, dt);
    // the camera follows the ball in flight, and makes sure it can be seen where it stopped
    if (o.active && o.flight) {
      const at = o.ballAt();
      if (!o.flight.putt) this.r.follow(at.x, at.y, dt, g.world);
      this.flightWas = true;
    } else if (o.active && this.flightWas) {
      // the ball has stopped: frame it with the next shot's direction
      this.flightWas = false;
      this.frameShot();
    }
    if (g.followGolfer) {
      const golfer = g.sim.golfers.find(x => x.id === g.followGolfer);
      if (golfer) this.r.follow(golfer.x, golfer.y, dt, g.world);
      else g.followGolfer = 0;
    }
    document.body.classList.toggle('owner-playing', o.active);
    document.body.classList.toggle('designing', g.designMode);
    this.controls.querySelector('[data-camera="design"]')!.textContent = g.designMode ? '✓ Designing · paused' : 'Design mode';
    // the map buttons only offer what exists: a clubhouse to go back to, a hole to find
    this.controls.querySelector<HTMLElement>('[data-camera="club"]')!.hidden = !g.world.clubhouse;
    this.controls.querySelector<HTMLElement>('[data-camera="home"]')!.hidden = !g.world.holes.some((h) => h.id === g.selectedHole);
    this.controls.querySelector<HTMLElement>('[data-camera="ball"]')!.hidden = !o.active;
    this.controls.querySelector<HTMLElement>('#golfBtn')!.hidden = o.active || !g.openHoles.length || !g.tutorial.done;
    this.syncEditing();
    this.hud.hidden = !o.active;
    this.hud.classList.toggle('round', o.active && !o.guided);
    if (o.active) {
      const hole = g.hole(o.holeId), diff = o.scores.reduce((s, x) => s + x.strokes - x.par, 0);
      const tap = coarse() ? 'Tap' : 'Click';
      const struggling = !o.completed && !o.flight && (o.strokes >= hole.par + 2 || (o.landing?.penalty ?? 0) > 0);
      const html = !o.guided ? this.roundHtml(tap) : `<div class="owner-top"><div><span class="eyebrow">${o.guided ? 'Your first round' : 'Practice round'}</span><h3>Hole ${hole.id} · ${escapeHtml(hole.name)}</h3></div>${o.guided ? '' : '<button class="btn" data-owner="stop">Finish</button>'}</div><div class="owner-stats"><span>Par <b>${hole.par}</b></span><span>Strokes <b>${o.strokes}</b></span><span>Total <b>${diff > 0 ? '+' : ''}${diff || 'E'}</b></span><span>Target <b>${o.aim ? `${Math.round(Math.min(o.distance, o.reach(g)) * 10)} yd` : '—'}</b></span></div><div class="owner-clubs">${FIRST_CLUBS.map(id => `<button class="${id === o.club ? 'on' : ''}" data-club="${id}">${CLUBS[id].name}<small>${Math.round((id === o.club ? o.reach(g) : CLUBS[id].reach) * 2) * 5} yd</small></button>`).join('')}</div><div class="swing-panel ${o.swing.active ? 'is-swinging' : ''}"><div class="swing-label"><span>${o.swing.active ? 'TIME YOUR STRIKE' : 'SWING TIMING'}</span><b id="swingQuality">${o.lastStrike || 'Aim · swing · strike'}</b></div><div class="swing-rail"><i class="swing-center"></i><i id="swingNeedle"></i></div>${o.guided ? '' : `<small>${o.swing.active ? `${tap} Strike when the marker crosses the centre line.` : `Start the swing, then ${tap.toLowerCase()} Strike as the marker crosses the centre.`}</small>`}</div>${o.guided ? '' : `<p>${!o.aim && !o.completed && !o.flight ? `${tap} the course to aim. The shot flies toward that spot, up to the club's range.` : o.message}</p>`}<div class="btnrow">${o.guided ? '' : '<button class="btn" data-owner="aim">Aim at pin</button>'}${struggling ? '<button class="btn" data-owner="retry">Retry hole</button>' : ''}${o.completed ? (o.guided ? '' : `<button class="btn primary" data-owner="next">${o.route.length ? 'Next hole →' : 'Save scorecard'}</button>`) : `<button class="btn primary" data-owner="hit" ${o.flight || !o.aim ? 'disabled' : ''}>${!o.aim ? 'Aim first' : o.swing.active ? 'Strike →' : 'Start swing →'}</button>`}</div>${o.scores.length ? `<div class="owner-scorecard">${o.scores.map(x => `<span>${x.hole}<b>${x.strokes}</b><small>par ${x.par}</small></span>`).join('')}</div>` : ''}`;
      if (html !== this.cache) { this.hud.innerHTML = html; this.cache = html; }
      const needle = this.hud.querySelector<HTMLElement>('#swingNeedle');
      if (needle) needle.style.left = `${o.swing.active ? (o.swing.offset + 1) * 50 : 50}%`;
      const quality = this.hud.querySelector<HTMLElement>('#swingQuality');
      if (quality && o.swing.active) quality.textContent = o.swing.quality > .88 ? 'Perfect window' : o.swing.quality > .6 ? 'Good contact' : 'Find the center';
    }
    // While a round is on, the free map area is between the header (and the coach) and the round panel. Other parts of the
    // interface reset the margins when they change, so they are set again here every frame, and the shot re-framed when they move.
    if (o.active) {
      const box = this.hud.getBoundingClientRect();
      const top = Math.max(document.getElementById('top')!.getBoundingClientRect().bottom, coachBottom()) + 12;
      const want = this.ui.landscape ? { l: this.ui.insets().l, r: this.r.cw - box.left + 10, t: top, b: 12 } : { l: 0, r: 0, t: top, b: this.r.ch - box.top + 12 };
      const cur = this.r.insets;
      if (Math.abs(cur.l - want.l) + Math.abs(cur.r - want.r) + Math.abs(cur.t - want.t) + Math.abs(cur.b - want.b) > 1) this.r.insets = want;
    }
    const layoutKey = `${o.active}:${o.guided ? '' : o.completed}:${o.holeId}:${this.r.cw}:${this.r.ch}:${this.hud.offsetHeight}:${Math.round(coachBottom())}`;
    if (layoutKey !== this.layoutKey) {
      const wasPlaying = this.layoutKey.startsWith('true'); this.layoutKey = layoutKey;
      if (o.active) this.frameShot();
      else if (wasPlaying) { this.ui.refresh(true); this.r.insets = this.ui.insets(); this.editor.focusHole(); }
    }
    this.miniTime += dt;
    if (this.miniTime > .5 || dt === 0) { this.miniTime = 0; this.drawMini(); }
  }
  /** The panel for a round of the player's own: hole and wind, clubs, shot shape, aim and swing. Kept low, so the hole stays in view. */
  private roundHtml(tap: string): string {
    const g = this.g, o = g.owner, hole = g.hole(o.holeId);
    if (o.summary) return roundCard(o.summary);
    const diff = o.scores.reduce((s, x) => s + x.strokes - x.par, 0), par = diff > 0 ? `+${diff}` : diff || 'E';
    const up = o.matchScore(), putt = o.club === 'putter', left = Math.hypot(hole.cup.x + 0.5 - o.ball.x, hole.cup.y + 0.5 - o.ball.y);
    const match = o.rival ? `<span class="gh-match ${up > 0 ? 'up' : up < 0 ? 'down' : ''}">${up === 0 ? 'All square' : up > 0 ? `${up} up` : `${-up} down`}</span>` : `<span class="gh-par">${par}</span>`;
    const head = `<div class="gh-top"><b class="gh-no">${hole.id}</b><div class="gh-name"><b>${escapeHtml(hole.name)}</b><small>Par ${hole.par}, ${o.completed ? `${o.strokes} strokes` : `shot ${o.strokes + (o.flight ? 0 : 1)}`}</small></div>${match}${windArrow(o.wind)}<button class="gh-x" data-owner="stop" aria-label="Finish the round">${o.scores.length ? 'Finish' : 'Leave'}</button></div>`;
    if (o.completed) {
      const s = o.scores[o.scores.length - 1];
      const d = s.strokes - s.par, name = s.strokes === 1 ? 'Hole in one!' : d <= -3 ? 'Albatross!' : d === -2 ? 'Eagle!' : d === -1 ? 'Birdie!' : d === 0 ? 'Par' : d === 1 ? 'Bogey' : d === 2 ? 'Double bogey' : `${s.strokes} strokes`;
      const vs = s.vs !== undefined && o.rival ? `<p>${escapeHtml(o.rival.name.split(' ')[0])} made ${s.vs}. ${s.strokes < s.vs ? 'Your hole.' : s.strokes > s.vs ? 'Their hole.' : 'Halved.'}</p>` : `<p>${s.strokes} on a par ${s.par}.</p>`;
      return `${head}<div class="gh-done ${d < 0 ? 'good' : ''}"><div><h3>${name}</h3>${vs}</div><button class="btn primary" data-owner="next">Next hole</button></div>`;
    }
    const busy = !!o.flight, dis = busy ? 'disabled' : '';
    const clubs = (Object.keys(CLUBS) as ClubId[]).map((id) => `<button class="${id === o.club ? 'on' : ''}" data-club="${id}" ${dis}>${CLUBS[id].name}<small>${id === 'putter' ? '120 ft' : `${Math.round(o.reach(g, id) * 2) * 5} yd`}</small></button>`).join('');
    const shapes = putt ? '' : `<div class="gh-shapes" role="group" aria-label="Shot shape">${(Object.keys(SHAPES) as ShapeId[]).map((id) => `<button class="${id === o.shape ? 'on' : ''}" data-shape="${id}" title="${SHAPES[id].tip}" ${dis}>${SHAPES[id].name}</button>`).join('')}</div>`;
    const note = busy ? o.message : putt ? `${Math.max(1, Math.round(left * 30))} ft. The arrows on the green point downhill.` : o.shape === 'straight' ? (o.shots ? o.message : `${Math.round(left * 10)} yd to the pin. ${tap} the course to aim.`) : SHAPES[o.shape].tip;
    const step = putt ? 1 : 1.5;
    return `${head}<div class="owner-clubs">${clubs}</div>${shapes}
      <p class="gh-note">${note}</p>
      <div class="gh-swing ${o.swing.active ? 'is-swinging' : ''}">
        <div class="gh-aim"><button data-turn="${-step}" aria-label="Aim left" ${dis}>◀</button><button data-push="${putt ? -1 : -1}" aria-label="Shorter" ${dis}>−</button><button data-push="1" aria-label="Longer" ${dis}>+</button><button data-turn="${step}" aria-label="Aim right" ${dis}>▶</button><button class="gh-pin" data-owner="aim" ${dis}>Pin</button></div>
        <div class="gh-meter"><div class="swing-rail" style="--win:${Math.round(o.window * 12)}%"><i class="swing-center"></i><i id="swingNeedle"></i></div><b id="swingQuality">${o.lastStrike || (o.swing.active ? '' : 'Start, then strike on the line')}</b></div>
        <button class="btn primary gh-hit" data-owner="hit" ${busy || !o.aim ? 'disabled' : ''}>${o.swing.active ? 'Strike' : putt ? 'Putt' : 'Swing'}</button>
      </div>`;
  }
  /** Undo/redo availability and the hole bar, rebuilt only when what they show changes. */
  private syncEditing() {
    const g = this.g, e = this.editor, p = e.proposal, u = g.canUndo;
    const key = `${!!p}|${u?.label}|${g.redoStack.length}`;
    if (key !== this.editKey) {
      this.editKey = key;
      const undo = this.editbtns.querySelector<HTMLButtonElement>('#undoBtn')!, redo = this.editbtns.querySelector<HTMLButtonElement>('#redoBtn')!;
      undo.disabled = !p && !u;
      undo.querySelector('span')!.textContent = p ? 'Discard' : 'Undo';
      undo.title = p ? 'Discard unbuilt changes' : u ? `Undo ${u.label}${u.cost ? ` (refunds ${fmtMoney(u.cost)})` : ''}` : 'Nothing to undo';
      redo.disabled = !!p || !g.redoStack.length;
      redo.title = g.redoStack.length ? `Redo ${g.redoStack[g.redoStack.length - 1].plan.label}` : 'Nothing to redo';
    }
    const h = g.world.holes.find(x => x.id === g.selectedHole);
    if (!h) {
      if (this.barKey !== 'none') { this.barKey = 'none'; this.holebar.innerHTML = ''; }
      return;
    }
    const st = this.ui.holeState(h), bkey = `${h.id}|${h.name}|${h.par}|${holeYards(h)}|${st.cls}|${st.text}`;
    if (bkey === this.barKey) return;
    this.barKey = bkey;
    this.holebar.innerHTML = `<button class="hb-step" data-hb="prev" aria-label="Previous hole">‹</button><button class="hb-main" data-hb="open" aria-label="Open the Holes panel"><span class="hb-name"><b>${h.id} · ${escapeHtml(h.name)}</b><small><i class="hb-dot ${st.cls}"></i>${st.cls === 'open' ? 'Open' : st.cls === 'ready' ? 'Ready' : st.text} · Par ${h.par} · ${holeYards(h)} yd</small></span></button><button class="hb-step" data-hb="next" aria-label="Next hole">›</button>`;
  }
  /** Centre the view on the clubhouse (or the middle of the property before it is placed). */
  toClubhouse() {
    const w = this.g.world, c = w.clubhouse;
    this.r.insets = this.ui.insets();
    this.r.focus(c ? c.x + CLUB_W / 2 : w.w / 2, c ? c.y + CLUB_H / 2 : w.h / 2, Math.max(this.r.cam.zoom, 0.7), w);
  }
  private miniBase = document.createElement('canvas');
  private miniVersion = -1;
  private miniAt = 0;
  private drawMini() {
    const c = this.mini.getContext('2d')!, w = this.g.world, sx = this.mini.width / w.w, sy = this.mini.height / w.h;
    // The terrain layer is cached and only rebuilt when the ground changes, at most a couple of times a second.
    const now = performance.now();
    if (this.miniVersion !== w.version && now - this.miniAt > 400 || this.miniBase.width !== w.w) {
      this.miniVersion = w.version; this.miniAt = now;
      if (this.miniBase.width !== w.w) { this.miniBase.width = w.w; this.miniBase.height = w.h; }
      const bc = this.miniBase.getContext('2d')!, img = bc.createImageData(w.w, w.h);
      const palette = [[94, 120, 80], [155, 181, 104], [194, 214, 141], [197, 205, 132], [232, 214, 162], [95, 156, 167], [193, 181, 149], [237, 225, 201], [150, 112, 72]];
      for (let i = 0; i < w.terrain.length; i++) {
        const col = w.tree[i] ? [43, 80, 61] : palette[w.terrain[i]];
        img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255;
      }
      bc.putImageData(img, 0, 0);
    }
    c.imageSmoothingEnabled = false;
    c.drawImage(this.miniBase, 0, 0, this.mini.width, this.mini.height);
    if (w.clubhouse) { c.fillStyle = '#f4e9ce'; c.strokeStyle = '#102238'; c.lineWidth = 1.5; c.beginPath(); c.rect(w.clubhouse.x * sx - 2, w.clubhouse.y * sy - 2, CLUB_W * sx + 4, CLUB_H * sy + 4); c.fill(); c.stroke(); }
    for (const h of w.holes) {
      c.fillStyle = h.open ? '#fff5d4' : '#f0a16b'; c.strokeStyle = '#102238'; c.lineWidth = 1; c.beginPath(); c.arc((h.cup.x + .5) * sx, (h.cup.y + .5) * sy, 3, 0, Math.PI * 2); c.fill(); c.stroke();
    }
    for (const x of this.g.sim.golfers) { c.fillStyle = '#f8e3b0'; c.fillRect(x.x * sx - 1, x.y * sy - 1, 3, 3); }
    // land the club does not own yet is shaded, and the landmarks out there are marked
    const cols = parcelCols(w), pw = CFG.land.pw * sx, ph = CFG.land.ph * sy;
    c.fillStyle = 'rgba(20,30,24,.35)';
    w.parcels.forEach((o, i) => { if (!o) c.fillRect((i % cols) * pw, Math.floor(i / cols) * ph, pw, ph); });
    c.font = 'bold 9px system-ui'; c.textAlign = 'center';
    for (const s of landmarksOf(w)) { c.fillStyle = '#fff3c4'; c.beginPath(); c.arc(s.x * sx, s.y * sy, 3, 0, Math.PI * 2); c.fill(); c.fillStyle = '#fff'; c.fillText(s.name, s.x * sx, s.y * sy - 5); }
    // the ball in a practice round
    const o = this.g.owner;
    if (o.active) { c.fillStyle = '#ffffff'; c.strokeStyle = '#102238'; c.beginPath(); c.arc(o.ball.x * sx, o.ball.y * sy, 3.5, 0, Math.PI * 2); c.fill(); c.stroke(); }
    const corners = [[0, 0], [this.r.cw, 0], [this.r.cw, this.r.ch], [0, this.r.ch]].map(([x, y]) => this.r.toWorld(x, y));
    c.strokeStyle = '#ffffff'; c.lineWidth = 2; c.beginPath(); corners.forEach((p, i) => i ? c.lineTo(p.x * sx, p.y * sy) : c.moveTo(p.x * sx, p.y * sy)); c.closePath(); c.stroke();
  }
}
