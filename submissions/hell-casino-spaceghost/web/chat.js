const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const errors = [
  "",
  "Use 1–120 bytes of text without control characters.",
  "Give the last word a moment. Try again in two seconds.",
  "That conversation has moved. Check your seat or landing.",
  "The room is talking all at once. Try again in a moment.",
];

export function passengerChat(send) {
  const $ = (id) => document.getElementById(id);
  const panel = $("chatPanel"), input = $("chatInput"), log = $("chatLog");
  const toggle = $("chatToggle"), peek = $("chatPeek"), status = $("chatStatus");
  let scope = null, next = 0, last = "", timer;

  function open() {
    if (scope === null || $("voyage").hidden || document.querySelector("dialog[open]")) return;
    document.exitPointerLock?.();
    document.dispatchEvent(new Event("chatfocus"));
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    peek.hidden = true;
    input.focus();
    log.scrollTop = log.scrollHeight;
  }

  function close() {
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    input.blur();
  }

  function submit() {
    const text = input.value.trim();
    if (!text) return;
    const bytes = encoder.encode(text);
    if (bytes.length > 120 || /\p{Cc}/u.test(text)) {
      status.textContent = errors[1];
      return;
    }
    if (performance.now() < next) {
      status.textContent = errors[2];
      return;
    }
    if (scope === null || !send(scope, text, bytes)) {
      status.textContent = "Reconnecting. Your message is still here.";
      return;
    }
    last = text;
    next = performance.now() + 2000;
    input.value = "";
    status.textContent = "";
    input.focus();
  }

  toggle.onclick = () => panel.hidden ? open() : close();
  $("chatClose").onclick = close;
  $("chatSend").onclick = submit;
  window.addEventListener("keydown", (e) => {
    if ($("voyage").hidden || document.querySelector("dialog[open]")) return;
    if (e.target === input) {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) e.key === "Escape" ? close() : submit();
      }
    } else if (e.key.toLowerCase() === "t" && !e.ctrlKey && !e.metaKey && !e.altKey &&
               !e.repeat && !e.target.matches?.("input, textarea, select")) {
      e.preventDefault();
      e.stopPropagation();
      open();
    }
  }, true);
  input.addEventListener("keyup", (e) => e.stopPropagation());

  function line(b) {
    if (b.byteLength < 8) return;
    const channel = b.getUint8(0), n = b.getUint8(5);
    const size = b.byteLength - 6 - n;
    if (channel > 1 || n < 1 || n > 16 || size < 1 || size > 120) return;
    let name, text;
    try {
      name = decoder.decode(new Uint8Array(b.buffer, b.byteOffset + 6, n));
      text = decoder.decode(new Uint8Array(b.buffer, b.byteOffset + 6 + n, size));
    } catch { return; }
    const row = document.createElement("p"), who = document.createElement("strong");
    who.textContent = (channel ? "Table · " : "Promenade · ") + name;
    row.append(who, "  " + text);
    log.append(row);
    if (log.childElementCount > 32) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    if (panel.hidden) {
      peek.textContent = name + " · " + text;
      peek.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(() => { peek.hidden = true; }, 6000);
    }
  }

  return {
    line,
    reject(reason) {
      status.textContent = errors[reason] || errors[4];
      if (!input.value && last) input.value = last;
    },
    context(value) {
      if (value !== scope) {
        close();
        status.textContent = "";
        last = "";
        input.value = "";
        peek.hidden = true;
      }
      scope = value;
      toggle.disabled = value === null;
      $("chatLabel").textContent = value === 1 ? "Table talk" : "Promenade talk";
    },
  };
}
