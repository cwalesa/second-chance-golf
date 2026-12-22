import { Game } from './game';
import { TUTORIAL_VERSION } from './tutorial-state';
import { CFG } from './config';
import { World, computeZones } from './terrain';
import { createWilderness } from './wilderness';
import { Rng } from './rng';
import { noUpgrades } from './economy';
import { REGIONS } from './progression';
import { CHAIN, CHAIN_MOVED, CHAIN_V1, regionComplete } from './campaign';
import { ITEMS } from './items';
import { defaultLogo } from './logo';
import { loadRequests } from './requests';
import { reserveLots } from './lots';
import { loadFacilities } from './facilities';
import { loadRegulars } from './regulars';
import { loadCalendar } from './calendar';
import { loadDecisions } from './decisions';
import { computeIdentity } from './identity';
import { snapshotFor } from './returns';
import { isDifficulty } from './rules';
import { challengeById } from './challenges';

const KEY = 'second-chance-golf.save.v2';
const VERSION = 2;
/**
 * Content revision inside the version-2 format. Rev 3 adds the facilities, regulars, calendar, decisions, prestige,
 * course setup, per-hole play logs and goals tracked one by one. Older saves (no rev) load with safe defaults for all of
 * these and their goal position converted; nothing they already had is changed.
 */
export const SAVE_REV = 3;
const BACKUP_KEY = KEY + '.backup';
export interface LoadedSave { game: Game; savedAt: number; recovered?: boolean; }

export function serialize(g: Game): string {
  const w = g.world;
  return JSON.stringify({
    v: VERSION,
    rev: SAVE_REV,
    savedAt: Date.now(),
    fac: g.fac,
    regulars: g.regulars,
    calendar: g.calendar,
    decisions: g.decisions,
    prestige: g.prestige,
    setup: g.setup,
    difficulty: g.difficulty,
    sandbox: g.sandbox,
    challenge: g.challenge,
    seen: snapshotFor(g),
    campaign: g.campaign,
    daily: g.daily,
    practice: g.practice,
    tutorial: g.tutorial,
    firstRound: g.firstRound,
    experience: g.experience,
    preferences: g.preferences,
    pendingRecap: g.pendingRecap,
    staff: g.staff,
    members: g.members,
    ownerRecords: g.ownerRecords,
    stormDamage: g.stormDamage,
    requests: g.requests,
    fallen: g.fallen,
    region: g.region,
    name: g.name,
    logo: g.logo,
    world: {
      // rev 3: the ground is run-length encoded and condition stored as one character per tile (0 to 100), which keeps a
      // 480 x 320 map to a fraction of what plain arrays took. Older saves with plain strings and arrays still load.
      terrainRle: rle(Array.from(w.terrain).join('')),
      treeRle: rle(Array.from(w.tree).join('')),
      condQ: condChars(w.cond),
      holes: w.holes,
      parcels: Array.from(w.parcels),
      clubhouse: w.clubhouse,
      clubFlip: !!w.clubFlip,
      gate: w.gate,
      landSeed: w.landSeed,
      items: w.items ?? [],
      lots: w.lots ?? {},
      w: w.w,
      h: w.h,
    },
    cash: g.cash,
    cartFee: g.cartFee,
    fleet: g.fleet,
    bookings: g.bookings,
    eventFees: g.eventFees,
    lastEvent: g.lastEvent,
    activeEvent: g.activeEvent,
    sim: { golfers: g.sim.golfers.map(x => ({ ...x, said: [...x.said] })), queues: [...g.sim.queues], tee: [...g.sim.tee], now: g.sim.now, nextId: g.sim.nextId },
    day: g.day,
    clock: g.clock,
    total: g.total,
    fees: g.fees,
    clubLevel: g.clubLevel,
    stats: g.stats,
    upgrades: g.upgrades,
    goals: g.goals,
    today: g.today,
    days: g.days,
    log: g.log,
    recent: g.recent,
    rng: g.rng.state,
    lastHour: g.lastHour,
    settings: { ...g.settings },
    selectedHole: g.selectedHole,
  });
}

/** Run-length encoding for long strings of repeated characters: each run is the character and its length in base 36, then a dot. */
export function rle(str: string): string {
  let out = '';
  for (let i = 0; i < str.length;) {
    let j = i + 1;
    while (j < str.length && str[j] === str[i]) j++;
    out += str[i] + (j - i).toString(36) + '.';
    i = j;
  }
  return out;
}
export function unrle(code: string): string | null {
  const parts: string[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const dot = code.indexOf('.', i + 1);
    if (dot < 0) return null;
    const n = parseInt(code.slice(i + 1, dot), 36);
    if (!Number.isFinite(n) || n < 1) return null;
    parts.push(ch.repeat(n));
    i = dot + 1;
  }
  return parts.join('');
}
/** Condition as one character per tile: code 40 + the rounded value, so every tile is a plain printable character. */
const condChars = (cond: Float32Array) => { let s = ''; const CH = 8192; for (let i = 0; i < cond.length; i += CH) s += String.fromCharCode(...Array.from(cond.subarray(i, i + CH), (c) => 40 + Math.max(0, Math.min(100, Math.round(c))))); return s; };
/** The saved ground in either format, as the plain digit strings and condition array the loader checks. */
function groundOf(world: Record<string, unknown>): { terrain: string; tree: string; cond: number[] } | null {
  const terrain = typeof world.terrain === 'string' ? world.terrain : typeof world.terrainRle === 'string' ? unrle(world.terrainRle) : null;
  const tree = typeof world.tree === 'string' ? world.tree : typeof world.treeRle === 'string' ? unrle(world.treeRle) : null;
  let cond: number[] | null = null;
  if (Array.isArray(world.cond)) cond = world.cond as number[];
  else if (typeof world.condQ === 'string') { const q = world.condQ; cond = new Array(q.length); for (let i = 0; i < q.length; i++) cond[i] = q.charCodeAt(i) - 40; }
  return terrain && tree && cond ? { terrain, tree, cond } : null;
}

export function deserialize(text: string): LoadedSave | null {
  try {
    const d = JSON.parse(text);
    if (d && d.world) { const gr = groundOf(d.world); if (gr) { d.world.terrain = gr.terrain; d.world.tree = gr.tree; d.world.cond = gr.cond; } }
    if (d.v !== VERSION || !REGIONS[d.region as keyof typeof REGIONS]) return null;
    if (!Number.isFinite(d.cash) || !Number.isInteger(d.day) || d.day < 1 || !Number.isFinite(d.clock) || d.clock < 0 || !Number.isFinite(d.total) || d.total < 0) return null;
    if (!d.world || typeof d.world.terrain !== 'string' || typeof d.world.tree !== 'string' || !Array.isArray(d.world.cond) || !Array.isArray(d.world.parcels)) return null;
    if (!/^[0-8]+$/.test(d.world.terrain) || !/^[01]+$/.test(d.world.tree) || d.world.cond.some((v: number) => !Number.isFinite(v) || v < 0 || v > 100)) return null;
    if (!Array.isArray(d.days) || !Array.isArray(d.log) || !Array.isArray(d.recent) || !d.today) return null;
    if (d.campaign && (!Number.isInteger(d.campaign.stage) || d.campaign.stage < 0 || !Array.isArray(d.campaign.claimed) || !Array.isArray(d.campaign.completed))) return null;
    if (d.experience && (!Number.isFinite(d.experience.xp) || d.experience.xp < 0 || !Array.isArray(d.experience.earned) || !Array.isArray(d.experience.archives))) return null;
    if (!d.world.gate || !Number.isInteger(d.world.landSeed) || d.world.landSeed < 1) return null; // saves from before the blank-canvas start have no land to rebuild
    // Maps used to be 120x80. Saves that predate the bigger map carry no size, so infer it from their length and keep playing them at that size.
    const dims = Number.isInteger(d.world.w) && Number.isInteger(d.world.h) ? { w: d.world.w, h: d.world.h } : d.world.terrain.length === 9600 ? { w: 120, h: 80 } : { w: CFG.grid.w, h: CFG.grid.h };
    if (dims.w < 20 || dims.h < 20 || dims.w > 1000 || dims.h > 1000 || dims.w * dims.h !== d.world.terrain.length) return null;
    const base = createWilderness(d.world.landSeed, d.region, dims);
    const n = base.terrain.length;
    if (d.world.terrain.length !== n || d.world.tree.length !== n || d.world.cond.length !== n || d.world.parcels.length !== base.parcels.length) return null;
    const world: World = { ...base, terrain: new Uint8Array(n), tree: new Uint8Array(n), cond: new Float32Array(n), holes: d.world.holes, zone: new Uint8Array(n), parcels: Uint8Array.from(d.world.parcels) };
    for (let i = 0; i < n; i++) {
      world.terrain[i] = d.world.terrain.charCodeAt(i) - 48;
      world.tree[i] = d.world.tree.charCodeAt(i) - 48;
      world.cond[i] = d.world.cond[i];
    }
    if (!Array.isArray(world.holes)) return null;
    const okPt = (p: { x: number; y: number } | null | undefined) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x < base.w && p.y < base.h;
    if (d.world.clubhouse !== null && !okPt(d.world.clubhouse)) return null;
    if (!okPt(d.world.gate)) return null;
    world.clubhouse = d.world.clubhouse ? { x: d.world.clubhouse.x, y: d.world.clubhouse.y } : null;
    world.clubFlip = d.world.clubFlip === true;
    world.gate = { x: d.world.gate.x, y: d.world.gate.y };
    world.landSeed = d.world.landSeed;
    world.items = Array.isArray(d.world.items)
      ? d.world.items.filter((it: { x: number; y: number; k: string }) => it && Number.isInteger(it.x) && Number.isInteger(it.y) && it.x >= 0 && it.y >= 0 && it.x < base.w && it.y < base.h && it.k in ITEMS)
      : [];
    const okLot = (p: { x: number; y: number } | undefined) => !!p && Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < base.w && p.y < base.h;
    world.lots = {};
    if (d.world.lots && typeof d.world.lots === 'object') for (const k of ['puttingGreen', 'range'] as const) if (okLot(d.world.lots[k])) world.lots[k] = { x: d.world.lots[k].x, y: d.world.lots[k].y };
    const seen = new Set<number>();
    for (const h of world.holes) {
      if (!Number.isInteger(h.id) || h.id < 1 || h.id > 255 || seen.has(h.id) || typeof h.name !== 'string' || ![3, 4, 5].includes(h.par)) return null;
      seen.add(h.id);
      if (h.fw !== undefined && !(Number.isFinite(h.fw) && h.fw >= 1 && h.fw <= 5)) delete h.fw;
      for (const p of [h.tee, h.cup, h.bend, ...(Array.isArray(h.bends) ? h.bends : [])]) if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x >= base.w || p.y >= base.h) return null;
    }
    computeZones(world);
    world.version = 2;
    const g = new Game(world);
    if (d.experience) g.experience = { ...g.experience, ...d.experience, site: { ...g.experience.site, ...d.experience.site } };
    g.preferences = { ...g.preferences, ...(d.preferences ?? {}) };
    g.pendingRecap = d.pendingRecap ?? null;
    g.campaign = { ...g.campaign, ...(d.campaign ?? {}) };
    g.practice = d.practice === true;
    if (d.daily && typeof d.daily.date === 'string' && Array.isArray(d.daily.challenges)) g.daily = { ...g.daily, ...d.daily };
    if (d.campaign?.step === undefined) { g.campaign.done = Array.isArray(d.campaign?.done) ? d.campaign.done : []; g.catchUpGoals(); }
    else {
      // find the saved goal in the current chain; saves from before ids were stored used the first chain's order
      const saved = d.campaign.goalId ?? CHAIN_V1[d.campaign.step] ?? 'done';
      const id = CHAIN_MOVED[saved] ?? saved;
      const at = CHAIN.findIndex((c) => c.id === id);
      g.campaign.step = at >= 0 ? at : CHAIN.length;
      g.campaign.goalId = id;
      // goals are now tracked one by one: a save from the chain had reached everything before its position
      if (!Array.isArray(d.campaign.done)) g.campaign.done = CHAIN.slice(0, g.campaign.step).map((c) => c.id);
      else g.campaign.done = d.campaign.done.filter((x: unknown) => typeof x === 'string');
      // goals added before this point that the course has already met are skipped, unpaid
      g.catchUpGoals();
    }
    // Saves from before the walkthrough existed already know the controls.
    g.tutorial = d.tutorial && Number.isInteger(d.tutorial.step) ? { step: Math.max(0, d.tutorial.step), done: !!d.tutorial.done, v: d.tutorial.v } : { step: 0, done: true };
    // The guided tutorial (v2) runs on the player's own course. Any older walkthrough ran on the practice course,
    // so a real course saved by an older version is past it and its step numbers mean nothing now.
    if (g.tutorial.v !== TUTORIAL_VERSION && !g.practice) g.tutorial = { step: 0, done: true, v: TUTORIAL_VERSION };
    else if (g.tutorial.v !== TUTORIAL_VERSION) g.tutorial.step = 0;
    // The first-round payoff: kept as saved. A course from before it existed that has already seen rounds has had its first one.
    const fr = d.firstRound;
    g.firstRound = fr && typeof fr.done === 'boolean'
      ? { done: fr.done, shown: !!fr.shown, result: fr.result && typeof fr.result.name === 'string' ? fr.result : null }
      : { done: (d.stats?.rounds ?? 0) > 0, shown: (d.stats?.rounds ?? 0) > 0, result: null };
    g.staff = { ...g.staff, ...(d.staff ?? {}) };
    g.members = Array.isArray(d.members) ? d.members : [];
    g.ownerRecords = Array.isArray(d.ownerRecords) ? d.ownerRecords : [];
    // what a storm left behind, so its repair prompts are still there after the game is closed and reopened
    g.stormDamage = d.stormDamage === true;
    g.requests = loadRequests(d.requests);
    // rev 3: everything below defaults safely when an older save does not have it
    g.fac = loadFacilities(d.fac);
    g.regulars = loadRegulars(d.regulars);
    g.calendar = loadCalendar(d.calendar);
    g.decisions = loadDecisions(d.decisions);
    g.prestige = Number.isFinite(d.prestige) ? Math.max(0, Math.min(100, d.prestige)) : 0;
    g.setup = d.setup === 'forgiving' || d.setup === 'championship' ? d.setup : 'standard';
    if (isDifficulty(d.difficulty)) g.difficulty = d.difficulty;
    g.sandbox = d.sandbox === true;
    g.challenge = d.challenge && typeof d.challenge.id === 'string' && challengeById(d.challenge.id) ? { id: d.challenge.id, over: !!d.challenge.over, medal: Number(d.challenge.medal) || 0, result: Number(d.challenge.result) || 0, best: !!d.challenge.best } : null;
    g.seen = d.seen && Number.isInteger(d.seen.day) ? d.seen : null;
    for (const h of world.holes) { if (h.log && !Array.isArray(h.log)) delete h.log; if (h.reno && !h.reno.before) delete h.reno; }
    g.fallen = Array.isArray(d.fallen) ? d.fallen.filter((f: { hole?: unknown; tiles?: unknown }) => Number.isInteger(f?.hole) && Array.isArray(f?.tiles) && (f.tiles as unknown[]).every((i) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < n)) : [];
    g.region = d.region;
    g.name = d.name ?? g.name;
    g.logo = d.logo ?? defaultLogo();
    g.rng = new Rng(d.rng);
    g.sim.rng = g.rng;
    g.cash = d.cash;
    g.cartFee = d.cartFee ?? g.cartFee;
    g.bookings = Array.isArray(d.bookings) ? d.bookings : [];
    g.eventFees = { ...g.eventFees, ...(d.eventFees ?? {}) };
    g.lastEvent = d.lastEvent ?? null;
    g.activeEvent = d.activeEvent ?? null;
    if (d.sim) {
      g.sim.golfers = d.sim.golfers.map((x: { said: string[] }) => ({ ...x, said: new Set(x.said) }));
      g.sim.queues = new Map(d.sim.queues);
      g.sim.tee = new Map(d.sim.tee);
      g.sim.nextId = d.sim.nextId;
    }
    g.day = d.day;
    g.clock = d.clock;
    g.total = d.total;
    g.fees = { ...g.fees, ...(d.fees ?? {}) };
    g.clubLevel = d.clubLevel ?? 0;
    g.stats = { ...g.stats, ...(d.stats ?? {}) };
    g.upgrades = { ...noUpgrades(), ...d.upgrades };
    g.fleet = Number.isInteger(d.fleet) ? Math.max(0, Math.min(16, d.fleet)) : g.upgrades.carts ? 6 : 0;
    // keep goal list in step with the current definitions
    const saved = new Map<string, boolean>((d.goals ?? []).map((x: { id: string; done: boolean }) => [x.id, x.done]));
    g.goals = g.goals.map((x) => ({ id: x.id, done: saved.get(x.id) ?? false }));
    g.today = d.today;
    g.days = d.days;
    g.log = d.log;
    g.recent = d.recent;
    g.lastHour = d.lastHour;
    g.settings = { ...g.settings, ...d.settings };
    // Saves from before time could be held had one speed setting: 0 meant paused, and every course was already open.
    if (typeof d.settings?.paused !== 'boolean') g.settings.paused = !(g.settings.speed > 0);
    if (typeof d.settings?.open !== 'boolean') g.settings.open = true;
    if (!(g.settings.speed > 0)) g.settings.speed = 1;
    if (!g.world.clubhouse) g.settings.open = false;
    g.selectedHole = d.selectedHole ?? world.holes[0]?.id ?? 0;
    g.sim.now = d.sim?.now ?? g.total;
    g.applyRegion();
    g.identity = computeIdentity(g);
    // a putting green or range owned before they could be placed now stands beside the clubhouse
    reserveLots(g.world); // courses from before lots existed get theirs now
    g.placeOwnedAmenities();
    return { game: g, savedAt: d.savedAt ?? Date.now() };
  } catch {
    return null;
  }
}

function looksValid(text: string): boolean {
  try { const d = JSON.parse(text); return !!d && typeof d === 'object' && d.v === VERSION && !!d.world && Array.isArray(d.world.holes); } catch { return false; }
}
function keepBackup() {
  const previous = localStorage.getItem(KEY);
  // The previous save was written by this game moments ago, so a cheap shape check is enough: rebuilding the whole game from it
  // (the old check) froze the page for over a tenth of a second on every autosave.
  if (previous && looksValid(previous)) {
    try { localStorage.setItem(BACKUP_KEY, previous); } catch { /* Backup space must not prevent a primary save. */ }
  }
}
/** Regions where a full eighteen has been opened. Kept apart from the course save, so starting a new course does not forget them. */
const REGIONS_KEY = 'second-chance-golf.regions-done';
export function regionsDone(): string[] {
  try { const a = JSON.parse(localStorage.getItem(REGIONS_KEY) ?? '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
function markRegionDone(region: string) {
  try { const a = regionsDone(); if (!a.includes(region)) localStorage.setItem(REGIONS_KEY, JSON.stringify([...a, region])); } catch { /* No storage available. */ }
}
export function saveGame(g: Game): boolean {
  if (regionComplete(g) && !g.practice && !g.sandbox && !g.challenge) markRegionDone(g.region);
  try {
    const next = serialize(g);
    keepBackup();
    localStorage.setItem(KEY, next);
    return true;
  } catch { return false; }
}
export function loadGame(): LoadedSave | null {
  try {
    const current = localStorage.getItem(KEY);
    const loaded = current ? deserialize(current) : null;
    if (loaded) return loaded;
    const backup = localStorage.getItem(BACKUP_KEY);
    const recovered = backup ? deserialize(backup) : null;
    return recovered ? { ...recovered, recovered: true } : null;
  } catch { return null; }
}
const PARKED_KEY = KEY + '.parked';
export const PRACTICED_KEY = 'second-chance-golf.practiced';
/** Put the current course aside (for a replay of the practice course). */
export function parkSave(g: Game) {
  try { localStorage.setItem(PARKED_KEY, serialize(g)); localStorage.removeItem(KEY); localStorage.removeItem(BACKUP_KEY); } catch { /* No storage available. */ }
}
/** Bring a parked course back; false if there was none. */
export function restoreParked(): boolean {
  try {
    const parked = localStorage.getItem(PARKED_KEY);
    if (!parked) return false;
    localStorage.setItem(KEY, parked);
    localStorage.removeItem(PARKED_KEY);
    localStorage.removeItem(BACKUP_KEY);
    return true;
  } catch { return false; }
}
export function clearSave() {
  try { localStorage.removeItem(KEY); localStorage.removeItem(BACKUP_KEY); } catch { /* No storage available. */ }
}
/** Reject malformed imports before touching either copy of the current game. */
export function importSave(text: string): boolean {
  if (!deserialize(text)) return false;
  try { keepBackup(); localStorage.setItem(KEY, text); return true; } catch { return false; }
}
