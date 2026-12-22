// Challenges: short games with a fixed start, one aim and a deadline, each worth a bronze, silver or gold medal. They run in their
// own save slot, so a club is never touched. The course of the week is made the same way from the calendar week, so there is a new
// one every Monday and everybody who plays that week gets the same land and the same terms.
import type { Game, NewGameOptions } from './game';
import type { RegionId } from './progression';
import { REGION_IDS } from './progression';
import { hash2, holeCondition, T } from './terrain';
import { autoCourse, placeNear } from './layout';
import { profile, saveProfile } from './profile';

export type MetricId = 'profit' | 'members' | 'satisfaction' | 'days' | 'quality' | 'prestige' | 'round' | 'stars';
export interface ChallengeDef {
  id: string;
  title: string;
  region: RegionId;
  /** What this is, in a sentence or two. */
  story: string;
  /** The aim, as an instruction. */
  aim: string;
  /** The terms, as short lines. */
  terms: string[];
  metric: MetricId;
  /** Bronze, silver and gold marks. For 'days' and 'round' lower is better. */
  marks: [number, number, number];
  /** The last day; the challenge is judged when it closes. */
  days: number;
  seed: number;
  startDay?: number;
  /** For 'days': what has to be true to stop the clock. */
  done?(g: Game): boolean;
  /** Which holes may open, when that is part of the terms: a reason it cannot, or null. */
  holeRule?(par: number): string | null;
  /** Bad weather comes round every few days. */
  stormy?: boolean;
  setup(g: Game): void;
}
export interface ChallengeState { id: string; over: boolean; medal: number; result: number; best: boolean }

const course = (pars: number[], seed: number, cash: number, club = 0) => (g: Game) => {
  autoCourse(g, pars, seed);
  g.clubLevel = club;
  g.cash = cash;
  g.settings.paused = true; g.settings.open = false;
  g.undoStack = []; g.redoStack = [];
};

export const CHALLENGES: ChallengeDef[] = [
  { id: 'shoestring', title: 'On a Shoestring', region: 'plains', seed: 4471, days: 8,
    story: 'Cheap prairie, a tin shack and barely enough in the tin to build a second hole.',
    aim: 'Earn as much operating profit as you can by the close of day 8.', terms: ['Starts with $6,000 and one hole', '8 days'],
    metric: 'profit', marks: [4000, 6500, 9000], setup: (g) => { g.setUpNewCourse(); g.cash = 6000; } },
  { id: 'captains-card', title: "The Captain's Card", region: 'coast', seed: 90210, days: 99,
    story: 'Six holes along the shore and one card in your pocket. Never mind the books: just play.',
    aim: 'Play one full round. Lowest score to par wins.', terms: ['One round, six holes', 'The wind is real'],
    metric: 'round', marks: [6, 2, -1], setup: (g) => { course([4, 3, 4, 5, 3, 4], 5, 20000, 1)(g); } },
  { id: 'short-course', title: 'Small but Perfect', region: 'parkland', seed: 7313, days: 10,
    story: 'The council will allow a course here, provided nobody hits a driver.',
    aim: 'Earn the most operating profit by day 10 using par 3 holes only.', terms: ['Only par 3 holes can open', 'Starts with $9,000', '10 days'],
    metric: 'profit', marks: [6000, 9500, 13500], holeRule: (p) => (p === 3 ? null : 'Only par 3 holes can open in this challenge.'),
    setup: (g) => { course([3], 3, 9000)(g); } },
  { id: 'nine-by-autumn', title: 'Nine by Autumn', region: 'parkland', seed: 52817, days: 20,
    story: 'You told the paper there would be nine holes before the leaves turned. The paper printed it.',
    aim: 'Open 9 holes in as few days as you can.', terms: ['Starts with a clubhouse and $9,000', '20 days at most'],
    metric: 'days', marks: [15, 11, 8], done: (g) => g.openHoles.length >= 9, setup: (g) => { g.setUpNewCourse(); g.clubLevel = 1; g.cash = 9000; } },
  { id: 'members-only', title: 'Members Only', region: 'parkland', seed: 33190, days: 12,
    story: 'Six good holes, and nobody who calls them home.',
    aim: 'Win as many members as you can by the close of day 12.', terms: ['Six holes standing', 'Starts with $8,000', '12 days'],
    metric: 'members', marks: [8, 14, 20], setup: course([4, 3, 5, 4, 3, 4], 11, 8000, 1) },
  { id: 'storm-season', title: 'Storm Season', region: 'coast', seed: 61803, days: 11,
    story: 'The forecast is bad, the one after it is worse, and there are guests on the first tee.',
    aim: 'Keep the highest average guest satisfaction through day 11.', terms: ['Six holes standing', 'A storm every third day', 'Starts with $7,000'],
    metric: 'satisfaction', marks: [66, 74, 81], stormy: true, setup: course([3, 4, 4, 5, 3, 4], 9, 7000, 1) },
  { id: 'white-winter', title: 'White Winter', region: 'mountain', seed: 27182, days: 20, startDay: 13,
    story: 'The snow is down, the tee sheet is empty, and the bills have not noticed.',
    aim: 'Finish with the most operating profit from the start of winter to the end of spring.', terms: ['Starts on the first day of winter', 'Four holes, $4,000', '8 days'],
    metric: 'profit', marks: [500, 3000, 6000], setup: course([4, 3, 5, 4], 4, 4000, 1) },
  { id: 'the-architect', title: 'The Architect', region: 'coast', seed: 31415, days: 3,
    story: 'A blank stretch of coast, a fair budget, and a jury that has seen everything.',
    aim: 'Open at least 4 holes. The average hole quality at the close of day 3 is your score.', terms: ['Starts with $30,000', 'No hole to begin with but your own', '3 days'],
    metric: 'quality', marks: [62, 70, 78], setup: (g) => { g.setUpNewCourse(); g.cash = 30000; } },
  { id: 'gone-to-seed', title: 'Gone to Seed', region: 'parkland', seed: 14142, days: 14,
    story: 'Seven holes nobody has mown since the old owner left. Somewhere under there is a golf course.',
    aim: 'Reach a 2.5-star rating in as few days as you can.', terms: ['Seven ruined holes', 'Starts with $6,000', '14 days at most'],
    metric: 'days', marks: [12, 8, 5], done: (g) => g.stars >= 2.5,
    setup: (g) => { course([4, 3, 4, 5, 3, 4, 4], 6, 6000, 1)(g); const w = g.world; for (let i = 0; i < w.terrain.length; i++) if (w.zone[i]) { const t = w.terrain[i]; if (t === T.FAIRWAY || t === T.GREEN || t === T.TEE) w.cond[i] = 14 + hash2(i % w.w, Math.floor(i / w.w), 91) * 26; } w.version++; } },
  { id: 'desert-bloom', title: 'Desert Bloom', region: 'desert', seed: 16180, days: 16, startDay: 1,
    story: 'Turf where turf has no business being, for golfers who will pay anything to stand on it.',
    aim: 'Earn the most operating profit by the close of day 16.', terms: ['Starts with one hole and $12,000', 'Costly upkeep, high fees', '16 days'],
    metric: 'profit', marks: [9000, 16000, 24000], setup: (g) => { g.setUpNewCourse(); g.cash = 12000; } },
  { id: 'name-in-lights', title: 'Name in Lights', region: 'plains', seed: 17320, days: 16,
    story: 'Nine holes and a tournament center with the paint still wet. Now make somebody come.',
    aim: 'Build the most prestige you can by the close of day 16. Tournaments and matches both count.', terms: ['Nine holes and a tournament center', 'Starts with $15,000', '16 days'],
    metric: 'prestige', marks: [12, 24, 38], setup: (g) => { course([4, 3, 5, 4, 3, 4, 5, 3, 4], 8, 15000, 2)(g); const c = g.cash; g.cash = 99999; placeNear(g, 'tourney'); g.cash = c; } },
];

/** Monday of the week a date falls in, as yyyy-mm-dd: the name of that week's course. */
export function weekOf(d = new Date()): string {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}-${String(m.getDate()).padStart(2, '0')}`;
}
const WEEK_KINDS: { metric: MetricId; title: string; aim: string; days: number; marks(r: RegionId): [number, number, number] }[] = [
  { metric: 'profit', title: 'The Books', aim: 'Earn the most operating profit by the close of day 8.', days: 8, marks: (r) => { const k = r === 'mountain' ? 0.75 : r === 'desert' ? 0.8 : 1; return [Math.round(7000 * k / 500) * 500, Math.round(11000 * k / 500) * 500, Math.round(15000 * k / 500) * 500]; } },
  { metric: 'members', title: 'Full House', aim: 'Win as many members as you can by the close of day 9.', days: 9, marks: () => [6, 11, 16] },
  { metric: 'satisfaction', title: 'Happy Golfers', aim: 'Keep the highest average guest satisfaction through day 7.', days: 7, marks: () => [72, 79, 85] },
  { metric: 'round', title: 'One Round', aim: 'Play one full round. Lowest score to par wins.', days: 99, marks: () => [6, 2, -1] },
];
/** The challenge for a week: land, region, starting course and aim all follow from its date. */
export function weeklyChallenge(week = weekOf()): ChallengeDef {
  const n = Number(week.replace(/-/g, ''));
  const h = (k: number) => hash2(n % 10007, k, 5021);
  const region = REGION_IDS[Math.floor(h(1) * REGION_IDS.length)], kind = WEEK_KINDS[Math.floor(h(2) * WEEK_KINDS.length)];
  const holes = 4 + Math.floor(h(3) * 3), pars = Array.from({ length: holes }, (_, i) => [4, 3, 5, 4, 3, 4][(i + Math.floor(h(4) * 6)) % 6]);
  return { id: `week-${week}`, title: `Course of the Week: ${kind.title}`, region, seed: Math.floor(h(5) * 900000) + 1000, days: kind.days, metric: kind.metric, marks: kind.marks(region), aim: kind.aim,
    story: 'New land and new terms every Monday, the same for everyone who plays.', terms: [`${holes} holes standing`, 'Starts with $9,000', ...(kind.metric === 'round' ? ['One round'] : [`${kind.days} days`])], setup: course(pars, Math.floor(h(6) * 50) + 1, 9000, 1) };
}
export const challengeById = (id: string): ChallengeDef | null => (id.startsWith('week-') ? weeklyChallenge(id.slice(5)) : CHALLENGES.find((c) => c.id === id) ?? null);
export const lowerIsBetter = (m: MetricId) => m === 'days' || m === 'round';

/** Where the player stands against the aim right now. Null when there is nothing to judge yet. */
export function challengeValue(g: Game, c: ChallengeDef): number | null {
  switch (c.metric) {
    case 'profit': return Math.round(g.campaign.profit + g.today.fees + g.today.shop - g.today.maintenance);
    case 'members': return g.members.length;
    case 'satisfaction': { const all = [...g.days, g.today]; const n = all.reduce((a, d) => a + d.rounds, 0); return n >= 5 ? Math.round((all.reduce((a, d) => a + d.satSum, 0) / n) * 10) / 10 : null; }
    case 'quality': { const open = g.openHoles; return open.length >= 4 ? Math.round((open.reduce((a, h) => a + g.holeReport(h).overall, 0) / open.length) * 10) / 10 : null; }
    case 'prestige': return Math.round(g.prestige);
    case 'stars': return g.stars;
    case 'days': return g.day - (c.startDay ?? 1) + 1;
    case 'round': { const r = g.ownerRecords.find((x) => x.scores.length >= Math.min(3, g.openHoles.length)); return r ? r.scores.reduce((a, s) => a + s.strokes - s.par, 0) : null; }
  }
}
export function formatResult(m: MetricId, v: number): string {
  if (m === 'profit') return `${v < 0 ? '-' : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
  if (m === 'round') return v === 0 ? 'Even par' : v > 0 ? `+${v}` : String(v);
  if (m === 'days') return `Day ${v}`;
  if (m === 'members') return `${v} member${v === 1 ? '' : 's'}`;
  if (m === 'stars') return `${v} stars`;
  return m === 'prestige' ? `${v} prestige` : `${v} out of 100`;
}
export const MEDALS = ['No medal', 'Bronze', 'Silver', 'Gold'];
export function medalFor(c: ChallengeDef, v: number | null): number {
  if (v === null) return 0;
  const ok = (m: number) => (lowerIsBetter(c.metric) ? v <= m : v >= m);
  return ok(c.marks[2]) ? 3 : ok(c.marks[1]) ? 2 : ok(c.marks[0]) ? 1 : 0;
}
export const challengeOptions = (c: ChallengeDef): NewGameOptions => ({ region: c.region, name: c.title.replace(/^Course of the Week: /, ''), tutorial: false, challenge: c.id, seed: c.seed });

/** Judge the challenge if it is over. Called as each day closes, and often enough that "as few days as you can" stops when it is reached. */
export function judgeChallenge(g: Game, dayClosed: boolean): boolean {
  const s = g.challenge;
  if (!s || s.over) return false;
  const c = challengeById(s.id);
  if (!c) return false;
  const reached = c.metric === 'days' ? !!c.done?.(g) : c.metric === 'round' ? challengeValue(g, c) !== null && !g.owner.active : false;
  const last = dayClosed && g.day > c.days;
  if (!reached && !last) return false;
  let v = c.metric === 'days' && !reached ? null : challengeValue(g, c);
  // the day counter has already moved on when a day closes
  if (c.metric === 'days' && v !== null && dayClosed) v -= 1;
  s.over = true;
  s.result = v ?? 0;
  s.medal = medalFor(c, v);
  const p = profile();
  const old = p.bests[c.id];
  s.best = v !== null && (old === undefined || (lowerIsBetter(c.metric) ? v < old : v > old));
  if (s.best) p.bests[c.id] = v!;
  p.medals[c.id] = Math.max(p.medals[c.id] ?? 0, s.medal);
  saveProfile();
  g.pause();
  g.onFeedback(s.medal ? 'level' : 'reward');
  g.dirtySave = true;
  return true;
}
/** Turf condition averaged over open holes, for the restoration challenge's progress line. */
export const averageTurf = (g: Game) => { const o = g.openHoles; return o.length ? Math.round(o.reduce((a, h) => a + holeCondition(g.world, h).overall, 0) / o.length) : 0; };
