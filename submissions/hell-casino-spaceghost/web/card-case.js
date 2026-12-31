import { cardFan, cardName } from "./cards.js";
import { cardAlbum } from "./album.js";
import { useGlass } from "./lantern/boarding.js";
const el = (id) => document.getElementById(id);
const facets = ["Strike", "Guard", "Mend", "Stride"];
function value(card, xp) {
  return 1 + Math.floor((xp - 1) / 4) + Number(card % 13 >= 9);
}
function effect(card, xp) {
  const power = value(card, xp),
    suit = Math.floor(card / 13);
  return (
    [
      2 * power + " extra damage",
      power + " incoming damage blocked per hit",
      2 * power + " life every four seconds",
      4 * power + "% faster movement",
    ][suit] +
    " in the pits. Midnight Passage starts with " +
    (power >= 3 ? 2 : 1) +
    " extra oil."
  );
}
export function cardCase(send) {
  const group = el("caseCollection"),
    status = el("caseEquipment"),
    key = "hellboat.cardcase.v1";
  const refresh = useGlass ? cardAlbum(group) : null;
  let selected = 255,
    timer,
    retries = 0,
    openKey = "";
  function reclaim() {
    if (!openKey || selected !== 255 || retries++ >= 5) return;
    const bytes = Uint8Array.from(openKey.match(/../g), (s) => parseInt(s, 16));
    send(0xb0, 17, (d, i) => {
      d.setUint8(i, 1);
      new Uint8Array(d.buffer, i + 1, 16).set(bytes);
    });
  }
  function joined() {
    try {
      openKey = sessionStorage.getItem(key) || localStorage.getItem(key) || "";
    } catch {
      openKey = "";
    }
    if (/^[a-f0-9]{32}$/.test(openKey)) reclaim();
    else openKey = "";
  }
  function snapshot(b) {
    if (b.byteLength !== 122) return;
    selected = b.getUint8(0);
    const found = b.getUint8(1);
    if (selected < 52) {
      clearTimeout(timer);
      openKey = Array.from(new Uint8Array(b.buffer, b.byteOffset + 2, 16), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
      try {
        sessionStorage.setItem(key, openKey);
        localStorage.setItem(key, openKey);
      } catch {
        /* Play without device storage. */
      }
    } else if (openKey) {
      clearTimeout(timer);
      timer = setTimeout(reclaim, 3000);
    }
    const entries = [];
    for (let i = 0; i < 52; i++) {
      const xp = b.getUint8(18 + i);
      if (!xp) continue;
      const btn = document.createElement("button"),
        fan = document.createElement("span"),
        detail = document.createElement("small");
      const who = b.getUint8(70 + i);
      cardFan(fan, [i]);
      detail.textContent = xp + " XP · " + facets[Math.floor(i / 13)];
      const source = (who & 3) === 3 ? "House & rivals" : who & 2 ? "Rival" : "House";
      btn.dataset.source = source;
      btn.title = cardName(i) + " · " + source + " · " + effect(i, xp);
      btn.setAttribute("aria-label", btn.title);
      btn.setAttribute("aria-pressed", String(i === selected));
      btn.onclick = () =>
        send(0xb0, 2, (d, off) => {
          d.setUint8(off, 2);
          d.setUint8(off + 1, i);
        });
      btn.append(fan, detail);
      entries.push(btn);
    }
    group.replaceChildren(...entries);
    refresh?.();
    status.textContent =
      selected < 52
        ? "Equipped · " + cardName(selected) + " · " + effect(selected, b.getUint8(18 + selected))
        : "Win a parlor game or a card-table showdown to capture your first card.";
    el("caseCount").textContent = entries.length + " / 52";
    el("ringCharm").textContent =
      selected < 52 ? cardName(selected) + " · " + effect(selected, b.getUint8(18 + selected)) : "";
    if (found < 52) {
      const line = cardName(found) + " · " + b.getUint8(18 + found) + " XP";
      el("parlorCapture").textContent = "Captured " + line;
      el("feedback").textContent = "Captured " + line;
    }
  }
  function reset() {
    clearTimeout(timer);
    selected = 255;
    retries = 0;
    openKey = "";
    group.replaceChildren();
    refresh?.();
    el("caseCount").textContent = "0 / 52";
    el("ringCharm").textContent = "";
    status.textContent = "Win a parlor game or a card-table showdown to capture your first card.";
  }
  return { joined, snapshot, reset };
}
