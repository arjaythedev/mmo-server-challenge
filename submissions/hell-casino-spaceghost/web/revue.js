import { deck } from "./layout.js";
import { tryTip, walkOnDeck } from "./lobby.js";
import { cue } from "./saloon-sound.js";
import { drawInstrument, firefly, leverReady } from "./revue-art.js";

const acts = [
  {
    tag: 301,
    kind: "music",
    title: "The Borrowed Tune",
    mark: "♫",
    keys: ["Low", "Middle", "High"],
    prize: "An ivory key, still humming.",
  },
  {
    tag: 303,
    kind: "lights",
    title: "Ghost-Light Garden",
    mark: "✧",
    keys: ["Light 1", "Light 2", "Light 3"],
    prize: "A pressed orchid with a light inside.",
  },
  {
    tag: 305,
    kind: "engine",
    title: "Wake the Paddlewheel",
    mark: "⚙",
    keys: ["Throw the lever"],
    prize: "A brass cog warm as a heartbeat.",
  },
  {
    tag: 306,
    kind: "river",
    title: "The Dead Channel",
    mark: "⚓",
    keys: ["Port", "Middle", "Starboard"],
    prize: "A pilot’s ribbon, damp with river mist.",
  },
  {
    tag: 403,
    kind: "finale",
    title: "The Belle of Yesterday",
    mark: "♢",
    keys: [],
  },
].map((act, i) => ({
  ...act,
  i,
  place: deck.places.find((p) => p.tag === act.tag),
}));
const $ = (id) => document.getElementById(id);
const note = ["low", "middle", "high"];
const count = (bits) => [1, 2, 4, 8].filter((bit) => bits & bit).length;
const storageKey = "hellcasino-midnight-revue-v1";
function playbill() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(storageKey));
  } catch {}
  const integer = (n, max) =>
    Number.isSafeInteger(n) && n >= 0 && n <= max ? n : 0;
  return {
    stamps: integer(saved?.stamps, 15),
    duets: integer(saved?.duets, 15),
    editions: integer(saved?.editions, 1000000),
    crossed: saved?.crossed === true,
  };
}
function atStop(x, y) {
  for (const a of acts) {
    const p = a.place;
    if (Math.abs(x - p.x) > 195 || Math.abs(y - p.y) > 195) continue;
    if (
      Math.hypot(x - p.x, y - p.y) <= 195 &&
      deck.nav.visible({ x, y }, p, false)
    )
      return a;
  }
  return null;
}
function arrangement(room, edition, act) {
  let seed = (Number(room.number % 65521n) + 1) * 131 + edition * 977 + act.tag;
  const steps = [];
  for (let i = 0; i < 3 + (act.kind === "music" && edition % 2 ? 1 : 0); i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    let lane = (seed >>> 16) % 3;
    if (steps.at(-1) === lane) lane = (lane + 1 + (seed & 1)) % 3;
    steps.push(lane);
  }
  return steps;
}
export function midnightRevue(openRegister) {
  const bill = playbill(),
    main = $("voyage"),
    panel = $("revueStage"),
    scene = $("revueScene"),
    play = $("revuePlay");
  let floor = null,
    here = null,
    guidedAct = null,
    floorKey = "",
    lastX,
    lastY,
    seated = false,
    show = null,
    exchange = null,
    lastDuet = 0,
    guestBoatUntil = 0,
    toastTimer;
  const pins = [],
    routes = [],
    keys = [];
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function notice(text) {
    const el = $("revueToast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 4800);
  }
  function save() {
    try {
      const saved = playbill();
      if (saved.editions > bill.editions) Object.assign(bill, saved);
      else if (saved.editions === bill.editions) {
        bill.stamps |= saved.stamps;
        bill.duets |= saved.duets;
        bill.crossed ||= saved.crossed;
      }
      const next = JSON.stringify(bill);
      if (localStorage.getItem(storageKey) !== next)
        localStorage.setItem(storageKey, next);
    } catch {}
    updateBill();
  }
  function updateBill() {
    $("revueCount").textContent = count(bill.stamps) + "/4";
    for (const a of acts) {
      const done =
        a.kind === "finale" ? bill.crossed : !!(bill.stamps & (1 << a.i));
      pins[a.i].el.classList.toggle("stamped", done);
      routes[a.i].classList.toggle("stamped", done);
      const earned = a.i < 4 && bill.duets & (1 << a.i);
      routes[a.i].textContent =
        (earned ? "♫ " : done ? "✓ " : "") + a.title + " · " + a.place.name;
    }
    $("revueInvitation").textContent = bill.crossed
      ? "The Belle remembers you. Visit the rail for another sailing or a fresh playbill."
      : bill.stamps === 15
        ? "Four stamps. The Belle of Yesterday is waiting on the moonlight promenade."
        : "Four acts call a packet boat that sank before you were born. Visit in any order. Exchange tips at an act for a duet.";
    prompt();
  }
  function prompt() {
    $("revueCard").disabled = seated || !floor?.self;
    play.hidden = !floor?.self || seated || !here || !!show;
    if (!play.hidden)
      play.textContent =
        "G · " + (here.kind === "finale" ? "Hail the Belle" : here.title);
  }
  function close() {
    show = null;
    panel.hidden = true;
    keys.length = 0;
    prompt();
  }
  function walk(a) {
    if (seated || !floor?.self) return;
    if ($("register").open) $("register").close();
    if (here === a) {
      start(a);
      return;
    }
    close();
    const p = a.place;
    guidedAct = a;
    walkOnDeck(p.x / deck.units, -p.y / deck.units, (p.face * Math.PI) / 180);
    notice("Follow the runner to " + p.name + ".");
  }
  for (const a of acts) {
    const el = document.createElement("button"),
      glyph = document.createElement("span");
    el.type = "button";
    el.className = "pin revue-pin";
    glyph.ariaHidden = "true";
    glyph.textContent = a.mark;
    el.append(glyph, document.createTextNode(" " + a.title));
    el.onclick = () => walk(a);
    document.querySelector(".world-labels").append(el);
    pins.push({ el, where: a.place, h: 73, act: a });
    const route = document.createElement("button");
    route.type = "button";
    route.onclick = () => walk(a);
    $("revueRoutes").append(route);
    routes.push(route);
  }
  $("revueCard").onclick = () => {
    openRegister();
    if ($("register").open)
      $("revueHeading").scrollIntoView({ block: "start" });
  };
  function line(text) {
    if ($("revueLine").textContent !== text) $("revueLine").textContent = text;
  }
  function controls(labels, handler) {
    const row = $("revueKeys");
    row.replaceChildren();
    keys.length = 0;
    labels.forEach((label, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.onclick = () => handler(i);
      keys.push(b);
      row.append(b);
    });
  }
  function rememberAct(a, duet) {
    const bit = 1 << a.i,
      first = !(bill.stamps & bit);
    bill.stamps |= bit;
    if (duet) bill.duets |= bit;
    save();
    return (
      (duet ? "Duet signed. " : first ? "Playbill stamped. " : "Encore. ") +
      a.prize +
      (bill.stamps === 15 && !bill.crossed
        ? " The Belle is waiting on the moonlight promenade."
        : "")
    );
  }
  function win() {
    show.mode = "won";
    cue("win");
    line(rememberAct(show.act, false));
    controls(["Encore", "Back to the deck"], (i) =>
      i ? close() : start(here),
    );
  }
  const shipAfloat = () => bill.crossed || performance.now() < guestBoatUntil;
  function railWatch() {
    const missing = acts.find(
      (act) => act.i < 4 && !(bill.stamps & (1 << act.i)),
    );
    show.afloat = shipAfloat();
    const sail = () => {
      cue("whistle");
      show.time = 0;
    };
    if (show.afloat) {
      line(
        "Two coins touched the river. The Belle will keep you both company for one minute.",
      );
      controls(["Answer her whistle", "Walk to " + missing.place.name], (i) =>
        i ? walk(missing) : sail(),
      );
    } else {
      line(
        "The lookout cups his ear. Four stamps call your own sailing. He swears two passengers can call her by tipping each other here.",
      );
      controls(["Walk to " + missing.place.name], () => walk(missing));
    }
  }
  function start(a) {
    if (
      !a ||
      here !== a ||
      seated ||
      !floor?.self ||
      main.hidden ||
      document.querySelector("dialog[open]")
    )
      return;
    show = {
      act: a,
      kind: a.kind,
      mode: a.kind === "music" ? "listen" : "play",
      time: 0,
      last: 0,
      painted: -100,
      sequence: arrangement(floor.room, bill.editions, a),
      progress: 0,
      caught: 0,
      light: -1,
      heard: -1,
      lightOff: 0,
      lane: 1,
      gateStart: 0,
      gateLength: 2200,
      duetUntil: 0,
      lastAligned: -Infinity,
    };
    panel.hidden = false;
    play.hidden = true;
    $("revueName").textContent = a.title;
    scene.setAttribute("aria-label", a.title + " instrument");
    if (a.kind === "finale" && bill.stamps !== 15) railWatch();
    else if (a.kind === "finale") {
      show.afloat = true;
      bill.crossed = true;
      save();
      cue("whistle");
      line(
        "The Belle glides alongside. Every passenger at her rail has your face.",
      );
      controls(["Sound her whistle", "Start a new playbill"], (i) => {
        if (i === 0) {
          cue("whistle");
          show.time = 0;
        } else {
          bill.editions = Math.min(1000000, bill.editions + 1);
          bill.stamps = 0;
          bill.duets = 0;
          bill.crossed = false;
          guestBoatUntil = 0;
          save();
          close();
          notice("The purser deals a fresh tune and a new river channel.");
        }
      });
    } else {
      const labels = a.keys.map((label, i) => i + 1 + " · " + label);
      if (a.kind === "music") labels.push("Hear again");
      controls(labels, (i) => input(i));
      if (a.kind === "music")
        line("Watch the keys and listen. The pianist wants her tune back.");
      if (a.kind === "lights")
        line(
          "Catch all three lights above the reeds. Tap a firefly or its number when it glows.",
        );
      if (a.kind === "engine")
        line(
          "Throw twice as the needle crosses the jade band. The second stroke reverses.",
        );
      if (a.kind === "river")
        line("Steer between the lanterns. " + pilotCall(show));
    }
    drawInstrument(scene, show, reduceMotion.matches);
  }
  function pilotCall(s) {
    return (
      "The pilot calls " +
      ["port", "middle", "starboard"][s.sequence[s.progress]] +
      "."
    );
  }
  function input(i) {
    const s = show;
    if (!s || s.mode === "won" || i < 0) return;
    if (s.kind === "music") {
      if (i === 3) {
        s.mode = "listen";
        s.time = 0;
        s.heard = -1;
        s.progress = 0;
        s.light = -1;
        line("Listen to the three pipes.");
        return;
      }
      if (s.mode !== "play" || i > 2) return;
      s.light = i;
      s.lightOff = s.time + 220;
      cue(note[i]);
      if (i !== s.sequence[s.progress]) {
        s.time = 0;
        s.mode = "listen";
        s.heard = -1;
        s.progress = 0;
        s.light = -1;
        line("The pianist plays it back for you.");
        return;
      }
      if (++s.progress === s.sequence.length) win();
      else line(s.progress + " notes answered. Keep playing.");
    } else if (s.kind === "lights" && i < 3) {
      const bit = 1 << i;
      if (s.caught & bit) return;
      if (firefly(i, s.time).y >= 63) {
        line("That light is below the reeds. Wait for it to rise.");
        return;
      }
      s.caught |= bit;
      keys[i].disabled = true;
      cue("firefly");
      if (s.caught === 7) win();
      else line(count(s.caught) + " of three ghost lights in the jar.");
    } else if (s.kind === "engine" && i === 0) {
      if (!leverReady(s.time, s.progress) && s.time - s.lastAligned > 150) {
        cue("guard");
        line("Steam escapes. Wait for the needle to enter the jade band.");
        return;
      }
      cue("wheel");
      s.lastAligned = -Infinity;
      keys[0].dataset.ready = "false";
      keys[0].textContent = "1 · Throw the lever";
      if (++s.progress === 2) win();
      else line("One wheel awake. Catch the return stroke on the other side.");
    } else if (s.kind === "river" && i < 3) {
      s.lane = i;
      keys.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
    }
  }
  function paint(now) {
    const s = show;
    if (!s) return;
    if (
      document.hidden ||
      main.hidden ||
      document.querySelector("dialog[open]") ||
      !$("chatPanel").hidden
    ) {
      s.last = 0;
      return;
    }
    s.time += s.last ? Math.min(150, Math.max(0, now - s.last)) : 0;
    s.last = now;
    if (s.kind === "finale" && s.afloat && bill.stamps !== 15 && !shipAfloat())
      railWatch();
    if (s.mode === "listen") {
      const n = Math.floor((s.time - 240) / 510);
      if (n >= s.sequence.length) {
        s.mode = "play";
        s.light = -1;
        line("Your turn. Play the notes in order.");
      } else if (n >= 0) {
        s.light = (s.time - 240) % 510 < 315 ? s.sequence[n] : -1;
        if (s.heard !== n) {
          s.heard = n;
          cue(note[s.sequence[n]]);
          line("The pianist plays " + note[s.sequence[n]] + ".");
        }
      }
    } else if (s.kind === "music" && s.time > s.lightOff) s.light = -1;
    if (
      s.kind === "river" &&
      s.mode === "play" &&
      s.time - s.gateStart >= s.gateLength
    ) {
      s.gateStart = s.time;
      if (s.lane === s.sequence[s.progress]) {
        cue("wheel");
        if (++s.progress === s.sequence.length) win();
        else line(s.progress + " bends passed. " + pilotCall(s));
      } else {
        cue("guard");
        line("The sandbar caught you. " + pilotCall(s));
      }
    }
    if (s.time - s.painted >= 33 || s.time < s.painted) {
      drawInstrument(scene, s, reduceMotion.matches);
      if (s.kind === "engine" && s.mode === "play") {
        const ready = leverReady(s.time, s.progress);
        if (ready) s.lastAligned = s.time;
        if (keys[0].dataset.ready !== String(ready)) {
          keys[0].dataset.ready = String(ready);
          keys[0].textContent = ready ? "1 · Throw now" : "1 · Throw the lever";
        }
      }
      if (s.kind === "lights" && s.mode === "play") {
        for (let i = 0; i < 3; i++) {
          const ready = !(s.caught & (1 << i)) && firefly(i, s.time).y < 63;
          if (keys[i].dataset.ready !== String(ready)) {
            keys[i].dataset.ready = String(ready);
            keys[i].disabled = !ready;
          }
        }
      }
      s.painted = s.time;
    }
  }
  scene.addEventListener("click", (e) => {
    if (!show || show.mode === "won") return;
    const b = scene.getBoundingClientRect(),
      x = ((e.clientX - b.left) * 320) / b.width,
      y = ((e.clientY - b.top) * 108) / b.height;
    if (show.kind === "lights") {
      for (let i = 0; i < 3; i++) {
        const p = firefly(i, show.time);
        if (Math.hypot(p.x - x, p.y - y) < 17) {
          input(i);
          break;
        }
      }
    } else if (show.kind === "music" && y >= 70)
      input(Math.max(0, Math.min(2, Math.floor((x - 19) / 92))));
    else if (show.kind === "engine") input(0);
    else if (show.kind === "river") input(Math.min(2, Math.floor(x / 107)));
    else if (show.kind === "finale" && show.afloat) {
      cue("whistle");
      show.time = 0;
    }
  });
  function onFloor(d) {
    const k =
      d.active && d.self
        ? d.room.key + "/" + d.room.annex + "/" + d.layer + "/" + d.own
        : "";
    floor = d;
    if (k !== floorKey) {
      floorKey = k;
      guestBoatUntil = 0;
      here = null;
      exchange = null;
      lastX = lastY = undefined;
      close();
    }
    if (
      !d.self ||
      !d.active ||
      seated ||
      (d.self.x === lastX && d.self.y === lastY)
    )
      return;
    lastX = d.self.x;
    lastY = d.self.y;
    const p = d.project(d.self, d.self),
      next = atStop(p.x * deck.units, -p.z * deck.units);
    if (here !== next) {
      here = next;
      exchange = null;
      if (here && here === guidedAct) {
        guidedAct = null;
        clearTimeout(toastTimer);
        $("revueToast").hidden = true;
      }
      close();
    }
  }
  function onTip(e) {
    if (
      !floor?.self ||
      seated ||
      !e.hit ||
      e.hit >= 0xffff0000 ||
      e.ground ||
      (e.actor !== floor.own && e.hit !== floor.own) ||
      e.actor === e.hit
    )
      return;
    const outgoing = e.actor === floor.own,
      peer = outgoing ? e.hit : e.actor,
      now = performance.now();
    const a = atStop(e.from.x * deck.units, -e.from.z * deck.units);
    const b = atStop(e.to.x * deck.units, -e.to.z * deck.units);
    if (a !== b || now - lastDuet < 1100) return;
    if (
      exchange &&
      exchange.peer === peer &&
      exchange.outgoing !== outgoing &&
      exchange.act === a &&
      now - exchange.time <= 8000
    ) {
      exchange = null;
      lastDuet = now;
      cue("whistle");
      if (a?.kind === "finale") {
        guestBoatUntil = now + 60000;
        if (show?.kind === "finale" && bill.stamps !== 15) railWatch();
        else
          notice(
            "Two coins touch the river. The Belle draws alongside you both.",
          );
        return true;
      }
      const earned = a && a.i < 4;
      const message = earned
        ? rememberAct(a, true)
        : "The stewards bow. You and your partner have started a second line.";
      if (show && earned && show.act === a && show.mode !== "won") {
        show.mode = "won";
        show.duetUntil = show.time + 2400;
        controls(["Play a solo encore", "Back to the deck"], (i) =>
          i ? close() : start(here),
        );
        line(message);
      } else notice(message);
      return true;
    }
    exchange = { peer, outgoing, act: a, time: now };
    if (outgoing && a && show)
      notice("Your partner has eight seconds to answer the coin.");
    if (!outgoing)
      notice(
        (a && a.i < 4
          ? "A partner calls for a duet. "
          : a?.kind === "finale"
            ? "A passenger calls for the Belle. "
            : "A passenger starts a second line. ") +
          "Tip them back within eight seconds.",
      );
  }
  $("revuePartner").onclick = () => {
    if (!show || !floor?.self || !here || seated) return;
    const own = floor.project(floor.self, floor.self);
    let closest = Infinity,
      partner;
    for (const [id, guest] of floor.people) {
      if (
        id === floor.own ||
        !Number.isFinite(guest.x) ||
        !Number.isFinite(guest.y)
      )
        continue;
      const pos = floor.project(guest, floor.self);
      const x = pos.x * deck.units,
        y = -pos.z * deck.units;
      const distance = Math.hypot(own.x - pos.x, own.z - pos.z);
      if (atStop(x, y) !== here) continue;
      if (
        exchange &&
        !exchange.outgoing &&
        exchange.peer === id &&
        performance.now() - exchange.time <= 8000
      ) {
        partner = id;
        break;
      }
      if (distance < closest) {
        closest = distance;
        partner = id;
      }
    }
    if (partner !== undefined) tryTip(partner);
    else
      notice(
        "Meet a passenger at " +
          here.place.name +
          " to trade a duet. You can play the act solo.",
      );
  };
  play.onclick = () => start(here);
  $("revueLeave").onclick = close;
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        main.hidden ||
        seated ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.repeat ||
        e.target.closest?.("input, textarea, [contenteditable=true]") ||
        !$("chatPanel").hidden ||
        document.querySelector("dialog[open]")
      )
        return;
      if (e.key.toLowerCase() === "g" && (here || show)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (show) close();
        else start(here);
      } else if (show && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      } else if (show && /^[1-3]$/.test(e.key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (show.mode === "play" && show.kind !== "finale")
          input(Number(e.key) - 1);
      }
    },
    true,
  );
  document.addEventListener("visibilitychange", () => {
    if (show) show.last = 0;
  });
  window.addEventListener("storage", (e) => {
    if (e.key !== storageKey || !e.newValue) return;
    if (playbill().editions > bill.editions) close();
    save();
  });
  updateBill();
  return {
    pins,
    shipAfloat,
    paint,
    floor: onFloor,
    tip: onTip,
    seated(value) {
      if (seated === value) return;
      seated = value;
      exchange = null;
      lastX = lastY = undefined;
      if (value) {
        here = null;
        close();
      } else if (floor) onFloor(floor);
    },
    reset() {
      floor = null;
      guidedAct = null;
      floorKey = "";
      guestBoatUntil = 0;
      here = null;
      exchange = null;
      lastX = lastY = undefined;
      close();
      clearTimeout(toastTimer);
      $("revueToast").hidden = true;
    },
  };
}
