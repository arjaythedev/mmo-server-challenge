import { cardFan, mark } from "./cards.js";
import { cue } from "./saloon-sound.js";
const $ = (id) => document.getElementById(id);
const relics = [
  ["Borrowed Eye", "See the top card before every hit."],
  ["Pearl Shears", "Snip your last card once each hand."],
  ["Silver Mirror", "On your first hit, draw two and keep either one."],
  [
    "Funeral Lace",
    "Your first bust card burns. You stand on the surviving hand.",
  ],
];
const laws = [
  "The house stands on 17. A tie returns your stake.",
  "The house must draw to 18. A tie returns your stake.",
  "Celeste stands on 17. She keeps ties.",
];
function total(cards) {
  let sum = 0,
    ace = false;
  for (const c of cards) {
    const r = c % 13;
    sum += r === 12 ? 1 : Math.min(10, r + 2);
    ace ||= r === 12;
  }
  return ace && sum <= 11 ? sum + 10 : sum;
}
export function supperTable({ send, canEnter, changed, returnToDeck, walkOut }) {
  const dialog = $("widowTable"),
    actions = $("widowActions");
  let state = null,
    rev = 0,
    busy = false,
    requested = false,
    confirm = false,
    leaveOnSettle = false;
  function command(op, pick = 0) {
    if (busy) return;
    busy = true;
    confirm = false;
    for (const node of actions.children) node.disabled = true;
    send(rev, op, pick);
  }
  function first() {
    if (busy) return;
    if (dialog.open && state && !requested && ![3, 4].includes(state.phase))
      return;
    requested = true;
    state = null;
    delete dialog.dataset.phase;
    $("widowRound").textContent = "The private salon";
    $("widowLeave").textContent = "Leave table ↗";
    $("widowCall").textContent = "Madame is shuffling.";
    for (const id of [
      "widowHouseValue",
      "widowValue",
      "widowPurse",
      "widowRack",
      "widowKeepsakes",
      "widowGuests",
      "widowTell",
      "stakePile",
    ])
      $(id).replaceChildren();
    cardFan($("widowHouse"), []);
    cardFan($("widowHand"), []);
    actions.replaceChildren();
    if (!dialog.open) dialog.showModal();
    changed();
    const allowed = canEnter();
    if (allowed === null) return;
    requested = false;
    if (!allowed) {
      idle("Finish your current table or bring five play chips.");
      return;
    }
    command(0);
  }
  function close() {
    if (dialog.open) dialog.close();
    requested = false;
    confirm = false;
    changed();
    returnToDeck();
  }
  function leave() {
    if (busy) return;
    if (state?.phase === 1 && !confirm) {
      confirm = true;
      paint();
      return;
    }
    if (state?.phase === 2) {
      leaveOnSettle = true;
      command(3);
      return;
    }
    if (state?.phase === 1) {
      leaveOnSettle = true;
      command(7);
      return;
    }
    close();
  }
  function walkPromenade() {
    close();
    walkOut();
  }
  $("widowLeave").onclick = leave;
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    leave();
  });
  function option(label, detail, fn, key = "") {
    const b = document.createElement("button");
    b.type = "button";
    const title = document.createElement("strong");
    title.textContent = label;
    b.append(title);
    if (detail) {
      const s = document.createElement("small");
      s.textContent = detail;
      b.append(s);
    }
    if (key) b.dataset.key = key;
    b.onclick = fn;
    b.disabled = busy;
    actions.append(b);
    return b;
  }
  function idle(reason) {
    $("widowCall").textContent = reason;
    $("widowTell").textContent = "";
    actions.replaceChildren();
    option("Return to the promenade", "", walkPromenade);
  }
  function paint() {
    if (!state || !dialog.open) return;
    const s = state,
      live = s.phase === 1,
      won = s.phase === 2,
      finished = s.phase >= 3;
    dialog.dataset.phase = s.phase;
    dialog.dataset.round = s.round;
    dialog.dataset.result = s.result;
    $("widowRound").textContent = [
      "The private salon",
      "First bell · the invitation",
      "Second bell · the supper",
      "Last bell · the reckoning",
    ][s.round];
    $("widowRack").textContent = s.rack + " in your rack";
    $("widowPurse").textContent =
      (finished && s.phase === 4 ? "Paid " : "On the felt ") +
      s.purse +
      " chips";
    const pot = $("stakePile"),
      count = s.purse / 5;
    while (pot.childElementCount < count) {
      const chip = document.createElement("i");
      chip.textContent = "⚜";
      chip.style.setProperty("--i", pot.childElementCount);
      pot.append(chip);
    }
    while (pot.childElementCount > count) pot.lastChild.remove();
    cardFan($("widowHand"), s.hand);
    cardFan($("widowHouse"), live ? [...s.house, 255] : s.house);
    $("widowValue").textContent = total(s.hand);
    $("widowHouseValue").textContent = live
      ? "showing " + total(s.house)
      : total(s.house);
    $("widowGuests").textContent = [
      s.chairs > 1 ? s.chairs + " passengers at her tables" : "",
      s.winner ? "Last to take her purse · " + s.winner : "",
    ]
      .filter(Boolean)
      .join("   ·   ");
    const held = relics.filter((_, i) => s.relics & (1 << i)).map((r) => r[0]);
    $("widowKeepsakes").textContent = held.length
      ? "Carried · " + held.join("  /  ")
      : "";
    $("widowLeave").textContent = won
      ? "Bank & leave ↗"
      : finished
        ? "Stand up ↗"
        : "Leave table ↗";
    const keepFocus = actions.contains(document.activeElement);
    actions.replaceChildren();
    if (keepFocus)
      queueMicrotask(() =>
        actions.querySelector("button:enabled")?.focus({ preventScroll: true }),
      );
    if (confirm) {
      $("widowCall").textContent = "Leave the chips on the felt?";
      $("widowTell").textContent = "Walking out gives the house this stake.";
      option("Stay for the hand", "", () => {
        confirm = false;
        paint();
      });
      option("Forfeit " + s.purse + " chips", "", leave);
      return;
    }
    if (s.phase === 0) {
      idle("The widow needs five play chips and an open seat.");
      return;
    }
    if (finished) {
      $("widowCall").textContent =
        s.phase === 3
          ? s.result === 5
            ? "Your chair will be waiting."
            : s.result === 3
              ? "Bust. She kept the ribbon."
              : "The house sends its love."
          : s.result === 2
            ? "A tie. Your stake comes home."
            : s.round === 3
              ? "You took the widow’s purse."
              : "You got up in time.";
      $("widowTell").textContent =
        s.phase === 4
          ? (s.round === 3 ? "Your portrait takes an empty frame. " : "") +
            s.purse +
            " play chips returned to your rack."
          : "The stake stays with Celeste. A fresh shoe and new keepsakes await.";
      option("Deal again · 5 chips", "A new invitation", first, "d").disabled =
        busy || s.rack < 5;
      option("Walk the promenade", "", walkPromenade);
      return;
    }
    if (s.offers) {
      $("widowCall").textContent = won
        ? "Take your winnings or tempt her again."
        : "“Wear something lucky, darlin’.”";
      $("widowTell").textContent = won
        ? (s.round === 1
            ? "Your brass key reads II½."
            : "The porter brings a coat in your size, dated tomorrow.") +
          " Pick a keepsake to risk all " +
          s.purse +
          " chips."
        : "Choose a keepsake for this run. " + laws[0];
      if (won)
        option(
          "Bank " + s.purse + " chips",
          "Leave with your winnings",
          () => command(3),
          "b",
        );
      relics.forEach(([name, note], i) => {
        if (s.offers & (1 << i)) option(name, note, () => command(4, i));
      });
      return;
    }
    if (s.fork) {
      $("widowCall").textContent = "Two reflections. Keep one.";
      $("widowTell").textContent = "The other card goes into the muck.";
      s.peek.forEach((v, i) =>
        option(mark(v), "Keep this card", () => command(6, i), String(i + 1)),
      );
      return;
    }
    $("widowCall").textContent =
      total(s.hand) === 21
        ? "Twenty-one. Ring the bell."
        : s.round === 3
          ? "“We settle at the last bell.”"
          : "“Another card, sweetheart?”";
    $("widowTell").textContent =
      laws[s.round - 1] +
      (s.peek[0] !== 255 ? "  The eye sees " + mark(s.peek[0]) + " next." : "");
    option("Hit", "Draw a card", () => command(1), "h");
    option("Stand", "Turn her cards", () => command(2), "s");
    if (s.relics & 2 && !(s.used & 2) && s.hand.length >= 2)
      option(
        "Snip " + mark(s.hand.at(-1)),
        "Once this hand",
        () => command(5),
        "x",
      );
  }
  document.addEventListener("keydown", (e) => {
    if (!dialog.open || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    const b = [...actions.children].find(
      (b) => b.dataset.key === e.key.toLowerCase(),
    );
    if (b) {
      e.preventDefault();
      b.click();
    }
  });
  return {
    open: first,
    get showing() {
      return dialog.open;
    },
    joined() {
      if (requested) first();
    },
    snapshot(b) {
      busy = false;
      confirm = false;
      rev = b.getUint32(0, true);
      const bytes = (i) => b.getUint8(i);
      const hand = (at, n) =>
        Array.from({ length: n }, (_, i) => bytes(at + i));
      const previous = state;
      state = {
        phase: bytes(4),
        round: bytes(5),
        purse: bytes(6),
        relics: bytes(7),
        offers: bytes(8),
        used: bytes(9),
        fork: bytes(10),
        result: bytes(11),
        hand: hand(16, bytes(12)),
        house: hand(28, bytes(13)),
        peek: hand(14, 2),
        rack: b.getUint32(40, true),
        chairs: b.getUint16(44, true),
        winner: new TextDecoder().decode(
          new Uint8Array(b.buffer, b.byteOffset + 47, bytes(46)),
        ),
      };
      if (!previous || previous.rev !== rev) {
        const outcome = state.phase >= 2 && previous?.phase === 1;
        cue(
          outcome
            ? state.result === 1 || state.result === 2
              ? "win"
              : "loss"
            : state.phase === 4
              ? "win"
              : "deal",
        );
      }
      state.rev = rev;
      if (leaveOnSettle) {
        leaveOnSettle = false;
        close();
      } else paint();
      return state.rack;
    },
    reset() {
      state = null;
      rev = 0;
      busy = false;
      confirm = false;
      requested = false;
      leaveOnSettle = false;
      if (dialog.open) {
        dialog.close();
        returnToDeck();
      }
    },
  };
}
