// The trophy room and the challenge cards. Each is plain markup, so the title screen and the in-game dialogs can both show it.
import type { Game } from './game';
import { medalCount, profile } from './profile';
import { ACHIEVEMENTS } from './achievements';
import { CHALLENGES, ChallengeDef, MEDALS, challengeById, challengeValue, formatResult, lowerIsBetter, weeklyChallenge } from './challenges';
import { escapeHtml } from './panels';
import { icon } from './icons';

export const medalMark = (tier: number, size = '') => `<span class="medal m${tier} ${size}" role="img" aria-label="${MEDALS[tier]}"><svg viewBox="0 0 24 30" aria-hidden="true"><path class="rb" d="M7 1l5 9 5-9h4l-6 13H9L3 1z"/><circle cx="12" cy="20" r="9"/><circle class="in" cx="12" cy="20" r="6"/><path class="st" d="M12 15.600l1.300 2.800 3 .4-2.200 2.100.5 3-2.600-1.400-2.600 1.400.5-3-2.200-2.100 3-.4z"/></svg></span>`;

/** Medals and achievements, for the title screen and the menu. */
export function trophyHtml(g: Game | null): string {
  const p = profile(), got = Object.keys(p.achievements).length;
  const groups = ['Building', 'Running the club', 'Challenges'] as const;
  return `<div class="trophies"><div class="tr-top"><div><b>${got}</b><small>of ${ACHIEVEMENTS.length} achievements</small></div><div>${medalMark(3)}<b>${medalCount(3, p)}</b></div><div>${medalMark(2)}<b>${Object.values(p.medals).filter((m) => m === 2).length}</b></div><div>${medalMark(1)}<b>${Object.values(p.medals).filter((m) => m === 1).length}</b></div></div>
    ${groups.map((gr) => `<h3>${gr}</h3><div class="ach-list">${ACHIEVEMENTS.filter((a) => a.group === gr).map((a) => {
      const done = p.achievements[a.id]; const [v, n] = done ? [1, 1] : a.at(g && !g.sandbox && !g.challenge ? g : null, p);
      return `<div class="ach ${done ? 'got' : ''}"><span class="ach-i">${done ? icon('check') : ''}</span><div><b>${a.title}</b><small>${a.detail}${a.unlock ? ` <em>${done ? 'Unlocked' : 'Unlocks'}: ${a.unlock.name} for your crest.</em>` : ''}</small>${!done && n > 1 && v > 0 ? `<div class="bar"><i style="width:${Math.min(100, Math.round((v / n) * 100))}%"></i></div>` : ''}</div></div>`; }).join('')}</div>`).join('')}</div>`;
}

const REGION_WORD: Record<string, string> = { parkland: 'Parkland', coast: 'Coast', mountain: 'Mountain', plains: 'Prairie', desert: 'Desert' };
export function challengeCard(c: ChallengeDef, featured = false): string {
  const p = profile(), m = p.medals[c.id] ?? 0, best = p.bests[c.id];
  return `<button class="ch-card ${featured ? 'featured' : ''} r-${c.region}" data-challenge="${c.id}"><span class="ch-head"><span><small>${REGION_WORD[c.region]}${c.days < 90 ? `, ${c.metric === 'days' ? 'up to ' : ''}${c.days - (c.startDay ?? 1) + 1} days` : ''}</small><b>${escapeHtml(c.title)}</b></span>${medalMark(m)}</span><span class="ch-aim">${escapeHtml(c.aim)}</span>${best !== undefined ? `<span class="ch-best">Your best: ${formatResult(c.metric, best)}</span>` : ''}</button>`;
}
export const challengeListHtml = () => { const w = weeklyChallenge(); return `${challengeCard(w, true)}<div class="ch-grid">${CHALLENGES.map((c) => challengeCard(c)).join('')}</div>`; };
/** One challenge in full: the story, the terms, and what each medal asks for. */
export function challengeBrief(c: ChallengeDef): string {
  const p = profile(), have = p.medals[c.id] ?? 0;
  const words = (v: number) => (lowerIsBetter(c.metric) ? `${formatResult(c.metric, v)} or better` : `${formatResult(c.metric, v)}`);
  return `<h2>${escapeHtml(c.title)}</h2><p>${escapeHtml(c.story)}</p><p class="brief-aim">${escapeHtml(c.aim)}</p><ul class="help-list">${c.terms.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>
    <div class="marks">${[3, 2, 1].map((t) => `<div class="${have >= t ? 'have' : ''}">${medalMark(t)}<b>${words(c.marks[t - 1])}</b></div>`).join('')}</div>${p.bests[c.id] !== undefined ? `<p class="dim">Your best: ${formatResult(c.metric, p.bests[c.id])}</p>` : ''}`;
}
/** The standing line shown in the goal bar during a challenge. */
export function challengeStatus(g: Game): { title: string; now: string; next: string; left: string } | null {
  const c = g.challenge && challengeById(g.challenge.id);
  if (!c) return null;
  const v = challengeValue(g, c), low = lowerIsBetter(c.metric);
  const tier = [3, 2, 1].find((t) => v !== null && (low ? v <= c.marks[t - 1] : v >= c.marks[t - 1])) ?? 0;
  const goal = low ? Math.max(tier, 1) : Math.min(3, tier + 1);
  const next = tier === 3 && !low ? 'Gold pace' : `${MEDALS[goal]}: ${formatResult(c.metric, c.marks[goal - 1])}`;
  const left = `${Math.max(0, c.days - g.day + 1)} day${c.days - g.day === 0 ? '' : 's'} left`;
  return { title: c.title, now: v === null ? '–' : formatResult(c.metric, v), next, left };
}
