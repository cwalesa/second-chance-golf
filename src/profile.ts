// The player, as distinct from any one club: a golfer whose skills grow, records, challenge medals, achievements and what they
// unlock. Kept in its own storage key, so it carries across every club, challenge and new game on this device.
const KEY = 'second-chance-golf.profile';

export const SKILLS = {
  power: { name: 'Power', detail: 'Every club carries 2% further per level.' },
  accuracy: { name: 'Accuracy', detail: 'Shots spread 9% less per level.' },
  touch: { name: 'Touch', detail: 'The cup catches more putts, and pitches stop closer.' },
  recovery: { name: 'Recovery', detail: 'Rough and sand cost you less.' },
} as const;
export type SkillId = keyof typeof SKILLS;
export const SKILL_MAX = 5;

export interface Profile {
  v: 1;
  golfer: { xp: number; spent: number; skills: Record<SkillId, number> };
  golf: { rounds: number; holes: number; pars: number; birdies: number; eagles: number; aces: number; longest: number; diffs: number[] };
  /** rivals beaten at least once, by id */
  rivals: string[];
  /** best medal in each challenge: 1 bronze, 2 silver, 3 gold */
  medals: Record<string, number>;
  /** best result in each challenge, in that challenge's own unit */
  bests: Record<string, number>;
  /** achievement id to the date it was earned (yyyy-mm-dd) */
  achievements: Record<string, string>;
  /** things unlocked that the player has been told about */
  told: string[];
  clubsFounded: number;
}
export const freshProfile = (): Profile => ({
  v: 1,
  golfer: { xp: 0, spent: 0, skills: { power: 0, accuracy: 0, touch: 0, recovery: 0 } },
  golf: { rounds: 0, holes: 0, pars: 0, birdies: 0, eagles: 0, aces: 0, longest: 0, diffs: [] },
  rivals: [], medals: {}, bests: {}, achievements: {}, told: [], clubsFounded: 0,
});

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const nums = (v: unknown, max = Infinity): Record<string, number> => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'number' && Number.isFinite(x)).map(([k, x]) => [k, Math.min(max, x as number)])) : {});
/** Read a stored profile field by field, so a damaged or older one keeps whatever is sound. */
export function parseProfile(text: string | null): Profile {
  const p = freshProfile();
  try {
    const d = JSON.parse(text ?? 'null');
    if (!d || typeof d !== 'object') return p;
    p.golfer.xp = num(d.golfer?.xp);
    for (const k of Object.keys(SKILLS) as SkillId[]) p.golfer.skills[k] = Math.min(SKILL_MAX, Math.floor(num(d.golfer?.skills?.[k])));
    p.golfer.spent = Object.values(p.golfer.skills).reduce((a, b) => a + b, 0);
    for (const k of ['rounds', 'holes', 'pars', 'birdies', 'eagles', 'aces', 'longest'] as const) p.golf[k] = num(d.golf?.[k]);
    p.golf.diffs = Array.isArray(d.golf?.diffs) ? d.golf.diffs.filter((x: unknown) => typeof x === 'number' && Number.isFinite(x)).slice(-20) : [];
    p.rivals = strs(d.rivals);
    p.medals = nums(d.medals, 3);
    p.bests = nums(d.bests);
    if (d.achievements && typeof d.achievements === 'object') for (const [k, v] of Object.entries(d.achievements)) if (typeof v === 'string') p.achievements[k] = v;
    p.told = strs(d.told);
    p.clubsFounded = num(d.clubsFounded);
  } catch { /* A damaged profile starts again from what could be read. */ }
  return p;
}

let current: Profile | null = null;
export function profile(): Profile {
  if (!current) { let text: string | null = null; try { text = localStorage.getItem(KEY); } catch { /* No storage available. */ } current = parseProfile(text); }
  return current;
}
export function saveProfile(): void { try { localStorage.setItem(KEY, JSON.stringify(profile())); } catch { /* No storage available. */ } }
/** Used by tests, and by "Erase my golfer and records". */
export function resetProfile(): void { current = freshProfile(); saveProfile(); }

/** Golfer level from experience: quick at first, slower later. */
export const golferLevel = (xp = profile().golfer.xp) => Math.floor(Math.sqrt(xp / 45)) + 1;
export const xpForLevel = (level: number) => (level - 1) * (level - 1) * 45;
/** Skill points still to spend: one for each level after the first. */
export const skillPoints = (p = profile()) => Math.max(0, golferLevel(p.golfer.xp) - 1 - p.golfer.spent);
export function trainSkill(id: SkillId): boolean {
  const p = profile();
  if (skillPoints(p) < 1 || p.golfer.skills[id] >= SKILL_MAX) return false;
  p.golfer.skills[id]++; p.golfer.spent++;
  saveProfile();
  return true;
}
/** The player's handicap: the average of the better half of the last 20 rounds, scaled to eighteen holes. Null until three rounds are in. */
export function handicap(p = profile()): number | null {
  const d = [...p.golf.diffs].sort((a, b) => a - b);
  if (d.length < 3) return null;
  const best = d.slice(0, Math.max(1, Math.ceil(d.length / 2)));
  return Math.round((best.reduce((a, b) => a + b, 0) / best.length) * 10) / 10;
}
export const medalCount = (tier = 1, p = profile()) => Object.values(p.medals).filter((m) => m >= tier).length;
