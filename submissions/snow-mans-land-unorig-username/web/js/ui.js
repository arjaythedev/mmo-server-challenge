// Title screen (spec 5.4, 7.4) and small DOM helpers. Colours and names are the palette of record.
export const TEAMS = [
  { name: 'Team Candy Cane', color: '#D55E00', pattern: 'stripes', blurb: 'Sweet, sharp, striped.' },
  { name: 'The Evergreens', color: '#009E73', pattern: 'chevrons', blurb: 'Never lose their colour.' },
  { name: 'Team Yellow Snow', color: '#D99A00', pattern: 'dots', blurb: 'You were warned.' },
  { name: 'The Frostbites', color: '#2F5BD3', pattern: 'rings', blurb: 'They bite back.' },
];

// Resolves with {name, team} (team is null when the player picks nothing: the server assigns one).
export function titleScreen(root) {
  return new Promise((resolve) => {
    let team = null;
    root.innerHTML = `<div class="card">
      <h1>Snow Man's Land</h1>
      <p class="tag">No man's land? Snow man's land.</p>
      <p class="how">WASD or arrows: walk. Mouse or Space: throw. <b>C</b>: take the crown.</p>
      <p class="how"><b>QUEEN &gt; ELF &gt; YETI &gt; QUEEN</b></p>
      <ul><li>Queens freeze Elves.</li>
      <li>Elves wrap Yetis back into Elves.</li>
      <li>Yetis topple Queens; a present buys a suit at the Yeti Pass.</li></ul>
      <p class="how"><b>Four ways to win a round</b></p>
      <ul><li><b>Snowdown:</b> topple 3 enemy Queens.</li>
      <li><b>Stuffed Stocking:</b> carry presents from Santa's ring to your Queen.</li>
      <li><b>Sleigh Ride:</b> most paint in Santa's ring when he lifts off, 3 times in a row.</li>
      <li><b>Snow Day:</b> most snow painted when time runs out.</li></ul>
      <input id="nm" type="text" maxlength="16" placeholder="Your name" autocomplete="off">
      <div class="teams"></div>
      <button class="play">Play</button>
      <p class="tip">Never eat the yellow snow.</p></div>`;
    const grid = root.querySelector('.teams');
    const btns = TEAMS.map((t, i) => {
      const b = document.createElement('button');
      b.className = 'team';
      b.setAttribute('aria-pressed', 'false');
      const sw = document.createElement('span');
      sw.className = 'sw';
      sw.style.background = t.color;
      const nm = document.createElement('b');
      nm.append(sw, t.name);
      const sm = document.createElement('small');
      sm.textContent = `${t.blurb} (${t.pattern})`;
      b.append(nm, sm);
      b.onclick = () => {
        team = team === i ? null : i; // click again to leave it to the server
        btns.forEach((x, j) => x.setAttribute('aria-pressed', String(j === team)));
      };
      grid.append(b);
      return b;
    });
    const go = () => { root.hidden = true; resolve({ name: root.querySelector('#nm').value.trim(), team }); };
    root.querySelector('.play').onclick = go;
    root.querySelector('#nm').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    root.querySelector('#nm').focus();
  });
}

let toastTimer = 0;
export function toast(text, ms = 3500) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
