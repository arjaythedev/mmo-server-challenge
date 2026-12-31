// Both native renderers share a fight card, controls and presentation.
import { warmMobs, setMobArt } from "./cast-art.js";
import { drills } from "./cast.js";
import { inPillar } from "./geometry.js";
import { canStand, chart } from "./district.js";
import { guns } from "./roster.js";
import { shotMotion } from "./light.js";
import { cue } from "../saloon-sound.js";
import { deck, enginePortals } from "../layout.js";
import { halfOpening, crossDoor, ringMouth, throughDoor } from "./portals.js";
export const rings = [
  { name: "Boiler Ring", key: "boiler-ring", x: -432, y: -2368 },
  { name: "Moonwake Ring", key: "moonwake-ring", x: 1952, y: 2500 },
  { name: "Bonded Freight · Coliseum", key: "bonded-freight", x: 4800, y: 0, wide: true },
  { name: "Dead Letter Quay · Zombie hunt", key: "dead-letter-quay", x: 4800, y: 2240, wide: true },
  { name: "Last Lantern · Ferry Watch", key: "dead-letter-quay", x: 4800, y: 2240, wide: true },
];
const stakes = [0, 5, 25],
  tau = 2 * Math.PI;
const $ = (id) => document.getElementById(id);
const bindings = {
  KeyW: 1,
  ArrowUp: 1,
  KeyS: 2,
  ArrowDown: 2,
  KeyA: 4,
  ArrowLeft: 4,
  KeyD: 8,
  ArrowRight: 8,
  Space: 16,
  KeyF: 16,
};
export function readState(b) {
  const byte = (i) => b.getUint8(i),
    xy = (i) => b.getInt16(i, true);
  const district = b.byteLength > 48 ? {
    wave:byte(48), caches:byte(49), cargo:byte(50), earned:byte(51), hasRival:!!byte(52),
    drop:byte(53), dropX:xy(54), dropY:xy(56), kills:byte(58),
  } : {};
  if (byte(9)===3) district.mobs=Array.from({length:byte(59)},(_,j)=>{
    const i=60+j*8;
    return {id:byte(i),kind:byte(i+1),x:xy(i+2),y:xy(i+4),hp:byte(i+6),chilled:byte(i+7)&1,small:byte(i+7)&2,large:byte(i+7)&4,stride:b.getUint32(4,true)*2+j};
  });
  return {
    ...district, token: b.getUint32(0, true),
    phase: byte(8),
    site: byte(9),
    stake: byte(10),
    result: byte(11),
    hp: byte(12),
    rivalHP: byte(13),
    skin: byte(14),
    rivalSkin: byte(15),
    gun: byte(16),
    rivalGun: byte(17),
    shots: byte(18),
    rivalShots: byte(19),
    x: xy(20),
    y: xy(22),
    ex: xy(24),
    ey: xy(26),
    enemyYaw: (b.getUint16(28, true) * tau) / 65536,
    ticks: b.getUint16(30, true),
    flags: byte(42),
    rivalFlags: byte(43),
    projectiles: [32, 37].map((off, i) => ({
      x: xy(off),
      y: xy(off + 2),
      z: xy(44 + i * 2),
      gun: byte(off + 4) - 1,
    })),
  };
}
export function fightingRings({ send, ready, eligible, floor, hosted, isBuild, prepare, requireRing, walkToPortal, heading, resumeWalk, changed }) {
  const bill = $("ringBill"),
    gear = $("ringGear"),
    sign = $("ringSign"),
    canvas = $("scene");
  let phase = 0,
    site = -1,
    current,
    previous,
    pendingCancel = false,
    engine = "doom",
    gun = 2;
  let solo = null,
    soloModule,
    clockAt = 0,
    remainder = 0;
  let cameraX = 0,
    cameraY = 0;
  let yaw = 0,
    horizon = 0,
    received = 0,
    lastRender = 0,
    lastAim = 0,
    fired = -1000,
    rivalFired = -1000,
    struck = -1000;
  let leavingSite = -1,
    requestedSite = -1,
    requestUntil = 0;
  let timer,
    previousInput = "",
    resultLine = "",
    action,
    firstFrame = false;
  const held = new Map();
  let portal = null, lastDoor = null, lastStep, doorRoom, doorLayer, waitingDoor, offer = 0;
  const strideKeys = new Map();
  let entryNormal;
  let noticeTimer;
  const active = () => phase === 2,
    busy = () => phase === -2 || phase === -1 || phase === 1 || active();

  for (const [side, start, end] of [
    ["Freedoom", 0, 9],
    ["Packet arsenal", 9, guns.length],
  ]) {
    const group = document.createElement("optgroup");
    group.label = side;
    for (let i = start; i < end; i++) group.append(new Option(guns[i][0], String(i)));
    $("ringLoadout").append(group);
  }
  $("ringLoadout").value = String(gun);
  function showCard() {
    if (!bill.open) bill.showModal();
  }
  function card(title, text, enter, leave) {
    $("ringBillPlace").textContent = rings[site]?.name || "Hellboat";
    $("ringTitle").textContent = title;
    $("ringTerms").textContent = text;
    $("ringEnter").textContent = enter || "";
    $("ringEnter").hidden = !enter;
    $("ringEnter").disabled = false;
    $("ringLeave").textContent = leave || "";
    $("ringLeave").hidden = !leave;
    gear.hidden = action !== "join" && action !== "pause";
    $("ringBuyIn").hidden = action !== "join" || $("ringEvent").value !== "duel";
    $("ringEventChoice").hidden = action !== "join";
    $("ringArt").hidden = !(action === "pause" && solo) && (action !== "join" || $("ringEvent").value === "duel");
    $("ringControls").hidden = action !== "join" && action !== "pause";
    $("ringClose").hidden = phase === -1;
    showCard();
  }
  function notice(text, duration = 4500) {
    clearTimeout(noticeTimer);
    const line = $("portalNotice");
    line.textContent = text;
    line.hidden = !text;
    if (text && duration) noticeTimer = setTimeout(() => { line.hidden = true; }, duration);
  }
  function resumeStride() {
    const names = { 1: "w", 2: "s", 4: "a", 8: "d" };
    resumeWalk(Array.from(strideKeys.values(), bit => names[bit]));
  }
  async function enterDoor(gate, contact, end, prior) {
    const ticket = ++offer;
    lastDoor = portal = gate;
    site = gate.ring;
    phase = -2;
    entryNormal = Math.sign(prior.y - gate.y);
    const facing = heading();
    const entry = floor();
    const exit = throughDoor(contact, gate, ringMouth);
    // Carry the unspent part of a stride across, stopping inside the legal ring floor.
    const x = Math.max(-138, Math.min(138, exit.x + end.x - contact.x));
    const y = Math.max(-98, Math.min(98, exit.y - entryNormal * Math.max(1, Math.abs(end.y - contact.y))));
    const landing = inPillar(x, y) ? exit : { x, y };
    changed();
    prepare(rings[site], gate.engine, true);
    notice("Opening " + gate.name + "… Step back to stay on the promenade.", 0);
    try {
      const networked = gate.portal==="hunt" || gate.portal==="extraction";
      const mod = networked ? null : await (soloModule ||= import("./solo.js"));
      const drill = networked ? {} : mod.createDrill(gate.portal, rings[site].wide ? deck.basin : null);
      drill.x = landing.x;
      drill.y = landing.y;
      await requireRing(rings[gate.ring], gate.engine, drill, facing);
      if (ticket !== offer) return;
      if (!eligible() || !floor()?.self || floor().room !== entry.room || floor().layer !== entry.layer ||
          $("voyage").hidden || document.querySelector("dialog[open]")) {
        reset();
        changed();
        return;
      }
      gun = +$("ringLoadout").value;
      engine = gate.engine;
      $("ringEngine").value = engine;
      if (networked) {
        warmMobs();
        phase=-1;
        if (!command(0)) throw Error("Boarding unavailable");
        notice(gate.portal==="hunt" ? "Repel the drowned crew. Gold marks are medicine lockers." : "Find gold freight marks, then return to the green lift.",4500);
        return;
      }
      solo = drill;
      soloStep = mod.stepDrill;
      clockAt = performance.now();
      remainder = 0;
      present(soloFrame(), facing);
      cue(gate.engine === "doom" ? "forge" : "moonwake");
      notice(site===4 ? "Hold one minute or relight three gold lamps. Walk through the arch to return." : "Walk back through the doorway to return to " + gate.parlor + ".", 4000);
    } catch {
      if (ticket !== offer) return;
      soloModule = null;
      reset();
      changed();
      notice(gate.name + " could not open. Step clear and walk through the doorway again.");
      resumeStride();
    }
  }
  function approachDoor(mode) {
    const gate = enginePortals.find((g) => g.portal === mode);
    if (!gate || busy() || $("voyage").hidden) return;
    if ($("register").open) $("register").close();
    clearWaitingDoor();
    if (!ready() || !floor()?.self) {
      waitingDoor = document.querySelector('.duke-pin[data-duke="' + mode + '"]');
      waitingDoor.setAttribute("aria-busy", "true");
    } else if (eligible()) {
      // Decode the destination during the walk, before the first glimpse
      // through the arch. The actual crossing still waits for the engine.
      prepare(rings[gate.ring], gate.engine, true);
      walkToPortal(gate);
    }
  }
  function clearWaitingDoor() {
    waitingDoor?.removeAttribute("aria-busy");
    waitingDoor = null;
  }
  function scan() {
    if (busy()) {
      sign.hidden = true;
      return;
    }
    const f = floor();
    if (waitingDoor && ready() && f?.self) {
      const mode = waitingDoor.dataset.duke;
      clearWaitingDoor();
      if (!f.guided && !document.querySelector("dialog[open]")) approachDoor(mode);
    }
    const p = f?.self && eligible() ? f.project(f.self, f.self) : null;
    let next = -1;
    if (!p || !f.active || $("voyage").hidden) lastStep = null;
    if (p && f.active && !$("voyage").hidden) {
      const point = { x: p.x * deck.units, y: -p.z * deck.units };
      if (doorRoom !== f.room || doorLayer !== f.layer) {
        lastStep = lastDoor = null;
        doorRoom = f.room;
        doorLayer = f.layer;
      }
      const prior = lastStep;
      lastStep = point;
      if (prior && !document.querySelector("dialog[open]") &&
          Math.hypot(point.x - prior.x, point.y - prior.y) < 360) {
        for (const gate of enginePortals) {
          if (gate === lastDoor || (f.guided && f.guidedPortal !== gate.portal)) continue;
          const contact = crossDoor(prior, point, gate);
          if (!contact) continue;
          sign.hidden = true;
          enterDoor(gate, contact, point, prior);
          return;
        }
      }
      // Several core ticks can arrive between entering the ring and the
      // public MOVE stopping. Keep the doorway latched for the entire
      // return across that distance, including the segment that crosses it.
      if (lastDoor) {
        const side = (point.y - lastDoor.y) * entryNormal;
        // Canceling a pending load clears lastStep. Even the first sample
        // can already be a full stride back on the entry side.
        const advancing = prior && (point.y - prior.y) * entryNormal < 0;
        if (side > 32 || (side < -32 && advancing) ||
            Math.abs(point.x - lastDoor.x) > halfOpening + 12) lastDoor = null;
      }
      next = rings.slice(0,2).findIndex((r) => Math.abs(r.x - p.x * 50) < 160 && Math.abs(r.y + p.z * 50) < 122);
    }
    if (next !== leavingSite) leavingSite = -1;
    if (next === leavingSite) next = -1;
    if (next < 0 && bill.open && action === "join") {
      offer++;
      bill.close();
    }
    if (!bill.open) site = next;
    const hide = next < 0 || bill.open;
    if (sign.hidden !== hide) sign.hidden = hide;
    if (next >= 0 && sign.dataset.site !== String(next)) {
      sign.dataset.site = String(next);
      sign.textContent = rings[next].name + " · Fight card";
    }
    if (requestedSite >= 0 && performance.now() > requestUntil) requestedSite = -1;
    if (next >= 0 && next === requestedSite && !document.querySelector("dialog[open]")) {
      requestedSite = -1;
      enroll();
    }
  }
  function enroll() {
    scan();
    if (site < 0 || !eligible() || busy()) return;
    offer++;
    action = "join";
    $("ringEngine").value = isBuild() ? "build" : "doom";
    chooseEvent();
  }
  function chooseEvent() {
    const drill = drills[$("ringEvent").value];
    prepare(rings[site], $("ringEngine").value, !!drill);
    card(
      drill?.name || "Fight card",
      drill
        ? drill.brief + " Free entry. Your drill pauses when you open the round menu."
        : "Two players, 45 seconds. The winner takes both stakes. Ties return both. Leaving a paired round forfeits your stake.",
      drill ? "Start solo drill" : "Join round",
      "",
    );
    if (drill) warmMobs();
  }
  $("ringEvent").onchange = chooseEvent;
  const artFiles = $("monsterFiles"),
    families = new Map();
  artFiles.onchange = async () => {
    const files = Array.from(artFiles.files);
    artFiles.disabled = true;
    const errors = [];
    try {
      for (const file of files) {
        try {
          const { readMobArt } = await import("./mob-art.js");
          const { family, sheet, rows } = await readMobArt(file);
          setMobArt(family, sheet, rows);
          const count = rows.filter(Boolean).length;
          families.set(
            family,
            (family ? "Duke 3D" : "Doom") + (count < 3 ? " (" + count + " of 3 monsters)" : ""),
          );
        } catch {
          errors.push("Could not read the monster frames in " + file.name + ".");
        }
      }
      const loaded = [...families.values()].join(" and ");
      $("monsterArtState").textContent = [loaded ? loaded + " art aboard for this tab." : "", ...errors]
        .filter(Boolean)
        .join(" ");
    } finally {
      artFiles.value = "";
      artFiles.disabled = false;
    }
  };
  sign.onclick = enroll;
  $("ringEngine").onchange = () => {
    if (active()) setView($("ringEngine").value);
    else prepare(rings[site], $("ringEngine").value, !!drills[$("ringEvent").value]);
  };
  $("ringSkin").onchange = () => {
    if (active()) input();
  };
  $("ringLoadout").onchange = () => {
    if (active()) equip(+$("ringLoadout").value - gun);
  };
  function buttonsHeld() {
    let buttons = 0;
    for (const bit of held.values()) buttons |= bit;
    return buttons;
  }
  function command(verb) {
    const buttons = buttonsHeld();
    const turn = Math.round((yaw / tau) * 65536) & 65535,
      pitch = Math.round(horizon / 2);
    const place = verb === 0 ? floor() : null;
    const name = place && new TextEncoder().encode(place.room.key);
    return send(0xac, place ? 20 + name.length : 16, (b, i) => {
      b.setUint8(i, verb);
      b.setUint32(i + 1, verb === 0 ? 0 : current.token, true);
      b.setUint8(i + 5, verb === 0 ? site : buttons);
      b.setUint8(i + 6, verb === 0 ? (site>=2 ? 0 : +$("ringStake").value) : gun);
      b.setInt8(i + 7, verb === 0 ? $("ringSkin").selectedIndex : pitch);
      b.setUint8(i + 8, verb === 0 ? gun : $("ringSkin").selectedIndex);
      b.setUint16(i + 9, verb === 0 ? 0 : turn, true);
      b.setUint8(i + 11, 1);
      if (place) {
        b.setUint8(i + 9, Number(hosted));
        b.setUint32(i + 12, place.room.annex, true);
        b.setInt32(i + 16, place.layer, true);
        new Uint8Array(b.buffer, i + 20).set(name);
      }
    });
  }
  function input() {
    if (!active() || solo) return;
    advanceAim(performance.now());
    const signature = [
      Math.round(yaw * 10000),
      Math.round(horizon / 2),
      gun,
      $("ringSkin").selectedIndex,
    ].join("/");
    if (held.size || signature !== previousInput) command(1);
    previousInput = signature;
  }
  function hold(key, bit, down) {
    if (down === held.has(key)) return;
    advanceAim(performance.now());
    if (down) held.set(key, bit);
    else held.delete(key);
    previousInput = "";
    input();
  }
  function clear() {
    if (!held.size) return;
    held.clear();
    previousInput = "";
    input();
  }
  function setView(next) {
    engine = next;
    $("ringEngine").value = next;
    prepare(rings[site], engine, !!solo);
    $("ringView").textContent = engine === "doom" ? "View · Doom" : "View · JFBuild";
  }
  function equip(step) {
    gun = (gun + step + guns.length) % guns.length;
    $("ringLoadout").value = String(gun);
    $("ringGun").textContent = guns[gun][0];
    input();
  }
  function closeCard() {
    if (phase === -1) {
      pendingCancel = true;
      return;
    }
    if (phase === 1) {
      command(2);
      return;
    }
    offer++;
    bill.close();
    if (active()) {
      clockAt = performance.now();
      canvas.focus();
    } else scan();
  }
  function pause() {
    if (!active()) return;
    clear();
    action = "pause";
    card(
      solo ? "Drill paused" : "At the rail",
      solo
        ? "Take your time. Your drill resumes when you return to the ring."
        : site===3 ? "Earned coins are already in your rack. The hunt keeps running." : site===2 ? "Return to the lift with your freight to bank it. Leaving here abandons the load." : "The clock keeps running. Leaving awards the round to your rival.",
      "Keep playing",
      solo ? "End drill" : site>=2 ? "Return to parlor" : "Forfeit round",
    );
  }
  $("ringBreak").onclick = pause;
  $("ringClose").onclick = closeCard;
  $("ringLeave").onclick = () => {
    if (solo) finishDrill("Returned to deck");
    else if (current && busy()) command(2);
  };
  $("ringEnter").onclick = async () => {
    if (action !== "join") {
      closeCard();
      return;
    }
    if (!eligible() || !floor()?.self || site < 0) {
      closeCard();
      return;
    }
    gun = +$("ringLoadout").value;
    engine = $("ringEngine").value;
    const mode = $("ringEvent").value;
    if (Object.hasOwn(drills, mode)) {
      const selected = site, ticket = offer;
      const enter = $("ringEnter");
      enter.disabled = true;
      try {
        const mod = await (soloModule ||= import("./solo.js"));
        const drill = mod.createDrill(mode);
        if (
          ticket !== offer ||
          action !== "join" ||
          !bill.open ||
          !eligible() ||
          busy() ||
          site !== selected ||
          $("ringEvent").value !== mode
        )
          return;
        solo = drill;
        soloStep = mod.stepDrill;
        clockAt = performance.now();
        remainder = 0;
        present(soloFrame());
      } catch {
        soloModule = null;
        if (ticket === offer && bill.open)
          $("ringTerms").textContent = "The drill could not load. Select Start solo drill to retry.";
      } finally {
        if (ticket === offer) enter.disabled = false;
      }
      return;
    }
    if (!command(0)) {
      closeCard();
      return;
    }
    resultLine = "";
    pendingCancel = false;
    phase = -1;
    action = "waiting";
    changed();
    card("Taking your place", "Opening the round with the house…", "", "");
  };
  bill.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeCard();
  });
  $("ringCycle").onclick = () => {
    equip(1);
    canvas.focus();
  };
  $("ringView").onclick = () => {
    setView(engine === "doom" ? "build" : "doom");
    canvas.focus();
  };
  function cancelCrossing() {
    reset();
    changed();
    notice("Back on the promenade.");
    resumeStride();
  }
  function walkingOutOfOpening(bit) {
    if (phase !== -2 || !bit || bit >= 16) return false;
    const angle = heading() + ({ 1: 0, 2: Math.PI, 4: -Math.PI / 2, 8: Math.PI / 2 })[bit];
    return Math.cos(angle) * entryNormal > .05;
  }
  function press(el, key, bit) {
    const event = (e, down) => {
      if (bit < 16 && e.button <= 0) {
        if (down) {
          strideKeys.set(key + e.pointerId, bit);
          if (walkingOutOfOpening(bit)) cancelCrossing();
        }
        else strideKeys.delete(key + e.pointerId);
      }
      if (!active() || e.button > 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (down) el.setPointerCapture(e.pointerId);
      hold(key + e.pointerId, bit, down);
    };
    el.addEventListener("pointerdown", (e) => event(e, true), true);
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
      el.addEventListener(name, (e) => event(e, false), true);
  }
  press($("ringFire"), "fire", 16);
  for (const b of $("pad").querySelectorAll("[data-key]"))
    press(b, "pad", bindings["Key" + b.dataset.key.toUpperCase()]);
  function key(e, down) {
    const stride = bindings[e.code];
    if (stride && stride < 16) {
      if (!down) strideKeys.delete(e.code);
      else if (!$("voyage").hidden && !bill.open && !e.metaKey && !e.altKey && !e.ctrlKey &&
               !["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) strideKeys.set(e.code, stride);
    }
    if (phase === -2 && down && !e.repeat && (e.code === "Escape" || walkingOutOfOpening(stride))) {
      cancelCrossing();
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!active() || e.metaKey || e.altKey || e.ctrlKey || bill.open) return;
    if (["BUTTON", "SELECT"].includes(e.target.tagName) && ["Space", "Enter"].includes(e.code)) return;
    if (e.code === "Escape") {
      if (down && !document.pointerLockElement) pause();
      else if (down) document.exitPointerLock();
    } else if (e.code === "BracketRight" || e.code === "BracketLeft") {
      if (down && !e.repeat) equip(e.code === "BracketRight" ? 1 : -1);
    } else if (e.code in bindings || ["KeyQ", "KeyX", "PageUp", "PageDown", "Home"].includes(e.code)) {
      if (e.code === "Home" && down) horizon = 0;
      hold(e.code, bindings[e.code] || 0, down);
    } else if (!["KeyE", "KeyR", "KeyV", "KeyG", "KeyT"].includes(e.code)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener("keydown", (e) => key(e, true), true);
  window.addEventListener("keyup", (e) => key(e, false), true);
  window.addEventListener("blur", () => { strideKeys.clear(); clear(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clear();
      if (solo && active() && !bill.open) pause();
    }
  });
  document.addEventListener("pointerlockchange", () => {
    if (!document.pointerLockElement) clear();
  });
  canvas.addEventListener("pointerdown", (e) => {
    if (active() && document.pointerLockElement === canvas && e.button === 0) hold("mouse", 16, true);
  });
  window.addEventListener("pointerup", () => {
    if (active()) hold("mouse", 16, false);
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (active() && !bill.open) {
        e.preventDefault();
        equip(Math.sign(e.deltaY));
      }
    },
    { passive: false },
  );
  function reset() {
    offer++;
    clearWaitingDoor();
    portal = lastStep = null;
    notice("");
    clearInterval(timer);
    solo = null;
    soloStep = null;
    phase = 0;
    requestedSite = -1;
    current = previous = null;
    held.clear();
    pendingCancel = false;
    firstFrame = false;
    $("ringHud").hidden = true;
    $("districtChart").hidden = true;
    $("ringInk").hidden = true;
    document.body.classList.remove("in-ring");
    delete canvas.dataset.ringSplats;
    if (bill.open) bill.close();
    sign.hidden = true;
  }
  let soloStep;
  function soloFrame() {
    const mobs = solo.mobs.map((m) => ({ ...m }));
    return {
      phase: 2,
      site,
      skin: $("ringSkin").selectedIndex,
      gun,
      x: solo.x,
      y: solo.y,
      hp: solo.hp,
      shots: solo.shots,
      ticks: solo.ticks,
      flags: 0,
      mobs,
      projectiles: solo.shotsInAir.map((p) => ({ ...p })),
      wave: solo.wave,
      breather: !!solo.nextWave,
      caches: solo.caches,
      kills: solo.kills,
      rivalShots: 0,
      rivalHP: 0,
      ex: 0,
      ey: 0,
    };
  }
  function finishDrill(title) {
    const { mode, kills, tick } = solo;
    const place = site;
    const gate = portal;
    if (gate) document.dispatchEvent(new CustomEvent("world:face", { detail: yaw }));
    reset();
    site = place;
    changed();
    if (gate) {
      lastDoor = gate;
      if (title === "Returned to deck") cue("gangway");
      const count = kills + (kills === 1 ? " boarder" : " boarders") + " repelled";
      notice(title === "Returned to deck" ? "Back on the promenade · " + count : title + " · " + count);
      if (title === drills[mode].win || title === "Overrun") cue(title === "Overrun" ? "loss" : "win");
      resumeStride();
      return;
    }
    action = "result";
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    card(
      title,
      drills[mode].name +
        " · " +
        kills +
        (kills === 1 ? " boarder" : " boarders") +
        " repelled in " +
        Math.floor(tick / 20) +
        " seconds.",
      "Back to deck",
      "",
    );
    if (title === drills[mode].win || title === "Overrun") cue(title === "Overrun" ? "loss" : "win");
  }
  function advanceSolo() {
    const now = performance.now();
    if (bill.open || document.hidden) {
      clockAt = now;
      remainder = 0;
      return;
    }
    remainder += Math.min(200, now - clockAt);
    clockAt = now;
    if (remainder < 50) return;
    advanceAim(now);
    const controls = { buttons: buttonsHeld(), yaw, horizon, gun };
    while (remainder >= 50 && !solo.result) {
      const previous = portal && { x: solo.x, y: solo.y };
      soloStep(solo, controls);
      if (previous && crossDoor(previous, solo, ringMouth)) {
        finishDrill("Returned to deck");
        return;
      }
      remainder -= 50;
    }
    if (solo.result) finishDrill(solo.result);
    else present(soloFrame());
  }
  function snapshot(b) {
    if (solo || phase === -2 || !busy() || b.byteLength < 48) return;
    if (b.getUint8(9)>=2 ? b.byteLength<60 || b.byteLength!==60+b.getUint8(59)*8 : b.byteLength!==48) return;
    const n = readState(b);
    if ((phase === 1 || active()) && current.token !== n.token) return;
    present(n);
  }
  function present(n, facing) {
    const was = phase,
      now = performance.now();
    if (!n.phase) n.site = site;
    previous = current;
    current = n;
    received = now;
    site = n.site;
    phase = n.phase;
    if (phase === 1) {
      action = "waiting";
      changed();
      card(
        "Waiting for a rival",
        n.stake
          ? n.stake +
              " play chips held. A matching rival has one minute to join. Cancel to reclaim your stake."
          : "Practice round. Waiting for another passenger at this ring.",
        "",
        "Cancel entry",
      );
      if (pendingCancel) command(2);
    } else if (active()) {
      if (was !== 2) {
        firstFrame = true;
        previous = n;
        previousInput = "";
        held.clear();
        cameraX = n.x;
        cameraY = n.y;
        yaw = facing ?? (n.site===2 ? Math.atan2(-n.x,-n.y) : n.site===3 ? 0 : n.y < 0 ? 0 : Math.PI);
        if (portal) for (const [key, bit] of strideKeys) held.set(key, bit);
        horizon = 0;
        lastRender = lastAim = now;
        fired = rivalFired = struck = -1000;
        bill.close();
        sign.hidden = true;
        $("ringHud").hidden = false;
        $("ringInk").hidden = false;
        document.body.classList.add("in-ring");
        $("ringVenue").textContent = rings[site].name;
        $("districtChart").hidden = !rings[site].wide;
        $("ringPot").textContent = solo
          ? drills[solo.mode].name
          : n.stake
            ? 2 * n.stake + " chip purse"
            : "Practice";
        $("ringView").textContent = engine === "doom" ? "View · Doom" : "View · JFBuild";
        $("ringGun").textContent = guns[gun][0];
        $("rivalName").textContent = n.rivalSkin ? "Marshal" : "Marine";
        $("theirLife").max = solo ? 3 : 100;
        timer = solo ? setInterval(advanceSolo, 25) : setInterval(input, 90);
        canvas.focus();
        changed();
        if (pendingCancel) command(2);
      }
      if (!solo && previous !== n) shotMotion(previous, n);
      if (previous.rivalSkin !== n.rivalSkin)
        $("rivalName").textContent = n.rivalSkin ? "Marshal" : "Marine";
      if (previous.shots !== n.shots) {
        fired = now;
        cue(guns[n.gun][1] === "ray" ? "salvo" : "pulse");
      }
      if (previous.rivalShots !== n.rivalShots) rivalFired = now;
      if (previous.hp > n.hp) struck = now;
      $("yourLife").value = n.hp;
      const aboard = solo ? n.mobs.filter((m) => m.hp).length : n.rivalHP;
      if (solo) {
        const label = n.breather
          ? "Catch your breath"
          : (solo.mode === "boarding" ? "Wave " : "Watch ") + n.wave + " / 3";
        if ($("rivalName").textContent !== label) $("rivalName").textContent = label;
      }
      if (solo && rings[site].wide) $("ringPot").textContent="Last Lantern · "+solo.lamps+" / 3 lamps relit";
      if (site===3) {
        $("rivalName").textContent="Wave "+n.wave;
        $("theirLife").max=12;
        $("ringPot").textContent=n.kills+" repelled · "+n.earned+" coins banked";
      } else if (site===2) {
        $("rivalName").textContent=n.hasRival ? "Rival" : "Open berth";
        $("ringPot").textContent=n.cargo ? n.cargo+" in freight · Return to the green lift" : "Collect freight at a gold mark";
      }
      $("theirLife").value = site===3 ? n.mobs.length : aboard;
      $("yourHP").textContent = n.hp;
      $("theirHP").textContent = site===3 ? n.mobs.length+" aboard" : solo ? aboard + " aboard" : aboard;
      const seconds = Math.ceil(n.ticks / 20);
      $("ringClock").textContent =
        Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    } else {
      if (n.result>=7 && n.result<=10) {
        const gate=portal;
        const words=n.site===3 ? (n.result===9 ? "Overrun" : "Hunt ended")+" · "+n.kills+" repelled · "+n.earned+" coins banked." :
          n.result===7 ? "Extracted · "+n.cargo+" freight coins banked." : (n.result===8 ? "Down in the pit" : "Freight run ended")+" · "+n.cargo+" unbanked freight left behind.";
        reset(); lastDoor=gate; changed(); notice(words,6500);
        cue(n.result===7 ? "win" : "gangway");
        resumeStride();
        return;
      }
      const prize = n.stake * 2,
        result = n.result;
      const title =
        [
          "Round closed",
          "Round won",
          "Round lost",
          "Draw",
          "Entry cancelled",
          "Entry declined",
          "Entry declined",
        ][result] || "Round closed";
      resultLine =
        result === 1 && prize
          ? prize + " play chips paid to your rack."
          : result === 2 && prize
            ? "Your rival collects the " + prize + " play-chip pot."
            : (result === 3 || result === 4) && n.stake
              ? "Your " + n.stake + " play-chip stake was returned."
              : result === 5
                ? "The chosen stake is outside your rack’s limits."
                : result === 6
                  ? "Step off the table floor before entering a ring."
                  : "The rack stays level.";
      reset();
      site = n.site;
      changed();
      action = "result";
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      card(title, resultLine, "Back to deck", "");
      if (result === 1 || result === 2) cue(result === 1 ? "win" : "loss");
    }
  }
  function look(dx, dy = 0) {
    yaw = Math.atan2(Math.sin(yaw + dx), Math.cos(yaw + dx));
    horizon = Math.max(-144, Math.min(144, horizon - dy));
  }
  // Key turning runs on the input and simulation clock as well as the draw
  // clock. Loading splats on a slow adapter must not slow down a player's turn.
  function advanceAim(now) {
    if (now <= lastAim) return;
    const dt = Math.min(.25, (now - lastAim) / 1000);
    lastAim = now;
    const turn = Number(held.has("KeyX")) - Number(held.has("KeyQ"));
    const pitch = Number(held.has("PageDown")) - Number(held.has("PageUp"));
    if (turn || pitch) look(turn * dt * 2.2, pitch * dt * 160);
  }
  function sample(now) {
    const interval = solo ? 50 : 100;
    const t = Math.max(0, Math.min(1, (now - received) / interval));
    const dt = Math.min(0.08, (now - lastRender) / 1000);
    lastRender = now;
    advanceAim(now);
    const p = {
      ...current,
      yaw,
      horizon: Math.round(horizon / 2) * 2,
      gun,
      ring: rings[site],
      portal,
      engine,
      fired,
      rivalFired,
      struck,
    };
    for (const field of ["ex", "ey"])
      p[field] = previous[field] + (current[field] - previous[field]) * t;
    if (current.mobs) {
      p.mobs = current.mobs.map((m) => {
        const old = previous.mobs?.find((other) => other.id === m.id);
        return old ? { ...m, x: old.x + (m.x - old.x) * t, y: old.y + (m.y - old.y) * t } : m;
      });
    }
    // Present local footwork between snapshots. The next authoritative pose
    // corrects it, and only the server decides hits, cover and the payout.
    const buttons = buttonsHeld();
    const forward = Number(!!(buttons & 1)) - Number(!!(buttons & 2));
    const side = Number(!!(buttons & 8)) - Number(!!(buttons & 4));
    const stride =
      t * (interval / 1000) * (p.flags & 1 ? 55 : p.ring.wide ? 220 : 140) * (forward && side ? Math.SQRT1_2 : 1);
    const wide = p.ring.wide;
    const [xmin,ymin,xmax,ymax] = wide ? deck.basin.BOUNDS[0] : [-138,-98,138,98];
    const targetX = Math.max(
      xmin,
      Math.min(xmax, current.x + stride * (Math.sin(yaw) * forward + Math.cos(yaw) * side)),
    );
    const targetY = Math.max(
      ymin,
      Math.min(ymax, current.y + stride * (Math.cos(yaw) * forward - Math.sin(yaw) * side)),
    );
    const blend = 1 - Math.exp(-dt / 0.026);
    const x = cameraX + (targetX - cameraX) * blend,
      y = cameraY + (targetY - cameraY) * blend;
    cameraX = (wide ? !canStand(deck.basin,x,cameraY) : inPillar(x,cameraY)) ? current.x : x;
    cameraY = (wide ? !canStand(deck.basin,cameraX,y) : inPillar(cameraX,y)) ? current.y : y;
    p.x = cameraX;
    p.y = cameraY;
    if (wide) { p.layout=deck.basin; chart($("districtChart"),p,deck.basin); }
    p.moving = Math.hypot(current.ex - previous.ex, current.ey - previous.ey) > 1;
    p.walking = Math.hypot(current.x - previous.x, current.y - previous.y) > 1;
    p.first = firstFrame;
    firstFrame = false;
    return p;
  }
  return {
    active,
    busy,
    scan,
    approachDoor,
    openingDoor: () => phase === -2,
    clearingDoor: (gate) => phase === 0 && gate === lastDoor,
    requestCard(index) {
      requestedSite = index;
      requestUntil = performance.now() + 12000;
      scan();
    },
    departing(target) {
      requestedSite = -1;
      if (site !== target) leavingSite = site;
      scan();
    },
    look,
    snapshot,
    sample,
    reset,
    get engine() {
      return engine;
    },
  };
}
