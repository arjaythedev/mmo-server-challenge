// The native staff roster supplies the same names, positions and conversations in either view.
export function crewVisits({ deck, available, tableKind, walk, fightCard, pauseWalk }) {
  const $ = (id) => document.getElementById(id);
  const sign = $("crewSign"),
    dialog = $("crewTalk"),
    destination = $("crewDestination");
  let nearby = null,
    speaking = null,
    lastArea,
    lastX,
    lastY,
    lastTable;
  const tables = [0, 1, 12];
  const ringForHost = new Map([["Boiler Ring","Boiler Ring"], ["Moonwake Ring","Moonwake Ring"],
    ...deck.places.filter(p => p.portal).map(p => [p.parlor, p.ring === 0 ? "Boiler Ring" : "Moonwake Ring"])]);
  for (const [i, member] of deck.staff.entries()) {
    if (!member.greeting) continue;
    destination.add(new Option(member.area + " · " + member.name.split(",")[0], i));
  }
  function visit() {
    if (!nearby || !available() || document.querySelector("dialog[open]")) return;
    speaking = nearby;
    $("crewBerth").textContent = speaking.area;
    $("crewName").textContent = speaking.name;
    $("crewLine").textContent = speaking.greeting;
    $("crewAsk").textContent = speaking.question;
    $("crewAsk").hidden = false;
    $("crewCard").hidden = !ringForHost.has(speaking.area);
    $("crewCard").textContent = $("ringSign").hidden ? "Walk to the fight card" : "Open the fight card";
    const face = dialog.querySelector(".crew-face");
    face.style.backgroundPosition =
      ((speaking.portrait % 4) * 100) / 3 + "% " + Math.floor(speaking.portrait / 4) * 50 + "%";
    if (document.pointerLockElement) document.exitPointerLock();
    sign.hidden = true;
    dialog.showModal();
    pauseWalk();
  }
  function scan(f) {
    const self = f?.self,
      room = tableKind();
    if (!self || !available()) {
      nearby = null;
      lastX = undefined;
    } else if (self.x !== lastX || self.y !== lastY || room !== lastTable) {
      lastX = self.x;
      lastY = self.y;
      lastTable = room;
      const p = f.project(self, self),
        from = { x: p.x * deck.units, y: -p.z * deck.units };
      let nearest = 184 * 184;
      nearby = null;
      for (const [i, m] of deck.staff.entries()) {
        if (!m.greeting || (room !== undefined && tables[room] !== i)) continue;
        const dx = from.x - m.x,
          dy = from.y - m.y,
          distance = dx * dx + dy * dy;
        if (distance < nearest && deck.nav.visible(from, m, false)) {
          nearby = m;
          nearest = distance;
        }
      }
    }
    const next = nearby;
    if (dialog.open && nearby !== speaking) dialog.close();
    if (next && lastArea !== next.area) {
      sign.textContent = "Talk to " + next.name.split(",")[0] + " · H";
      lastArea = next.area;
    }
    const hide = !next || dialog.open;
    if (sign.hidden !== hide) sign.hidden = hide;
  }
  sign.onclick = visit;
  $("crewAsk").onclick = () => {
    if (!speaking) return;
    $("crewLine").textContent = speaking.answer;
    $("crewAsk").hidden = true;
    ($("crewCard").hidden ? $("crewBye") : $("crewCard")).focus();
  };
  $("crewCard").onclick = () => {
    const area = speaking?.area;
    dialog.close();
    pauseWalk();
    fightCard(ringForHost.get(area));
  };
  $("crewBye").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    speaking = null;
    sign.hidden = !nearby;
    pauseWalk();
  });
  window.addEventListener("keydown", (e) => {
    if (
      e.code !== "KeyH" ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.isComposing ||
      /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) ||
      document.querySelector("dialog[open]")
    )
      return;
    if (nearby && available()) {
      e.preventDefault();
      visit();
    }
  });
  $("crewRoute").onclick = () => {
    if (!available()) return;
    const host = deck.staff[Number(destination.value)];
    if (!host) return;
    // Stop a few paces from the sprite, facing the member of staff.
    for (const [dx, dy] of [
      [0, -72],
      [0, 72],
      [72, 0],
      [-72, 0],
    ]) {
      const x = host.x + dx,
        y = host.y + dy;
      if (!deck.nav.canWalk(x, y) || !deck.nav.visible({ x, y }, host, false)) continue;
      $("register").close();
      walk(x / deck.units, -y / deck.units, Math.atan2(-dx, -dy));
      break;
    }
  };
  return { scan };
}
