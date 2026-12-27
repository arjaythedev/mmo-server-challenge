// The settings page: its tabs (Q and E switch them) around the page of the tab that is open.

import type { Context } from '../../core/context.js';
import { accessTab } from './access.js';
import { audioTab } from './audio.js';
import { controlsTab } from './controls.js';
import { developerTab } from './developer.js';
import { displayTab } from './display.js';
import type { MenuHost, Tab } from './host.js';
import { interfaceTab } from './interface.js';

const TABS: readonly Tab[] = [controlsTab, displayTab, audioTab, interfaceTab, accessTab, developerTab];

/** The settings tabs: Developer only while the server runs in developer mode. */
export const tabs = (ctx: Context): Tab[] => TABS.filter((t) => t.shown?.(ctx) ?? true);

/** The open tab; Accessibility stands in for one that isn't known. */
export const current = (m: MenuHost): Tab => TABS.find((t) => t.id === m.tab) ?? accessTab;

export function drawSettings(m: MenuHost): string {
  const list = tabs(m.ctx).map(({ id, name }) => `<button class="tab${id === m.tab ? ' on' : ''}" data-tab="${id}">${name}</button>`).join('');
  const keys = m.touch ? '' : '<span><kbd>Q</kbd><kbd>E</kbd> Switch tab</span><span><kbd>↑</kbd><kbd>↓</kbd> Choose</span><span><kbd>←</kbd><kbd>→</kbd> Change</span><span><kbd>Enter</kbd> Toggle</span><span><kbd>Esc</kbd> Back</span>';
  return `<div class="mcard wood settings" role="dialog" aria-label="Settings"><header class="sheet-head"><h2>Settings</h2><button class="x" data-back title="Back (Esc)" aria-label="Back"></button></header>
    <nav class="tabbar">${m.touch ? '' : '<kbd>Q</kbd>'}<div class="tabset">${list}</div>${m.touch ? '' : '<kbd>E</kbd>'}</nav>
    <section class="settings-page inset">${current(m).draw(m)}</section>
    <footer class="legend">${keys}</footer></div>`;
}
