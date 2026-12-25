import type { ArcadeGame, DojoGoals } from '../net/index.js';
import { icon, ICONS } from './icons.js';

export function challengeCards(state: DojoGoals, featured: string, title: string, id: ArcadeGame) {
  const { goals, visited, runs, c, b } = state;
  function card(i: number, label: string, count = 0, target = 1) {
    const { done, ryo } = goals[i]!;
    const progress = done ? target : count;
    const steps = Array.from({ length: target }, (_, j) => `<i class="${j < progress ? 'filled' : ''}"></i>`).join('');
    return `<div class="goal-card${done ? ' paid' : ''}">
      <div>${label}</div><div class="goal-coin">${icon(ICONS.ryo, 20)} ${ryo} ryo</div>
      <div class="goal-steps">${steps}</div><div class="goal-count">${done ? 'Paid' : progress + ' / ' + target}</div>
    </div>`;
  }
  return `<div class="dojo-goals">
    <div class="goal-score">${title} <span>C  ${c.toLocaleString('en-US')}</span><span>B  ${b.toLocaleString('en-US')}</span></div>
    <div class="goal-time">Daily <small>Resets at midnight UTC</small></div>
    ${card(0, 'C or better in any game')}
    ${card(1, 'B or better in ' + featured)}
    <div class="goal-time">Weekly <small>Resets Monday at midnight UTC</small></div>
    ${card(2, 'C or better in 3 games', visited.length, 3)}
    ${card(3, 'B or better in 5 runs', runs, 5)}
    <div class="goal-visit">${visited.includes(id) ? title + ' counted this week' : 'Earn C here to count this dojo'}</div>
  </div>`;
}

export function nextGoal(state: DojoGoals, featured: string, id: ArcadeGame): string {
  const { goals, visited, runs, c, b } = state;
  if (!goals[0]!.done) return 'Daily · Score ' + c.toLocaleString('en-US') + ' for grade C here';
  if (!goals[1]!.done) return 'Daily · Earn B in ' + featured + (state.featured === id ? ' (' + b.toLocaleString('en-US') + ')' : '');
  if (!goals[2]!.done) return 'Weekly · ' + visited.length + '/3 dojos · Earn C ' + (visited.includes(id) ? 'in a new dojo' : 'here');
  if (!goals[3]!.done) return 'Weekly · ' + runs + '/5 runs · Earn B in any dojo';
  return 'All challenges cleared · New daily goals at 00:00 UTC';
}
