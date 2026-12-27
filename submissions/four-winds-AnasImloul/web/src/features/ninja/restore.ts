import type { Context } from '../../core/context.js';
import { storage } from '../../core/storage.js';
import { icon, ICONS } from '../../ui/icons.js';
import { scroll } from './scroll.js';

export function restore({ server }: Context, dialog: HTMLDialogElement) {
  const joinButton = document.querySelector<HTMLButtonElement>('#join-go');
  if (!joinButton) return;
  const join = joinButton;
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.className = 'nj-enter';
  entry.innerHTML = icon(ICONS.key, 23) + ' Recover ninja · Link device';
  join.after(entry);

  entry.onclick = () => {
    if (join.disabled) return;
    let guest: ReturnType<typeof server.traveler> | undefined, locked = false;
    const stop = () => { guest?.close(); guest = undefined; };
    function close() {
      if (locked) return;
      stop();
      dialog.close();
      dialog.innerHTML = '';
    }
    dialog.oncancel = e => { e.preventDefault(); close(); };
    function show(link: boolean) {
      stop();
      dialog.innerHTML = `<header>My Ninja<button aria-label="Close">×</button></header>
        <nav><button aria-pressed="${!link}">Recover</button><button aria-pressed="${link}">Link device</button></nav>
        <form class="nj-action">${icon(link ? ICONS.letter : ICONS.key, 52)}
        <h2>${link ? 'Join from this device' : 'Recover your ninja'}</h2>
        <p>${link ? 'On your original device, open My Ninja › Devices and create a six-digit code.' :
          'Enter your current key. Save the replacement before confirming recovery.'}</p>
        <input aria-label="${link ? 'Device code' : 'Recovery key'}" ${link ? 'inputmode="numeric" maxlength="6" placeholder="000000"' :
          'type="password" maxlength="60" placeholder="Recovery key"'} autocomplete="off" spellcheck="false" required>
        ${storage.get('fourwinds.token') ? '<label><input type="checkbox" required> Replace the ninja saved in this browser</label>' : ''}
        <button class="nj-gold">${link ? 'Request approval' : 'Recover ninja'}</button>
        <small role="status"></small></form>`;
      const [x, recover, transfer] = dialog.querySelectorAll('button');
      x!.onclick = close;
      recover!.onclick = () => show(false);
      transfer!.onclick = () => show(true);
      const form = dialog.querySelector('form')!, field = form.querySelector('input')!, note = form.querySelector('small')!;
      field.focus();
      form.onsubmit = async e => {
        e.preventDefault();
        if (guest) return;
        const value = field.value.replace(/[\s-]/g, '').toUpperCase();
        if (!(link ? /^\d{6}$/ : /^[A-Z2-9]{26}$/).test(value)) {
          note.textContent = link ? 'Enter six digits.' : 'Enter all 26 characters of the key.';
          return;
        }
        try {
          localStorage.setItem('fourwinds.storageCheck', '0'.repeat(20));
          localStorage.removeItem('fourwinds.storageCheck');
        } catch { note.textContent = 'Enable browser storage first.'; return; }
        locked = !link;
        const session = guest = server.traveler();
        dialog.querySelectorAll('button').forEach(b => b.disabled = locked || form.contains(b));
        note.textContent = 'Contacting the island…';
        let confirming = false;
        try {
          const code = Number(value);
          let result = link ? await session.request('request', code) : await session.request('prepare', value);
          if (guest !== session) return;
          if (link) {
            form.innerHTML = `${icon(ICONS.letter, 52)}<h2>Check both screens</h2>
              <strong>${String(result.code).padStart(4, '0')}</strong>
              <p>Approve on your original device only if the numbers match.</p><small>Waiting for approval…</small>`;
          }
          let replacement = '';
          if (!link) {
            if (!result.key) throw new Error('Try again in a moment.');
            replacement = result.key;
            dialog.innerHTML = '';
            const proceed = await new Promise<boolean>(resolve => {
              scroll(dialog, replacement, true, () => resolve(true));
              const cancel = document.createElement('button');
              cancel.textContent = 'Cancel';
              cancel.onclick = () => resolve(false);
              dialog.querySelector('section')!.append(cancel);
            });
            if (!proceed) { locked = false; close(); return; }
            confirming = true;
            dialog.querySelectorAll('button').forEach(b => b.disabled = true);
            dialog.querySelector('small')!.textContent = 'Restoring your ninja…';
            result = await session.request('confirm', replacement);
          }
          for (let i = 0; (link || result.waiting) && i < (link ? 300 : 4); i++) {
            await new Promise(resolve => setTimeout(resolve, 1100));
            if (guest !== session) return;
            result = link ? await session.request('collect', code) : await session.request('confirm', replacement);
            if (guest !== session) return;
            if (!result.waiting) break;
          }
          if (!result.token) throw new Error('Try again in a moment.');
          stop();
          storage.set('fourwinds.token', result.token);
          const saved = storage.get('fourwinds.token') === result.token;
          if (!saved) throw new Error('Storage full. Free space and retry.');
          locked = false;
          close();
          document.querySelector<HTMLInputElement>('#join-name')!.value = result.name || 'Traveler';
          join.click();
        } catch (error) {
          if ((guest && guest !== session) || !dialog.open) return;
          locked = false;
          show(link);
          dialog.querySelector('small')!.textContent = (error as Error).message +
            (confirming ? ' Try the new key first. If it is invalid, use the original key.' : '');
        }
      };
    }
    show(false);
    dialog.showModal();
  };
}
