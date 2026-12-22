// Achievements: things worth doing once, kept with the player across every club. Some unlock a crest symbol or colours.
import type { Game } from './game';
import { Profile, golferLevel, medalCount, profile, saveProfile } from './profile';
import { regionComplete } from './campaign';
import { RIVALS } from './rivals';
import { countOf } from './items';
import { regionsDone } from './save';

export interface Achievement { id: string; title: string; detail: string; group: 'Building' | 'Running the club' | 'Playing' | 'Challenges'; /** how far along, as [now, needed] */ at(g: Game | null, p: Profile): [number, number]; /** a crest symbol or palette it unlocks */ unlock?: { kind: 'symbol' | 'palette'; id: string; name: string } }
const yes = (b: unknown): [number, number] => [b ? 1 : 0, 1];
const best = (g: Game | null, f: (g: Game) => number) => (g ? f(g) : 0);

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first-tee', title: 'First Tee', detail: 'Open three holes at one club.', group: 'Building', at: (g) => [best(g, (x) => x.openHoles.length), 3] },
  { id: 'front-nine', title: 'The Front Nine', detail: 'Open nine holes at one club.', group: 'Building', at: (g) => [best(g, (x) => x.openHoles.length), 9], unlock: { kind: 'symbol', id: 'stag', name: 'Stag' } },
  { id: 'full-card', title: 'A Full Card', detail: 'Open all eighteen holes.', group: 'Building', at: (g) => [best(g, (x) => x.openHoles.length), 18], unlock: { kind: 'palette', id: 'royal', name: 'Royal purple' } },
  { id: 'signature', title: 'Signature Hole', detail: 'Build a hole with a quality score of 88 or more.', group: 'Building', at: (g) => [best(g, (x) => Math.max(0, ...x.openHoles.map((h) => x.holeReport(h).overall))), 88] },
  { id: 'crossing', title: 'Over the Water', detail: 'Open a hole that plays across water.', group: 'Building', at: (g) => yes(g?.openHoles.some((h) => { const w = g.world; for (let t = 0.1; t < 0.95; t += 0.03) if (w.terrain[Math.floor(h.tee.y + (h.cup.y - h.tee.y) * t) * w.w + Math.floor(h.tee.x + (h.cup.x - h.tee.x) * t)] === 5) return true; return false; })) },
  { id: 'gardener', title: 'Head Gardener', detail: 'Place 25 pieces of decoration at one club.', group: 'Building', at: (g) => [best(g, (x) => (x.world.items ?? []).filter((i) => ['flowers', 'shrub', 'bench', 'lamp', 'fountain', 'statue', 'arch', 'flagpole'].includes(i.k)).length), 25], unlock: { kind: 'symbol', id: 'rose', name: 'Rose' } },
  { id: 'campus', title: 'The Whole Estate', detail: 'Have an academy, a restaurant and a tournament center standing together.', group: 'Building', at: (g) => [best(g, (x) => ['academy', 'restaurant', 'tourney'].filter((k) => countOf(x.world, k as never) > 0).length), 3] },
  { id: 'landowner', title: 'As Far as You Can See', detail: 'Own 40 parcels of land.', group: 'Building', at: (g) => [best(g, (x) => (x.legacyMap ? 0 : x.parcelsOwned)), 40] },
  { id: 'black-ink', title: 'In the Black', detail: 'Make $2,500 of operating profit in one day.', group: 'Running the club', at: (g) => [best(g, (x) => x.stats.bestDayProfit), 2500] },
  { id: 'big-day', title: 'A Very Good Day', detail: 'Make $8,000 of operating profit in one day.', group: 'Running the club', at: (g) => [best(g, (x) => x.stats.bestDayProfit), 8000], unlock: { kind: 'palette', id: 'champagne', name: 'Champagne' } },
  { id: 'regulars', title: 'The Usual, Please', detail: 'Have ten members at one club.', group: 'Running the club', at: (g) => [best(g, (x) => x.members.length), 10] },
  { id: 'five-stars', title: 'Five Stars', detail: 'Reach a five-star rating.', group: 'Running the club', at: (g) => [best(g, (x) => x.stars), 5], unlock: { kind: 'symbol', id: 'crown', name: 'Crown' } },
  { id: 'crowd', title: 'Open to the Public', detail: 'Welcome 1,000 rounds at one club.', group: 'Running the club', at: (g) => [best(g, (x) => x.stats.rounds), 1000] },
  { id: 'host', title: 'The Host', detail: 'Finish five events at one club.', group: 'Running the club', at: (g) => [best(g, (x) => x.stats.events), 5] },
  { id: 'renown', title: 'Known Everywhere', detail: 'Reach 60 prestige.', group: 'Running the club', at: (g) => [best(g, (x) => x.prestige), 60] },
  { id: 'five-years', title: 'Five Winters', detail: 'Run one club for five years.', group: 'Running the club', at: (g) => [best(g, (x) => x.stats.years), 5], unlock: { kind: 'symbol', id: 'owl', name: 'Owl' } },
  { id: 'resident', title: 'Every Kind of Ground', detail: 'Finish the eighteen in all five regions.', group: 'Running the club', at: (g) => [new Set([...regionsDone(), ...(g && !g.sandbox && !g.challenge && regionComplete(g) ? [g.region] : [])]).size, 5], unlock: { kind: 'palette', id: 'midnight', name: 'Midnight and silver' } },
  { id: 'birdie', title: 'One Under', detail: 'Make a birdie yourself.', group: 'Playing', at: (_g, p) => [p.golf.birdies + p.golf.eagles + p.golf.aces, 1] },
  { id: 'eagle', title: 'Two Under', detail: 'Make an eagle yourself.', group: 'Playing', at: (_g, p) => [p.golf.eagles, 1], unlock: { kind: 'symbol', id: 'eagle', name: 'Eagle' } },
  { id: 'ace', title: 'Buy the Drinks', detail: 'Make a hole in one yourself.', group: 'Playing', at: (_g, p) => [p.golf.aces, 1], unlock: { kind: 'palette', id: 'ember', name: 'Ember' } },
  { id: 'long-drive', title: 'Out of Sight', detail: 'Hit a shot 290 yards.', group: 'Playing', at: (_g, p) => [p.golf.longest, 290] },
  { id: 'century', title: 'Two Hundred Holes', detail: 'Play 200 holes yourself.', group: 'Playing', at: (_g, p) => [p.golf.holes, 200] },
  { id: 'level-ten', title: 'A Proper Golfer', detail: 'Bring your golfer to level 10.', group: 'Playing', at: (_g, p) => [golferLevel(p.golfer.xp), 10] },
  { id: 'rival-one', title: 'Sandwiches on Walt', detail: 'Beat a rival in a match.', group: 'Playing', at: (_g, p) => [p.rivals.length, 1] },
  { id: 'rival-all', title: 'Nobody Left to Beat', detail: 'Beat every rival on the ladder.', group: 'Playing', at: (_g, p) => [p.rivals.length, RIVALS.length], unlock: { kind: 'symbol', id: 'laurel', name: 'Laurel cup' } },
  { id: 'medal', title: 'On the Podium', detail: 'Win a medal in any challenge.', group: 'Challenges', at: (_g, p) => [medalCount(1, p), 1] },
  { id: 'golds', title: 'Three Golds', detail: 'Win gold in three challenges.', group: 'Challenges', at: (_g, p) => [medalCount(3, p), 3], unlock: { kind: 'palette', id: 'gold', name: 'Black and gold' } },
  { id: 'all-medals', title: 'The Cabinet is Full', detail: 'Win a medal in every standing challenge.', group: 'Challenges', at: (_g, p) => [Object.entries(p.medals).filter(([k, v]) => v > 0 && !k.startsWith('week-')).length, 11] },
  { id: 'weekly', title: 'See You Monday', detail: 'Win a medal in four different courses of the week.', group: 'Challenges', at: (_g, p) => [Object.entries(p.medals).filter(([k, v]) => v > 0 && k.startsWith('week-')).length, 4] },
];
export const achieved = (id: string, p = profile()) => !!p.achievements[id];

/** Record anything newly earned and return it. Free building and unfinished tutorials never count. */
export function checkAchievements(g: Game | null, today = new Date().toISOString().slice(0, 10)): Achievement[] {
  const p = profile();
  // a challenge's ready-made course is not the player's building work
  const club = g && !g.sandbox && !g.challenge && !g.practice ? g : null;
  const out: Achievement[] = [];
  for (const a of ACHIEVEMENTS) {
    if (p.achievements[a.id]) continue;
    const [v, n] = a.at(club, p);
    if (v < n) continue;
    p.achievements[a.id] = today;
    out.push(a);
  }
  if (out.length) saveProfile();
  return out;
}
/** Crest symbols and palettes that have to be earned, and the achievement that gives each. */
export const LOCKED = new Map(ACHIEVEMENTS.filter((a) => a.unlock).map((a) => [`${a.unlock!.kind}:${a.unlock!.id}`, a]));
export const isUnlocked = (kind: 'symbol' | 'palette', id: string) => { const a = LOCKED.get(`${kind}:${id}`); return !a || achieved(a.id); };
