// The player's side of the game: choosing a round, the scorecard, the golfer's skills, and the trophy room. Each is plain markup
// plus a handler, so the title screen and the in-game dialogs can both show it.
import type { Game } from './game';
import { fmtMoney } from './game';
import type { UI } from './ui';
import type { RoundSummary } from './owner';
import { RIVALS } from './rivals';
import { SKILLS, SKILL_MAX, SkillId, golferLevel, handicap, medalCount, profile, skillPoints, trainSkill, xpForLevel } from './profile';
import { ACHIEVEMENTS } from './achievements';
import { CHALLENGES, ChallengeDef, MEDALS, challengeById, challengeValue, formatResult, lowerIsBetter, weeklyChallenge } from './challenges';
import { projectGround } from './isometric';
import { escapeHtml } from './panels';
import { icon } from './icons';

const toPar = (n: number) => (n === 0 ? 'Even' : n > 0 ? `+${n}` : String(n));
/** A small arrow pointing the way the wind blows on the screen, with its speed. */
export function windArrow(w: { a: number; mph: number }): string {
  if (!w.mph) return `<span class="gh-wind calm"><small>Calm</small></span>`;
  const p = projectGround(Math.cos(w.a), Math.sin(w.a)), deg = Math.round((Math.atan2(p.y, p.x) * 180) / Math.PI);
  return `<span class="gh-wind ${w.mph >= 15 ? 'strong' : ''}" title="Wind ${w.mph} mph"><svg viewBox="0 0 24 24" style="transform:rotate(${deg}deg)" aria-hidden="true"><path d="M3 12h16M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg><small>${w.mph} mph</small></span>`;
}
export const medalMark = (tier: number, size = '') => `<span class="medal m${tier} ${size}" role="img" aria-label="${MEDALS[tier]}"><svg viewBox="0 0 24 30" aria-hidden="true"><path class="rb" d="M7 1l5 9 5-9h4l-6 13H9L3 1z"/><circle cx="12" cy="20" r="9"/><circle class="in" cx="12" cy="20" r="6"/><path class="st" d="M12 15.600l1.300 2.800 3 .4-2.200 2.100.5 3-2.600-1.400-2.600 1.400.5-3-2.200-2.100 3-.4z"/></svg></span>`;

/** The finished card, in the round panel. */
export function roundCard(s: RoundSummary): string {
  const title = s.rival ? (s.won === null ? 'All square' : s.won ? `You win, ${s.margin}` : `${s.rival.name.split(' ')[0]} wins, ${s.margin}`) : s.scores.length > 1 ? 'Round complete' : 'Hole complete';
  const cls = (d: number) => (d <= -2 ? 'eagle' : d === -1 ? 'birdie' : d === 0 ? '' : d === 1 ? 'bogey' : 'double');
  const strokes = s.scores.reduce((a, x) => a + x.strokes, 0), par = s.scores.reduce((a, x) => a + x.par, 0);
  const row = (label: string, f: (x: (typeof s.scores)[0]) => string, total: string) => `<tr><th scope="row">${label}</th>${s.scores.map((x) => `<td>${f(x)}</td>`).join('')}<td class="tot">${total}</td></tr>`;
  const rivalTotal = s.scores.reduce((a, x) => a + (x.vs ?? 0), 0);
  const p = profile(), lvl = golferLevel(p.golfer.xp), from = xpForLevel(lvl), to = xpForLevel(lvl + 1);
  const notes = [s.record ? 'New course record.' : '', s.prize ? `${fmtMoney(s.prize)} stake paid to the club.` : '', s.levelUp ? `Your golfer reached level ${lvl}. A skill point is waiting.` : ''].filter(Boolean);
  return `<div class="round-card"><div class="rc-head"><div><h3>${escapeHtml(title)}</h3><p>${s.rival ? `\u201c${escapeHtml(s.won ? s.rival.lose : s.rival.win)}\u201d` : `${strokes} strokes, ${toPar(s.diff).toLowerCase()}${s.diff === 0 ? ' par' : ' to par'}`}</p></div><strong>${toPar(s.diff)}</strong></div>
    <div class="rc-scroll"><table class="scorecard">${row('Hole', (x) => String(x.hole), 'Total')}${row('Par', (x) => String(x.par), String(par))}${row('You', (x) => `<i class="${cls(x.strokes - x.par)}">${x.strokes}</i>`, String(strokes))}${s.rival ? row(escapeHtml(s.rival.name.split(' ')[0]), (x) => String(x.vs ?? '–'), String(rivalTotal)) : ''}</table></div>
    ${notes.length ? `<p class="rc-notes">${notes.join(' ')}</p>` : ''}
    <div class="xp-line"><span>Level ${lvl}</span><div class="bar"><i style="width:${Math.round(((p.golfer.xp - from) / (to - from)) * 100)}%"></i></div><span>+${s.xp} XP</span></div>
    <div class="btnrow"><button class="btn" data-owner="again">${s.rival ? 'Rematch' : 'Play again'}</button><button class="btn primary" data-owner="stop">Done</button></div></div>`;
}

/** The golfer: level, handicap and the four skills with a button to train each. */
export function golferHtml(): string {
  const p = profile(), lvl = golferLevel(p.golfer.xp), from = xpForLevel(lvl), to = xpForLevel(lvl + 1), pts = skillPoints(p), hc = handicap(p);
  const stat = (v: string | number, l: string) => `<div><b>${v}</b><small>${l}</small></div>`;
  return `<div class="golfer-card"><div class="gc-head"><div class="gc-level"><small>Level</small><b>${lvl}</b></div><div class="gc-xp"><div class="bar"><i style="width:${Math.round(((p.golfer.xp - from) / (to - from)) * 100)}%"></i></div><small>${p.golfer.xp - from} of ${to - from} XP to level ${lvl + 1}</small></div></div>
    <div class="gc-stats">${stat(hc === null ? '–' : hc > 0 ? hc : `+${-hc}`, 'Handicap')}${stat(p.golf.rounds, 'Rounds')}${stat(p.golf.birdies, 'Birdies')}${stat(p.golf.eagles, 'Eagles')}${stat(p.golf.aces, 'Aces')}${stat(p.golf.longest ? `${p.golf.longest} yd` : '–', 'Longest')}</div>
    <div class="skills">${(Object.keys(SKILLS) as SkillId[]).map((id) => { const v = p.golfer.skills[id]; return `<div class="skill"><div><b>${SKILLS[id].name}</b><small>${SKILLS[id].detail}</small></div><span class="pips" aria-label="${v} of ${SKILL_MAX}">${Array.from({ length: SKILL_MAX }, (_, i) => `<i class="${i < v ? 'on' : ''}"></i>`).join('')}</span><button class="btn" data-train="${id}" ${pts < 1 || v >= SKILL_MAX ? 'disabled' : ''}>${v >= SKILL_MAX ? 'Full' : 'Train'}</button></div>`; }).join('')}</div>
    <p class="dim">${pts ? `${pts} skill point${pts === 1 ? '' : 's'} to spend.` : 'Each new level brings a skill point.'}${hc === null ? ' Play three rounds of three holes or more for a handicap.' : ''}</p></div>`;
}

/** Choose what to play: this hole, the whole course, or a rival. */
export function golfMenu(ui: UI, g: Game, tab: 'play' | 'rivals' | 'golfer' = 'play') {
  if (!g.openHoles.length) { ui.toast('Open a hole first, then you can play it.', 'info'); return; }
  const p = profile(), next = RIVALS.findIndex((r) => !p.rivals.includes(r.id)), pts = skillPoints(p);
  const h = g.world.holes.find((x) => x.id === g.selectedHole && x.open) ?? g.openHoles[0], n = g.openHoles.length;
  const totals = g.ownerRecords.filter((r) => r.scores.length === n).map((r) => r.scores.reduce((s, x) => s + x.strokes - x.par, 0));
  const tabs = `<div class="seg" role="tablist">${([['play', 'Play'], ['rivals', 'Rivals'], ['golfer', pts ? `Golfer (${pts})` : 'Golfer']] as const).map(([id, t]) => `<button role="tab" aria-selected="${id === tab}" class="${id === tab ? 'on' : ''}" data-gt="${id}">${t}</button>`).join('')}</div>`;
  const play = `<div class="menu-cards">
      <button class="mcard" data-play="hole"><b>Hole ${h.id}, ${escapeHtml(h.name)}</b><small>Par ${h.par}. A quick single hole.</small></button>
      <button class="mcard" data-play="round" ${n < 2 ? 'disabled' : ''}><b>${n < 2 ? 'Full round' : `All ${n} holes`}</b><small>${n < 2 ? 'Open a second hole to play a round.' : totals.length ? `Your best here: ${toPar(Math.min(...totals))}.` : `Par ${g.openHoles.reduce((a, x) => a + x.par, 0)}. Set the course record.`}</small></button>
    </div><p class="dim">Time stands still at the club while you play. ${g.weather === 'clear' ? '' : 'Today\u2019s weather affects the wind.'}</p>`;
  const rivals = n < 3 ? '<p>Rivals only come to a course with three open holes or more.</p>' : `<div class="rivals">${RIVALS.map((r, i) => {
    const beaten = p.rivals.includes(r.id), open = beaten || i === next, won = g.ownerRecords.some((x) => x.rival === r.id && x.won);
    return `<div class="rival ${beaten ? 'beaten' : ''} ${open ? '' : 'locked'}"><i style="background:${r.colors[0]}">${open ? r.name[0] : i + 1}</i><div><b>${open ? escapeHtml(r.name) : 'Not yet met'}</b><small>${open ? `${r.title}. ${beaten ? 'Beaten.' : `\u201c${escapeHtml(r.line)}\u201d`}` : `Beat ${escapeHtml(RIVALS[i - 1].name)} first.`}${open && !won && !g.sandbox ? ` Stake ${fmtMoney(r.prize)}.` : ''}</small></div>${open ? `<button class="btn ${beaten ? '' : 'primary'}" data-rival="${r.id}">${beaten ? 'Rematch' : 'Play'}</button>` : ''}</div>`; }).join('')}</div>
    <p class="dim">Match play over up to nine holes: each hole is won, lost or halved.</p>`;
  const m = ui.modal(`<h2>Play golf</h2>${tabs}${tab === 'play' ? play : tab === 'rivals' ? rivals : golferHtml()}`);
  const begin = (all: boolean, rival?: string) => { ui.closeModal(); ui.startRound(all, rival); };
  m.querySelectorAll<HTMLElement>('[data-gt]').forEach((b) => (b.onclick = () => golfMenu(ui, g, b.dataset.gt as 'play')));
  m.querySelectorAll<HTMLElement>('[data-play]').forEach((b) => (b.onclick = () => { if (b.dataset.play === 'hole') g.selectedHole = h.id; begin(b.dataset.play === 'round'); }));
  m.querySelectorAll<HTMLElement>('[data-rival]').forEach((b) => (b.onclick = () => begin(true, b.dataset.rival)));
  m.querySelectorAll<HTMLElement>('[data-train]').forEach((b) => (b.onclick = () => { trainSkill(b.dataset.train as SkillId); golfMenu(ui, g, 'golfer'); }));
}

/** Medals, achievements and the golfer's record, for the title screen and the menu. */
export function trophyHtml(g: Game | null): string {
  const p = profile(), got = Object.keys(p.achievements).length;
  const groups = ['Building', 'Running the club', 'Playing', 'Challenges'] as const;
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
  const next = c.metric === 'round' ? `Gold: ${formatResult(c.metric, c.marks[2])}` : tier === 3 && !low ? 'Gold pace' : `${MEDALS[goal]}: ${formatResult(c.metric, c.marks[goal - 1])}`;
  const left = c.metric === 'round' ? 'Tap Play golf, then all holes' : `${Math.max(0, c.days - g.day + 1)} day${c.days - g.day === 0 ? '' : 's'} left`;
  return { title: c.title, now: v === null ? '–' : formatResult(c.metric, v), next, left };
}
