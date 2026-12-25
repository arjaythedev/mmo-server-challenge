import { relativeTo } from '../../core/assets.js';
import { esc } from '../../core/dom.js';
import { feature } from '../../core/context.js';
import type { Account, ArcadeGame } from '../../net/index.js';
import { icon, ICONS } from '../../ui/icons.js';
import { profile } from './profile.js';
import { restore } from './restore.js';
import { scroll } from './scroll.js';

declare module '../../ui/panels.js' {
  interface GamePanels { ninja: void }
}
declare module '../../core/commands.js' {
  interface GameCommands { myNinja: () => void; 'ninja.best': (game: ArcadeGame) => number }
}

const own = relativeTo(import.meta.url);
export default feature({
  name: 'ninja',
  styles: [own.css('ninja.css')],
  install(ctx) {
    const { bus, commands, input, server, ui } = ctx;
    const dialog = document.createElement('dialog');
    dialog.id = 'ninja';
    dialog.className = 'nj-panel';
    dialog.setAttribute('aria-label', 'My Ninja');
    document.body.append(dialog);
    restore(ctx, dialog);

    let data: Account | undefined, reminded = false, pending: Promise<Account> | undefined;
    function refresh() {
      return pending ??= server.account('status').then(r => data = r.account!).finally(() => pending = undefined);
    }
    const sync = () => { void refresh().catch(() => undefined); };
    bus.on('player:profile', e => { if (e.first) sync(); });
    bus.on('net:arcade-board', e => { if (e.score !== null) sync(); });
    bus.on('player:reward', () => {
      if (!reminded && window.isSecureContext && data?.enabled && !data.protected) {
        reminded = true;
        ui.notify.toast('Keep your progress · Save a recovery key in My Ninja');
      }
    });
    commands.register('ninja.best', id => data?.scores[id] ?? 0);
    commands.register('myNinja', () => ui.panels.open('ninja'));

    const panel = document.createElement('main');
    let serial = 0, code: number | undefined, locked = false;
    function cancel() {
      serial++;
      if (code !== undefined) void server.account('cancel', code).catch(() => undefined);
      code = undefined;
    }
    function lock(value: boolean) {
      locked = value;
      dialog.querySelectorAll('button').forEach(b => b.disabled = value);
    }
    function close() { if (!locked && ui.panels.isOpen('ninja')) ui.panels.close(); }
    const button = (go: string, title: string, gold = false) =>
      `<button data-go="${go}" class="${gold ? 'nj-gold' : ''}">${title}</button>`;
    function card(art: string, title: string, text: string, controls: string) {
      panel.innerHTML = `<section class="nj-action">${icon(art, 56)}<h2>${title}</h2><p>${text}</p><div>${controls}</div></section>`;
    }
    async function go(action: string) {
      if (locked) return;
      if (action === 'close') return close();
      const approving = action === 'approve', current = code;
      if (approving) code = undefined;
      cancel();
      const turn = serial;
      const active = () => turn === serial;
      lock(true);
      try {
        if (approving || action === 'revoke') {
          await server.account(approving ? 'approve' : 'revoke', approving ? current : undefined);
          if (!active()) return;
          card(ICONS.stamp, approving ? 'Device approved' : 'Other devices removed',
            approving ? 'Your other device can now enter. Only one device can play at a time.' :
              'Only this browser can resume your ninja. Replace your recovery key too if someone else has it.', button('devices', 'Done', true));
          return;
        }
        if (action === 'issue') {
          const result = await server.account('issue');
          if (!active()) return;
          scroll(panel, result.key!, false, () => { lock(false); void go('recovery'); });
          return;
        }
        if (action === 'replace' || action === 'remove') {
          const replace = action === 'replace';
          card(ICONS.key, replace ? 'Replace your key?' : 'Remove other devices?',
            replace ? 'Your old key will stop working immediately. Save the new one before leaving.' : 'You will need to link those devices again.',
            button(replace ? 'recovery' : 'devices', 'Cancel') + button(replace ? 'issue' : 'revoke', replace ? 'Replace key' : 'Remove devices', true));
          return;
        }
        if (action === 'link') {
          const result = await server.account('link');
          if (!active()) return;
          code = result.code!;
          const end = Date.now() + 300000;
          card(ICONS.letter, 'Link a device', 'Choose Link device on the other title screen and enter this code.',
            `<strong>${String(code).padStart(6, '0')}</strong><small></small>` + button('devices', 'Cancel'));
          lock(false);
          while (active()) {
            const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
            panel.querySelector('small')!.textContent = 'Expires in ' + Math.floor(left / 60) + 'm ' + left % 60 + 's';
            await new Promise(resolve => setTimeout(resolve, 1000));
            if (!active()) return;
            const match = await server.account('check', code);
            if (!active() || match.waiting) continue;
            card(ICONS.stamp, 'Approve new device?', 'Only approve if this number matches the one on your other screen.',
              `<strong>${String(match.code).padStart(4, '0')}</strong>` + button('devices', 'Deny') + button('approve', 'Approve device', true));
            return;
          }
          return;
        }
        const account = await refresh();
        if (!active()) return;
        dialog.querySelectorAll<HTMLButtonElement>('nav button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.go === action)));
        if (action === 'profile') profile(panel, ctx, account);
        else if (!account.enabled || !window.isSecureContext) {
          card(ICONS.key, 'Recovery unavailable', 'Use a secure connection to an island with profile saves enabled.', button('profile', 'Back'));
        } else if (action === 'recovery') {
          card(ICONS.key, account.protected ? 'Recovery key active' : 'Protect your ninja',
            account.protected ? 'Keep your scroll private. If you lose your key, replace it here while you still have access.' :
              'Save a private key to recover your progress if you clear your browser or lose this device. Your name alone cannot restore it.',
            account.protected ? button('replace', 'Replace key') : button('issue', 'Create recovery key', true));
        } else {
          card(ICONS.letter, account.devices + ' of 5 devices linked', 'Link another browser without sharing your key. Only one device can play at a time.',
            (account.devices < 5 ? button('link', 'Link device', true) : '') + (account.devices > 1 ? button('remove', 'Remove others') : ''));
        }
      } catch (error) {
        if (active()) card(ICONS.smoke, 'Couldn’t complete request', esc((error as Error).message), button('profile', 'Back'));
      } finally {
        if (active() && !panel.querySelector('input')) lock(false);
      }
    }
    ui.panels.register({
      id: 'ninja',
      open() {
        dialog.innerHTML = `<header>My Ninja<button data-go="close" aria-label="Close">×</button></header>
          <nav>${button('profile', 'Profile')}${button('recovery', 'Recovery')}${button('devices', 'Devices')}</nav>`;
        panel.textContent = 'Reading your scroll…';
        dialog.append(panel);
        dialog.oncancel = e => { e.preventDefault(); close(); };
        dialog.onclick = e => {
          const action = (e.target as Element).closest('button')?.dataset.go;
          if (action) void go(action);
        };
        dialog.showModal();
        input.grab(e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
        void go('profile');
      },
      close() {
        cancel();
        lock(false);
        dialog.close();
        panel.innerHTML = dialog.innerHTML = '';
        dialog.onclick = null;
        input.grab(null);
      },
    });
    bus.on('net:closed', () => { if (ui.panels.isOpen('ninja')) ui.panels.close(); });
  },
});
