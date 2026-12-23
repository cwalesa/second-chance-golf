// The player, as distinct from any one club: challenge medals and bests, achievements and what they unlock. Kept in its own storage key, so it carries across every club, challenge and new game on this device.
const KEY = 'second-chance-golf.profile';

export interface Profile {
  v: 1;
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
  medals: {}, bests: {}, achievements: {}, told: [], clubsFounded: 0,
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
/** Used by tests, and by "Erase my records". */
export function resetProfile(): void { current = freshProfile(); saveProfile(); }

export const medalCount = (tier = 1, p = profile()) => Object.values(p.medals).filter((m) => m >= tier).length;
