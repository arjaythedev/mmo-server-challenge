import {
  openFloor,
  closeFloor,
  coreFloor,
  setSeated,
  walkTo,
  walkOnDeck,
  walkThroughPortal,
  resumeWalk,
  tryTip,
  setTipAim,
  travel,
  destinations,
  currentRoom,
  roomLimit,
  speakOnFloor,
  separate,
  tableRoom,
  enterAtRail,
  returnToPromenade,
  walkToOtherChair,
} from "./lobby.js";
import { midnightPassage } from "./passage.js";
import { midnightRevue } from "./revue.js";
import { landmarks, hasStair } from "./rooms.js";
import { deck, buildBoard } from "./layout.js";
import { cardName, cardFan } from "./cards.js";
import { supperTable } from "./widow.js";
import { passengerChat } from "./chat.js";
import { crewVisits } from "./crew.js";
import { fightingRings, rings } from "./arena/game.js";
import { cardCase } from "./card-case.js";
import { gamingParlors } from "./parlors.js";
import { cue } from "./saloon-sound.js";

const $ = (id) => document.getElementById(id);
const names = ["Hold’em Keep", "Five-Card Front", "The Widow’s Twenty-One"],
  lanes = ["Port", "Center", "Starboard"];
const handNames = [
  "High card",
  "One pair",
  "Two pair",
  "Three of a kind",
  "Straight",
  "Flush",
  "Full house",
  "Four of a kind",
  "Straight flush",
];
const streets = [
  ["Preflop", "Flop", "Turn", "River"],
  ["Second street", "Third street", "Fourth street", "Fifth street"],
];
let ws,
  online = false,
  rackReady = false,
  pending = new Uint8Array(),
  wallet = 0,
  seq = 0,
  coreSeq = 0,
  choice = 0,
  lane = 1,
  near = -1,
  queued = false,
  finalist = false,
  table = null,
  waiting = false,
  chipTime = 0,
  confirmQuit = false;
let previewSeat = false,
  compSeq = 0;
let world,
  openingWorld,
  lastFloor,
  queueMessage = "",
  roomDigits = "",
  replaceDigit = true;
let canvas = $("scene");
const chat = passengerChat((scope, text, bytes) => {
  if (!online) return false;
  if (scope === 0 && separate) return speakOnFloor(text);
  return send(0xaa, 1 + bytes.length, (d, i) => {
    d.setUint8(i, scope);
    new Uint8Array(d.buffer, i + 1).set(bytes);
  });
});
document.addEventListener("floorchat", (e) => chat.line(e.detail));
document.addEventListener("floorchaterror", (e) => chat.reject(e.detail));

function interact(action, a, b) {
  if (arena.busy()) return;
  if (action === "table") select(a);
  if (action === "walk" && !table) walkOnDeck(a, b);
  if (action === "tip") tryTip(a);
  if (action === "lane") {
    lane = a;
    render();
  }
  if (action === "directory") openRegister();
}
function loadWorld() {
  if (!openingWorld) {
    openingWorld = import("./world.js")
      .then((m) => m.createWorld(canvas, interact, revue, arena))
      .then((ready) => {
        world = ready;
        setTipAim(world.aim);
        if (lastFloor) world.sync(lastFloor);
        render();
      })
      .catch((error) => {
        openingWorld = null;
        $("feedback").textContent =
          "The promenade could not open. Use the main menu to try again.";
        throw error;
      });
  }
  return openingWorld;
}
const supper = supperTable({
  send: (revision, action, pick) =>
    send(0xa8, 6, (d, i) => {
      d.setUint32(i, revision, true);
      d.setUint8(i + 4, action);
      d.setUint8(i + 5, pick);
    }),
  canEnter: () =>
    !online || !rackReady
      ? null
      : wallet >= 5 &&
        !queued &&
        !finalist &&
        !previewSeat &&
        (!table || table.phase === 3),
  changed: () => render(),
  returnToDeck: () => canvas.focus(),
  walkOut: () => returnToPromenade(),
});
export function enterPacket() {
  return loadWorld();
}
const passage = midnightPassage((rev, stop, pick) =>
  send(0xa6, 6, (d, i) => {
    d.setUint32(i, rev, true);
    d.setUint8(i + 4, stop);
    d.setUint8(i + 5, pick);
  }),
);
const revue = midnightRevue(openRegister);
const rackAvailable = () => online && rackReady;
const collection = cardCase(send);
const parlors = gamingParlors({deck, send, walk:walkOnDeck, changed:render,
  available: () => rackAvailable() && !arena.busy() && !tableRoom && !table && !queued && !finalist && !previewSeat && !supper.showing,
});
const arena = fightingRings({
  send, ready: rackAvailable,
  eligible: () => rackAvailable() && !parlors.seated() && !table && !queued && !finalist && !previewSeat && !supper.showing && !tableRoom,
  floor: () => lastFloor, hosted: separate, isBuild: () => world?.aboardBuild,
  prepare: (ring,engine) => world?.prepareRing(ring,engine),
  requireRing: async (ring, engine, spawn, yaw) => {
    await loadWorld();
    return world.requireRing(ring, engine, spawn, yaw);
  },
  heading: () => world?.heading ?? 0,
  walkToPortal: walkThroughPortal,
  resumeWalk,
  changed: render,
});
const crew = crewVisits({
  deck,
  walk: walkOnDeck,
  tableKind: () => tableRoom?.kind,
  available: () =>
    online && rackReady && !parlors.seated() && !arena.busy() && !table && !queued && !finalist && !previewSeat && !supper.showing,
  pauseWalk: render,
  fightCard: (area) => {
    const index = rings.findIndex((r) => r.name === area);
    if (index < 0 || arena.busy()) return;
    const ring = rings[index];
    arena.departing(index);
    walkOnDeck(ring.x / deck.units, -ring.y / deck.units, 0);
    arena.requestCard(index);
  },
});
for (const [i,id] of ["boilerRoute","moonwakeRoute"].entries()) {
  $(id).onclick=()=>{
    if (!lastFloor?.self || arena.busy()) return;
    $("register").close();
    arena.departing(i);
    const ring=rings[i];
    walkOnDeck(ring.x/deck.units,-ring.y/deck.units,0);
  };
}
document.addEventListener("world:floor", (e) => {
  lastFloor = e.detail;
  world?.sync(e.detail);
  arena.scan();
  parlors.scan(e.detail);
  crew.scan(e.detail);
  passage.floor(e.detail);
  revue.floor(e.detail);
});
document.addEventListener("world:pop", (e) => {
  world?.emitBurst(e.detail);
  if (revue.tip(e.detail)) world?.secondLine(e.detail);
});
document.addEventListener("world:clearPops", () => world?.clearPops());
function roomSigns(info) {
  $("roomNo").textContent =
    String(info.number) + (info.annex > 1 ? " · " + info.annex : "");
  $("locationName").textContent = tableRoom?.name || info.name;
  const [next, mirror] = destinations();
  $("nextDoor").textContent = "Door " + next + "  ›";
  $("mirrorDoor").textContent = "Mirror " + mirror + "  ◇";
}
document.addEventListener("floorroom", (e) => roomSigns(e.detail));
document.addEventListener("tableworld", ({ detail }) => {
  if (detail) canvas.dataset.tableWorld = detail.key;
  else delete canvas.dataset.tableWorld;
  $("locationName").textContent = detail?.name || currentRoom().name;
  render();
});
$("walkChair").onclick = () => { if (tableRoom) select(tableRoom.kind); };
$("returnPortal").onclick = () => returnToPromenade();
$("doorMark").onclick = () => returnToPromenade();
$("chairMark").onclick = walkToOtherChair;
$("nextDoor").onclick = () => travel(destinations()[0]);
$("mirrorDoor").onclick = () => travel(destinations()[1]);
function openRegister() {
  if (parlors.seated() || arena.busy()) return;
  if (
    !online ||
    supper.showing ||
    previewSeat || queued ||
    table?.phase === 1 ||
    table?.phase === 2 ||
    finalist
  )
    return;
  roomDigits = String(currentRoom().number);
  replaceDigit = true;
  $("dialed").textContent = roomDigits;
  $("registryStatus").textContent = "";
  passage.directory();
  $("register").showModal();
}
$("directory").onclick = openRegister;
$("dukeShortcut").onclick = () => {
  openRegister();
  if ($("register").open) {
    $("register").scrollTop = 0;
    $("dukeRoutes").querySelector("[data-duke]").focus({ preventScroll: true });
  }
};
for (const button of document.querySelectorAll("button[data-duke]"))
  button.onclick = () => arena.approachDoor(button.dataset.duke);
$("buildRoute").onclick = () => {
  if (!lastFloor?.self || !world) return;
  $("register").close();
  if (world.buildPassage()) walkOnDeck(buildBoard.x / deck.units, -buildBoard.y / deck.units, Math.PI);
};
$("buildMark").onclick = () => $("buildRoute").click();
$("lanternRoute").onclick = () => {
  if (!lastFloor?.self) return;
  world?.warmLantern();
  const room = lastFloor.room.number;
  const pos = lastFloor.project(lastFloor.self, lastFloor.self);
  const north = hasStair(room, true, separate) &&
    (!hasStair(room, false, separate) || pos.z < 1200 / deck.units);
  $("register").close();
  walkOnDeck(0, (north ? -3520 : 3520) / deck.units, north ? 0 : Math.PI);
};
$("guide").onclick = () => $("guidebook").showModal();
for (const close of document.querySelectorAll("dialog .close"))
  close.onclick = () => close.closest("dialog").close();
function go(n) {
  if (n < 1n || n > roomLimit()) {
    $("registryStatus").textContent =
      "Choose a room from 1 to " + roomLimit() + ".";
    return;
  }
  $("register").close();
  travel(n);
}
for (const [n, label] of landmarks)
  button($("landmarks"), label, false, () => go(n));
for (const [id, name] of names.entries())
  button($("tableRoutes"), "Walk to " + name, false, () => {
    $("register").close();
    select(id);
  });
function digit(d) {
  roomDigits = (replaceDigit ? "" : roomDigits) + d;
  replaceDigit = false;
  roomDigits = roomDigits.replace(/^0+(?=.)/, "").slice(0, 18);
  $("dialed").textContent = roomDigits;
}
for (const d of "1234567890") button($("digits"), d, false, () => digit(d));
$("erase").onclick = () => {
  roomDigits = roomDigits.slice(0, -1);
  replaceDigit = false;
  $("dialed").textContent = roomDigits || "—";
};
$("goRoom").onclick = () => go(BigInt(roomDigits || 0));
$("shareRoom").onclick = async () => {
  const room = new URL(location.href);
  // Invite the friend to this exact salon and annex with their own passenger name.
  for (const key of ["name", "alias", "renderer"]) room.searchParams.delete(key);
  const invite = {title: "Hell Casino", text: "Meet me aboard the Hellboat.", url: room.href};
  if (navigator.share) {
    try { await navigator.share(invite); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  try {
    await navigator.clipboard.writeText(room.href);
    $("registryStatus").textContent = "Room link copied. Send it to your friend.";
  } catch {
    $("registryStatus").textContent = room.href;
  }
};
document.addEventListener("floorfull", () => {
  $("feedback").replaceChildren("That annex is full. ");
  button($("feedback"), "Board the next annex", false, () => {
    travel(currentRoom().number, true);
    $("feedback").textContent = "";
  });
});
document.addEventListener("keydown", (e) => {
  if (parlors.seated() || arena.busy() || $("ringBill").open || $("voyage").hidden || e.metaKey || e.ctrlKey || e.altKey || e.repeat)
    return;
  if ($("register").open) {
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      digit(e.key);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      $("erase").click();
    } else if (e.key === "Enter" && e.target.tagName !== "BUTTON") {
      e.preventDefault();
      $("goRoom").click();
    }
    return;
  }
  if ($("guidebook").open || $("encounter").open || $("crewTalk").open || supper.showing) return;
  if (e.key.toLowerCase() === "r") {
    e.preventDefault();
    openRegister();
  }
  if (e.key === "?") $("guidebook").showModal();
  if (e.key.toLowerCase() === "e" && !table && near >= 0 && online && !queued)
    $("sit").click();
});
$("sit").onclick = () => {
  if (near === choice && online) {
    enterAtRail(choice);
    if (choice === 2) {
      supper.open();
      return;
    }
    previewSeat = true;
    render();
  }
};
$("stand").onclick = () => {
  previewSeat = false;
  table = null;
  render();
};
function send(op, size, write) {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  const d = new DataView(new ArrayBuffer(size + 3));
  d.setUint16(0, size + 1, true);
  d.setUint8(2, op);
  write(d, 3);
  ws.send(d.buffer);
  return true;
}
function command(verb, arg = 0, l = lane) {
  if (arena.busy() || !online || waiting) return;
  waiting = true;
  confirmQuit = false;
  send(0xa0, 11, (d, i) => {
    d.setUint32(i, ++seq, true);
    d.setUint8(i + 4, verb);
    d.setUint8(i + 5, arg);
    d.setUint8(i + 6, l);
    d.setUint32(i + 7, table?.rev || 0, true);
  });
  render();
}
function select(id, walk = true) {
  if (arena.busy() || (table && table.phase !== 3) || queued) return;
  choice = id;
  table = null;
  $("feedback").textContent = "";
  if (walk) {
    previewSeat = false;
    walkTo(id);
  }
  render();
}
$("widowTab").onclick = () => select(2);
$("deckWidow").onclick = () => {
  if (near === 2) { enterAtRail(2); supper.open(); }
  else walkTo(2, () => { if (near === 2) supper.open(); });
};
$("holdTab").onclick = () => select(0);
$("studTab").onclick = () => select(1);

document.addEventListener("floortarget", (e) => select(e.detail, false));
document.addEventListener("floorreach", (e) => {
  near = e.detail;
  if (near < 0 && !table) previewSeat = false;
  if (!queued && (!table || table.phase === 3) && near >= 0) {
    choice = near;
  }
  render();
});
$("solo").onclick = () => command(1, choice);
$("duel").onclick = () => command(2, choice);
$("tournament").onclick = () => command(3, choice);
$("leave").onclick = () => {
  if (table?.phase === 1 || table?.phase === 2) {
    if (!confirmQuit) {
      confirmQuit = true;
      $("leave").textContent = "Confirm forfeit";
      return;
    }
  }
  command(6);
};
function use(aim) {
  if (!online || performance.now() < chipTime) return false;
  chipTime = performance.now() + 1050;
  const seq = ++coreSeq;
  const d = new DataView(new ArrayBuffer(14));
  d.setUint16(0, 5, true);
  d.setUint8(2, 0xa4);
  d.setUint32(3, aim, true);
  d.setUint16(7, 5, true);
  d.setUint8(9, 3);
  d.setUint32(10, seq, true);
  ws.send(d.buffer);
  if (aim === 0xffffffff) compSeq = seq;
  return true;
}
$("bell").onclick = () => use(0xffffffff);
function button(root, label, disabled, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  b.disabled = disabled;
  b.onclick = fn;
  root.append(b);
  return b;
}
// The three felt miniatures track the same public defenses as the lane controls.
const markers = lanes.map((name) => {
  const berth = document.createElement("div"),
    stack = document.createElement("i"),
    boat = document.createElement("i"),
    label = document.createElement("span");
  stack.className = "fort";
  boat.className = "packet";
  label.textContent = name;
  berth.append(stack, boat, label);
  $("miniatures").append(berth);
  return berth;
});
function paintLanes(t, previous) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const [i, berth] of markers.entries()) {
    const before = previous?.hand === t.hand ? previous : null;
    const struck =
      before &&
      (before.def[i] > t.def[i] ||
        before.other[i] > t.other[i] ||
        (t.kind === 0 && before.raidLane === i && before.street !== t.street));
    berth.classList.toggle(
      "target",
      t.phase === 1 && !t.kind && t.raidLane === i,
    );
    berth.classList.toggle("broken", t.kind === 1 && t.def[i] === 0);
    berth.style.setProperty("--levels", Math.min(8, t.def[i]));
    berth.style.setProperty("--rival", Math.min(6, t.other[i]));
    if (struck && !reduced)
      berth.animate(
        [
          { transform: "translateY(0)", backgroundColor: "#b9744999" },
          { transform: "translateY(-3px)" },
          { transform: "translateY(0)", backgroundColor: "transparent" },
        ],
        { duration: 460 },
      );
  }
}
function render() {
  crew.scan(lastFloor);
  const t = table,
    kind = t?.kind ?? choice,
    playing = !!t && t.phase !== 3,
    atTable = online && near === choice;
  const inChair = !!(previewSeat || supper.showing || t || queued || finalist);
  setSeated(parlors.seated() || arena.busy() || $("crewTalk").open || playing || finalist || previewSeat || supper.showing || (!!tableRoom && inChair));
  chat.context(arena.busy() || !online || supper.showing || finalist || (previewSeat && !playing) ? null : playing ? 1 : 0);
  const offPromenade = parlors.seated() || arena.busy() || !!tableRoom || playing || queued || finalist || previewSeat || supper.showing;
  $("dukeShortcut").hidden = !online || offPromenade;
  $("dukeRoutes").hidden = offPromenade;
  passage.seated(offPromenade);
  revue.seated(offPromenade);
  let chair = null;
  if (supper.showing && tableRoom?.kind === 2) chair = 2;
  else if (previewSeat || (tableRoom && (queued || finalist))) chair = choice;
  world?.setTable(t, lane, chair);
  $("tableDoors").hidden = !tableRoom || inChair;
  $("walkChair").hidden = near === tableRoom?.kind;
  $("stand").textContent = tableRoom ? "Stand up" : "Back to the promenade";
  document.body.classList.toggle("at-table", !!t || previewSeat);
  $("seat").hidden = supper.showing || !(t || queued || atTable);
  $("pokerFelt").hidden = !t;
  $("deckWidow").disabled = !online || playing || queued || previewSeat || finalist;
  $("sit").firstChild.textContent =
    kind === 2 ? "Play · 5 chips " : "Sit down ";
  if (t) {
    $("pokerFelt").dataset.kind = kind;
    const n = kind ? t.street + 2 : 2;
    cardFan($("pokerMine"), t.mine.slice(0, n));
    cardFan($("pokerEnemy"), t.foe.slice(0, n));
    cardFan($("pokerBoard"), kind ? [] : t.board.filter((id) => id !== 255));
  }
  $("bank").textContent = online ? wallet.toLocaleString() : "—";
  if (parlors.seated()) $("parlorRack").textContent = $("bank").textContent;
  $("tableName").textContent = names[kind];
  $("subtitle").textContent = t
    ? kind
      ? "Five-card stud · lane defense"
      : "Texas hold’em · fortress defense"
    : kind === 2
      ? "Private blackjack · 5 play chips"
      : "25 play chips per seat";
  $("directory").disabled = !online || playing || finalist || previewSeat || queued;
  $("holdTab").disabled =
    $("studTab").disabled =
    $("widowTab").disabled =
      playing || queued;
  $("bell").disabled = !online;
  $("sit").hidden = !!t || queued || previewSeat;
  $("entrance").hidden = !previewSeat || !!t || queued;
  $("round").hidden = !t;
  $("stand").hidden =
    (!previewSeat && t?.phase !== 3) || playing || finalist || queued;
  for (const id of ["solo", "duel", "tournament"])
    $(id).disabled = !atTable || waiting || wallet < 25;
  $("leave").hidden = !playing && !queued;
  $("leave").textContent = confirmQuit
    ? "Confirm forfeit"
    : queued
      ? "Leave queue"
      : "Leave table";
  if (!t) {
    $("result").textContent = queued ? queueMessage : "";
    return;
  }
  $("spokenCards").textContent =
    "Your hand " +
    t.mine
      .slice(0, kind ? 5 : 2)
      .map(cardName)
      .join(", ") +
    ". Opponent " +
    t.foe
      .slice(0, kind ? 5 : 2)
      .map(cardName)
      .join(", ") +
    ". " +
    (kind ? "" : "Board " + t.board.map(cardName).join(", "));
  const my = t.who === t.turn,
    locked = waiting || !online;
  $("matchInfo").textContent =
    (t.leg === 1 ? "Semifinal · " : t.leg === 2 ? "Final · " : "") +
    (t.pvp
      ? "Rival aboard"
      : "Playing the house · " + (kind ? "The Horned Porter" : "Baptiste")) +
    " · Hand " +
    t.hand +
    "/5 · " +
    streets[kind][t.street] +
    " · Pot " +
    t.pot;
  const controls = $("actions"),
    gates = $("lanes");
  controls.replaceChildren();
  gates.replaceChildren();
  lanes.forEach((n, i) => {
    const b = button(
      gates,
      n + " " + t.def[i] + " / " + t.other[i],
      locked || t.phase === 3,
      () => {
        lane = i;
        render();
      },
    );
    b.classList.toggle("active", i === lane);
    b.classList.toggle("raid", !kind && t.phase === 1 && i === t.raidLane);
    b.dataset.kind = kind;
    b.style.setProperty("--strength", Math.min(1, t.def[i] / 6));
    b.setAttribute("aria-pressed", String(i === lane));
  });
  const stacks = "You " + t.chips + " · Rival " + t.enemy + " chips.";
  if (t.phase === 1) {
    $("result").textContent = (my ? "Your move. " : "Rival’s move. ") + stacks;
    $("tip").textContent = kind
      ? "Lane numbers are your towers / their towers. A guard stops incoming minions in that lane."
      : "Incoming raid: " +
        t.raid +
        " at " +
        lanes[t.raidLane] +
        ". Numbers are your sentries / theirs.";
    if (t.raised) {
      button(controls, "Call 2", locked || !my, () => command(4, 4));
    } else {
      button(controls, kind ? "Guard lane" : "Guard gate", locked || !my, () =>
        command(4, 0),
      );
      button(
        controls,
        kind ? "Push · 2" : "Build sentry · 2",
        locked || !my || t.chips < 3 || (!kind && t.def[lane] >= 9),
        () => command(4, 1),
      );
      button(
        controls,
        "Raise 2",
        locked || !my || t.chips < 3 || t.enemy < 3,
        () => command(4, 2),
      );
    }
    button(controls, "Fold hand", locked || !my, () => command(4, 3));
  } else {
    const who =
      t.winner === 2 ? "Split" : t.winner === t.who ? "You won" : "Rival won";
    $("result").textContent =
      who + (t.phase === 3 ? " the run. " : " the hand. ") + stacks;
    $("tip").textContent = t.folded
      ? "Hand ended by a fold."
      : handNames[t.mineRank] + " against " + handNames[t.foeRank] + ".";
    if (t.phase === 2) {
      const done = !!(t.ready & (1 << t.who));
      $("tip").textContent += done
        ? " Waiting for the next hand."
        : " Choose one upgrade before the next deal.";
      button(controls, "Take 4 chips", locked || done, () => command(5, 0));
      button(
        controls,
        kind ? "Repair tower" : "Add sentry",
        locked || done || t.def[lane] >= 9,
        () => command(5, 1),
      );
      button(
        controls,
        kind ? "Train minions" : "Train guards",
        locked || done || t.perk >= 2,
        () => command(5, 2),
      );
      if (!t.oath) {
        button(controls, "Lace Parasol · guard all three", locked || done, () =>
          command(5, 3),
        );
        button(
          controls,
          kind
            ? "Funeral Bell · strike a second lane"
            : "Funeral Bell · raid while building",
          locked || done,
          () => command(5, 4),
        );
      }
    }
  }
  if (t.oath)
    $("tip").textContent +=
      " " +
      (t.oath === 1
        ? "Lace Parasol covers all three when you guard."
        : kind
          ? "Funeral Bell strikes the next lane when you push."
          : "Funeral Bell costs your rival two chips when you build at the raid.");
}
function processFrame(op, b) {
  if (op === 0xb1) { collection.snapshot(b); return; }
  if (op === 0xaf) { parlors.snapshot(b); return; }
  if (op === 0xad) { arena.snapshot(b); return; }
  const u = (i) => b.getUint32(i, true),
    s = (i) => b.getUint16(i, true),
    v = (i) => b.getUint8(i);
  if (op === 0x81) {
    online = true;
    collection.joined();
    $("feedback").textContent = "";
    $("status").textContent = "Aboard";

    openFloor(
      u(0),
      b.getFloat32(8, true),
      b.getFloat32(12, true),
      (x, y) =>
        send(2, 12, (o, i) => {
          o.setUint32(i, ++coreSeq, true);
          o.setFloat32(i + 4, x, true);
          o.setFloat32(i + 8, y, true);
        }),
      use,
      (layer) => send(4, 5, (o, i) => {
        o.setUint32(i, ++coreSeq, true);
        o.setUint8(i + 4, layer);
      }),
      new TextDecoder().decode(new Uint8Array(b.buffer, b.byteOffset + 17, v(16))),
    );
    render();
  } else if (op === 0xab && b.byteLength && (!separate || v(0) === 1)) {
    chat.line(b);
  } else if (op === 0x88 && b.byteLength === 2 && v(0) === 0xaa) {
    chat.reject(v(1));
  } else if ((op >= 0x82 && op <= 0x87) || op === 0xa5) {
    if (op === 0x85 && u(0) === compSeq) {
      $("compResult").textContent =
        "The house sent " + [1, 5, 25, 100, 1000, 10000][s(4)] + " chips.";
    }
    coreFloor(op, b);
  } else if (op === 0xa9 && b.byteLength === 64) {
    wallet = supper.snapshot(b);
    render();
  } else if (op === 0xa7 && b.byteLength === 10) {
    passage.snapshot(b);
  } else if (op === 0xa1 && b.byteLength === 4) {
    wallet = u(0);
    rackReady = true;
    supper.joined();
    render();
  } else if (op === 0xa2 && b.byteLength === 56) {
    previewSeat = false;
    const previous = table;
    table = {
      rev: u(0),
      kind: v(4),
      phase: v(5),
      hand: v(6),
      street: v(7),
      who: v(8),
      turn: v(9),
      raised: v(10),
      ready: v(11),
      winner: v(12),
      raidLane: v(13),
      raid: v(14),
      perk: v(15) & 15,
      oath: v(15) >> 4,
      chips: s(16),
      enemy: s(18),
      pot: s(20),
      def: [v(22), v(23), v(24)],
      other: [v(25), v(26), v(27)],
      board: Array.from({ length: 5 }, (_, i) => v(28 + i)),
      mine: Array.from({ length: 5 }, (_, i) => v(33 + i)),
      foe: Array.from({ length: 5 }, (_, i) => v(38 + i)),
      pvp: v(43),
      leg: v(44),
      mineRank: v(45),
      foeRank: v(46),
      folded: v(47),
    };
    paintLanes(table, previous);
    if (!previous || previous.hand !== table.hand) cue("deal");
    else if (previous.rev !== table.rev) {
      cue(
        table.phase !== 1 && previous.phase === 1
          ? table.winner === table.who
            ? "win"
            : "loss"
          : "guard",
      );
      const effect = $("pokerFelt");
      effect.dataset.beat =
        table.phase !== 1
          ? table.winner === table.who
            ? "win"
            : "loss"
          : "guard";
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        effect.animate(
          [
            { transform: "translateX(-50%) scale(1.02)" },
            { transform: "translateX(-50%) scale(1)" },
          ],
          { duration: 250 },
        );
    }
    wallet = u(52);
    finalist = false;
    choice = table.kind;
    queued = false;
    waiting = false;
    confirmQuit = false;
    render();
  } else if (op === 0xa3 && b.byteLength === 8) {
    waiting = false;
    confirmQuit = false;
    wallet = u(4);
    const code = v(0);
    if (code <= 6 || code === 8) previewSeat = false;
    if (code <= 6 || code === 8) finalist = code === 4;
    if (code === 0) {
      queued = false;
      table = null;
      $("feedback").textContent = "You left the table.";
    }
    if (code === 1 || code === 2 || code === 4) {
      queued = true;
      table = null;
      queueMessage =
        code === 4
          ? "Semifinal won. Waiting for the other finalist."
          : (code === 1 ? "Duel queue" : "Tournament entry") +
            " · " +
            v(2) +
            " of " +
            v(3) +
            " seats";
    }
    if (code === 5 || code === 6) {
      queued = false;
      $("feedback").textContent =
        code === 6
          ? "Tournament champion. The 100-chip purse is yours."
          : "Eliminated from the bracket.";
    }
    if (code >= 7) {
      if (code === 8) queued = false;
      $("feedback").textContent =
        code === 9
          ? "That decision is closed. Check the current hand."
          : code === 8
            ? "A seat opened up. Enter again."
            : "A seat costs 25 chips. Finish your current table or draw a comp.";
    }
    render();
  }
}
function board() {
  if (ws && ws.readyState < WebSocket.CLOSING) return;
  const u = new URL("ws", location.href);
  u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  pending = new Uint8Array();
  coreSeq = 0;
  seq = 0;
  chipTime = 0;
  waiting = false;
  table = null;
  queued = false;
  finalist = false;
  ws = new WebSocket(u);
  ws.binaryType = "arraybuffer";
  $("status").textContent = "Boarding";
  ws.onopen = () => {
    const requested = new URLSearchParams(location.search).get("name");
    const alias =
      (requested || "Guest " + Math.floor(1000 + Math.random() * 9000))
        .replace(/[^a-zA-Z0-9 _.-]/g, "")
        .slice(0, 16) || "Passenger";
    const n = new TextEncoder().encode(alias);
    send(1, n.length + 1, (d, i) => {
      d.setUint8(i, n.length);
      new Uint8Array(d.buffer, i + 1).set(n);
    });
  };
  ws.onmessage = (e) => {
    const chunk = new Uint8Array(e.data),
      bytes = new Uint8Array(pending.length + chunk.length);
    bytes.set(pending);
    bytes.set(chunk, pending.length);
    const d = new DataView(bytes.buffer);
    let k = 0;
    while (k + 3 <= bytes.length) {
      const n = d.getUint16(k, true);
      if (!n) {
        ws.close();
        return;
      }
      if (k + 2 + n > bytes.length) break;
      processFrame(bytes[k + 2], new DataView(bytes.buffer, k + 3, n - 1));
      k += n + 2;
    }
    pending = bytes.slice(k);
  };
  ws.onclose = () => {
    parlors.reset();
    collection.reset();
    arena.reset();
    online = false;
    rackReady = false;
    lastFloor = null;
    supper.reset();
    previewSeat = false;
    table = null;
    queued = false;
    finalist = false;
    waiting = false;
    near = -1;
    closeFloor();
    passage.reset();
    revue.reset();
    $("status").textContent = "Disconnected";
    $("feedback").textContent = "The gangway is reconnecting.";
    setTimeout(board, 2500);
    render();
  };
}
render();
board();
