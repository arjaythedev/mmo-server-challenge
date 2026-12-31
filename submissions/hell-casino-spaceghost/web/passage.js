// The register gives walking directions. Encounters happen at the engraved seals inside MAP01.
import { cue } from "./saloon-sound.js";
import { deck } from "./layout.js";
import { walkOnDeck, tableRoom } from "./lobby.js";

const encounters = [
  [
    "The purser lays out four calling cards. “Three seals will get you a key, honey.”",
    "Accept the midnight passage",
  ],
  [
    "The pianist left a measure unfinished. From behind the curtain, someone counts you in.",
    "Play the encore",
    "Even odds of two seals or losing two oil.",
  ],
  [
    "Madame’s painted hand is gloved. Its reflection is holding out a dance card.",
    "Promise her a dance",
    "Spend two oil for two seals.",
  ],
  [
    "A white orchid opens when your lamp goes out. The heron in the glass turns its head.",
    "Press a moon orchid",
    "Restore two oil. The orchid takes this stop’s seal.",
  ],
  [
    "A place is set in your name. The claret in the glass is still warm.",
    "Toast the hostess",
    "Two chances in three for two seals. Otherwise lose three oil.",
  ],
  [
    "The paddlewheel is turning upstream. The engineer offers you a little bottled fire.",
    "Feed the furnace",
    "Trade one seal for three oil.",
  ],
  [
    "The sounding book lists tomorrow’s sandbars. The pilot lends you his pencil.",
    "Mark the channel",
    "Gain one seal and one oil.",
  ],
  [
    "A trunk at the foot of the bridal bed holds two house favors. The bellhop will carry one to your next game against the house.",
    "Take the silver palisade",
    "Take the signet ring",
  ],
];
const $ = (id) => document.getElementById(id);
const EMPTY = {
  rev: 0,
  phase: 0,
  open: 0,
  seen: 0,
  seals: 0,
  oil: 0,
  favor: 0,
};
const stops = [203, 301, 302, 303, 304, 305, 306, 307].map((tag) =>
  deck.places.find((p) => p.tag === tag),
);
const names = stops.map((p) => p.name);
names[0] = "Purser’s bell";
export function midnightPassage(send) {
  let state = { ...EMPTY },
    at = -1,
    busy = false,
    aboard = false,
    seated = false,
    room = "",
    area = "",
    shown = "";
  function openStop(i) {
    return !!(state.open & (1 << (i - 1))) && !(state.seen & (1 << (i - 1)));
  }
  function canUse(i) {
    if (i === 0) return state.phase === 0 || state.phase === 4;
    if (i === 7) return state.phase === 2;
    return i > 0 && state.phase === 1 && openStop(i);
  }
  document.addEventListener("staircrossed", () => {
    $("feedback").textContent =
      "The landing clock still reads eleven. II below. III above.";
  });
  function text() {
    if (state.phase === 1)
      return state.seals + "/3 seals · " + state.oil + " lamp oil";
    if (state.phase === 2)
      return "Cabin Zero key · behind the portrait gallery";
    if (state.phase === 3)
      return (
        (state.favor === 1 ? "Silver palisade" : "Signet ring") +
        " · next house game"
      );
    if (state.phase === 4) return "Passage ended · return to the purser";
    return "";
  }
  function display() {
    const enabled = aboard && !seated && at >= 0 && canUse(at);
    $("inspect").hidden = !enabled;
    if (enabled)
      $("inspect").textContent =
        at === 0
          ? "E · Speak to the purser"
          : at === 7
            ? "E · Open the bridal trunk"
            : "E · " + names[at];
    $("passageState").textContent = text();
    if (
      $("encounter").open &&
      (!enabled || (busy === false && shown !== state.rev + "/" + at))
    )
      $("encounter").close();
    $("locationName").textContent = tableRoom?.name || area || room;
  }
  function choose(pick) {
    if (busy || !canUse(at)) return;
    busy = true;
    for (const b of $("encounterActions").children) b.disabled = true;
    send(state.rev, at, pick);
  }
  function inspect() {
    if (
      $("voyage").hidden ||
      $("inspect").hidden ||
      document.querySelector("dialog[open]")
    )
      return;
    shown = state.rev + "/" + at;
    $("encounterName").textContent = names[at];
    $("encounterText").textContent = encounters[at][0];
    $("terms").textContent =
      at === 0
        ? "Carry four measures of lamp oil. Visit any three of the four hosts for their seals, then find Cabin Zero."
        : at === 7
          ? "The palisade adds two defenses to your center lane. The ring starts your guards one rank higher."
          : "Signing the book costs one oil for one seal. " + encounters[at][2];
    const actions = $("encounterActions");
    actions.replaceChildren();
    function button(label, pick, disabled = false) {
      const b = document.createElement("button");
      b.textContent = label;
      b.disabled = disabled;
      b.onclick = () => choose(pick);
      actions.append(b);
    }
    if (at === 0 || at === 7) button(encounters[at][1], 0);
    else button("Sign the book", 0);
    if (at === 7) button(encounters[at][2], 1);
    else if (at > 0)
      button(
        encounters[at][1],
        1,
        (at === 2 && state.oil < 2) || (at === 5 && !state.seals),
      );
    $("encounter").showModal();
  }
  $("inspect").onclick = inspect;
  document.addEventListener("keydown", (e) => {
    if (
      e.key.toLowerCase() === "e" &&
      !e.repeat &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !$("inspect").hidden
    )
      inspect();
  });
  function directory() {
    const list = $("deckRoutes");
    list.replaceChildren();
    for (const p of deck.places.filter((p) => p.tag >= 401)) {
      const b = document.createElement("button");
      b.textContent = p.name;
      b.onclick = () => {
        $("register").close();
        walkOnDeck(
          p.x / deck.units,
          -p.y / deck.units,
          (p.face * Math.PI) / 180,
        );
      };
      list.append(b);
    }
    for (const [i, p] of stops.entries()) {
      if (i === 7 && state.phase !== 2 && state.phase !== 3) continue;
      const b = document.createElement("button");
      b.textContent =
        names[i] +
        (i > 0 && i < 7 && state.phase === 1
          ? openStop(i)
            ? " · expecting you"
            : state.seen & (1 << (i - 1))
              ? " · visited"
              : " · closed"
          : "");
      b.onclick = () => {
        $("register").close();
        walkOnDeck(
          p.x / deck.units,
          -p.y / deck.units,
          (p.face * Math.PI) / 180,
        );
      };
      list.append(b);
    }
  }
  return {
    floor(d) {
      aboard = !!(d.active && d.self);
      room = d.room.name;
      area = "";
      at = -1;
      if (aboard) {
        const pos = d.project(d.self, d.self),
          x = pos.x * deck.units,
          y = -pos.z * deck.units;
        let closest = Infinity;
        for (const [i, p] of stops.entries()) {
          const dist = Math.hypot(x - p.x, y - p.y);
          if (dist < closest) {
            closest = dist;
            if (dist < 164 && deck.nav.visible({ x, y }, p, false)) at = i;
            if (dist < (i === 0 ? 390 : 670)) area = names[i];
          }
        }
        if (Math.abs(y) > 3392) area = "Between II and III";
        else if (Math.abs(y) > 2784 && Math.abs(x) > 500)
          area = "Moonlight Promenade";
        if (!area && Math.abs(x) < 660 && y > 700) area = "Grand Cabin";
        if (!area && Math.abs(x) > 2340) area = "Hurricane Deck";
      }
      display();
    },
    snapshot(b) {
      const old = state;
      state = {
        rev: b.getUint32(0, true),
        phase: b.getUint8(4),
        open: b.getUint8(5),
        seen: b.getUint8(6),
        seals: b.getUint8(7),
        oil: b.getUint8(8),
        favor: b.getUint8(9),
      };
      busy = false;
      if ($("encounter").open) $("encounter").close();
      if (old.rev !== state.rev) {
        cue(state.phase === 4 ? "loss" : "stamp");
        const badge = $("passageState");
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
          badge.animate(
            [
              { transform: "scale(1.13) rotate(-2deg)" },
              { transform: "scale(1)" },
            ],
            { duration: 330 },
          );
        const feedback = $("feedback");
        if (state.phase === 1) {
          const next = stops.findIndex((p, i) => i > 0 && i < 7 && openStop(i));
          feedback.textContent =
            (old.phase === 1
              ? "The steward marks your card. "
              : "The purser lights your lamp. ") +
            (next > 0 ? names[next] + " is receiving." : "");
        } else if (state.phase === 2)
          feedback.textContent =
            "Three seals. Your brass key reads CABIN ZERO.";
        else if (state.phase === 3)
          feedback.textContent =
            "The bellhop carries your favor to the next house table.";
        else if (state.phase === 4)
          feedback.textContent =
            "Your passage is spent. The purser will deal another.";
        else feedback.textContent = "Your house favor is in play.";
      }
      display();
      directory();
    },
    seated(value) {
      seated = value;
      display();
    },
    directory,
    reset() {
      state = { ...EMPTY };
      busy = false;
      aboard = false;
      display();
      directory();
    },
  };
}
