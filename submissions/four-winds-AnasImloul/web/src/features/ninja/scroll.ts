import { icon, ICONS } from '../../ui/icons.js';

export function scroll(panel: HTMLElement, key: string, preparing: boolean, done: () => void) {
  const pretty = key.match(/.{1,4}/g)!.join('-');
  panel.innerHTML = `<section class="nj-action">${icon(ICONS.scroll, 52)}
    <h2>${preparing ? 'Save your next key' : 'Your recovery scroll'}</h2>
    <p>${preparing ? 'Keep both keys until you enter. Confirm within five minutes to replace the old key and sign out other devices.' : 'Save your recovery key somewhere private.'}
    Anyone with this key can take over your profile.</p>
    <input type="password" aria-label="New recovery key" readonly autocomplete="off">
    <div><button>Reveal</button><button>Copy key</button><button>Download .txt</button></div>
    <small role="status">You can only view this key here.</small>
    <button class="nj-gold">${preparing ? 'I saved it · Recover ninja' : 'I saved my key'}</button></section>`;
  const input = panel.querySelector('input')!, note = panel.querySelector('small')!;
  input.value = pretty;
  const [toggle, copy, download, finish] = panel.querySelectorAll('button');
  toggle!.onclick = () => {
    input.type = input.type === 'text' ? 'password' : 'text';
    toggle!.textContent = input.type === 'text' ? 'Hide' : 'Reveal';
  };
  copy!.onclick = async () => {
    try { await navigator.clipboard.writeText(pretty); note.textContent = 'Key copied. Store it privately.'; }
    catch { input.type = 'text'; input.select(); toggle!.textContent = 'Hide'; note.textContent = 'Copy the selected key manually.'; }
  };
  download!.onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['Four Winds recovery key\n\n' + pretty + '\n\nKeep private. Use Recover on the title screen.\n'], { type: 'text/plain' }));
    a.download = 'four-winds-recovery.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  finish!.onclick = done;
}
