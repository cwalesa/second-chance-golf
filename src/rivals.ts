// The rival ladder: golfers who come to play the owner at their own club, one step harder each time. They are played by the same
// shot model guests use, so a course that is hard for you is hard for them.
import type { GolferType } from './config';
import { Hole, World, center } from './terrain';
import { executeShot, lieAt, planShot, puttLeave, puttProbability } from './physics';
import { Rng } from './rng';

export interface Rival { id: string; name: string; title: string; type: GolferType; /** spread of their shots: lower is better */ skill: number; line: string; win: string; lose: string; prize: number; colors: [string, string] }
export const RIVALS: Rival[] = [
  { id: 'walt', name: 'Walt Pender', title: 'The Sunday Hacker', type: 'beginner', skill: 1.05, line: 'I only came for the sandwiches, but go on then.', win: 'Told you. Sandwiches on you.', lose: 'Good round. I found three of my balls, so I am up overall.', prize: 400, colors: ['#c96f4a', '#f0d9b0'] },
  { id: 'inez', name: 'Inez Marlow', title: 'The Straight Shooter', type: 'beginner', skill: 0.68, line: 'Short, straight, and in the middle. Watch.', win: 'Fairways and greens. That is all it is.', lose: 'You took on the corners and they paid. Well played.', prize: 600, colors: ['#5a7fb0', '#f3ecd9'] },
  { id: 'dutch', name: 'Dutch Okafor', title: 'The Big Hitter', type: 'regular', skill: 1.08, line: 'If it does not clear the trees, I was not trying.', win: 'Did you hear that one? Everybody heard that one.', lose: 'I will find that last drive in the spring.', prize: 900, colors: ['#3b6d52', '#e9c46a'] },
  { id: 'priya', name: 'Priya Vance', title: 'The Reader of Greens', type: 'regular', skill: 0.82, line: 'Drives are for show. You know the rest.', win: 'It broke left. They all break left here.', lose: 'You read them better than I did today.', prize: 1200, colors: ['#8a4a72', '#f3dfe8'] },
  { id: 'marsh', name: 'Colin Marsh', title: 'The Club Champion', type: 'regular', skill: 0.64, line: 'Eleven years on the honours board. No pressure.', win: 'Twelve, then.', lose: 'I suppose somebody has to paint your name up there.', prize: 1600, colors: ['#2d3f63', '#c9a24b'] },
  { id: 'sable', name: 'Sable Ruiz', title: 'The College Star', type: 'skilled', skill: 1.02, line: 'Coach says I should play tougher courses. Is this one?', win: 'Nice track. A bit short for me.', lose: 'Okay. I am telling Coach about this place.', prize: 2200, colors: ['#b5472f', '#f6e7c9'] },
  { id: 'henrik', name: 'Henrik Aas', title: 'The Touring Pro', type: 'skilled', skill: 0.78, line: 'I have an hour before my flight. Shall we?', win: 'A pleasure. I will sign the ball if you like.', lose: 'That was the best golf I have lost to all season.', prize: 3200, colors: ['#33515c', '#dfeaea'] },
  { id: 'vesper', name: 'Vesper Hale', title: 'The Legend', type: 'skilled', skill: 0.52, line: 'I designed courses for forty years. Show me what you made.', win: 'It is a fine course. You will beat me on it one day.', lose: 'There. Now it is properly yours.', prize: 6000, colors: ['#1f2d27', '#d9b45a'] },
];
export const rivalById = (id: string | null | undefined) => RIVALS.find((r) => r.id === id) ?? null;

/** One hole played by a golfer of this skill, shot by shot, with the same limit guests play under. */
export function playHole(w: World, h: Hole, type: GolferType, skill: number, rng: Rng, limitOver = 5): number {
  const cup = center(h.cup);
  let ball = center(h.tee), strokes = 0;
  while (strokes < h.par + limitOver) {
    const d = Math.hypot(cup.x - ball.x, cup.y - ball.y), lie = lieAt(w, ball.x, ball.y);
    if (lie.kind === 'green' || d < 0.5) {
      strokes++;
      const feet = d * 30;
      if (rng.next() < puttProbability(feet, type, lie.cond, skill)) return strokes;
      const a = rng.next() * Math.PI * 2, left = puttLeave(rng, feet) / 30;
      ball = { x: cup.x + Math.cos(a) * left, y: cup.y + Math.sin(a) * left };
      continue;
    }
    const shot = executeShot(w, rng, type, ball, planShot(w, h, type, ball), skill);
    strokes += 1 + shot.penalty;
    ball = shot.end;
    if (Math.hypot(cup.x - ball.x, cup.y - ball.y) < 0.15) return strokes;
  }
  return h.par + limitOver;
}
