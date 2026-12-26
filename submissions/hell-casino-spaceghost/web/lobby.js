import { TipReader } from "./tips.js";
import { deck } from "./layout.js";
import { toMap, fromMap } from "./coordinates.js";
import { tableRooms, tableDepth, nearestTable, closestChair } from "./table-rooms.js";
import {
  address,
  describe,
  doors,
  numberOf,
  routeFromURL,
  MAX_ROOM,
} from "./rooms.js";
const status = document.querySelector("#floorStatus");
const popButton = document.querySelector("#pop");
const popStatus = document.querySelector("#popStatus");
const cartRoute = document.querySelector("#cartRoute");
const platformButton = document.querySelector("#cashierPlatform");
let coreLayer = 0, platformAvailable = false, changeLayer;
const config = await fetch(new URL("deployment.json", import.meta.url), {
  cache: "no-cache",
})
  .then((r) => r.json())
  .catch(() => ({ location: "core" }));
export const separate = config.location === "webrtc";
let route = routeFromURL();
let startRoute = /^salon-[1-9][0-9]*$/.test(
  new URLSearchParams(location.search).get("room") || "",
)
  ? numberOf(route.key)
  : null;
let roomNumber = 1n;
let roomInfo = describe(roomNumber);
let routeSeconds = null;
const emit = (name, detail) =>
  document.dispatchEvent(new CustomEvent(name, { detail }));
const tips = new TipReader();
const keys = new Set(),
  people = new Map();
let own = 0,
  x = 5000,
  y = 5000,
  cart,
  moveCore,
  active = false,
  generation = 0,
  connection,
  channel,
  chatChannel,
  alias,
  retry,
  sequence = 0,
  lastTick,
  lastInput = 0;
let target = null,
  reached = -1,
  autoDir = [0, 0], sentDir = [0, 0];
export let tableRoom = null;
function enterRoom(room) {
  if (room === tableRoom) return;
  tableRoom = room;
  emit("tableworld", room);
}
export function enterAtRail(kind) {
  if (reached === kind && active) enterRoom(tableRooms[kind]);
}
let popCore,
  seated = false,
  seatVersion = 0,
  nextPop = 0;
function sendSeat() {
  if (channel?.readyState !== "open" || channel.bufferedAmount > 1024) return;
  const data = new DataView(new ArrayBuffer(6));
  data.setUint8(0, 2);
  data.setUint32(1, seatVersion, true);
  data.setUint8(5, Number(seated));
  channel.send(data.buffer);
}
export function setSeated(value) {
  if (seated !== value) {
    seated = value;
    seatVersion++;
    if (seated) {
      target = null;
      keys.clear();
      sendDirection();
      emit("world:clearPops");
      popStatus.textContent = "";
    }
    if (separate) sendSeat();
  }
  popButton.disabled =
    !active || seated || (separate && channel?.readyState !== "open");
}
// The channel is unordered and lossy. Repeating the versioned status heals a lost transition.
if (separate) setInterval(sendSeat, 1000);
let yaw = 0,
  eyeView = false;
document.addEventListener("world:heading", (e) => {
  yaw = e.detail.yaw;
  eyeView = e.detail.eye;
  if (active && keys.size) sendDirection();
});
function directions() {
  if (seated) return [0, 0];
  if (target !== null) return autoDir;
  const x = Number(keys.has("d")) - Number(keys.has("a")),
    z = Number(keys.has("s")) - Number(keys.has("w"));
  if (!eyeView || (!x && !z)) return [x, z];
  const dx = x * Math.cos(yaw) - z * Math.sin(yaw),
    dy = -x * Math.sin(yaw) - z * Math.cos(yaw);
  const p = position();
  if (!p) return [0, 0];
  const c = center(p),
    a = toMap(p, c, separate);
  const to = fromMap({ x: a.x + dx * 32, y: a.y + dy * 32 }, c, separate);
  let nx = to.x - p.x,
    ny = to.y - p.y;
  if (!separate) {
    // The scored core stays an open 10,000-unit world. Test the next player step in the WAD.
    const len = Math.hypot(nx, ny) || 1;
    const next = { x: p.x + (nx / len) * 5, y: p.y + (ny / len) * 5 };
    const step = toMap(next, c, false);
    if (!deck.nav.visible(a, { x: step.x, y: a.y })) nx = 0;
    const x = nx ? step.x : a.x;
    const nextCenter = center(next);
    if (nextCenter.y !== c.y) {
      // A single legal core tick can overshoot the end of this copy of MAP01.
      // Check the walk to the threshold and the remainder on the receiving stair.
      const seam = nextCenter.y < c.y ? 3744 : -3744;
      const arrive = toMap(next, nextCenter, false);
      if (Math.abs(x) >= 224 ||
          !deck.nav.visible(a, { x, y: seam }) ||
          !deck.nav.visible({ x, y: -seam }, { x, y: arrive.y })) ny = 0;
    } else if (!deck.nav.visible(a, { x, y: step.y })) ny = 0;
  }
  const length = Math.hypot(nx, ny);
  return length ? [nx / length, ny / length] : [0, 0];
}
function sendDirection() {
  if (!active) return;
  const [dx, dy] = directions();
  const self = position();
  if (self) {
    const c = center(self),
      rate = separate ? 200 : 100,
      a = toMap(self, c, separate);
    const b = toMap(
      { x: self.x + dx * rate * 0.05, y: self.y + dy * rate * 0.05 },
      c,
      separate,
    );
    emit("world:stride", { x: (b.x - a.x) * 20, y: (b.y - a.y) * 20 });
  }
  if (!separate) {
    if (moveCore(dx, dy)) sentDir = [dx, dy];
    return;
  }
  if (channel?.readyState !== "open" || channel.bufferedAmount > 1024) return;
  const data = new DataView(new ArrayBuffer(4));
  data.setUint16(0, ++sequence, true);
  data.setInt8(2, Math.round(dx * 127));
  data.setInt8(3, Math.round(dy * 127));
  channel.send(data.buffer);
  sentDir = [dx, dy];
  lastInput = performance.now();
}
setInterval(() => {
  if (
    separate &&
    (keys.size || target !== null) &&
    performance.now() - lastInput >= 110
  )
    sendDirection();
}, 100);
function key(name, down) {
  if (!active || seated || keys.has(name) === down) return;
  target = null;
  if (down) keys.add(name);
  else keys.delete(name);
  sendDirection();
}
const bindings = {
  w: "w",
  a: "a",
  s: "s",
  d: "d",
  arrowup: "w",
  arrowleft: "a",
  arrowdown: "s",
  arrowright: "d",
};
window.addEventListener("keydown", (e) => {
  if (
    document.querySelector("#voyage").hidden ||
    document.querySelector("dialog[open]") ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey
  )
    return;
  if (
    (e.key.toLowerCase() === "f" ||
      (e.code === "Space" && e.target.tagName !== "BUTTON")) &&
    !e.repeat &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) &&
    active &&
    !seated
  ) {
    e.preventDefault();
    tryTip();
    return;
  }
  const k = bindings[e.key.toLowerCase()];
  if (
    k &&
    !e.repeat &&
    !["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)
  ) {
    e.preventDefault();
    key(k, true);
  }
});
window.addEventListener("keyup", (e) => {
  const k = bindings[e.key.toLowerCase()];
  if (k) key(k, false);
});
document.addEventListener("chatfocus", () => {
  keys.clear();
  target = null;
  autoDir = [0, 0];
  sendDirection();
});
export function speakOnFloor(text) {
  if (chatChannel?.readyState !== "open" || chatChannel.bufferedAmount > 8192) return false;
  chatChannel.send(text);
  return true;
}
window.addEventListener("blur", () => {
  keys.clear();
  target = null;
  sendDirection();
});
for (const button of document.querySelectorAll("#pad button")) {
  button.addEventListener("pointerdown", (e) => {
    button.setPointerCapture(e.pointerId);
    key(button.dataset.key, true);
  });
  button.addEventListener("lostpointercapture", () =>
    key(button.dataset.key, false),
  );
}
function gatewayOrder() {
  const endpoints = config.gateways || [];
  if (!endpoints.length) throw Error("No location gateway");
  let hash = 2166136261;
  for (const c of route.key) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  const first = route.gateway ?? (hash >>> 0) % endpoints.length;
  if (!endpoints[first]) throw Error("Unknown room gateway");
  return Array.from(
    { length: route.deck ? 1 : endpoints.length },
    (_, i) => (first + i) % endpoints.length,
  );
}
async function requestOffer(pc) {
  for (const index of gatewayOrder()) {
    const url = new URL(
      "offer",
      new URL(config.gateways[index], location.href),
    );
    url.searchParams.set("room", route.key);
    url.searchParams.set("alias", alias);
    if (route.deck) url.searchParams.set("deck", route.deck);
    if (route.layer) url.searchParams.set("passage", route.layer);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pc.localDescription),
      signal: AbortSignal.timeout(6500),
    });
    if (res.status === 503) continue;
    if (res.status === 409) throw Error("Annex full");
    if (!res.ok) throw Error("Offer failed");
    return [await res.json(), index];
  }
  throw Error("Gateway busy");
}
async function connectLocation(run) {
  if (!active || generation !== run) return;
  status.textContent = "Connecting lobby";
  let pc;
  function again() {
    if (generation !== run || !active || (pc && connection !== pc)) return;
    connection = null;
    channel = null;
    chatChannel = null;
    people.clear();
    setSeated(seated);
    draw();
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.close();
    }
    status.textContent = "Lobby reconnecting";
    clearTimeout(retry);
    retry = setTimeout(() => connectLocation(run), 2500);
  }
  try {
    pc = new RTCPeerConnection({ iceServers: config.iceServers || [] });
    connection = pc;
    const dc = pc.createDataChannel("lobby-v1", {
      ordered: false,
      maxRetransmits: 0,
    });
    channel = dc;
    let speechDelay = 500;
    function openSpeech() {
      if (generation !== run || connection !== pc || pc.signalingState === "closed") return;
      const speech = pc.createDataChannel("chat-v1");
      speech.binaryType = "arraybuffer";
      chatChannel = speech;
      speech.onopen = () => { speechDelay = 500; };
      speech.onmessage = ({ data }) => {
        if (generation !== run || speech !== chatChannel || !(data instanceof ArrayBuffer)) return;
        const b = new DataView(data);
        if (b.byteLength === 2 && b.getUint8(0) === 0x88) emit("floorchaterror", b.getUint8(1));
        else emit("floorchat", b);
      };
      speech.onclose = () => {
        if (speech !== chatChannel) return;
        chatChannel = null;
        if (pc.connectionState === "connected") {
          setTimeout(openSpeech, speechDelay);
          speechDelay = Math.min(10000, speechDelay * 2);
        }
      };
    }
    openSpeech();
    lastTick = undefined;
    let ready = false;
    const timeout = setTimeout(() => {
      if (!ready) again();
    }, 10000);
    dc.onopen = () => {
      ready = true;
      clearTimeout(timeout);
      status.textContent = "Lobby online";
      dc.send(Uint8Array.of(0xd3));
      sendSeat();
      setSeated(seated);
      sendDirection();
    };
    dc.onclose = () => {
      clearTimeout(timeout);
      again();
    };
    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === "failed" ||
        pc.connectionState === "disconnected"
      )
        again();
    };
    dc.binaryType = "arraybuffer";
    dc.onmessage = (e) => {
      if (
        generation !== run ||
        dc !== channel ||
        !(e.data instanceof ArrayBuffer) ||
        e.data.byteLength < 5
      )
        return;
      const d = new DataView(e.data);
      if (d.byteLength === 9 && d.getUint8(0) === 0xf1) {
        showPop(d.getUint32(1, true), d.getUint32(5, true));
        return;
      }
      const tick = d.getUint32(0, true),
        n = d.getUint8(4);
      if (
        n > 32 ||
        (d.byteLength !== 5 + n * 8 && d.byteLength !== 9 + n * 8) ||
        (lastTick !== undefined && ((tick - lastTick) | 0) <= 0)
      )
        return;
      lastTick = tick;
      if (d.byteLength === 9 + n * 8) {
        const layer = d.getInt32(5 + n * 8, true);
        if (layer !== (route.layer || 0)) {
          route.layer = layer;
          writeAddress();
          if (target?.points) {
            target = null;
            autoDir = [0, 0];
            sendDirection();
          }
          emit("staircrossed", layer);
        }
      } else dc.send(Uint8Array.of(0xd3));
      people.clear();
      for (let i = 0; i < n; i++) {
        const offset = 5 + 8 * i,
          id = d.getUint32(offset, true);
        people.set(id, {
          x: d.getUint16(offset + 4, true),
          y: d.getUint16(offset + 6, true),
        });
      }
      draw();
    };
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState !== "complete") {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("ICE timeout")), 3500);
        const done = () => {
          if (pc.iceGatheringState === "complete") {
            clearTimeout(timer);
            pc.removeEventListener("icegatheringstatechange", done);
            resolve();
          }
        };
        pc.addEventListener("icegatheringstatechange", done);
        done();
      });
    }
    const [answer, gateway] = await requestOffer(pc);
    if (connection !== pc || generation !== run) return;
    own = answer.id;
    route.deck = answer.deck || 1;
    route.gateway = gateway;
    writeAddress();
    await pc.setRemoteDescription(answer.answer);
  } catch (error) {
    again();
    if (generation === run && error.message === "Annex full") {
      clearTimeout(retry);
      status.textContent = "Annex full";
      emit("floorfull");
    }
  }
}
export function openFloor(id, px, py, move, pop, layer, name) {
  closeFloor();
  alias = name;
  active = true;
  moveCore = move;
  popCore = pop;
  changeLayer = layer;
  setSeated(false);
  own = id;
  x = px;
  y = py;
  if (separate) connectLocation(generation);
  else {
    status.textContent = "Challenge world";
    if (startRoute !== null && startRoute <= 625n) travel(startRoute);
    startRoute = null;
  }
  draw();
}
export function closeFloor() {
  tips.previous = null;
  active = false;
  generation++;
  clearTimeout(retry);
  keys.clear();
  people.clear();
  cart = undefined;
  coreLayer = 0;
  platformAvailable = false;
  target = null;
  reached = -1;
  enterRoom(null);
  const pc = connection;
  connection = null;
  channel = null;
  chatChannel = null;
  emit("world:clearPops");
  popStatus.textContent = "";
  nextPop = 0;
  setSeated(false);
  if (pc) pc.close();
  status.textContent = "Waiting";
  draw();
}
export function coreFloor(op, b) {
  if (separate || !active) return;
  if (op === 0x87) {
    x = b.getFloat32(8, true);
    y = b.getFloat32(12, true);
    coreLayer = b.getUint8(17);
    const flags = b.getUint8(16);
    if ((flags & 0x7f) === 0) platformAvailable = flags === 0x80;
  }
  tips.read(op, b, own, showPop);
  if (op === 0x86)
    cart = { x: b.getFloat32(4, true), y: b.getFloat32(8, true) };
  if (op === 0x84) {
    const id = b.getUint32(0, true);
    const n = b.getUint8(4);
    const name = new TextDecoder().decode(
      new Uint8Array(b.buffer, b.byteOffset + 5, n),
    );
    const guest = people.get(id);
    if (guest) guest.name = name;
    else people.set(id, { name });
  }
  if (op === 0x83) {
    for (let i = 0; i < b.getUint16(4, true); i++)
      people.delete(b.getUint32(6 + 4 * i, true));
  }
  if (op === 0x82) {
    const count = b.getUint16(4, true);
    for (let i = 0; i < count; i++) {
      const k = 6 + 13 * i;
      const id = b.getUint32(k, true);
      let guest = people.get(id);
      if (!guest) {
        guest = {};
        people.set(id, guest);
      }
      guest.x = b.getFloat32(k + 4, true);
      guest.y = b.getFloat32(k + 8, true);
    }
  }
  if (op === 0x87) draw();
}

function position() {
  return separate ? people.get(own) : active ? { x, y } : null;
}
function center(p) {
  if (separate) return { x: 1600, y: 2200 };
  return {
    x: Math.min(24, Math.max(0, Math.floor(p.x / 400))) * 400 + 200,
    y: Math.min(24, Math.max(0, Math.floor(p.y / 400))) * 400 + 200,
  };
}
function project(q, self = position()) {
  const m = toMap(q, center(self || { x: 200, y: 200 }), separate);
  const safe = deck.nav.onDeck(m.x, m.y);
  return { x: safe.x / deck.units, z: -safe.y / deck.units };
}
let pickTip = () => undefined;
export function setTipAim(f) {
  pickTip = f;
}
export function tryTip(id = pickTip() ?? 0) {
  if (!active || seated || performance.now() < nextPop) return;
  const self = position();
  if (!self) return;
  const other = people.get(id);
  if (other && Math.hypot(other.x - self.x, other.y - self.y) > 150) return;
  if (separate && channel?.readyState !== "open") return;
  if (!popCore(separate ? 0 : id)) return;
  nextPop = performance.now() + 1050;
  if (id === 0) {
    const from = project(self);
    emit("world:pop", {
      actor: own,
      from,
      ground: true,
      to: { x: from.x + Math.sin(yaw) * 4, z: from.z - Math.cos(yaw) * 4 },
    });
    popStatus.textContent = "Your coin rings on the deck.";
    return;
  }
  if (separate && channel.bufferedAmount <= 1024) {
    const d = new DataView(new ArrayBuffer(5));
    d.setUint8(0, 1);
    d.setUint32(1, id, true);
    channel.send(d.buffer);
  }
}
popButton.onclick = () => tryTip();
function showPop(actor, hit) {
  if (!active || seated) return;
  const from = actor === own ? position() : people.get(actor);
  if (!from) return;
  const staff = deck.staff[hit - 0xffff0000];
  let to;
  if (staff) {
    to = { x: staff.x / deck.units, z: -staff.y / deck.units };
    if (actor === own)
      popStatus.textContent =
        staff.name.split(",")[0] +
        " accepts your tip." +
        (staff.thanks ? " “" + staff.thanks + "”" : "");
  } else {
    const guest = hit === own ? position() : people.get(hit);
    if (!guest) return;
    to = project(guest);
    const label =
      people.get(actor === own ? hit : actor)?.name ||
      "Guest " + (actor === own ? hit : actor);
    if (actor === own) popStatus.textContent = "You tipped " + label + ".";
    if (hit === own) popStatus.textContent = label + " tipped you a gold coin.";
  }
  emit("world:pop", { actor, hit, from: project(from), to });
}
function mapHere(p) {
  const m = toMap(p, center(p), separate);
  return deck.nav.onDeck(m.x, m.y);
}
function rail(kind) {
  const p = position();
  return p ? closestChair(tableRooms[kind], mapHere(p)) : tableRooms[kind].chairs[0];
}
function emitReach(id) {
  if (reached !== id) {
    reached = id;
    document.dispatchEvent(new CustomEvent("floorreach", { detail: id }));
  }
}
function stepDown() {
  if (coreLayer === 1) changeLayer(0);
}
platformButton.onclick = () => {
  if (!active || seated || separate) return;
  changeLayer(coreLayer === 1 ? 0 : 1);
};
cartRoute.onclick = () => {
  if (!active || seated || !cart || separate) return;
  if (tableRoom) {
    document.querySelector("#register").close();
    returnToPromenade(() => cartRoute.click());
    return;
  }
  stepDown();
  target = { cart: true };
  keys.clear();
  autoDir = [0, 0];
  document.querySelector("#register").close();
  navigate();
};
export function walkTo(kind, after) {
  const chair = rail(kind);
  follow(chair, kind, chair.y > tableRooms[kind].y ? Math.PI : 0, after);
}
export function walkToOtherChair() {
  const p = position();
  if (!tableRoom || !p) return;
  const north = mapHere(p).y < tableRoom.y;
  follow(tableRoom.chairs[north ? 1 : 0], tableRoom.kind, north ? Math.PI : 0);
}
function follow(to, kind, face, after, gate) {
  const p = position();
  if (!active || seated || !p) return;
  const start = mapHere(p), next = tableRooms[kind];
  const points = [];
  // Keep the guided walk to the opposite seat in the aisle beside the felt.
  if (next && next === tableRoom && (start.y-next.y)*(to.y-next.y) < 0) {
    const x = next.x - Math.sign(next.x) * (kind === 2 ? 149 : 202);
    const side = start.y < next.y ? -1 : 1;
    const first = { x, y: next.y + side*150 }, second = { x, y: next.y - side*150 };
    for (const [a, b] of [[start, first], [first, second], [second, to]]) {
      const path = deck.nav.path(a, b);
      if (!path.length) return;
      points.push(...path);
    }
  } else if (gate) {
    // Line up on the boarding side and actually walk across the film. The
    // waypoint tolerance can stop a walk aimed only at the surface too early.
    const approach = { x: gate.x, y: gate.y - 94 };
    const first = deck.nav.path(start, approach), last = deck.nav.path(approach, to);
    if (!first.length || !last.length) return;
    points.push(...first, ...last);
  } else points.push(...deck.nav.path(start, to));
  if (!points.length) return;
  stepDown();
  keys.clear();
  target = { points, step: 0, kind, face, after, portal: gate?.portal, chair: next && to };
  autoDir = [0, 0];
  navigate();
}
export function walkOnDeck(x, z, face, after) {
  follow({ x: x * deck.units, y: -z * deck.units }, undefined, face, after);
}
export function walkThroughPortal(gate) {
  follow({ x: gate.x, y: gate.y + 80 }, undefined, 0, undefined, gate);
}
export function resumeWalk(names) {
  if (!active || seated) return;
  keys.clear();
  for (const name of names) if (name) keys.add(name);
  sendDirection();
}
export function returnToPromenade(after) {
  if (tableRoom) follow(tableRoom.outside, undefined, Math.PI, after);
}
export function destinations() {
  return doors(roomNumber, !separate);
}
export function currentRoom() {
  return roomInfo;
}
export function roomLimit() {
  return separate ? MAX_ROOM : 625n;
}
function writeAddress() {
  const url = new URL(location.href);
  url.searchParams.set("room", separate ? route.key : address(roomNumber));
  if (separate && route.deck) url.searchParams.set("deck", route.deck);
  else url.searchParams.delete("deck");
  if (separate && config.gateways?.length > 1 && route.gateway !== null)
    url.searchParams.set("gate", route.gateway);
  else url.searchParams.delete("gate");
  if (separate && route.layer) url.searchParams.set("passage", route.layer);
  else url.searchParams.delete("passage");
  history.replaceState(null, "", url);
}
export function travel(number, freeAnnex = false) {
  if (!active || seated || number < 1n || number > roomLimit()) return;
  if (tableRoom) {
    returnToPromenade(() => travel(number, freeAnnex));
    return;
  }
  if (!separate) {
    const n = Number(number) - 1;
    stepDown();
    target = {
      x: (n % 25) * 400 + 200,
      y: Math.floor(n / 25) * 400 + 200,
      room: number,
    };
    keys.clear();
    autoDir = [0, 0];
    navigate();
    return;
  }
  if (
    !freeAnnex &&
    number === numberOf(route.key) &&
    route.key === address(number) &&
    channel?.readyState === "open"
  )
    return;
  generation++;
  clearTimeout(retry);
  const old = connection;
  connection = null;
  channel = null;
  chatChannel = null;
  if (old) old.close();
  keys.clear();
  people.clear();
  own = 0;
  target = null;
  autoDir = [0, 0];
  emitReach(-1);
  route = {
    key: freeAnnex ? route.key : address(number),
    deck: 0,
    gateway: null,
  };
  setSeated(seated);
  draw();
  connectLocation(generation);
}
function navigate() {
  const self = position();
  if (!self) {
    enterRoom(null);
    emitReach(-1);
    return;
  }
  const here = mapHere(self);
  if (!seated) {
    const nearby = nearestTable(here);
    // A small dead band prevents flicker on a boundary between snapshots.
    if (tableRoom && tableDepth(tableRoom, here) < 0) enterRoom(null);
    if (!tableRoom && tableDepth(nearby, here) >= 6) enterRoom(nearby);
  }
  const near = [0, 1, 2].findIndex(
    (k) => Math.hypot(rail(k).x - here.x, rail(k).y - here.y) < 84,
  );
  emitReach(near);
  if (!target) {
    const dir = directions();
    if (dir[0] !== sentDir[0] || dir[1] !== sentDir[1]) sendDirection();
  }
  if (!target) {
    routeSeconds = null;
    return;
  }
  let goal = target.cart ? cart : target;
  if (target.points) {
    let point = target.points[target.step];
    const last = target.step === target.points.length - 1;
    const atRail = target.chair && tableRoom?.kind === target.kind && near === target.kind &&
      Math.hypot(target.chair.x - here.x, target.chair.y - here.y) < 84;
    if (
      atRail ||
      Math.hypot(point.x - here.x, point.y - here.y) < (separate ? 24 : 28) ||
      (!separate &&
        Math.hypot(
          fromMap(point, center(self), false).x - self.x,
          fromMap(point, center(self), false).y - self.y,
        ) < 3.8)
    ) {
      if (last || atRail) {
        const after = target.after;
        if (target.face !== undefined) emit("world:face", target.face);
        target = null;
        autoDir = [0, 0];
        sendDirection();
        after?.();
        return;
      }
      point = target.points[++target.step];
    }
    goal = fromMap(point, center(self), separate);
    emit("world:face", Math.atan2(point.x - here.x, point.y - here.y));
  }
  const dx = goal.x - self.x,
    dy = goal.y - self.y,
    distance = Math.hypot(dx, dy);
  routeSeconds = target.room || target.cart ? Math.ceil(distance / 100) : null;
  if (routeSeconds !== null && distance <= 5) {
    target = null;
    routeSeconds = null;
    autoDir = [0, 0];
    sendDirection();
    return;
  }
  const next = distance
    ? [
        Math.round((dx / distance) * 127) / 127,
        Math.round((dy / distance) * 127) / 127,
      ]
    : [0, 0];
  autoDir = next;
  if (next[0] !== sentDir[0] || next[1] !== sentDir[1]) sendDirection();
}
function draw() {
  const self = position();
  const c = center(self || { x: 200, y: 200 });
  const next = separate
    ? numberOf(route.key)
    : BigInt((c.x - 200) / 400 + (25 * (c.y - 200)) / 400 + 1);
  if (
    next !== roomNumber ||
    roomInfo.annex !== (route.deck || 1) ||
    (separate && roomInfo.key !== route.key) ||
    !roomInfo.key
  ) {
    if (!separate && roomInfo.key && roomNumber !== next && target?.points) {
      target = null;
      autoDir = [0, 0];
      sendDirection();
      emit("staircrossed", Number(next));
    }
    roomNumber = next;
    roomInfo = {
      ...describe(next),
      key: separate ? route.key : address(next),
      annex: separate ? route.deck || 1 : 1,
    };
    if (!separate && active && self) writeAddress();
    emit("floorroom", roomInfo);
  }
  const guided = !!target;
  const guidedPortal = target?.portal;
  if (active) navigate();
  const onCasinoFloor = active && !seated && !separate;
  const hideCart = !onCasinoFloor || !cart;
  const hidePlatform = !onCasinoFloor || (!platformAvailable && coreLayer !== 1);
  if (cartRoute.hidden !== hideCart) cartRoute.hidden = hideCart;
  if (platformButton.hidden !== hidePlatform) platformButton.hidden = hidePlatform;
  const platformLabel = coreLayer === 1 ? "Step down to the floor" : "Step onto the cashier platform";
  if (platformButton.textContent !== platformLabel) platformButton.textContent = platformLabel;
  const count = people.size + (active && !separate ? 1 : 0);
  const guests = document.getElementById("guests");
  const label = count + (count === 1 ? " guest" : " guests");
  if (guests.textContent !== label) guests.textContent = label;
  const progress = document.getElementById("passage");
  const routeLabel =
    !target || routeSeconds === null
      ? ""
      : (target?.cart ? "Walking to the chip cart" : "Walking to room " + target?.room) +
        " · " + routeSeconds + " s";
  if (progress.textContent !== routeLabel) progress.textContent = routeLabel;
  emit("world:floor", {
    guided,
    guidedPortal,
    own,
    people,
    self,
    project,
    room: roomInfo,
    layer: separate ? route.layer || 0 : Number(roomNumber),
    active,
    cart: cart && self ? project(cart, self) : null,
  });
}
