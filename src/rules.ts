// The terms a club is founded on. Chosen once on the start screen and kept with the save.
export type Difficulty = 'relaxed' | 'classic' | 'tycoon';
export interface DifficultyDef { name: string; blurb: string; cash: number; demand: number; build: number; wear: number }
export const DIFFICULTIES: Record<Difficulty, DifficultyDef> = {
  relaxed: { name: 'Relaxed', blurb: 'More money to start, busier tee sheets, cheaper building and turf that lasts.', cash: 24000, demand: 1.12, build: 0.85, wear: 0.8 },
  classic: { name: 'Classic', blurb: 'The game as it is meant to be: every hole is a decision.', cash: 15000, demand: 1, build: 1, wear: 1 },
  tycoon: { name: 'Tycoon', blurb: 'A thin wallet, choosy golfers and turf that needs looking after.', cash: 10500, demand: 0.9, build: 1.12, wear: 1.25 },
};
export const isDifficulty = (v: unknown): v is Difficulty => typeof v === 'string' && v in DIFFICULTIES;
/** Turn what a player typed as a land code into a seed: digits are used as they are, words are hashed, so "PEBBLE" always gives the same land. */
export function seedFrom(text: string): number | null {
  const t = text.trim().toUpperCase();
  if (!t) return null;
  if (/^\d{1,9}$/.test(t)) return Math.max(1, Number(t));
  let h = 2166136261;
  for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return (h % 999999937) + 1;
}
