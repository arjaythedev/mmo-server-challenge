/*
 * Xenofauna browser client.
 *
 * Thin playable scaffold over the frozen frame stream. The official bridge
 * owns the UDP handshake, reliability and acking, so this file only sees whole
 * frames on a binary WebSocket at /ws.
 *
 * Structure:
 *   1. wiring and callsign
 *   2. socket lifecycle with capped backoff
 *   3. frame drain and core message handlers
 *   4. input, local prediction and reconciliation
 *   5. 60 fps canvas render (background, world, glow, players)
 *   6. DOM HUD
 */
(function () {
  'use strict';

  const proto = window.XenoProto;
  const ext = window.XenoExt || null;
  const byId = (id) => document.getElementById(id);

  if (!proto) {
    const status = byId('overlay-status');
    if (status) status.textContent = 'protocol codec failed to load';
    return;
  }

  const OP = proto.OP;

  // ---- contract constants -------------------------------------------------

  const WORLD = 10000;
  const TICK_MS = 50;          // server increments at 20 Hz
  const STEP = 5;              // 100 units/s / 20 ticks
  const INTERP_MS = 100;       // two snapshots of view delay
  const SNAP_DISTANCE = 80;    // corrections beyond this snap instead of decay
  const MAX_DPR = 1.5;
  const MIN_RENDER_SCALE = 0.6;      // retina floor: 0.9 effective dpr
  const MIN_RENDER_SCALE_1X = 0.75;  // dpr 1 floor keeps text and sprites crisp
  const MAX_RENDER_SCALE = 1.0;
  const SCALE_DOWN_STEP = 0.1;
  const SCALE_UP_STEP = 0.05;
  const SCALE_DOWN_P95 = 22;   // ms, reduce after two samples
  const SCALE_UP_P95 = 17.5;   // ms, raise after four samples
  const SCALE_DOWN_SAMPLES = 2;
  const SCALE_UP_SAMPLES = 4;
  const SCALE_WARMUP_MS = 5000; // ignore the first seconds after welcome
  const MOVE_EVERY_MS = 50;    // 20 Hz MOVE cadence
  const MAX_PENDING = 240;
  const CALLSIGN_KEY = 'xenofauna.callsign';
  const SOUND_KEY = 'xenofauna.sound';

  const CREATURE_DELAY_MS = 125;   // render creatures 100 to 150 ms behind
  const CREATURE_EXPIRE_MS = 1000; // begin fading after 1 s without an update
  const CREATURE_FADE_MS = 450;    // fade completes here, then the body is dropped
  const SCAN_CARD_MS = 3000;
  const SCAN_RANGE = 80;
  const SCAN_COOLDOWN_MS = 1050;      // local gate: server accepts one scan per 20 ticks
  const GAME_HELLO_RETRY_MS = 2000;
  const GAME_HELLO_MAX_RETRIES = 3;
  const NAMETAG_RANGE = 120;
  const CONTACT_BANNER_MS = 4200;

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const nowMs = () => performance.now();

  // ---- performance telemetry ---------------------------------------------
  // Hot-path state is preallocated: frame() only writes one float and updates
  // counters. Sorted copies and the public snapshot happen once per second.

  const FRAME_RING = 240;
  const frameRing = new Float32Array(FRAME_RING);
  const frameSort = new Float32Array(FRAME_RING);
  let frameCursor = 0;
  let frameFilled = 0;
  let longFrames = 0;

  const RTT_RING = 32;
  const rttRing = new Float32Array(RTT_RING);
  const rttSort = new Float32Array(RTT_RING);
  let rttCursor = 0;
  let rttFilled = 0;

  let frameP50 = 0;
  let frameP95 = 0;
  let frameP99 = 0;
  let rttP50 = 0;
  let rttP95 = 0;
  let perfAcc = 0;
  let drawnFrames = 0;
  let staticOverlayDrawn = false;
  let scaleDownStreak = 0;
  let scaleUpStreak = 0;

  function percentile(sorted, n, q) {
    if (!n) return 0;
    return sorted[Math.min(n - 1, Math.floor(q * n))];
  }

  // ---- callsign -----------------------------------------------------------

  const CALL_A = [
    'NOVA', 'ORBIT', 'KITE', 'LUMEN', 'ECHO', 'VESPER', 'HALO', 'DRIFT',
    'QUILL', 'ONYX', 'FLARE', 'MOSS', 'TIDAL', 'PYRE', 'ARCA', 'NIMBUS',
  ];
  const CALL_B = [
    'FOX', 'MOTH', 'RAVEN', 'OTTER', 'CETUS', 'LYNX', 'WASP', 'KOI',
    'IBIS', 'GECKO', 'SHARK', 'HERON', 'BEETLE', 'CRANE', 'VIPER', 'GAZER',
  ];

  function makeCallsign() {
    const a = CALL_A[(Math.random() * CALL_A.length) | 0];
    const b = CALL_B[(Math.random() * CALL_B.length) | 0];
    const n = 10 + ((Math.random() * 90) | 0);
    return a + '-' + b + '-' + n;
  }

  let callsign = null;
  try {
    callsign = localStorage.getItem(CALLSIGN_KEY);
  } catch (err) {
    callsign = null;
  }
  if (!callsign || callsign.length < 3 || callsign.length > 40) {
    callsign = makeCallsign();
    try {
      localStorage.setItem(CALLSIGN_KEY, callsign);
    } catch (err) {
      /* private mode, keep the in-memory name */
    }
  }

  let audioMuted = false;
  try {
    audioMuted = localStorage.getItem(SOUND_KEY) === 'off';
  } catch (err) {
    audioMuted = false;
  }

  // ---- canvas and view ----------------------------------------------------

  const canvas = byId('world');
  const ctx = canvas.getContext('2d', { alpha: false });

  const view = { w: 1, h: 1, dpr: 1, baseDpr: 1, zoom: 1 };
  const cam = { x: WORLD / 2, y: WORLD / 2 };
  let bgGrad = null;
  let stars = [];

  let renderScale = MAX_RENDER_SCALE;
  let scalePending = false;
  let bufferW = 0;
  let bufferH = 0;

  const zoomNow = () => view.zoom;
  const w2sx = (wx) => (wx - cam.x) * view.zoom + view.w / 2;
  const w2sy = (wy) => (wy - cam.y) * view.zoom + view.h / 2;

  function buildStars() {
    const count = clamp(Math.round((view.w * view.h) / 7000), 60, 320);
    stars = new Array(count);
    for (let i = 0; i < count; i++) {
      stars[i] = {
        x: Math.random() * view.w,
        y: Math.random() * view.h,
        r: Math.random() < 0.82 ? 1 : 2,
        a: 0.12 + Math.random() * 0.5,
        phase: Math.random() * Math.PI * 2,
        depth: 0.006 + Math.random() * 0.028,
        hue: Math.random() < 0.16 ? '#9ff7e7' : '#cfd9ff',
      };
    }
  }

  function buildBgGrad() {
    if (!ctx) return;
    bgGrad = ctx.createLinearGradient(0, 0, 0, view.h);
    if (contacted) {
      bgGrad.addColorStop(0, '#0a0628');
      bgGrad.addColorStop(0.42, '#141a49');
      bgGrad.addColorStop(0.78, '#0a0a24');
      bgGrad.addColorStop(1, '#030110');
    } else {
      bgGrad.addColorStop(0, '#070525');
      bgGrad.addColorStop(0.42, '#0a1236');
      bgGrad.addColorStop(0.78, '#050716');
      bgGrad.addColorStop(1, '#02010a');
    }
    invalidateBackdrop();
  }

  function resize() {
    view.w = Math.max(1, window.innerWidth);
    view.h = Math.max(1, window.innerHeight);
    view.baseDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    view.zoom = clamp(Math.min(view.w, view.h) / 900, 0.55, 1.5);
    buildStars();
    buildBgGrad();
    applyRenderScale();
  }

  // The CSS size and view.w/view.h stay fixed here; only the backing buffer
  // and the device transform change. Stars and zoom are untouched.
  function applyRenderScale() {
    scalePending = false;
    staticOverlayDrawn = false;
    view.dpr = view.baseDpr * renderScale;
    bufferW = Math.max(1, Math.floor(view.w * view.dpr));
    bufferH = Math.max(1, Math.floor(view.h * view.dpr));
    canvas.width = bufferW;
    canvas.height = bufferH;
    canvas.style.width = view.w + 'px';
    canvas.style.height = view.h + 'px';
    invalidateBackdrop(true);
    invalidateAvatars();
  }

  // ---- backdrop cache -----------------------------------------------------
  // One opaque offscreen composite (gradient, aurora, contacted palette,
  // stars) rebuilt at most every 150 ms for the slow aurora drift.

  const BG_MAX_AGE_MS = 150;
  let bgCanvas = null;
  let bgCtx = null;
  let bgDirty = true;
  let bgForce = false;
  let bgBuiltAt = -Infinity;
  let backdropBuilds = 0;

  function invalidateBackdrop(force) {
    bgDirty = true;
    if (force) bgForce = true;
  }

  // ---- baked glow sprites -------------------------------------------------

  const PALETTE = [
    { r: 50, g: 245, b: 208, css: '#32f5d0', rgb: '50,245,208' },   // teal, self
    { r: 255, g: 79, b: 216, css: '#ff4fd8', rgb: '255,79,216' },   // magenta
    { r: 255, g: 200, b: 87, css: '#ffc857', rgb: '255,200,87' },   // amber
    { r: 110, g: 168, b: 255, css: '#6ea8ff', rgb: '110,168,255' }, // blue
  ];

  const glowCache = new Map();

  function getGlow(rgb) {
    let sprite = glowCache.get(rgb);
    if (sprite) return sprite;
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(' + rgb + ',0.9)');
    grad.addColorStop(0.28, 'rgba(' + rgb + ',0.36)');
    grad.addColorStop(0.6, 'rgba(' + rgb + ',0.1)');
    grad.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    glowCache.set(rgb, cv);
    return cv;
  }

  // ---- species palette ----------------------------------------------------

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [
      Math.round(hue(h + 1 / 3) * 255),
      Math.round(hue(h) * 255),
      Math.round(hue(h - 1 / 3) * 255),
    ];
  }

  function variantColor(h, s, l) {
    const c = hslToRgb(h, s, l);
    return {
      r: c[0], g: c[1], b: c[2],
      rgb: c[0] + ',' + c[1] + ',' + c[2],
      css: 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')',
      faint: 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',0.28)',
    };
  }

  const SPECIES = [
    {
      name: 'Grazer',
      plural: 'Grazers',
      radius: 9,
      hues: [150, 108, 184],
      sat: 0.7,
      lum: 0.64,
    },
    {
      name: 'Strider',
      plural: 'Striders',
      radius: 11,
      hues: [206, 266, 186],
      sat: 0.68,
      lum: 0.7,
    },
    {
      name: 'Singer',
      plural: 'Singers',
      radius: 9,
      hues: [312, 276, 342],
      sat: 0.78,
      lum: 0.68,
    },
  ];
  for (let i = 0; i < SPECIES.length; i++) {
    SPECIES[i].colors = SPECIES[i].hues.map(function (h) {
      return variantColor(h, SPECIES[i].sat, SPECIES[i].lum);
    });
  }

  const VARIANTS = ['I', 'II', 'III'];

  function speciesColor(kind, variant) {
    const sp = SPECIES[kind] || SPECIES[0];
    return sp.colors[(variant | 0) % 3] || sp.colors[0];
  }


  const me = {
    id: 0,
    name: callsign,
    predX: WORLD / 2,
    predY: WORLD / 2,
    offsetX: 0,
    offsetY: 0,
    hasPos: false,
    layer: 0,
    flags: 0,
  };

  const remote = new Map(); // id -> { id, samples: [{tick,x,y}], seen, color }
  const names = new Map();  // id -> callsign string
  const pending = [];       // unacknowledged MOVE inputs
  const moveSends = new Map(); // move seq -> send time, for a ping estimate

  let hotspot = null;
  let balance = 0;
  let moveSeq = 0;
  let useSeq = 0;
  let lastSentDirX = 0;
  let lastSentDirY = 0;
  let lastTickEnd = -1;
  let lastStateTick = -1;
  let clockOffset = null;
  let pingEwma = null;
  let welcomed = false;
  let everWelcomed = false;
  let firstWelcomeAt = -1;
  let connState = 'linking';
  let reconnectAttempts = 0;
  let reconnectAt = 0;
  let reconnectTimer = 0;
  let ws = null;

  let netChunks = [];
  let netLeftover = null;

  // ---- extension state ----------------------------------------------------

  const creatures = new Map(); // id -> { id, kind, variant, state, face, samples: [{tick,x,y}], seen }
  let scanSeq = 0;             // client scan sequence, never 0
  let latestScanSeq = 0;       // newest outstanding SCAN, gates 0xA2 cards
  let scanReadyAt = 0;         // local scan cooldown deadline (ms)
  let gameActive = false;      // GAME_ACK flags bit0
  let gameHelloTimer = 0;
  let gameHelloRetries = 0;
  const codex = [];
  for (let k = 0; k < 3; k++) {
    for (let v = 0; v < 3; v++) {
      codex.push({ kind: k, variant: v, scanned: false, studied: false, scans: 0 });
    }
  }
  const firstFinders = new Array(9).fill('');
  let firstSnapshotPending = false;
  let codexOpen = false;
  let reportOpen = false;
  let codexCount = 0;
  let studiedCount = 0;
  let myContribution = 0;
  let myScans = 0;
  let auroraScanned = false;
  let objectiveText = '';
  let objectiveStep = '';
  let codexDirty = true;
  let cells = []; // DOM codex cells, built once

  const beacon = {
    charge: 0,
    stage: -1,
    seen: false,
    contacted: false,
  };
  let contacted = false;
  let contactUntil = 0;
  let contactFlashUntil = 0;
  beacon.contacted = contacted;

  const scanCard = {
    until: 0,
    seq: 0,
    kind: 0,
    variant: 0,
    flags: 0,
    beacon: 0,
  };

  let nearestCreature = null;
  let nearestDistance = Infinity;
  let nearestScannable = null;
  let nearestScannableDist = Infinity;
  let creatureTrailAcc = 0;
  let creatureDrawn = 0;
  let playersDrawn = 0;
  const creatureKinds = [0, 0, 0];
  let contactEvents = 0;

  // ---- DOM references -----------------------------------------------------

  const ui = {
    callsign: byId('callsign'),
    connDot: byId('conn-dot'),
    connText: byId('conn-text'),
    balance: byId('balance'),
    players: byId('players-seen'),
    ping: byId('ping'),
    hotspotDist: byId('hotspot-dist'),
    hotspotArrow: byId('hotspot-arrow'),
    overlay: byId('overlay'),
    overlayStatus: byId('overlay-status'),
    overlayHint: byId('overlay-hint'),
    overlayDot: byId('overlay-dot'),
    linkBanner: byId('link-banner'),
    toasts: byId('toasts'),
    debug: byId('debug'),
    beaconPct: byId('beacon-pct'),
    beaconStage: byId('beacon-stage'),
    beaconFill: byId('beacon-fill'),
    beaconContrib: byId('beacon-contrib'),
    codexCount: byId('codex-count'),
    objective: byId('objective'),
    objectiveKicker: byId('objective-kicker'),
    objectiveBody: byId('objective-body'),
    scanCard: byId('scan-card'),
    scanSpecies: byId('scan-species'),
    scanVariant: byId('scan-variant'),
    scanBadges: byId('scan-badges'),
    scanBeacon: byId('scan-beacon'),
    scanReady: byId('scan-ready'),
    scanReadyLabel: byId('scan-ready-label'),
    codex: byId('codex'),
    codexGrid: byId('codex-grid'),
    report: byId('report'),
    reportCanvas: byId('report-canvas'),
    reportOpenBtn: byId('report-open'),
    reportDownload: byId('report-download'),
    reportCopy: byId('report-copy'),
    reportClose: byId('report-close'),
    soundToggle: byId('sound-toggle'),
    contactBanner: byId('contact-banner'),
    contactFlash: byId('contact-flash'),
  };

  // ---- small UI helpers ---------------------------------------------------

  const OUTCOMES = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'];
  const REJECT_REASONS = {
    15: 'salvage cooling down',
    16: 'layer not permitted here',
    17: 'layer locked',
  };

  function fmtInt(n) {
    if (!isFinite(n)) return '0';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function toast(text, kind) {
    if (!ui.toasts) return;
    const node = document.createElement('div');
    node.className = 'toast' + (kind ? ' ' + kind : '');
    node.textContent = text;
    ui.toasts.appendChild(node);
    while (ui.toasts.childElementCount > 5) ui.toasts.removeChild(ui.toasts.firstChild);
    window.setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 3000);
  }

  function setDot(node, kind) {
    if (!node) return;
    node.className = 'dot ' + kind;
  }

  // ---- synthesized audio cues ---------------------------------------------
  // Local WebAudio only: no assets, no network. The context is created inside
  // a user gesture (movement, scan, touch) so autoplay policy stays happy.

  let audioCtx = null;

  function ensureAudio() {
    if (audioMuted) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        audioCtx = new AC();
      } catch (err) {
        audioCtx = null;
        return null;
      }
    }
    if (audioCtx.state === 'suspended') {
      try { audioCtx.resume().catch(function () {}); } catch (err) { /* ignore */ }
    }
    return audioCtx;
  }

  function unlockAudio() {
    if (!audioMuted) ensureAudio();
  }

  function sfx(name) {
    if (audioMuted) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    const t0 = ctx.currentTime;

    function tone(freq, at, dur, type, vol, slideTo) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = t0 + at;
      const end = start + dur;
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, start);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, end);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(vol || 0.04, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(end + 0.03);
      osc.onended = function () {
        try { osc.disconnect(); gain.disconnect(); } catch (err) { /* ignore */ }
      };
    }

    switch (name) {
      case 'scan':
        tone(460, 0, 0.06, 'square', 0.012, 560);
        break;
      case 'noTarget':
        tone(260, 0, 0.13, 'sine', 0.035, 190);
        break;
      case 'logged':
        tone(523.25, 0, 0.09, 'triangle', 0.045);
        tone(783.99, 0.08, 0.15, 'triangle', 0.045);
        break;
      case 'studied':
        tone(523.25, 0, 0.09, 'triangle', 0.045);
        tone(783.99, 0.08, 0.09, 'triangle', 0.045);
        tone(1046.5, 0.17, 0.2, 'sine', 0.04);
        break;
      case 'aurora':
        tone(880, 0, 0.12, 'sine', 0.035, 1174.66);
        tone(1174.66, 0.08, 0.18, 'sine', 0.03);
        break;
      case 'worldFirst':
        tone(659.25, 0, 0.1, 'triangle', 0.05);
        tone(987.77, 0.09, 0.1, 'triangle', 0.05);
        tone(1318.51, 0.18, 0.24, 'sine', 0.04);
        break;
      case 'resonant':
        tone(440, 0, 0.14, 'sine', 0.035);
        tone(659.25, 0.1, 0.22, 'sine', 0.03);
        break;
      case 'contact':
        tone(130.81, 0, 1.0, 'sine', 0.06);
        tone(196, 0.08, 0.95, 'sine', 0.04);
        tone(329.63, 0.2, 0.85, 'triangle', 0.035, 392);
        break;
      case 'salvage':
        tone(392, 0, 0.08, 'triangle', 0.035);
        break;
      case 'salvageHigh':
        tone(523.25, 0, 0.08, 'triangle', 0.04);
        tone(783.99, 0.07, 0.14, 'triangle', 0.035);
        break;
      case 'reject':
        tone(180, 0, 0.11, 'square', 0.02, 140);
        break;
      default:
        break;
    }
  }

  function syncSoundUI() {
    if (!ui.soundToggle) return;
    ui.soundToggle.textContent = audioMuted ? 'sound off' : 'sound on';
    ui.soundToggle.setAttribute('aria-pressed', audioMuted ? 'false' : 'true');
    ui.soundToggle.classList.toggle('is-muted', audioMuted);
  }

  function toggleSound() {
    audioMuted = !audioMuted;
    try {
      localStorage.setItem(SOUND_KEY, audioMuted ? 'off' : 'on');
    } catch (err) {
      /* private mode, keep the in-memory setting */
    }
    syncSoundUI();
    if (!audioMuted) sfx('logged');
    toast(audioMuted ? 'sound off' : 'sound on', audioMuted ? 'warn' : 'good');
  }

  function connLabel() {
    if (connState === 'online') return welcomed ? 'linked' : 'handshaking';
    if (connState === 'offline') {
      const left = Math.max(0, (reconnectAt - nowMs()) / 1000);
      return 'relinking in ' + left.toFixed(1) + 's';
    }
    return 'linking to basin...';
  }

  function updateConnUI() {
    const label = connLabel();
    if (ui.connText) ui.connText.textContent = label;
    if (ui.overlayStatus) ui.overlayStatus.textContent = label;
    const kind = connState === 'online' && welcomed ? 'ok' : connState === 'offline' ? 'bad' : 'warn';
    setDot(ui.connDot, kind);
    setDot(ui.overlayDot, kind);
    if (ui.linkBanner) ui.linkBanner.hidden = !(everWelcomed && !welcomed && connState === 'offline');
    if (ui.overlayHint) {
      const touch = (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
        (typeof window !== 'undefined' && window.matchMedia &&
          window.matchMedia('(pointer: coarse)').matches);
      if (connState === 'offline') {
        ui.overlayHint.innerHTML = 'Bridge not answering yet. Retrying with capped backoff.';
      } else if (!welcomed) {
        ui.overlayHint.innerHTML = touch
          ? 'Linking. Use the pad to move within 80 units, then tap scan. Salvage is on <kbd>E</kbd>.'
          : 'Linking. <kbd>WASD</kbd> or arrows to move; walk within 80 units, then <kbd>space</kbd> to scan a lifeform. <kbd>E</kbd> salvages.';
      }
    }
  }

  // ---- connection lifecycle ----------------------------------------------

  function socketUrl() {
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return scheme + '//' + window.location.host + '/ws';
  }

  function scheduleReconnect() {
    if (!ws && reconnectTimer) return;
    reconnectAttempts++;
    const base = Math.min(12000, 500 * Math.pow(2, reconnectAttempts - 1));
    const delay = Math.round(base * (0.6 + Math.random() * 0.8));
    reconnectAt = nowMs() + delay;
    connState = 'offline';
    updateConnUI();
    reconnectTimer = window.setTimeout(function () {
      reconnectTimer = 0;
      connect();
    }, delay);
  }

  function connect() {
    if (ws || reconnectTimer) return;
    if (typeof WebSocket === 'undefined') {
      scheduleReconnect();
      return;
    }

    connState = 'linking';
    updateConnUI();

    let sock;
    try {
      sock = new WebSocket(socketUrl());
    } catch (err) {
      scheduleReconnect();
      return;
    }

    ws = sock;
    sock.binaryType = 'arraybuffer';

    sock.onopen = function () {
      if (ws !== sock) return;
      netChunks = [];
      netLeftover = null;
      lastStateTick = -1;
      lastTickEnd = -1;
      pending.length = 0;
      lastSentDirX = 0;
      lastSentDirY = 0;
      connState = 'online';
      updateConnUI();
      try {
        sock.send(proto.encodeHello(me.name || callsign));
      } catch (err) {
        /* close fires and schedules a retry */
      }
    };

    sock.onmessage = function (ev) {
      if (ws !== sock) return;
      const data = ev.data;
      if (data instanceof ArrayBuffer) {
        netChunks.push(new Uint8Array(data));
      } else if (ArrayBuffer.isView(data)) {
        netChunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
      // Text messages are not part of the contract; ignore them.
    };

    sock.onerror = function () {
      // onclose follows; nothing to do here.
    };

    sock.onclose = function () {
      if (ws !== sock) return;
      ws = null;
      welcomed = false;
      netChunks = [];
      netLeftover = null;
      remote.clear();
      creatures.clear();
      latestScanSeq = 0;
      scanReadyAt = 0;
      resetGameHello();
      releaseAll();
      updateConnUI();
      scheduleReconnect();
    };
  }

  // ---- frame parsing and dispatch ----------------------------------------

  function sampleClock(tick, now) {
    const sample = now - tick * TICK_MS;
    if (clockOffset === null) clockOffset = sample;
    else clockOffset += (sample - clockOffset) * 0.06;
  }

  function drainFrames(now) {
    if (!netChunks.length) return;

    let bytes;
    if (netLeftover && netLeftover.length) {
      const parts = new Array(netChunks.length + 1);
      parts[0] = netLeftover;
      for (let i = 0; i < netChunks.length; i++) parts[i + 1] = netChunks[i];
      bytes = proto.concat(parts);
    } else if (netChunks.length === 1) {
      bytes = netChunks[0];
    } else {
      bytes = proto.concat(netChunks);
    }
    netChunks = [];

    const out = proto.decodeFrames(bytes);
    const frames = out.frames;
    const consumed = out.consumed;

    if (consumed === 0 && frames.length === 0 && bytes.length >= 2 && bytes[0] === 0 && bytes[1] === 0) {
      // A zero-length frame is not valid on the WebSocket lane. Drop it so
      // the stream cannot wedge on a bad prefix.
      netLeftover = bytes.length > 2 ? bytes.subarray(2) : null;
    } else {
      netLeftover = consumed < bytes.length ? bytes.subarray(consumed) : null;
    }

    for (let i = 0; i < frames.length; i++) {
      try {
        handleFrame(frames[i].op, frames[i].payload, now);
      } catch (err) {
        if (window.console) console.warn('xenofauna: bad frame 0x' + frames[i].op.toString(16), err.message);
      }
    }

    if (netLeftover && netLeftover.length > (1 << 20)) netLeftover = null;
  }

  function handleFrame(op, payload, now) {
    if (op >= proto.EXT_FIRST) {
      // Game extension frames are decoded defensively; malformed frames are
      // ignored and never disturb core state.
      switch (op) {
        case 0xa0: onGameAck(payload); break;
        case 0xa1: onSpecies(payload, now); break;
        case 0xa2: onScanCard(payload, now); break;
        case 0xa4: onCodex(payload); break;
        case 0xa5: onBeacon(payload, now); break;
        case 0xa6: onFirst(payload); break;
        default: break;
      }
      return;
    }

    const decoded = proto.decodeServer(op, payload);
    if (!decoded) return;
    const m = decoded.msg;

    switch (op) {
      case OP.WELCOME: onWelcome(m, now); break;
      case OP.STATE: onState(m, now); break;
      case OP.LEAVE: onLeave(m); break;
      case OP.INFO: onInfo(m); break;
      case OP.RESULT: onResult(m); break;
      case OP.HOTSPOT: onHotspot(m); break;
      case OP.TICK_END: onTickEnd(m, now); break;
      case OP.REJECT: onReject(m); break;
      default: break;
    }
  }

  // ---- extension handlers -------------------------------------------------

  function clearGameHelloTimer() {
    if (!gameHelloTimer) return;
    window.clearTimeout(gameHelloTimer);
    gameHelloTimer = 0;
  }

  function resetGameHello() {
    clearGameHelloTimer();
    gameHelloRetries = 0;
    gameActive = false;
  }

  function sendGameHello() {
    if (!ext || !welcomed) return false;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(ext.encodeGameHello());
      return true;
    } catch (err) {
      return false;
    }
  }

  function scheduleGameHello() {
    if (!ext || gameHelloTimer || gameHelloRetries >= GAME_HELLO_MAX_RETRIES) return;
    gameHelloTimer = window.setTimeout(function () {
      gameHelloTimer = 0;
      if (gameActive) return;
      gameHelloRetries++;
      sendGameHello();
      scheduleGameHello();
    }, GAME_HELLO_RETRY_MS);
  }

  // The browser always opts in after WELCOME. The ACK is reliable, so a couple
  // of retries only cover a HELLO lost or sent before the session was ready.
  function startGameHello() {
    resetGameHello();
    firstSnapshotPending = true;
    sendGameHello();
    scheduleGameHello();
  }

  function onGameAck(payload) {
    if (!ext) return;
    const ack = ext.decodeGameAck(payload);
    if (!ack) return;
    gameActive = (ack.flags & 1) !== 0;
    clearGameHelloTimer();
    gameHelloRetries = 0;
  }

  function payloadView(payload) {
    return new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  }

  function onSpecies(payload, now) {
    if (!payload || payload.length < 5) return;
    const dv = payloadView(payload);
    const tick = dv.getUint32(0, true);
    const count = payload[4];
    if (count < 1 || count > 64) return;
    if (payload.length < 5 + count * 14) return;

    for (let i = 0; i < count; i++) {
      const off = 5 + i * 14;
      const id = dv.getUint16(off, true);
      if (id === 0) continue;
      const kind = payload[off + 2];
      const variant = payload[off + 3] % 3;
      const x = dv.getFloat32(off + 4, true);
      const y = dv.getFloat32(off + 8, true);
      const state = payload[off + 12];
      const face = payload[off + 13];
      if (kind > 2 || !isFinite(x) || !isFinite(y)) continue;

      let c = creatures.get(id);
      if (!c) {
        c = { id: id, kind: kind, variant: variant, state: state, face: face, samples: [], seen: now };
        creatures.set(id, c);
      }
      c.kind = kind;
      c.variant = variant;
      c.state = state;
      c.face = face;
      c.seen = now;

      const s = c.samples;
      const last = s.length ? s[s.length - 1] : null;
      if (!last || tick > last.tick) {
        s.push({ tick: tick, x: x, y: y });
        if (s.length > 8) s.shift();
      } else if (tick === last.tick) {
        last.x = x;
        last.y = y;
      }
      // Older ticks are stale samples: keep the metadata, skip the position.
    }
  }

  function recomputeCodexCount() {
    let n = 0;
    let studied = 0;
    for (let i = 0; i < codex.length; i++) {
      if (codex[i].scanned) n++;
      if (codex[i].studied) studied++;
    }
    codexCount = n;
    studiedCount = studied;
  }

  function scanBadge(text, kind) {
    if (!ui.scanBadges) return;
    const node = document.createElement('span');
    node.className = 'scan-badge' + (kind ? ' ' + kind : '');
    node.textContent = text;
    ui.scanBadges.appendChild(node);
  }

  function showScanCard(msg, now) {
    const prevBeacon = beacon.charge;
    scanCard.until = now + SCAN_CARD_MS;
    scanCard.seq = msg.seq;
    scanCard.kind = msg.kind;
    scanCard.variant = msg.variant;
    scanCard.flags = msg.flags;
    scanCard.beacon = msg.beacon;

    // The server pays +1, +1 inside the hotspot and +5 for a world first.
    // Attribute only the gain that is actually visible in the returned charge,
    // so a saturated beacon never overstates a player's contribution.
    let gain = 1;
    if (msg.flags & 4) gain++;
    if (msg.flags & 8) gain += 5;
    gain = Math.min(gain, Math.max(0, (msg.beacon | 0) - prevBeacon));
    myContribution += gain;
    myScans += 1;
    if (msg.flags & 4) auroraScanned = true;
    if (gain > 0) pulseBeaconContrib();

    const sp = SPECIES[msg.kind];
    if (ui.scanSpecies) ui.scanSpecies.textContent = sp.name;
    if (ui.scanVariant) ui.scanVariant.textContent = 'variant ' + VARIANTS[msg.variant];
    if (ui.scanBadges) {
      while (ui.scanBadges.firstChild) ui.scanBadges.removeChild(ui.scanBadges.firstChild);
      if (msg.flags & 8) scanBadge('world first', 'good');
      if (msg.flags & 1) scanBadge('discovery', 'good');
      if (msg.flags & 2) scanBadge('studied', 'studied');
      if (msg.flags & 4) scanBadge('aurora scan', 'aurora');
      if (gain > 0) scanBadge('+' + gain + ' charge', 'good');
      if (!ui.scanBadges.firstChild) scanBadge('logged', '');
    }
    if (ui.scanBeacon) ui.scanBeacon.textContent = Math.round(msg.beacon / 10) + '%';
    if (ui.scanCard) {
      ui.scanCard.hidden = false;
      ui.scanCard.classList.remove('is-live');
      void ui.scanCard.offsetWidth;
      ui.scanCard.classList.add('is-live');
    }
    if (ui.reportOpenBtn) ui.reportOpenBtn.classList.add('is-ready');

    // The card itself carries the variant and current charge so the codex and
    // HUD update even before the next 0xA4/0xA5 snapshot lands.
    const entry = codex[msg.kind * 3 + msg.variant];
    if (entry) {
      entry.scanned = true;
      if (msg.flags & 2) entry.studied = true;
      if (entry.scans < 1) entry.scans = 1;
      recomputeCodexCount();
      codexDirty = true;
    }
    beacon.charge = clamp(msg.beacon | 0, 0, 1000);

    if (msg.flags & 8) sfx('worldFirst');
    else if (msg.flags & 2) sfx('studied');
    else if (msg.flags & 4) sfx('aurora');
    else sfx('logged');
  }

  function pulseBeaconContrib() {
    if (!ui.beaconContrib) return;
    ui.beaconContrib.classList.remove('is-pop');
    void ui.beaconContrib.offsetWidth;
    ui.beaconContrib.classList.add('is-pop');
  }

  function onScanCard(payload, now) {
    if (!payload || payload.length < 11) return;
    const dv = payloadView(payload);
    const seq = dv.getUint32(0, true);
    // Accept only the newest outstanding SCAN. Older cards are superseded, and
    // duplicates cannot re-flash the card.
    if (!seq || seq !== latestScanSeq) return;
    latestScanSeq = 0;

    const msg = {
      seq: seq,
      entity: dv.getUint16(4, true),
      kind: payload[6],
      variant: payload[7] % 3,
      flags: payload[8],
      beacon: dv.getUint16(9, true),
    };
    if (msg.kind > 2) return;
    if (msg.entity === 0) {
      // Nothing within range: the server still answers, so hint instead of card.
      beacon.charge = clamp(msg.beacon | 0, 0, 1000);
      sfx('noTarget');
      toast('no lifeform in range, move closer', 'warn');
      return;
    }
    showScanCard(msg, now);
  }

  function onCodex(payload) {
    if (!payload || payload.length < 1) return;
    const count = payload[0];
    if (count > 9) return;
    if (payload.length < 1 + count * 5) return;
    const dv = payloadView(payload);

    for (let i = 0; i < codex.length; i++) {
      codex[i].scanned = false;
      codex[i].studied = false;
      codex[i].scans = 0;
    }
    for (let i = 0; i < count; i++) {
      const off = 1 + i * 5;
      const kind = payload[off];
      const variant = payload[off + 1];
      if (kind > 2 || variant > 2) continue;
      const flags = payload[off + 2];
      const scans = dv.getUint16(off + 3, true);
      const entry = codex[kind * 3 + variant];
      entry.scanned = (flags & 1) !== 0;
      entry.studied = (flags & 2) !== 0;
      entry.scans = scans;
    }
    recomputeCodexCount();
    codexDirty = true;
  }

  function onFirst(payload) {
    if (!ext || !ext.decodeFirst) return;
    const decoded = ext.decodeFirst(payload);
    if (!decoded) return;
    // The first 0xA6 after GAME_HELLO is the full snapshot; later frames are
    // live first-discovery broadcasts worth announcing.
    const silent = firstSnapshotPending;
    firstSnapshotPending = false;
    for (let i = 0; i < decoded.entries.length; i++) {
      const e = decoded.entries[i];
      const idx = e.kind * 3 + e.variant;
      if (!e.name || firstFinders[idx] === e.name) continue;
      firstFinders[idx] = e.name;
      codexDirty = true;
      if (!silent) {
        const label = SPECIES[e.kind].name + ' ' + VARIANTS[e.variant];
        toast(e.name === me.name ? 'world first: you logged ' + label : 'world first: ' + e.name + ' logged ' + label, 'good');
        if (e.name !== me.name) sfx('worldFirst');
      }
    }
  }

  function applyContacted() {
    contacted = true;
    beacon.contacted = true;
    if (document.body) document.body.classList.add('contacted');
    buildBgGrad();
  }

  function triggerFirstContact(now) {
    applyContacted();
    contactEvents++;
    contactUntil = now + CONTACT_BANNER_MS;
    contactFlashUntil = now + 1700;
    if (ui.contactBanner) {
      ui.contactBanner.hidden = false;
      ui.contactBanner.classList.remove('is-live');
      void ui.contactBanner.offsetWidth;
      ui.contactBanner.classList.add('is-live');
    }
    if (ui.contactFlash) {
      ui.contactFlash.classList.remove('is-live');
      void ui.contactFlash.offsetWidth;
      ui.contactFlash.classList.add('is-live');
    }
    toast('beacon: first contact', 'good');
    sfx('contact');
  }

  function onBeacon(payload, now) {
    if (!payload || payload.length < 4) return;
    const dv = payloadView(payload);
    const charge = dv.getUint16(0, true);
    const stage = payload[2];
    const flags = payload[3];
    if (stage > 2) return;

    const prevStage = beacon.stage;
    beacon.charge = clamp(charge, 0, 1000);

    if (!beacon.seen) {
      // First beacon frame after load/join: establish a baseline without a
      // flash. A stage 2 late join gets the contacted palette only.
      beacon.seen = true;
      beacon.stage = stage;
      if (stage === 2) applyContacted();
      return;
    }

    beacon.stage = stage;
    if (stage === 2 && prevStage < 2 && !contacted) {
      triggerFirstContact(now);
    } else if (stage === 2 && !contacted) {
      applyContacted();
    } else if (stage === 1 && prevStage < 1) {
      toast('beacon resonant: half charge', 'good');
      sfx('resonant');
    }
    // flags bit0 is available for future alerting; the stage transition is the
    // idempotent trigger and survives a dropped or repeated frame.
    void flags;
  }

  function onWelcome(m, now) {
    me.id = m.id >>> 0;
    me.name = m.name && m.name.length ? m.name : callsign;
    me.predX = clamp(m.x, 0, WORLD);
    me.predY = clamp(m.y, 0, WORLD);
    me.offsetX = 0;
    me.offsetY = 0;
    me.hasPos = true;
    me.layer = 0;

    cam.x = me.predX;
    cam.y = me.predY;
    clampCamera();

    // Accept a TICK_END stamped with the join tick itself.
    lastTickEnd = m.tick > 0 ? m.tick - 1 : -1;
    lastStateTick = -1;
    pending.length = 0;
    moveSends.clear();
    moveSeq = 0;
    useSeq = 0;
    lastSentDirX = 0;
    lastSentDirY = 0;
    remote.clear();
    names.clear();
    creatures.clear();
    latestScanSeq = 0;
    scanCard.until = 0;
    if (ui.scanCard) ui.scanCard.hidden = true;
    nearestCreature = null;
    nearestScannable = null;
    nearestScannableDist = Infinity;
    nearestDistance = Infinity;
    for (let i = 0; i < codex.length; i++) {
      codex[i].scanned = false;
      codex[i].studied = false;
      codex[i].scans = 0;
    }
    for (let i = 0; i < firstFinders.length; i++) firstFinders[i] = '';
    myContribution = 0;
    myScans = 0;
    auroraScanned = false;
    recomputeCodexCount();
    codexDirty = true;
    if (reportOpen) setReportOpen(false);

    if (!everWelcomed) firstWelcomeAt = now;
    welcomed = true;
    staticOverlayDrawn = false;
    connState = 'online';
    reconnectAttempts = 0;
    everWelcomed = true;

    sampleClock(m.tick, now);
    if (ui.overlay) ui.overlay.classList.add('is-hidden');
    if (ui.callsign) ui.callsign.textContent = me.name;
    updateConnUI();
    toast('linked as ' + me.name, 'good');

    // The browser always opts into the game layer; bots never do.
    startGameHello();
  }

  function onState(m, now) {
    if (m.tick <= lastStateTick) return; // stale snapshot: latest wins
    lastStateTick = m.tick;
    sampleClock(m.tick, now);

    const seenAt = now;
    for (let i = 0; i < m.records.length; i++) {
      const rec = m.records[i];
      if (rec.id === me.id) continue;

      let p = remote.get(rec.id);
      if (!p) {
        p = {
          id: rec.id,
          samples: [],
          seen: seenAt,
          color: 1 + (rec.id % (PALETTE.length - 1)),
        };
        remote.set(rec.id, p);
      }
      const last = p.samples.length ? p.samples[p.samples.length - 1] : null;
      if (!last || m.tick > last.tick) {
        p.samples.push({ tick: m.tick, x: rec.x, y: rec.y });
        if (p.samples.length > 40) p.samples.shift();
      }
      p.seen = seenAt;
    }
  }

  function onLeave(m) {
    for (let i = 0; i < m.ids.length; i++) {
      remote.delete(m.ids[i]);
      names.delete(m.ids[i]);
    }
  }

  function onInfo(m) {
    names.set(m.id, m.name);
  }

  // Core USE is the salvage action: it pays a balance outcome and never scans.
  function onResult(m) {
    balance = Number(m.balance);
    const outcome = OUTCOMES[m.outcome] || ('outcome ' + m.outcome);
    if (me.hasPos) {
      const high = m.outcome >= 2;
      burst(me.predX + me.offsetX, me.predY + me.offsetY, high ? 2 : 0);
      sfx(high ? 'salvageHigh' : 'salvage');
    }
    toast('salvage: ' + outcome, m.outcome >= 2 ? 'warn' : 'good');
  }

  function onHotspot(m) {
    const changed = !hotspot || hotspot.tick !== m.tick;
    hotspot = { tick: m.tick, x: m.x, y: m.y, radius: m.radius };
    if (changed) toast('aurora hotspot marked', 'warn');
  }

  function onReject(m) {
    const reason = REJECT_REASONS[m.reason] || ('rejected 0x' + m.op.toString(16) + '/' + m.reason);
    sfx('reject');
    toast(reason, 'bad');
  }

  function onTickEnd(m, now) {
    if (m.tick <= lastTickEnd) return; // TICK_END ticks only go up
    lastTickEnd = m.tick;
    sampleClock(m.tick, now);

    // Ping estimate: age of the newest acknowledged MOVE, minus half a tick
    // for the average time the server waited for its tick boundary.
    if (m.lastMoveSeq && moveSends.size) {
      let ackedAt = null;
      for (const seq of moveSends.keys()) {
        if (seq <= m.lastMoveSeq) {
          ackedAt = moveSends.get(seq);
          moveSends.delete(seq);
        } else {
          break;
        }
      }
      if (ackedAt !== null) {
        const rtt = Math.max(0, now - ackedAt - TICK_MS * 0.5);
        pingEwma = pingEwma === null ? rtt : pingEwma + (rtt - pingEwma) * 0.22;
        rttRing[rttCursor] = rtt;
        rttCursor = (rttCursor + 1) % RTT_RING;
        if (rttFilled < RTT_RING) rttFilled++;
      }
    }

    if (!me.hasPos) {
      me.hasPos = true;
      me.predX = clamp(m.x, 0, WORLD);
      me.predY = clamp(m.y, 0, WORLD);
      me.layer = m.layer;
      me.flags = m.flags;
      cam.x = me.predX;
      cam.y = me.predY;
      clampCamera();
      return;
    }

    const oldX = me.predX;
    const oldY = me.predY;

    while (pending.length && pending[0].seq <= m.lastMoveSeq) pending.shift();

    let nx = clamp(m.x, 0, WORLD);
    let ny = clamp(m.y, 0, WORLD);
    for (let i = 0; i < pending.length; i++) {
      nx = clamp(nx + pending[i].dx * STEP, 0, WORLD);
      ny = clamp(ny + pending[i].dy * STEP, 0, WORLD);
    }

    const err = Math.hypot(oldX - nx, oldY - ny);

    me.predX = nx;
    me.predY = ny;
    me.layer = m.layer;
    me.flags = m.flags;

    if (err > SNAP_DISTANCE) {
      me.offsetX = 0;
      me.offsetY = 0;
    } else {
      // Keep the sprite where it was drawn and let the error decay out.
      me.offsetX += oldX - nx;
      me.offsetY += oldY - ny;
    }
  }

  // ---- input and prediction ----------------------------------------------

  const MOVE_KEYS = {
    KeyW: 1, KeyA: 1, KeyS: 1, KeyD: 1,
    ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1,
  };
  const pressed = new Set();
  const touchDirs = new Set();   // direction names held by touch pointers
  const touchPointers = new Map(); // pointerId -> direction name

  function readDir() {
    let dx = 0;
    let dy = 0;
    if (pressed.has('KeyD') || pressed.has('ArrowRight') || touchDirs.has('right')) dx += 1;
    if (pressed.has('KeyA') || pressed.has('ArrowLeft') || touchDirs.has('left')) dx -= 1;
    if (pressed.has('KeyS') || pressed.has('ArrowDown') || touchDirs.has('down')) dy += 1;
    if (pressed.has('KeyW') || pressed.has('ArrowUp') || touchDirs.has('up')) dy -= 1;
    if (dx !== 0 && dy !== 0) {
      dx *= Math.SQRT1_2;
      dy *= Math.SQRT1_2;
    }
    return [dx, dy];
  }

  function canSend() {
    return !!ws && ws.readyState === 1 && welcomed && me.hasPos;
  }

  function sendMove(dx, dy) {
    if (!canSend()) return;
    if (ws.bufferedAmount > 65536) return; // backpressure: drop this input

    moveSeq = (moveSeq + 1) >>> 0;
    if (moveSeq === 0) moveSeq = 1;
    const seq = moveSeq;
    const at = nowMs();

    try {
      ws.send(proto.encodeMove(seq, dx, dy));
    } catch (err) {
      return;
    }

    pending.push({ seq: seq, dx: dx, dy: dy });
    if (pending.length > MAX_PENDING) pending.shift();

    moveSends.set(seq, at);
    if (moveSends.size > MAX_PENDING) {
      const first = moveSends.keys().next();
      if (!first.done) moveSends.delete(first.value);
    }

    if (dx !== 0 || dy !== 0) {
      me.predX = clamp(me.predX + dx * STEP, 0, WORLD);
      me.predY = clamp(me.predY + dy * STEP, 0, WORLD);
    }
    lastSentDirX = dx;
    lastSentDirY = dy;
  }

  function inputTick() {
    if (codexOpen || reportOpen) return; // overlays pause movement, network stays live
    if (!canSend()) return;
    const dir = readDir();
    if (dir[0] === 0 && dir[1] === 0) return; // zero is sent once on release
    sendMove(dir[0], dir[1]);
  }

  function sendZero() {
    if (lastSentDirX === 0 && lastSentDirY === 0) return;
    sendMove(0, 0);
  }

  // Core USE stays on E: it is the salvage action and never scans.
  function sendUse() {
    if (!canSend() || codexOpen || reportOpen) return false;
    if (ws.bufferedAmount > 65536) return false;
    useSeq = (useSeq + 1) >>> 0;
    if (useSeq === 0) useSeq = 1;
    try {
      ws.send(proto.encodeUse(useSeq));
    } catch (err) {
      return false;
    }
    return true;
  }

  // Space scans. The server accepts one SCAN per 20 ticks, so keep a slightly
  // longer local cooldown to avoid silently ignored frames.
  function sendScan() {
    if (!ext || !canSend() || codexOpen || reportOpen) return false;
    if (ws.bufferedAmount > 65536) return false;
    const at = nowMs();
    if (at < scanReadyAt) return false;
    scanSeq = (scanSeq + 1) >>> 0;
    if (scanSeq === 0) scanSeq = 1;
    try {
      ws.send(ext.encodeScan(scanSeq));
    } catch (err) {
      return false;
    }
    unlockAudio();
    scanReadyAt = at + SCAN_COOLDOWN_MS;
    latestScanSeq = scanSeq;
    spawnScanPulse();
    sfx('scan');
    return true;
  }

  function spawnScanPulse() {
    if (!me.hasPos) return;
    const rx = me.predX + me.offsetX;
    const ry = me.predY + me.offsetY;
    let tx = rx;
    let ty = ry;
    let color = 0;
    let found = false;
    let best = SCAN_RANGE;
    for (const c of creatures.values()) {
      const s = c.samples;
      if (!s.length) continue;
      const last = s[s.length - 1];
      const d = Math.hypot(last.x - rx, last.y - ry);
      if (d < best) {
        best = d;
        tx = last.x;
        ty = last.y;
        color = c.kind === 2 ? 1 : c.kind === 1 ? 3 : 0;
        found = true;
      }
    }
    const n = found ? 14 : 8;
    const scale = found ? Math.min(1, best / SCAN_RANGE) : 0;
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / n;
      const px = rx + (tx - rx) * t * scale + (Math.random() - 0.5) * 6;
      const py = ry + (ty - ry) * t * scale + (Math.random() - 0.5) * 6;
      const vx = (tx - rx) * 0.35 * scale + (Math.random() - 0.5) * 18;
      const vy = (ty - ry) * 0.35 * scale + (Math.random() - 0.5) * 18;
      spawnParticle(px, py, vx, vy, 0.22 + t * 0.22, 1.6 + Math.random() * 1.8, color);
    }
  }

  function releaseTouchPointer(pointerId) {
    const dir = touchPointers.get(pointerId);
    if (dir === undefined) return;
    touchPointers.delete(pointerId);
    let stillHeld = false;
    touchPointers.forEach(function (d) {
      if (d === dir) stillHeld = true;
    });
    if (!stillHeld) touchDirs.delete(dir);
    const cur = readDir();
    if (cur[0] === 0 && cur[1] === 0) sendZero();
    else inputTick();
  }

  function bindTouchControls() {
    const controls = byId('touch-controls');
    if (!controls) return;

    controls.addEventListener('contextmenu', function (e) {
      e.preventDefault();
    });

    const moveButtons = controls.querySelectorAll('[data-move]');
    for (let i = 0; i < moveButtons.length; i++) {
      const btn = moveButtons[i];
      const dir = btn.getAttribute('data-move');
      if (!dir) continue;

      btn.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        if (btn.setPointerCapture) {
          try { btn.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
        }
        touchPointers.set(e.pointerId, dir);
        touchDirs.add(dir);
        inputTick();
      });

      const release = function (e) {
        releaseTouchPointer(e.pointerId);
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    }

    const useButtons = controls.querySelectorAll('[data-use]');
    for (let i = 0; i < useButtons.length; i++) {
      const btn = useButtons[i];
      btn.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        sendScan();
      });
    }
  }

  function releaseAll() {
    pressed.clear();
    touchDirs.clear();
    touchPointers.clear();
    sendZero();
  }

  function onKeyDown(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    unlockAudio();
    if (e.code === 'Backquote') {
      e.preventDefault();
      toggleDebug();
      return;
    }
    if (e.code === 'KeyM') {
      e.preventDefault();
      if (!e.repeat) toggleSound();
      return;
    }
    if (e.code === 'KeyR') {
      e.preventDefault();
      if (!e.repeat) toggleReport();
      return;
    }
    if (e.code === 'KeyC') {
      e.preventDefault();
      if (!reportOpen) toggleCodex();
      return;
    }
    if (e.code === 'Escape') {
      if (reportOpen) {
        e.preventDefault();
        setReportOpen(false);
      } else if (codexOpen) {
        e.preventDefault();
        setCodexOpen(false);
      }
      return;
    }
    if (codexOpen || reportOpen) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) sendScan();
      return;
    }
    if (e.code === 'KeyE') {
      e.preventDefault();
      if (!e.repeat) sendUse();
      return;
    }
    if (MOVE_KEYS[e.code]) {
      e.preventDefault();
      pressed.add(e.code);
    }
  }

  function onKeyUp(e) {
    if (!MOVE_KEYS[e.code]) return;
    e.preventDefault();
    pressed.delete(e.code);
    const dir = readDir();
    if (dir[0] === 0 && dir[1] === 0) sendZero();
  }

  function toggleDebug() {
    if (!ui.debug) return;
    ui.debug.hidden = !ui.debug.hidden;
    if (!ui.debug.hidden) updateDebug();
  }

  function setCodexOpen(open) {
    if (open && reportOpen) setReportOpen(false);
    codexOpen = open;
    if (ui.codex) {
      ui.codex.hidden = !open;
      ui.codex.classList.toggle('is-open', open);
    }
    if (open) {
      pressed.clear();
      touchDirs.clear();
      touchPointers.clear();
      sendZero();
      if (codexDirty) renderCodex();
    }
  }

  function toggleCodex() {
    setCodexOpen(!codexOpen);
  }

  function setReportOpen(open) {
    if (open && !everWelcomed) return;
    if (open && codexOpen) setCodexOpen(false);
    reportOpen = open;
    if (ui.report) {
      ui.report.hidden = !open;
      ui.report.classList.toggle('is-open', open);
    }
    if (open) {
      pressed.clear();
      touchDirs.clear();
      touchPointers.clear();
      sendZero();
      renderReport();
    }
  }

  function toggleReport() {
    setReportOpen(!reportOpen);
  }

  // ---- particles ----------------------------------------------------------

  const P_MAX = 600;
  const pX = new Float32Array(P_MAX);
  const pY = new Float32Array(P_MAX);
  const pVX = new Float32Array(P_MAX);
  const pVY = new Float32Array(P_MAX);
  const pLife = new Float32Array(P_MAX);
  const pMax = new Float32Array(P_MAX);
  const pSize = new Float32Array(P_MAX);
  const pColor = new Uint8Array(P_MAX);
  const P_FILL = ['rgba(50,245,208,1)', 'rgba(255,79,216,1)', 'rgba(255,200,87,1)', 'rgba(110,168,255,1)'];
  let pCursor = 0;
  let trailAcc = 0;

  function spawnParticle(x, y, vx, vy, life, size, color) {
    const i = pCursor;
    pCursor = (pCursor + 1) % P_MAX;
    pX[i] = x;
    pY[i] = y;
    pVX[i] = vx;
    pVY[i] = vy;
    pLife[i] = life;
    pMax[i] = life;
    pSize[i] = size;
    pColor[i] = color;
  }

  function burst(x, y, color, count) {
    const n = count || 24;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 30 + Math.random() * 95;
      spawnParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.4 + Math.random() * 0.6, 1.5 + Math.random() * 2.5, color);
    }
  }

  function spawnTrail(dt) {
    if (!me.hasPos || !welcomed) return;
    if (lastSentDirX === 0 && lastSentDirY === 0) return;
    trailAcc += dt;
    if (trailAcc < 0.06) return;
    trailAcc = 0;
    const x = me.predX + me.offsetX - lastSentDirX * 7 + (Math.random() - 0.5) * 7;
    const y = me.predY + me.offsetY - lastSentDirY * 7 + (Math.random() - 0.5) * 7;
    spawnParticle(
      x, y,
      -lastSentDirX * (7 + Math.random() * 9),
      -lastSentDirY * (7 + Math.random() * 9),
      0.5 + Math.random() * 0.55,
      1.4 + Math.random() * 1.6,
      0
    );
  }

  function updateParticles(dt) {
    const drag = Math.exp(-dt * 2.4);
    for (let i = 0; i < P_MAX; i++) {
      if (pLife[i] <= 0) continue;
      pLife[i] -= dt;
      pX[i] += pVX[i] * dt;
      pY[i] += pVY[i] * dt;
      pVX[i] *= drag;
      pVY[i] *= drag;
    }
  }

  // ---- camera -------------------------------------------------------------

  function clampCamera() {
    if (!view.zoom) return;
    const halfW = (view.w / 2) / view.zoom;
    const halfH = (view.h / 2) / view.zoom;
    cam.x = halfW * 2 >= WORLD ? WORLD / 2 : clamp(cam.x, halfW, WORLD - halfW);
    cam.y = halfH * 2 >= WORLD ? WORLD / 2 : clamp(cam.y, halfH, WORLD - halfH);
  }

  function updateCamera(dt) {
    const rx = me.hasPos ? me.predX + me.offsetX : cam.x;
    const ry = me.hasPos ? me.predY + me.offsetY : cam.y;
    const k = 1 - Math.exp(-dt * 7);
    cam.x += (rx - cam.x) * k;
    cam.y += (ry - cam.y) * k;
    clampCamera();
  }

  function decayOffset(dt) {
    if (me.offsetX === 0 && me.offsetY === 0) return;
    const k = Math.exp(-dt / 0.12);
    me.offsetX *= k;
    me.offsetY *= k;
    if (Math.abs(me.offsetX) < 0.05) me.offsetX = 0;
    if (Math.abs(me.offsetY) < 0.05) me.offsetY = 0;
  }

  // ---- remote interpolation ----------------------------------------------

  const sampleOut = { x: 0, y: 0 };

  function sampleRemote(p, now, out) {
    const s = p.samples;
    const n = s.length;
    if (!n) return false;

    if (clockOffset === null) {
      out.x = s[n - 1].x;
      out.y = s[n - 1].y;
      return true;
    }

    const target = (now - clockOffset - INTERP_MS) / TICK_MS;

    let a = null;
    let b = null;
    for (let i = 0; i < n; i++) {
      if (s[i].tick <= target) a = s[i];
      else { b = s[i]; break; }
    }

    if (a && b) {
      const gap = b.tick - a.tick;
      if (gap <= 0) {
        out.x = b.x;
        out.y = b.y;
      } else if (gap > 6) {
        // More than 300 ms apart: snap rather than slide.
        if (target - a.tick <= b.tick - target) {
          out.x = a.x;
          out.y = a.y;
        } else {
          out.x = b.x;
          out.y = b.y;
        }
      } else {
        const t = (target - a.tick) / gap;
        out.x = a.x + (b.x - a.x) * t;
        out.y = a.y + (b.y - a.y) * t;
      }
      return true;
    }

    if (a) {
      const last = s[n - 1];
      const prev = n >= 2 ? s[n - 2] : null;
      const ahead = target - last.tick;
      if (prev && last.tick > prev.tick && ahead > 0 && ahead <= 3) {
        const dt = last.tick - prev.tick;
        out.x = last.x + ((last.x - prev.x) / dt) * ahead;
        out.y = last.y + ((last.y - prev.y) / dt) * ahead;
      } else {
        out.x = last.x;
        out.y = last.y;
      }
      return true;
    }

    out.x = b.x;
    out.y = b.y;
    return true;
  }

  function pruneRemotes(dt, now) {
    pruneAcc += dt;
    if (pruneAcc < 2) return;
    pruneAcc = 0;
    for (const entry of remote) {
      if (now - entry[1].seen > 15000) remote.delete(entry[0]);
    }
  }
  let pruneAcc = 0;

  // ---- creature interpolation and rendering ------------------------------

  const creatureOut = { x: 0, y: 0, alpha: 1 };

  function sampleCreature(c, now, out) {
    const s = c.samples;
    const n = s.length;
    if (!n) return false;

    const age = now - c.seen;
    out.alpha = age <= CREATURE_EXPIRE_MS
      ? 1
      : clamp(1 - (age - CREATURE_EXPIRE_MS) / CREATURE_FADE_MS, 0, 1);
    if (out.alpha <= 0) return false;

    if (clockOffset === null) {
      out.x = s[n - 1].x;
      out.y = s[n - 1].y;
      return true;
    }

    const target = (now - clockOffset - CREATURE_DELAY_MS) / TICK_MS;
    let a = null;
    let b = null;
    for (let i = 0; i < n; i++) {
      if (s[i].tick <= target) a = s[i];
      else { b = s[i]; break; }
    }

    if (a && b) {
      const gap = b.tick - a.tick;
      if (gap <= 0) {
        out.x = b.x;
        out.y = b.y;
      } else if (gap > 6) {
        if (target - a.tick <= b.tick - target) {
          out.x = a.x;
          out.y = a.y;
        } else {
          out.x = b.x;
          out.y = b.y;
        }
      } else {
        const t = clamp((target - a.tick) / gap, 0, 1);
        out.x = a.x + (b.x - a.x) * t;
        out.y = a.y + (b.y - a.y) * t;
      }
      return true;
    }

    // Past the newest sample: extrapolate at most one tick, then hold.
    const last = s[n - 1];
    const prev = n >= 2 ? s[n - 2] : null;
    const ahead = target - last.tick;
    if (!b && prev && last.tick > prev.tick && ahead > 0 && ahead <= 1) {
      const dtT = last.tick - prev.tick;
      out.x = last.x + ((last.x - prev.x) / dtT) * ahead;
      out.y = last.y + ((last.y - prev.y) / dtT) * ahead;
    } else {
      out.x = (b || last).x;
      out.y = (b || last).y;
    }
    return true;
  }

  function updateCreatureProximity() {
    nearestCreature = null;
    nearestDistance = Infinity;
    nearestScannable = null;
    nearestScannableDist = Infinity;
    if (!me.hasPos) return;
    const rx = me.predX + me.offsetX;
    const ry = me.predY + me.offsetY;
    for (const c of creatures.values()) {
      const s = c.samples;
      if (!s.length) continue;
      const last = s[s.length - 1];
      const d = Math.hypot(last.x - rx, last.y - ry);
      if (d < nearestDistance) {
        nearestDistance = d;
        nearestCreature = c;
      }
      if (d <= SCAN_RANGE && d < nearestScannableDist) {
        nearestScannable = c;
        nearestScannableDist = d;
      }
    }
  }

  function drawCreatureShape(g, kind, variant, state, face, t, alpha, silhouette) {
    const pal = speciesColor(kind, variant);
    const body = silhouette ? '#091127' : pal.css;
    const edge = silhouette ? 'rgba(80,120,190,0.35)' : 'rgba(3,8,22,0.6)';
    const accent = silhouette ? 'rgba(80,120,190,0.22)' : 'rgba(240,255,255,0.72)';
    const fast = state === 1 ? 1.55 : 1;

    g.save();
    g.globalAlpha = alpha;
    g.rotate(((face & 0xff) / 256) * Math.PI * 2 + (kind === 2 ? t * 0.35 : 0));
    const bob = kind === 0
      ? Math.sin(t * 2.6 * fast + variant * 2.1) * 1.1
      : kind === 1
        ? Math.sin(t * 3.2 * fast + variant) * 0.7
        : Math.sin(t * 2.4 + variant * 1.7) * 2.2;
    g.translate(0, bob);

    if (kind === 0) {
      // Grazer: low round body, four legs, gentle bob.
      const swing = Math.sin(t * 3 * fast + variant * 1.3);
      g.strokeStyle = body;
      g.lineWidth = 1.7;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(-6, 0); g.lineTo(-7, 5.5 + swing * 1.3);
      g.moveTo(-2, 1); g.lineTo(-2, 6.5 - swing * 1.3);
      g.moveTo(4, 0); g.lineTo(5, 5.5 - swing * 1.3);
      g.moveTo(7, 1); g.lineTo(7, 6.5 + swing * 1.3);
      g.stroke();

      g.fillStyle = body;
      g.strokeStyle = edge;
      g.lineWidth = 1.2;
      g.beginPath();
      g.ellipse(0, -3, 9.6, 6, 0, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.ellipse(8, -5, 4.1, 3.3, 0.18, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      if (!silhouette) {
        g.globalAlpha = alpha * 0.3;
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.ellipse(-2.5, -5.5, 4.2, 2.1, -0.2, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = alpha;
        g.fillStyle = '#031018';
        g.beginPath();
        g.arc(9.2, -5.6, 0.9, 0, Math.PI * 2);
        g.fill();
      }
      // Variant accent.
      g.fillStyle = accent;
      if (variant === 0) {
        g.beginPath();
        g.arc(-4, -3.5, 1.3, 0, Math.PI * 2);
        g.arc(1.5, -5.2, 1.1, 0, Math.PI * 2);
        g.fill();
      } else if (variant === 1) {
        g.fillRect(-5.5, -1.5, 3.6, 1.2);
        g.fillRect(2.5, -1.3, 3.2, 1.2);
      } else {
        g.beginPath();
        g.moveTo(5.5, -8.3);
        g.lineTo(6.8, -11);
        g.lineTo(7.6, -7.8);
        g.closePath();
        g.fill();
      }
    } else if (kind === 1) {
      // Strider: tall and thin, two long legs, shy dipped head.
      const swing = Math.sin(t * 3.6 * fast + variant * 0.9);
      g.strokeStyle = body;
      g.lineCap = 'round';
      g.lineWidth = 2.1;
      g.beginPath();
      g.moveTo(-1.5, 0); g.lineTo(-4.5 + swing * 1.6, 15);
      g.moveTo(1.5, 0); g.lineTo(5 - swing * 1.6, 15);
      g.stroke();
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(-2, 1); g.lineTo(-6, 4);
      g.moveTo(2, 1); g.lineTo(6, 3.5);
      g.stroke();

      g.fillStyle = body;
      g.strokeStyle = edge;
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(-3.2, 1);
      g.quadraticCurveTo(-5.5, -8, -2.4, -16);
      g.quadraticCurveTo(0, -19, 2.4, -16);
      g.quadraticCurveTo(5.5, -8, 3.2, 1);
      g.closePath();
      g.fill();
      g.stroke();

      // Shy head, dipped forward and down.
      g.beginPath();
      g.ellipse(-1.2, -19.5, 3.4, 2.5, -0.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      if (!silhouette) {
        g.fillStyle = '#031018';
        g.beginPath();
        g.arc(-2.6, -20.1, 0.75, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = alpha * 0.28;
        g.strokeStyle = '#ffffff';
        g.lineWidth = 0.8;
        g.beginPath();
        g.moveTo(-4.5, -10);
        g.quadraticCurveTo(-2, -12, 0.5, -10);
        g.stroke();
        g.globalAlpha = alpha;
      }
      g.fillStyle = accent;
      if (variant === 0) {
        g.beginPath();
        g.arc(-1.5, -11, 1, 0, Math.PI * 2);
        g.arc(1.2, -6.5, 0.85, 0, Math.PI * 2);
        g.fill();
      } else if (variant === 1) {
        g.fillRect(-1, -15.5, 2.2, 9.5);
      } else {
        g.beginPath();
        g.moveTo(-2, -22.5); g.lineTo(0, -26); g.lineTo(2, -22.5);
        g.closePath();
        g.fill();
      }
    } else {
      // Singer: floating, petal ring, strong pulse.
      const pulse = 1 + Math.sin(t * 2.4 + variant * 1.4) * (state === 2 ? 0.15 : 0.08);
      g.scale(pulse, pulse);

      const petals = 6;
      g.fillStyle = silhouette ? '#0a1630' : pal.faint;
      g.strokeStyle = silhouette ? 'rgba(80,120,190,0.35)' : pal.css;
      g.lineWidth = 0.9;
      for (let i = 0; i < petals; i++) {
        const a = (i / petals) * Math.PI * 2 + t * 0.55;
        g.save();
        g.rotate(a);
        g.beginPath();
        g.ellipse(8.2, 0, 5.4, 2.3, 0, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        g.restore();
      }

      if (state === 2 && !silhouette) {
        g.globalAlpha = alpha * 0.55;
        g.strokeStyle = pal.css;
        g.lineWidth = 1.15;
        g.beginPath();
        g.arc(0, -8, 13 + Math.sin(t * 5) * 2, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = alpha;
      } else if (state === 3 && !silhouette) {
        // Shock is visual only: a light ripple, never a push.
        g.globalAlpha = alpha * 0.42;
        g.strokeStyle = pal.css;
        g.lineWidth = 1.1;
        g.beginPath();
        g.arc(0, -8, 15 + (Math.sin(t * 2.2) + 1) * 5, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = alpha;
      }

      g.fillStyle = body;
      g.strokeStyle = edge;
      g.lineWidth = 1.1;
      g.beginPath();
      g.arc(0, -8, 6.2, 0, Math.PI * 2);
      g.fill();
      if (!silhouette) {
        g.globalAlpha = alpha * 0.45;
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(-1.8, -10, 2.2, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = alpha;
      }
      g.fillStyle = accent;
      if (variant === 0) {
        g.beginPath();
        g.arc(0, -8, 1.7, 0, Math.PI * 2);
        g.fill();
      } else if (variant === 1) {
        g.beginPath();
        g.arc(-3, -8, 0.9, 0, Math.PI * 2);
        g.arc(3, -8, 0.9, 0, Math.PI * 2);
        g.fill();
      } else {
        g.beginPath();
        g.moveTo(-2, -13.5); g.lineTo(0, -16.5); g.lineTo(2, -13.5);
        g.closePath();
        g.fill();
      }
      // Drifting tentacles.
      g.strokeStyle = body;
      g.lineWidth = 0.9;
      g.beginPath();
      for (let i = -1; i <= 1; i++) {
        g.moveTo(i * 2.4, -2.5);
        g.quadraticCurveTo(i * 3.6 + Math.sin(t * 3 + i) * 1.4, 2.5, i * 4.6, 6.5);
      }
      g.stroke();
    }

    g.restore();
  }

  function drawCreatureAt(sx, sy, c, t, alpha, z, silhouette) {
    const kind = c.kind;
    const pal = speciesColor(kind, c.variant);
    const r = (SPECIES[kind] || SPECIES[0]).radius * clamp(z, 0.55, 1.35);

    if (!silhouette) {
      const glow = getGlow(pal.rgb);
      const gs = r * (kind === 2 ? 7 : 5.4);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha * (kind === 2 ? 0.5 : 0.32);
      ctx.drawImage(glow, sx - gs / 2, sy - gs / 2, gs, gs);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      if (kind !== 2) {
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.beginPath();
        ctx.ellipse(sx, sy + r * 0.48, r * (kind === 1 ? 0.5 : 0.82), r * 0.24, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.save();
    ctx.translate(sx, sy);
    const unit = r / 9;
    ctx.scale(unit, unit);
    drawCreatureShape(ctx, kind, c.variant, c.state, c.face, t, alpha, silhouette);
    ctx.restore();
  }

  function drawCreatures(now) {
    creatureDrawn = 0;
    if (!creatures.size) return;
    const t = now / 1000;
    const z = clamp(zoomNow(), 0.55, 1.35);
    const rx = me.hasPos ? me.predX + me.offsetX : WORLD / 2;
    const ry = me.hasPos ? me.predY + me.offsetY : WORLD / 2;
    const margin = 60;
    const scannable = nearestScannable;

    ctx.font = '600 ' + Math.max(10, Math.round(10.5 * zoomNow())) + 'px ' +
      'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';

    for (const c of creatures.values()) {
      if (!sampleCreature(c, now, creatureOut)) continue;
      const sx = w2sx(creatureOut.x);
      const sy = w2sy(creatureOut.y);
      if (sx < -margin || sx > view.w + margin || sy < -margin || sy > view.h + margin) continue;

      drawCreatureAt(sx, sy, c, t, creatureOut.alpha, z, false);
      creatureDrawn++;

      const dist = Math.hypot(creatureOut.x - rx, creatureOut.y - ry);
      if (dist <= NAMETAG_RANGE && creatureOut.alpha > 0.35) {
        const sp = SPECIES[c.kind];
        const label = sp.name + ' · ' + VARIANTS[c.variant];
        const ly = sy - ((c.kind === 1 ? 30 : 17) * z);
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(2,4,12,0.78)';
        ctx.strokeText(label, sx, ly);
        ctx.fillStyle = c.state === 2 ? '#ffe6a6' : '#d7f4ff';
        ctx.fillText(label, sx, ly);
      }

      if (scannable === c) {
        const rr = (c.kind === 1 ? 22 : 17) * z + Math.sin(t * 3.4) * 1.6;
        ctx.save();
        ctx.setLineDash([5, 6]);
        ctx.lineDashOffset = -(now * 0.02) % 11;
        ctx.strokeStyle = 'rgba(255,200,87,0.75)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(sx, sy, rr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

  }

  function updateCreatures(now, dt) {
    creatureKinds[0] = 0;
    creatureKinds[1] = 0;
    creatureKinds[2] = 0;
    for (const entry of creatures) {
      const c = entry[1];
      if (!c.samples.length) continue;
      if (now - c.seen > CREATURE_EXPIRE_MS + CREATURE_FADE_MS) creatures.delete(entry[0]);
      else if (c.kind >= 0 && c.kind <= 2) creatureKinds[c.kind]++;
    }
    updateCreatureProximity();

    // Flee trails, sampled from the newest snapshot positions.
    creatureTrailAcc += dt;
    if (creatureTrailAcc >= 0.07) {
      creatureTrailAcc = 0;
      const rx = me.hasPos ? me.predX + me.offsetX : WORLD / 2;
      const ry = me.hasPos ? me.predY + me.offsetY : WORLD / 2;
      for (const c of creatures.values()) {
        if (c.state !== 1 || !c.samples.length) continue;
        const last = c.samples[c.samples.length - 1];
        if (Math.hypot(last.x - rx, last.y - ry) > 220) continue;
        spawnParticle(
          last.x + (Math.random() - 0.5) * 9,
          last.y + (Math.random() - 0.5) * 9,
          (Math.random() - 0.5) * 12,
          (Math.random() - 0.5) * 12,
          0.35 + Math.random() * 0.35,
          1.2 + Math.random() * 1.4,
          c.kind === 2 ? 1 : c.kind === 1 ? 3 : 0
        );
      }
    }
  }

  // ---- codex overlay ------------------------------------------------------

  const SPECIES_BLURB = [
    'low herd grazer, follows the aurora',
    'tall shy strider, holds its anchor',
    'orbiting singer, pulses at the hotspot',
  ];

  function buildCodexCells() {
    if (!ui.codexGrid || cells.length) return;
    for (let i = 0; i < 9; i++) {
      const kind = (i / 3) | 0;
      const variant = i % 3;
      const cell = document.createElement('div');
      cell.className = 'codex-cell';

      const index = document.createElement('div');
      index.className = 'codex-index';
      index.textContent = String(i + 1).padStart(2, '0');

      const frame = document.createElement('div');
      frame.className = 'codex-frame';
      const cv = document.createElement('canvas');
      cv.width = 96;
      cv.height = 96;
      cv.className = 'codex-art';
      frame.appendChild(cv);

      const name = document.createElement('div');
      name.className = 'codex-name';
      const status = document.createElement('div');
      status.className = 'codex-status';
      const meta = document.createElement('div');
      meta.className = 'codex-meta';
      const finder = document.createElement('div');
      finder.className = 'codex-finder';

      cell.appendChild(index);
      cell.appendChild(frame);
      cell.appendChild(name);
      cell.appendChild(status);
      cell.appendChild(meta);
      cell.appendChild(finder);
      ui.codexGrid.appendChild(cell);
      cells.push({ cell: cell, canvas: cv, name: name, status: status, meta: meta, finder: finder, kind: kind, variant: variant });
    }
  }

  function paintCodexCell(cell, kind, variant, scanned, studied) {
    const g = cell.canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, cell.canvas.width, cell.canvas.height);
    g.save();
    g.translate(cell.canvas.width / 2, cell.canvas.height * 0.66);
    g.scale(2.15, 2.15);
    drawCreatureShape(g, kind, variant, studied ? 2 : 0, 0, 0.6, 1, !scanned);
    g.restore();
  }

  function renderCodex() {
    codexDirty = false;
    buildCodexCells();
    for (let i = 0; i < cells.length; i++) {
      const uiCell = cells[i];
      const entry = codex[uiCell.kind * 3 + uiCell.variant];
      const scanned = entry.scanned;
      const studied = entry.studied;
      uiCell.cell.className = 'codex-cell' +
        (scanned ? ' is-scanned' : ' is-unknown') +
        (studied ? ' is-studied' : '');
      uiCell.status.textContent = !scanned ? 'NO SIGNAL' : studied ? 'STUDIED' : 'LOGGED';
      uiCell.name.textContent = scanned
        ? SPECIES[uiCell.kind].name + ' ' + VARIANTS[uiCell.variant]
        : 'unrecorded';
      uiCell.meta.textContent = scanned
        ? (entry.scans + ' scan' + (entry.scans === 1 ? '' : 's') + (studied ? ' · studied' : ''))
        : SPECIES_BLURB[uiCell.kind];
      const discoverer = firstFinders[uiCell.kind * 3 + uiCell.variant];
      uiCell.finder.textContent = scanned && discoverer ? 'first logged by ' + discoverer : '';
      paintCodexCell(uiCell, uiCell.kind, uiCell.variant, scanned, studied);
    }
    if (ui.codexCount) ui.codexCount.textContent = codexCount + '/9';
  }

  // ---- expedition field report --------------------------------------------

  function reportTimeUtc(d) {
    return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }

  function fitCanvasText(g, text, maxWidth) {
    if (g.measureText(text).width <= maxWidth) return text;
    let s = text;
    while (s.length > 1 && g.measureText(s + '...').width > maxWidth) s = s.slice(0, -1);
    return s + '...';
  }

  function beaconStageName(stage) {
    return stage === 2 ? 'FIRST CONTACT' : stage === 1 ? 'RESONANT' : 'CHARGING';
  }

  function ownFirstDiscoveries() {
    const out = [];
    for (let i = 0; i < firstFinders.length; i++) {
      const finder = firstFinders[i];
      if (!finder || !codex[i].scanned) continue;
      const own = finder === me.name ||
        (me.name.length > 16 && finder === me.name.slice(0, 16));
      if (own) out.push(SPECIES[(i / 3) | 0].name + ' ' + VARIANTS[i % 3]);
    }
    return out;
  }

  function renderReport() {
    const cv = ui.reportCanvas;
    if (!cv) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const W = cv.width;
    const H = cv.height;
    const mono = '"DejaVu Sans Mono", ui-monospace, Menlo, Consolas, monospace';
    const display = '"Nimbus Sans Narrow", "Arial Narrow", "DejaVu Sans Condensed", Arial, sans-serif';
    const amber = '#f08724';
    const ink = '#f4e8dc';
    const muted = '#b09a88';
    const mint = '#5ee39b';
    const line = 'rgba(240, 135, 36, 0.42)';
    const pct = clamp(Math.round(beacon.charge / 10), 0, 100);

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#060405';
    g.fillRect(0, 0, W, H);

    const bg = g.createRadialGradient(W * 0.5, H * 0.12, 40, W * 0.5, H * 0.48, H * 0.85);
    if (contacted) {
      bg.addColorStop(0, '#28160b');
      bg.addColorStop(0.55, '#130b0a');
      bg.addColorStop(1, '#060405');
    } else {
      bg.addColorStop(0, '#161537');
      bg.addColorStop(0.55, '#0c0a1b');
      bg.addColorStop(1, '#060405');
    }
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);

    g.strokeStyle = 'rgba(240, 135, 36, 0.055)';
    g.lineWidth = 1;
    for (let x = 0; x <= W; x += 60) {
      g.beginPath();
      g.moveTo(x + 0.5, 0);
      g.lineTo(x + 0.5, H);
      g.stroke();
    }
    for (let y = 0; y <= H; y += 60) {
      g.beginPath();
      g.moveTo(0, y + 0.5);
      g.lineTo(W, y + 0.5);
      g.stroke();
    }

    g.strokeStyle = 'rgba(240, 135, 36, 0.55)';
    g.lineWidth = 2;
    g.strokeRect(28, 28, W - 56, H - 56);
    g.strokeStyle = amber;
    g.lineWidth = 4;
    const tick = 38;
    g.beginPath();
    g.moveTo(28, 28 + tick); g.lineTo(28, 28); g.lineTo(28 + tick, 28);
    g.moveTo(W - 28 - tick, 28); g.lineTo(W - 28, 28); g.lineTo(W - 28, 28 + tick);
    g.moveTo(28, H - 28 - tick); g.lineTo(28, H - 28); g.lineTo(28 + tick, H - 28);
    g.moveTo(W - 28 - tick, H - 28); g.lineTo(W - 28, H - 28); g.lineTo(W - 28, H - 28 - tick);
    g.stroke();

    // Hazard strip.
    g.save();
    g.beginPath();
    g.rect(38, 38, W - 76, 12);
    g.clip();
    g.fillStyle = '#e31c18';
    g.fillRect(38, 38, W - 76, 12);
    g.fillStyle = '#060405';
    for (let x = 26; x < W; x += 24) {
      g.beginPath();
      g.moveTo(x, 50);
      g.lineTo(x + 8, 50);
      g.lineTo(x + 20, 38);
      g.lineTo(x + 12, 38);
      g.closePath();
      g.fill();
    }
    g.restore();

    g.textAlign = 'left';
    g.fillStyle = amber;
    g.font = '600 18px ' + mono;
    g.fillText('XENOFAUNA // SINGING BASIN', 58, 102);
    g.textAlign = 'right';
    g.fillStyle = muted;
    g.fillText('FIELD REPORT', W - 58, 102);
    g.textAlign = 'left';

    g.fillStyle = ink;
    g.font = '700 46px ' + display;
    g.fillText(fitCanvasText(g, (me.name || callsign).toUpperCase(), 560), 58, 158);
    g.fillStyle = muted;
    g.font = '500 16px ' + mono;
    g.fillText(reportTimeUtc(new Date()), 58, 188);
    g.textAlign = 'right';
    g.fillText('GRID 10K / AURORA BASIN', W - 58, 188);
    g.textAlign = 'left';
    g.strokeStyle = line;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(58, 204.5);
    g.lineTo(W - 58, 204.5);
    g.stroke();

    // Beacon panel.
    const bx = 58;
    const by = 226;
    const bw = W - 116;
    const bh = 236;
    g.fillStyle = 'rgba(11, 7, 9, 0.84)';
    g.fillRect(bx, by, bw, bh);
    g.strokeStyle = line;
    g.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
    g.fillStyle = amber;
    g.fillRect(bx, by, 3, bh);

    g.font = '600 15px ' + mono;
    g.fillText('SHARED BEACON', bx + 24, by + 36);
    g.fillStyle = ink;
    g.font = '700 112px ' + display;
    g.fillText(pct + '%', bx + 20, by + 148);

    g.textAlign = 'right';
    g.fillStyle = beacon.stage === 2 || beacon.stage === 1 ? mint : muted;
    g.font = '600 17px ' + mono;
    g.fillText(beaconStageName(beacon.stage), bx + bw - 24, by + 58);
    g.fillStyle = muted;
    g.font = '500 13px ' + mono;
    g.fillText('SURVEY PROGRESS ' + codexCount + '/9', bx + bw - 24, by + 84);
    g.textAlign = 'left';

    const barX = bx + 24;
    const barY = by + 168;
    const barW = bw - 48;
    const barH = 18;
    g.fillStyle = '#030202';
    g.fillRect(barX, barY, barW, barH);
    g.strokeStyle = line;
    g.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);
    g.fillStyle = amber;
    g.fillRect(barX + 1, barY + 1, Math.max(0, (barW - 2) * pct / 100), barH - 2);
    g.fillStyle = '#060405';
    for (let i = 1; i < 12; i++) {
      g.fillRect(barX + Math.round(barW * i / 12), barY + 1, 1, barH - 2);
    }

    g.fillStyle = muted;
    g.font = '500 15px ' + mono;
    g.fillText(
      'YOUR CHARGE +' + myContribution + '  //  ' + myScans + ' SCAN' + (myScans === 1 ? '' : 'S') +
        '  //  CODEX ' + codexCount + '/9',
      bx + 24,
      by + 214
    );

    g.fillStyle = amber;
    g.font = '600 15px ' + mono;
    g.fillText('FIELD CODEX // ' + codexCount + ' OF 9 LOGGED', 58, 508);
    g.textAlign = 'right';
    g.fillStyle = muted;
    g.fillText(studiedCount + ' STUDIED', W - 58, 508);
    g.textAlign = 'left';

    const gx = 58;
    const gy = 528;
    const gap = 12;
    const cellW = (W - 116 - gap * 2) / 3;
    const cellH = 146;
    for (let i = 0; i < 9; i++) {
      const col = i % 3;
      const row = (i / 3) | 0;
      const x = gx + col * (cellW + gap);
      const y = gy + row * (cellH + gap);
      const kind = (i / 3) | 0;
      const variant = i % 3;
      const entry = codex[i];
      const scanned = entry.scanned;
      const studied = entry.studied;

      g.fillStyle = 'rgba(11, 7, 9, 0.84)';
      g.fillRect(x, y, cellW, cellH);
      g.strokeStyle = studied
        ? 'rgba(94, 227, 155, 0.72)'
        : scanned
          ? 'rgba(240, 135, 36, 0.55)'
          : 'rgba(240, 135, 36, 0.16)';
      g.lineWidth = 1;
      g.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);

      g.font = '600 12px ' + mono;
      g.fillStyle = studied ? mint : scanned ? amber : '#6c5c50';
      g.fillText(String(i + 1).padStart(2, '0'), x + 14, y + 24);
      g.textAlign = 'right';
      g.fillStyle = studied ? mint : scanned ? amber : '#6c5c50';
      g.fillText(!scanned ? 'NO SIGNAL' : studied ? 'STUDIED' : 'LOGGED', x + cellW - 14, y + 24);
      g.textAlign = 'left';

      g.save();
      g.translate(x + 50, y + 88);
      g.scale(2.35, 2.35);
      drawCreatureShape(g, kind, variant, 0, 0, 0.6, scanned ? 1 : 0.42, !scanned);
      g.restore();

      const textX = x + 98;
      const textW = cellW - 110;
      g.fillStyle = scanned ? ink : '#8a786c';
      g.font = '700 17px ' + display;
      g.fillText(
        fitCanvasText(g, scanned ? (SPECIES[kind].name + ' ' + VARIANTS[variant]).toUpperCase() : 'UNRECORDED', textW),
        textX,
        y + 68
      );

      g.fillStyle = muted;
      g.font = '500 12px ' + mono;
      const meta = scanned
        ? entry.scans + ' SCAN' + (entry.scans === 1 ? '' : 'S') + (studied ? ' / STUDIED' : '')
        : SPECIES_BLURB[kind];
      g.fillText(fitCanvasText(g, meta.toUpperCase(), textW), textX, y + 90);

      const finder = firstFinders[i];
      if (scanned && finder) {
        g.fillStyle = mint;
        g.font = '500 11px ' + mono;
        g.fillText(fitCanvasText(g, 'FIRST ' + finder.toUpperCase(), textW), textX, y + 112);
      }
    }

    const footY = 1044;
    g.strokeStyle = line;
    g.beginPath();
    g.moveTo(58, footY + 0.5);
    g.lineTo(W - 58, footY + 0.5);
    g.stroke();
    const firsts = ownFirstDiscoveries();
    g.fillStyle = amber;
    g.font = '600 14px ' + mono;
    g.fillText('YOUR FIRST DISCOVERIES', 58, footY + 34);
    g.fillStyle = firsts.length ? ink : muted;
    g.font = '500 14px ' + mono;
    g.fillText(
      fitCanvasText(g, firsts.length ? firsts.join(' / ').toUpperCase() : 'NONE YET', W - 116),
      58,
      footY + 58
    );

    g.fillStyle = muted;
    g.font = '500 13px ' + mono;
    g.fillText('A LIVING BASIN ON AN ALIEN WORLD / XENOFAUNA', 58, 1132);
    g.textAlign = 'right';
    g.fillText('MMO SERVER CHALLENGE', W - 58, 1132);
    g.textAlign = 'left';
  }

  function reportSummary() {
    const pct = Math.round(beacon.charge / 10);
    const logged = [];
    for (let i = 0; i < codex.length; i++) {
      if (!codex[i].scanned) continue;
      const label = SPECIES[(i / 3) | 0].name + ' ' + VARIANTS[i % 3];
      logged.push(label + (codex[i].studied ? '*' : ''));
    }
    const firsts = ownFirstDiscoveries();
    return [
      'Xenofauna field report // ' + (me.name || callsign),
      'Beacon ' + pct + '% (' + beaconStageName(beacon.stage).toLowerCase() + '), your charge +' +
        myContribution + ' from ' + myScans + ' scan' + (myScans === 1 ? '' : 's'),
      'Codex ' + codexCount + '/9 (' + studiedCount + ' studied)' +
        (logged.length ? ': ' + logged.join(', ') : ''),
      'First discoveries: ' + (firsts.length ? firsts.join(', ') : 'none yet'),
      reportTimeUtc(new Date()),
    ].join('\n');
  }

  function legacyCopy(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  function copyReportSummary() {
    const text = reportSummary();
    const fallback = function () {
      const ok = legacyCopy(text);
      toast(ok ? 'field report summary copied' : 'could not copy summary', ok ? 'good' : 'bad');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('field report summary copied', 'good');
      }, fallback);
    } else {
      fallback();
    }
  }

  function downloadReport() {
    if (!ui.reportCanvas) return;
    try {
      const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
      const safeName = (me.name || callsign || 'surveyor').replace(/[^A-Za-z0-9._-]+/g, '_');
      const link = document.createElement('a');
      link.download = 'xenofauna-report-' + safeName + '-' + stamp + '.png';
      link.href = ui.reportCanvas.toDataURL('image/png');
      document.body.appendChild(link);
      link.click();
      link.remove();
      toast('field report saved', 'good');
    } catch (err) {
      toast('could not save report image', 'bad');
    }
  }

  // ---- rendering ----------------------------------------------------------

  function buildBackdrop(now) {
    if (!bgCanvas) {
      bgCanvas = document.createElement('canvas');
      bgCtx = bgCanvas.getContext('2d', { alpha: false });
    }
    if (bgCanvas.width !== bufferW || bgCanvas.height !== bufferH) {
      bgCanvas.width = bufferW;
      bgCanvas.height = bufferH;
    }
    const g = bgCtx;
    const dpr = view.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.fillStyle = bgGrad || '#050318';
    g.fillRect(0, 0, view.w, view.h);

    // Soft aurora bands, baked radial sprites stretched wide.
    const teal = getGlow(PALETTE[0].rgb);
    const magenta = getGlow(PALETTE[1].rgb);
    const t = now * 0.00006;
    g.globalCompositeOperation = 'lighter';
    for (let b = 0; b < 3; b++) {
      const ax = view.w * (0.22 + b * 0.3) + Math.sin(t + b * 1.7) * view.w * 0.1;
      const ay = view.h * (0.1 + b * 0.045) + Math.sin(t * 1.3 + b) * 22;
      const dw = view.w * (0.82 - b * 0.13);
      const dh = view.h * 0.34;
      g.globalAlpha = 0.05 + 0.014 * b;
      g.drawImage(teal, ax - dw / 2, ay - dh / 2, dw, dh);
      g.globalAlpha = 0.03 + 0.012 * b;
      g.drawImage(magenta, ax - dw * 0.4, ay + dh * 0.08, dw * 0.68, dh * 0.8);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';

    if (contacted) {
      // Contacted palette: warmer aurora surge settled into the sky.
      const amber = getGlow(PALETTE[2].rgb);
      const violet = getGlow(SPECIES[1].colors[1].rgb);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.055;
      g.drawImage(amber, view.w * 0.12, view.h * 0.02, view.w * 0.8, view.h * 0.34);
      g.globalAlpha = 0.05;
      g.drawImage(violet, view.w * 0.3, view.h * 0.1, view.w * 0.7, view.h * 0.3);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    }

    // Parallax starfield.
    const w = view.w;
    const h = view.h;
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      let x = s.x - cam.x * s.depth;
      let y = s.y - cam.y * s.depth;
      x %= w;
      if (x < 0) x += w;
      y %= h;
      if (y < 0) y += h;
      g.globalAlpha = s.a * (0.62 + 0.38 * Math.sin(now * 0.0011 + s.phase));
      g.fillStyle = s.hue;
      g.fillRect(x, y, s.r, s.r);
    }
    g.globalAlpha = 1;

    bgDirty = false;
    bgForce = false;
    bgBuiltAt = now;
    backdropBuilds++;
  }

  function ensureBackdrop(now) {
    if (!bgCanvas || bgCanvas.width !== bufferW || bgCanvas.height !== bufferH) {
      invalidateBackdrop(true);
    }
    // Explicit invalidation (resize, scale, palette) bypasses the budget.
    // Camera motion and the aurora are sampled by the 10 Hz tick, so a moving
    // player or a still one both rebuild at most every BG_MAX_AGE_MS.
    if (bgForce || bgDirty || now - bgBuiltAt >= BG_MAX_AGE_MS) {
      buildBackdrop(now);
    }
  }

  function drawBackdrop(now) {
    ensureBackdrop(now);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(bgCanvas, 0, 0, view.w, view.h);
  }

  function drawWorld(now) {
    const z = view.zoom;
    const left = cam.x - (view.w / 2) / z;
    const right = cam.x + (view.w / 2) / z;
    const top = cam.y - (view.h / 2) / z;
    const bottom = cam.y + (view.h / 2) / z;

    // Survey grid.
    const step = 200 * z >= 40 ? 200 : 500;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(80,140,220,0.075)';
    ctx.lineWidth = 1;
    let x = Math.floor(left / step) * step;
    for (; x <= right; x += step) {
      const sx = Math.round(w2sx(x)) + 0.5;
      if (sx < -1 || sx > view.w + 1) continue;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, view.h);
    }
    let y = Math.floor(top / step) * step;
    for (; y <= bottom; y += step) {
      const sy = Math.round(w2sy(y)) + 0.5;
      if (sy < -1 || sy > view.h + 1) continue;
      ctx.moveTo(0, sy);
      ctx.lineTo(view.w, sy);
    }
    ctx.stroke();

    // World edge.
    const bx0 = w2sx(0);
    const by0 = w2sy(0);
    const bx1 = w2sx(WORLD);
    const by1 = w2sy(WORLD);
    if (bx1 > 0 && bx0 < view.w && by1 > 0 && by0 < view.h) {
      ctx.strokeStyle = 'rgba(50,245,208,0.24)';
      ctx.lineWidth = 2;
      ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
      ctx.strokeStyle = 'rgba(50,245,208,0.07)';
      ctx.lineWidth = 8;
      ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
    }

    if (!hotspot) return;

    const sx = w2sx(hotspot.x);
    const sy = w2sy(hotspot.y);
    const rr = Math.max(8, hotspot.radius * z);
    if (sx < -rr * 2 - 80 || sx > view.w + rr * 2 + 80 || sy < -rr * 2 - 80 || sy > view.h + rr * 2 + 80) return;

    const amber = getGlow(PALETTE[2].rgb);
    const pulse = 1 + Math.sin(now * 0.003) * 0.045;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.5;
    ctx.drawImage(amber, sx - rr * 2.1, sy - rr * 2.1, rr * 4.2, rr * 4.2);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    ctx.save();
    ctx.setLineDash([10, 12]);
    ctx.lineDashOffset = -(now * 0.02) % 22;
    ctx.strokeStyle = 'rgba(255,200,87,0.78)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sx, sy, rr * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawParticles() {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < P_MAX; i++) {
      if (pLife[i] <= 0) continue;
      const sx = w2sx(pX[i]);
      const sy = w2sy(pY[i]);
      if (sx < -8 || sx > view.w + 8 || sy < -8 || sy > view.h + 8) continue;
      const a = pLife[i] / pMax[i];
      ctx.globalAlpha = a * 0.75;
      ctx.fillStyle = P_FILL[pColor[i]];
      const s = pSize[i];
      ctx.fillRect(sx, sy, s, s);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawAvatarBody(g, sx, sy, r, pal) {
    // Ground shadow.
    g.fillStyle = 'rgba(0,0,0,0.38)';
    g.beginPath();
    g.ellipse(sx, sy + r * 0.72, r * 0.72, r * 0.28, 0, 0, Math.PI * 2);
    g.fill();

    // Backpack and life-support tank silhouette.
    g.fillStyle = '#0a132a';
    g.strokeStyle = pal.css;
    g.lineWidth = 1.2;
    g.beginPath();
    g.ellipse(sx, sy + r * 0.34, r * 0.46, r * 0.36, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();

    // Body.
    g.fillStyle = '#0b142c';
    g.strokeStyle = pal.css;
    g.lineWidth = 1.4;
    g.beginPath();
    g.ellipse(sx, sy + r * 0.08, r * 0.52, r * 0.6, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();

    // Arms.
    g.fillStyle = pal.css;
    g.globalAlpha = 0.8;
    g.beginPath();
    g.arc(sx - r * 0.6, sy + r * 0.08, r * 0.15, 0, Math.PI * 2);
    g.arc(sx + r * 0.6, sy + r * 0.08, r * 0.15, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;

    // Helmet and visor.
    g.fillStyle = '#0d1a33';
    g.strokeStyle = pal.css;
    g.lineWidth = 1.4;
    g.beginPath();
    g.arc(sx, sy - r * 0.44, r * 0.5, 0, Math.PI * 2);
    g.fill();
    g.stroke();

    g.fillStyle = pal.css;
    g.beginPath();
    g.arc(sx, sy - r * 0.46, r * 0.2, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.beginPath();
    g.arc(sx - r * 0.05, sy - r * 0.51, r * 0.07, 0, Math.PI * 2);
    g.fill();
  }

  // ---- baked avatar bodies ------------------------------------------------
  // Remote bodies are static per palette, zoom bucket, and effective dpr. The
  // glow stays a separate drawImage and the self ring stays live.

  let avatarCache = new Map();
  let avatarEpoch = -1;
  let avatarBucket = -1;

  function zoomBucket(z) {
    return Math.round(clamp(z, 0.62, 1.3) * 20);
  }

  function invalidateAvatars() {
    avatarCache = new Map();
    avatarEpoch = -1;
    avatarBucket = -1;
  }

  function avatarDprEpoch() {
    return Math.round(view.dpr * 1000);
  }

  function bakeAvatar(pal, z) {
    const r = 8.5 * clamp(z, 0.62, 1.3);
    const half = r * 1.2 + 3;             // CSS units around the centre
    const dpr = view.dpr;
    const size = Math.max(8, Math.ceil(half * 2 * dpr));
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawAvatarBody(g, size / dpr / 2, size / dpr / 2, r, pal);
    return { cv: cv, half: half };
  }

  function getBakedAvatar(pal, z) {
    const epoch = avatarDprEpoch();
    const bucket = zoomBucket(z);
    if (epoch !== avatarEpoch || bucket !== avatarBucket) {
      avatarCache = new Map();
      avatarEpoch = epoch;
      avatarBucket = bucket;
    }
    let sprite = avatarCache.get(pal.rgb);
    if (sprite) return sprite;
    sprite = bakeAvatar(pal, z);
    avatarCache.set(pal.rgb, sprite);
    return sprite;
  }

  function drawAvatarGlow(sx, sy, pal, r, isSelf) {
    const glow = getGlow(pal.rgb);
    const gs = r * 6;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = isSelf ? 0.55 : 0.38;
    ctx.drawImage(glow, sx - gs / 2, sy - gs / 2, gs, gs);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawAvatar(sx, sy, pal, isSelf, now) {
    const z = zoomNow();
    const r = (isSelf ? 10 : 8.5) * clamp(z, 0.62, 1.3);
    drawAvatarGlow(sx, sy, pal, r, isSelf);
    drawAvatarBody(ctx, sx, sy, r, pal);

    if (isSelf) {
      ctx.save();
      ctx.strokeStyle = 'rgba(50,245,208,0.48)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 6]);
      ctx.lineDashOffset = -(now * 0.02) % 10;
      ctx.beginPath();
      ctx.arc(sx, sy, r * 1.95, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawAvatarBaked(sx, sy, pal) {
    const z = zoomNow();
    const r = 8.5 * clamp(z, 0.62, 1.3);
    drawAvatarGlow(sx, sy, pal, r, false);
    const sprite = getBakedAvatar(pal, z);
    const half = sprite.half;
    ctx.drawImage(sprite.cv, sx - half, sy - half, half * 2, half * 2);
  }

  // Cheap far-avatar stand-in: cached glow plus a filled dot.
  function drawAvatarSimple(sx, sy, pal) {
    const z = zoomNow();
    const r = 8.5 * clamp(z, 0.62, 1.3);
    drawAvatarGlow(sx, sy, pal, r, false);
    ctx.fillStyle = pal.css;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 0.42, 0, Math.PI * 2);
    ctx.fill();
  }

  let labelCount = 0;
  let avatarsDetailed = 0;
  let avatarsSimple = 0;

  // Reused on-screen remote scratch arrays. Grown only when the peak changes,
  // so the hot path allocates no per-remote records.
  const DETAIL_LIMIT = 60;
  let rvP = new Array(0);
  let rvX = new Float64Array(0);
  let rvY = new Float64Array(0);
  let rvD = new Float64Array(0);
  let rvIdx = new Int32Array(0);
  let rvCap = 0;

  function growRemoteDraw(need) {
    if (need <= rvCap) return;
    let cap = rvCap || 64;
    while (cap < need) cap *= 2;
    rvCap = cap;
    rvP = new Array(cap);
    rvX = new Float64Array(cap);
    rvY = new Float64Array(cap);
    rvD = new Float64Array(cap);
    rvIdx = new Array(cap);
    for (let i = 0; i < cap; i++) rvIdx[i] = i;
  }

  function remoteDistCompare(a, b) {
    return rvD[a] - rvD[b];
  }

  function drawRemoteLabel(label, sx, sy, z) {
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(2,4,12,0.8)';
    ctx.strokeText(label, sx, sy - 13 * clamp(z, 0.62, 1.3));
    ctx.fillStyle = '#cfe0ff';
    ctx.fillText(label, sx, sy - 13 * clamp(z, 0.62, 1.3));
  }

  function drawPlayers(now) {
    playersDrawn = 0;
    avatarsDetailed = 0;
    avatarsSimple = 0;
    const rx = me.hasPos ? me.predX + me.offsetX : WORLD / 2;
    const ry = me.hasPos ? me.predY + me.offsetY : WORLD / 2;
    const z = zoomNow();
    const margin = 42;
    const MAX_LABELS = 36;
    let labels = 0;

    ctx.font = '600 ' + Math.max(10, Math.round(11 * z)) + 'px ' + 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';

    if (me.hasPos) {
      const sx = w2sx(rx);
      const sy = w2sy(ry);
      if (sx > -margin && sx < view.w + margin && sy > -margin && sy < view.h + margin) {
        drawAvatar(sx, sy, PALETTE[0], true, now);
        playersDrawn++;
        avatarsDetailed++;
        const label = me.name;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(2,4,12,0.8)';
        ctx.strokeText(label, sx, sy - 15 * clamp(z, 0.62, 1.3));
        ctx.fillStyle = '#9ff7e7';
        ctx.fillText(label, sx, sy - 15 * clamp(z, 0.62, 1.3));
        labels++;
      }
    }

    // Gather visible remotes once. sampleOut is shared, so copy now.
    if (rvCap < remote.size) growRemoteDraw(remote.size);
    let n = 0;
    for (const p of remote.values()) {
      if (!p.samples.length) continue;
      if (!sampleRemote(p, now, sampleOut)) continue;

      const sx = w2sx(sampleOut.x);
      const sy = w2sy(sampleOut.y);
      if (sx < -margin || sx > view.w + margin || sy < -margin || sy > view.h + margin) continue;

      rvP[n] = p;
      rvX[n] = sx;
      rvY[n] = sy;
      rvD[n] = Math.hypot(sampleOut.x - rx, sampleOut.y - ry);
      n++;
    }

    const lodSort = n > DETAIL_LIMIT;
    const labelSort = n > MAX_LABELS;
    if (lodSort || labelSort) {
      // Sort only the first n indices; refilling is O(n) and allocation free.
      rvIdx.length = n;
      for (let i = 0; i < n; i++) rvIdx[i] = i;
      rvIdx.sort(remoteDistCompare);
    }

    // Far stand-ins first, then the nearest full bodies on top.
    if (lodSort) {
      for (let i = n - 1; i >= DETAIL_LIMIT; i--) {
        const k = rvIdx[i];
        drawAvatarSimple(rvX[k], rvY[k], PALETTE[rvP[k].color % PALETTE.length]);
        avatarsSimple++;
        playersDrawn++;
      }
    }
    const detailedEnd = lodSort ? DETAIL_LIMIT : n;
    for (let i = 0; i < detailedEnd; i++) {
      const k = lodSort ? rvIdx[i] : i;
      drawAvatarBaked(rvX[k], rvY[k], PALETTE[rvP[k].color % PALETTE.length]);
      avatarsDetailed++;
      playersDrawn++;
    }

    // Labels prefer the nearest avatars and keep the MAX_LABELS cap.
    if (labelSort) {
      for (let i = 0; i < n && labels < MAX_LABELS; i++) {
        const k = rvIdx[i];
        if (rvD[k] >= 950) break;
        drawRemoteLabel(names.get(rvP[k].id) || ('SIG-' + rvP[k].id), rvX[k], rvY[k], z);
        labels++;
      }
    } else {
      for (let k = 0; k < n && labels < MAX_LABELS; k++) {
        if (rvD[k] >= 950) continue;
        drawRemoteLabel(names.get(rvP[k].id) || ('SIG-' + rvP[k].id), rvX[k], rvY[k], z);
        labels++;
      }
    }

    labelCount = labels;
  }

  function draw(now) {
    if (!welcomed && staticOverlayDrawn) return;
    drawnFrames++;
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    drawBackdrop(now);
    drawWorld(now);
    drawCreatures(now);
    drawParticles();
    drawPlayers(now);
    if (!welcomed) staticOverlayDrawn = true;
  }

  // ---- HUD ----------------------------------------------------------------

  let hudAcc = 0;
  let debugAcc = 0;
  let fps = 60;
  let fpsAcc = 0;
  let fpsFrames = 0;

  function landingOverlayVisible() {
    return !!ui.overlay && !ui.overlay.classList.contains('is-hidden');
  }

  function minRenderScale() {
    return view.baseDpr > 1.25 ? MIN_RENDER_SCALE : MIN_RENDER_SCALE_1X;
  }

  function setRenderScale(next) {
    const clamped = Math.round(clamp(next, minRenderScale(), MAX_RENDER_SCALE) * 100) / 100;
    if (clamped === renderScale) return;
    renderScale = clamped;
    // Applied at the top of the next frame so the buffer swap never blanks a
    // frame that was already drawn.
    scalePending = true;
  }

  function adaptRenderScale() {
    if (!everWelcomed || document.hidden || landingOverlayVisible() ||
        firstWelcomeAt < 0 || nowMs() - firstWelcomeAt < SCALE_WARMUP_MS) {
      scaleDownStreak = 0;
      scaleUpStreak = 0;
      return;
    }
    // Compare the tail against the observed median as well as the absolute
    // floors. A refresh-capped page (30 Hz low-power mode, software raster)
    // has p50 = p95 = 33.3 ms; it is already presenting every frame it can,
    // so lowering the render scale would only blur the scene.
    const downLimit = Math.max(SCALE_DOWN_P95, frameP50 * 1.55);
    const upLimit = Math.max(SCALE_UP_P95, frameP50 * 1.12);
    if (frameP95 > downLimit && renderScale > minRenderScale()) {
      scaleDownStreak++;
      scaleUpStreak = 0;
      if (scaleDownStreak >= SCALE_DOWN_SAMPLES) {
        scaleDownStreak = 0;
        setRenderScale(renderScale - SCALE_DOWN_STEP);
      }
    } else if (frameP95 < upLimit && renderScale < MAX_RENDER_SCALE) {
      scaleUpStreak++;
      scaleDownStreak = 0;
      if (scaleUpStreak >= SCALE_UP_SAMPLES) {
        scaleUpStreak = 0;
        setRenderScale(renderScale + SCALE_UP_STEP);
      }
    } else {
      scaleDownStreak = 0;
      scaleUpStreak = 0;
    }
  }

  function updatePerf() {
    const n = frameFilled;
    if (n > 0) {
      for (let i = 0; i < n; i++) frameSort[i] = frameRing[i];
      for (let i = n; i < FRAME_RING; i++) frameSort[i] = Infinity;
      frameSort.sort();
      frameP50 = percentile(frameSort, n, 0.5);
      frameP95 = percentile(frameSort, n, 0.95);
      frameP99 = percentile(frameSort, n, 0.99);
    } else {
      frameP50 = 0;
      frameP95 = 0;
      frameP99 = 0;
    }

    const rn = rttFilled;
    if (rn > 0) {
      for (let i = 0; i < rn; i++) rttSort[i] = rttRing[i];
      for (let i = rn; i < RTT_RING; i++) rttSort[i] = Infinity;
      rttSort.sort();
      rttP50 = percentile(rttSort, rn, 0.5);
      rttP95 = percentile(rttSort, rn, 0.95);
    } else {
      rttP50 = 0;
      rttP95 = 0;
    }

    adaptRenderScale();

    window.__xfPerf = {
      ts: Date.now(),
      fps: Math.round(fps),
      frameP50: Math.round(frameP50 * 10) / 10,
      frameP95: Math.round(frameP95 * 10) / 10,
      frameP99: Math.round(frameP99 * 10) / 10,
      longFrames: longFrames,
      frames: frameFilled,
      playersDrawn: playersDrawn,
      creaturesDrawn: creatureDrawn,
      labels: labelCount,
      creatures: creatures.size,
      renderScale: renderScale,
      bufferW: bufferW,
      bufferH: bufferH,
      drawnFrames: drawnFrames,
      backdropBuilds: backdropBuilds,
      avatarsDetailed: avatarsDetailed,
      avatarsSimple: avatarsSimple,
      pendingMoves: pending.length,
      rttP50: Math.round(rttP50 * 10) / 10,
      rttP95: Math.round(rttP95 * 10) / 10,
      correction: Math.round(Math.hypot(me.offsetX, me.offsetY) * 10) / 10,
      interpDelayMs: INTERP_MS,
      codex: codexCount,
      beaconPct: Math.round(beacon.charge / 10),
      contactEvents: contactEvents,
    };
  }

  function updateDebug() {
    if (!ui.debug || ui.debug.hidden) return;
    const correction = Math.hypot(me.offsetX, me.offsetY);
    const rttLine = rttFilled > 0
      ? 'rtt p50 ' + rttP50.toFixed(1) + ' p95 ' + rttP95.toFixed(1) +
        ' ms, correction ' + correction.toFixed(1) + ' u, interp ' + INTERP_MS.toFixed(1) + ' ms'
      : 'rtt -';
    const lines = [
      'tick      ' + (lastTickEnd >= 0 ? lastTickEnd : '-') + '   state ' + (lastStateTick >= 0 ? lastStateTick : '-'),
      'move seq  ' + moveSeq + '   pending ' + pending.length,
      'ping est  ' + (pingEwma === null ? '-' : Math.round(pingEwma) + ' ms') + '   fps ' + Math.round(fps),
      'offset    ' + me.offsetX.toFixed(2) + ', ' + me.offsetY.toFixed(2),
      'remotes   ' + remote.size + '   labels ' + labelCount,
      'creatures ' + creatures.size + ' (' + creatureKinds[0] + '/' + creatureKinds[1] + '/' + creatureKinds[2] + ') drawn ' + creatureDrawn + '   nearest ' + (nearestCreature ? Math.round(nearestDistance) : '-'),
      'codex     ' + codexCount + '/9   beacon ' + Math.round(beacon.charge / 10) + '% stage ' + beacon.stage + '   contact events ' + contactEvents,
      'contribution +' + myContribution + ' charge   ' + myScans + ' scans   aurora scanned ' + (auroraScanned ? 'yes' : 'no'),
      'game      ' + (gameActive ? 'active' : 'off') + '   scan seq ' + scanSeq + '   outstanding ' + latestScanSeq + '   hello retries ' + gameHelloRetries,
      'camera    ' + Math.round(cam.x) + ', ' + Math.round(cam.y) + '   zoom ' + view.zoom.toFixed(2),
      'frame p50 ' + frameP50.toFixed(1) + ' p95 ' + frameP95.toFixed(1) + ' p99 ' + frameP99.toFixed(1) + ' ms, long ' + longFrames + '/' + frameFilled,
      'draw players ' + playersDrawn + ' creatures ' + creatureDrawn + ' labels ' + labelCount,
      rttLine,
      'pending moves ' + pending.length,
    ];
    ui.debug.textContent = lines.join('\n');
  }

  function currentObjective() {
    if (codexCount < 1) return { step: '1', text: 'scan a lifeform' };
    if (codexCount < 3) return { step: '2', text: 'log 3 variants (' + codexCount + '/3)' };
    if (studiedCount < 1) return { step: '3', text: 'study a variant: scan it 3 times' };
    if (!auroraScanned) return { step: '4', text: 'scan inside the aurora hotspot' };
    if (beacon.stage < 2) return { step: '5', text: 'charge the beacon to first contact' };
    if (codexCount < 9) return { step: '6', text: 'complete the codex (' + codexCount + '/9)' };
    return { step: '6', text: 'codex complete: basin survey logged' };
  }

  function updateHud(now, dt) {
    hudAcc += dt;
    if (hudAcc < 0.1) return;
    hudAcc = 0;

    if (ui.callsign) ui.callsign.textContent = me.name || callsign;
    if (ui.balance) ui.balance.textContent = fmtInt(balance);
    if (ui.players) ui.players.textContent = String(remote.size + (me.hasPos ? 1 : 0));
    if (ui.ping) ui.ping.textContent = pingEwma === null ? '--' : Math.round(pingEwma) + ' ms';

    const pct = Math.round(beacon.charge / 10);
    if (ui.beaconPct) ui.beaconPct.textContent = pct + '%';
    if (ui.beaconFill) ui.beaconFill.style.width = clamp(pct, 0, 100) + '%';
    if (ui.beaconStage) {
      ui.beaconStage.textContent = beacon.stage === 2
        ? 'first contact'
        : beacon.stage === 1
          ? 'resonant'
          : 'charging';
      ui.beaconStage.className = 'beacon-stage' +
        (beacon.stage === 2 ? ' is-contact' : beacon.stage === 1 ? ' is-resonant' : '');
    }
    if (ui.beaconContrib) {
      const contribLabel = 'you +' + myContribution;
      if (ui.beaconContrib.textContent !== contribLabel) ui.beaconContrib.textContent = contribLabel;
    }
    if (ui.codexCount) ui.codexCount.textContent = codexCount + '/9';

    if (ui.objective) {
      const showObjective = welcomed;
      if (ui.objective.hidden === welcomed) ui.objective.hidden = !showObjective;
      if (showObjective) {
        const obj = currentObjective();
        if (obj.text !== objectiveText || obj.step !== objectiveStep) {
          objectiveText = obj.text;
          objectiveStep = obj.step;
          if (ui.objectiveKicker) ui.objectiveKicker.textContent = 'directive ' + obj.step + '/6';
          if (ui.objectiveBody) ui.objectiveBody.textContent = obj.text;
        }
      }
    }

    if (ui.reportOpenBtn) {
      ui.reportOpenBtn.disabled = !everWelcomed;
      ui.reportOpenBtn.classList.toggle('is-ready', codexCount > 0 || beacon.stage >= 2);
    }

    if (ui.scanReady) {
      const show = !!nearestScannable && !codexOpen && !reportOpen;
      ui.scanReady.hidden = !show;
      if (show && ui.scanReadyLabel) {
        ui.scanReadyLabel.textContent = now < scanReadyAt
          ? 'scan cooling'
          : SPECIES[nearestScannable.kind].name + ' in range';
      }
    }

    if (ui.scanCard) {
      if (scanCard.until && now > scanCard.until) {
        scanCard.until = 0;
        ui.scanCard.hidden = true;
        ui.scanCard.classList.remove('is-live');
      }
    }
    if (contactUntil && now > contactUntil) {
      contactUntil = 0;
      if (ui.contactBanner) {
        ui.contactBanner.hidden = true;
        ui.contactBanner.classList.remove('is-live');
      }
    }
    if (contactFlashUntil && now > contactFlashUntil) {
      contactFlashUntil = 0;
      if (ui.contactFlash) ui.contactFlash.classList.remove('is-live');
    }
    if (codexOpen && codexDirty) renderCodex();

    const label = connLabel();
    if (ui.connText) ui.connText.textContent = label;
    if (ui.overlayStatus) ui.overlayStatus.textContent = label;
    if (ui.linkBanner) ui.linkBanner.hidden = !(everWelcomed && !welcomed && connState === 'offline');

    if (me.hasPos && hotspot) {
      const rx = me.predX + me.offsetX;
      const ry = me.predY + me.offsetY;
      const dx = hotspot.x - rx;
      const dy = hotspot.y - ry;
      const dist = Math.hypot(dx, dy);
      if (ui.hotspotDist) {
        ui.hotspotDist.textContent = (dist >= 1000 ? (dist / 1000).toFixed(1) + 'k' : String(Math.round(dist))) + ' u';
      }
      if (ui.hotspotArrow) {
        const deg = Math.atan2(dx, -dy) * 180 / Math.PI;
        ui.hotspotArrow.style.transform = 'rotate(' + deg.toFixed(1) + 'deg)';
      }
    }

    debugAcc += 0.1;
    if (debugAcc >= 0.15) {
      debugAcc = 0;
      updateDebug();
    }
  }

  // ---- main loop ----------------------------------------------------------

  let lastFrameTimestamp = nowMs();

  function frame(now) {
    window.requestAnimationFrame(frame);

    const frameMs = now - lastFrameTimestamp;
    lastFrameTimestamp = now;
    if (frameMs > 0 && frameMs <= 250) {
      frameRing[frameCursor] = frameMs;
      frameCursor = (frameCursor + 1) % FRAME_RING;
      if (frameFilled < FRAME_RING) frameFilled++;
      if (frameMs > 25) longFrames++;
    }

    let dt = frameMs / 1000;
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.1) dt = 0.1;

    fpsAcc += dt;
    fpsFrames++;
    if (fpsAcc >= 0.5) {
      fps = fpsFrames / fpsAcc;
      fpsAcc = 0;
      fpsFrames = 0;
    }

    drainFrames(now);
    decayOffset(dt);
    updateCamera(dt);
    updateCreatures(now, dt);
    spawnTrail(dt);
    updateParticles(dt);
    pruneRemotes(dt, now);
    if (scalePending) applyRenderScale();
    draw(now);
    updateHud(now, dt);

    perfAcc += dt;
    if (perfAcc >= 1) {
      perfAcc = 0;
      updatePerf();
    }
  }

  // ---- boot ---------------------------------------------------------------

  resize();
  window.addEventListener('resize', resize);

  if (contacted && document.body) document.body.classList.add('contacted');
  buildCodexCells();
  recomputeCodexCount();
  renderCodex();

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  bindTouchControls();
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) releaseAll();
  });

  if (ui.soundToggle) {
    ui.soundToggle.addEventListener('click', function (e) {
      toggleSound();
      if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur();
    });
  }
  syncSoundUI();
  if (ui.reportOpenBtn) {
    ui.reportOpenBtn.addEventListener('click', function (e) {
      setReportOpen(true);
      if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur();
    });
  }
  if (ui.reportClose) {
    ui.reportClose.addEventListener('click', function () {
      setReportOpen(false);
    });
  }
  if (ui.reportDownload) {
    ui.reportDownload.addEventListener('click', downloadReport);
  }
  if (ui.reportCopy) {
    ui.reportCopy.addEventListener('click', copyReportSummary);
  }

  if (ui.callsign) ui.callsign.textContent = callsign;
  updateConnUI();

  window.setInterval(inputTick, MOVE_EVERY_MS);
  window.requestAnimationFrame(frame);

  // Let the landing page paint before the first socket attempt.
  window.requestAnimationFrame(function () {
    window.requestAnimationFrame(function () {
      window.setTimeout(connect, 250);
    });
  });
})();
