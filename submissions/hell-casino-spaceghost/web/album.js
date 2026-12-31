import { cardFan, cardName, requestPrints } from "./cards.js";

// Keep the original canvas and GPU resources while enlarging the portrait.
// Browsing only updates the preview. Equip stays on the collection buttons.
function magnifier(frame, group, flip, inspect) {
  const panel = document.createElement("dialog");
  panel.id = "caseStudy";
  panel.setAttribute("aria-label", "Captured card");
  const open = document.createElement("button");
  open.type = "button";
  open.textContent = "Enlarge";
  open.setAttribute("aria-haspopup", "dialog");
  frame.querySelector("figcaption").append(open);
  const title = document.createElement("strong");
  title.setAttribute("aria-live", "polite");
  const controls = document.createElement("div");
  function control(name, text, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", name);
    b.textContent = text;
    b.onclick = action;
    controls.append(b);
    return b;
  }
  let current;
  function step(delta) {
    const list = group.children;
    const at = Array.prototype.indexOf.call(list, current);
    if (at >= 0) inspect(list[(at + delta + list.length) % list.length]);
  }
  const prev = control("Previous captured card", "←", () => step(-1));
  control("Close enlarged view", "Close", () => panel.close());
  const next = control("Next captured card", "→", () => step(1));
  panel.append(title, controls);
  frame.append(panel);
  const register = frame.closest("dialog");
  register?.addEventListener("close", () => panel.close());
  panel.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    step(e.key === "ArrowLeft" ? -1 : 1);
  });
  const mount = flip.parentNode;
  open.onclick = () => {
    title.after(flip);
    panel.showModal();
  };
  panel.onclose = () => {
    if (!panel.open) mount.append(flip);
  };
  return {
    update(button, id) {
      current = button;
      if (id === undefined) {
        panel.close();
        return;
      }
      title.textContent = cardName(id);
      next.disabled = prev.disabled = group.children.length < 2;
    },
  };
}

// Inspect a captured card without sending an equip request. The small
// printed copy remains available if the optional 3D view is interrupted.
export function cardAlbum(group) {
  const details = group.closest("details");
  if (!details || !("IntersectionObserver" in window)) return () => {};
  const frame = document.createElement("figure");
  frame.id = "casePortrait";
  frame.hidden = true;
  const flip = document.createElement("button");
  const face = document.createElement("span");
  const caption = document.createElement("figcaption");
  const label = document.createElement("strong");
  const origin = document.createElement("span");
  const hint = document.createElement("small");
  const edition = document.createElement("span");
  edition.className = "edition";
  flip.type = "button";
  face.setAttribute("aria-hidden", "true");
  flip.append(face);
  caption.append(edition, label, origin, hint);
  flip.className = "cardTurn";
  const mount = document.createElement("div");
  mount.className = "mount";
  mount.append(flip);
  frame.append(mount, caption);
  group.before(frame);
  const study = magnifier(frame, group, flip, inspect);

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let inSight = false,
    request,
    view,
    shown,
    back = false;
  let animation,
    angle = 0,
    lean = 0,
    yaw = 0;
  function paint() {
    view?.draw({ id: shown, lean, turn: angle + yaw });
  }
  function describe() {
    cardFan(face, [back ? 255 : shown]);
    hint.textContent = back ? "Show the face" : "Turn the card over";
    flip.setAttribute("aria-label", hint.textContent + " · " + cardName(shown));
    flip.setAttribute("aria-pressed", String(back));
  }
  function straighten() {
    lean = yaw = 0;
    paint();
  }
  flip.onpointerleave = straighten;
  flip.onpointermove = (e) => {
    if (still.matches || e.pointerType === "touch" || animation) return;
    const box = flip.getBoundingClientRect();
    lean = 0.55 * ((e.clientY - box.top) / box.height - 0.5);
    yaw = 0.7 * ((e.clientX - box.left) / box.width - 0.5);
    paint();
  };
  flip.onclick = () => {
    back = !back;
    describe();
    lean = yaw = 0;
    cancelAnimationFrame(animation);
    const from = angle,
      to = back ? Math.PI : 0;
    const start = performance.now();
    function tick(now) {
      const t = !view || still.matches ? 1 : Math.min(1, (now - start) / 480);
      angle = from + (to - from) * (0.5 - 0.5 * Math.cos(Math.PI * t));
      paint();
      animation = t < 1 ? requestAnimationFrame(tick) : 0;
    }
    tick(start);
  };
  function inspect(button) {
    const id = Number(button.querySelector(".playingCard").dataset.card);
    study.update(button, id);
    if (id !== shown) {
      cancelAnimationFrame(animation);
      shown = id;
      animation = angle = lean = yaw = 0;
      back = false;
      label.textContent = cardName(id);
      describe();
      paint();
    }
    edition.textContent = button.dataset.source + " · No. " + String(id + 1).padStart(2, "0");
    origin.textContent = button.lastElementChild.textContent;
  }
  function stop() {
    cancelAnimationFrame(animation);
    animation = lean = yaw = 0;
    angle = back ? Math.PI : 0;
    request?.abort();
    request = view = null;
    flip.classList.remove("live");
  }
  async function start(backend, signal) {
    function lost(error) {
      if (signal.aborted) return;
      stop();
      console.warn("Keeping the printed card", error.message);
    }
    try {
      const { openPieces } = await import("./lantern/croupier.js");
      if (signal.aborted) return;
      const portrait = await openPieces("album", backend, signal, lost);
      if (signal.aborted) return;
      await portrait.draw({ id: shown, turn: angle });
      if (signal.aborted) return;
      view = portrait;
      view.canvas.setAttribute("aria-hidden", "true");
      flip.append(view.canvas);
      flip.classList.add("live");
      paint();
    } catch (error) {
      lost(error);
    }
  }
  function update() {
    if (frame.hidden || !details.open || !inSight || document.hidden) {
      stop();
      return;
    }
    requestPrints();
    const backend = document.getElementById("scene")?.dataset.deckSplats;
    if (!request && backend) {
      request = new AbortController();
      start(backend, request.signal);
    }
  }
  const observer = new IntersectionObserver(([entry]) => {
    inSight = entry.isIntersecting;
    update();
  });
  observer.observe(frame);
  // A guest can open the case during a cold load or engine change.
  const scene = document.getElementById("scene");
  if (scene)
    new MutationObserver(update).observe(scene, {
      attributes: true,
      attributeFilter: ["data-deck-splats"],
    });
  details.addEventListener("toggle", update);
  document.addEventListener("visibilitychange", update);
  function choose(event) {
    const button = event.target.closest("button");
    if (button && button.parentNode === group) inspect(button);
  }
  group.addEventListener("pointerover", choose);
  group.addEventListener("focusin", choose);
  return () => {
    const equipped = group.querySelector('[aria-pressed="true"]') || group.firstElementChild;
    frame.hidden = !equipped;
    if (!equipped) {
      study.update();
      shown = undefined;
      face.replaceChildren();
      delete face.dataset.hand;
    } else inspect(equipped);
    update();
  };
}
