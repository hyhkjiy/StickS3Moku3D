"use strict";

const BUNDLE_URL = "../assets/moku3d/moku3d.json";
const DEMO_INTERVAL_MS = 2800;

// Ordered Bayer 4x4 matrix for crisp pixel-art ground shadow & emissive glow halo
const BAYER4 = new Uint8Array([
   0,  8,  2, 10,
  12,  4, 14,  6,
   3, 11,  1,  9,
  15,  7, 13,  5,
]);

const packRgba = (r, g, b, a = 255) =>
  ((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// DOM bindings
const canvas = document.querySelector("#screen");
const ctx = canvas.getContext("2d", { alpha: false });
const deviceShell = document.querySelector("#device-shell");
const usbBadge = document.querySelector("#usb-badge");
const stateNameEl = document.querySelector("#state-name");
const poseReadoutEl = document.querySelector("#pose-readout");
const jellyReadoutEl = document.querySelector("#jelly-readout");
const fpsEl = document.querySelector("#fps");
const stateButtonsEl = document.querySelector("#state-buttons");
const errorBox = document.querySelector("#error");

const deviceButton = document.querySelector("#device-button");
const sideButton = document.querySelector("#side-button");
const btnShake = document.querySelector("#btn-shake");
const btnPoke = document.querySelector("#btn-poke");
const btnUsb = document.querySelector("#btn-usb");
const btnResetView = document.querySelector("#btn-reset-view");
const micBtn = document.querySelector("#mic-btn");

const yawSlider = document.querySelector("#yaw-slider");
const yawOut = document.querySelector("#yaw-out");
const pitchSlider = document.querySelector("#pitch-slider");
const pitchOut = document.querySelector("#pitch-out");
const tiltSlider = document.querySelector("#tilt-slider");
const tiltOut = document.querySelector("#tilt-out");
const explodeSlider = document.querySelector("#explode-slider");
const explodeOut = document.querySelector("#explode-out");
const voiceSlider = document.querySelector("#voice-slider");
const voiceOut = document.querySelector("#voice-out");

const upsideDownChk = document.querySelector("#upside-down");
const autoTurntableChk = document.querySelector("#auto-turntable");
const autoDemoChk = document.querySelector("#auto-demo");
const sfxToggleChk = document.querySelector("#sfx-toggle");

// Offscreen 1x art-pixel rasterizer buffers (135 x 240 native pixels)
const ART_W = 135;
const ART_H = 240;
const MODEL_SCALE = 3;
const FACE_SAMPLES = 6;

const artCanvas = document.createElement("canvas");
artCanvas.width = ART_W;
artCanvas.height = ART_H;
const artCtx = artCanvas.getContext("2d");
const artImg = artCtx.createImageData(ART_W, ART_H);
const buf32 = new Uint32Array(artImg.data.buffer);
const zBuf = new Float32Array(ART_W * ART_H);
const idBuf = new Uint8Array(ART_W * ART_H);
const emiBuf = new Uint8Array(ART_W * ART_H);

// Tiny crisp pixel glyph bitmaps for 3D floating 'Z' (SLEEPING)
const GLYPH_Z = [
  [1, 1, 1],
  [0, 0, 1],
  [0, 1, 0],
  [1, 1, 1],
];

let bundle = null;
const partsMap = new Map();
const facesMap = new Map();

// Pet state & runtime physics
const sim = {
  state: "idle",
  stateStartedAt: 0,
  lastActivityAt: 0,
  manualSleep: false,

  // Camera / IMU orientation
  yawDeg: 12,
  pitchDeg: 22,
  tiltDeg: 0,
  explode: 0,
  prevYawDeg: 12,

  // Volume-preserving 2-DOF jelly spring-damper physics
  squashZ: 1.0,
  velSquashZ: 0.0,
  shearX: 0.0,
  velShearX: 0.0,
  shearY: 0.0,
  velShearY: 0.0,

  // Vertical jump & upside-down ceiling slip physics
  jumpZ: 0.0,
  velJumpZ: 0.0,
  upsideDown: false,
  upsideDownHoldSec: 0.0,
  ceilingSlipped: false,

  // Articulated sub-part animation phases
  kbdReveal: 0.0,       // 0 -> 1 slice-bloom reveal for holo_kbd
  pawPressL: 0.0,       // Left paw typing depression
  pawPressR: 0.0,       // Right paw typing depression
  nextPawRight: false,
  activeKeyX: -1,       // Highlighted keycap on holo_kbd
  activeKeyFlash: 0.0,

  // Audio / Voice / USB power
  voiceLevel: 0.0,      // 0..1 smoothed microphone / simulated voice energy
  spaceListening: false,
  usbCharging: false,
  workingHoldUntil: 0,

  // Autonomous blink & eye tracking
  nextBlinkAt: 2400,
  blinkUntil: 0,
  gazeX: 0,
  gazeY: 0,

  // Particles: splashed ink droplets & USB energy motes
  droplets: [],
  energyMotes: [],

  // FPS & demo counters
  fpsSmoothed: 60,
  lastTickAt: 0,
  demoIndex: 0,
  nextDemoAt: 0,
  activeVoxels: 0,
};

// ============================================================================
// Procedural Web Audio "Liquid Ink Bubble" Synthesizer (zero audio asset files)
// ============================================================================
let audioCtx = null;

function ensureAudioCtx() {
  if (!sfxToggleChk.checked) return null;
  if (!audioCtx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (Ctor) audioCtx = new Ctor();
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playBubbleSfx(kind) {
  const ac = ensureAudioCtx();
  if (!ac) return;
  const now = ac.currentTime;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.connect(gain);
  gain.connect(ac.destination);

  if (kind === "bloop") {
    osc.type = "sine";
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.065);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.start(now);
    osc.stop(now + 0.08);
  } else if (kind === "key") {
    osc.type = "triangle";
    const pitch = 720 + Math.random() * 240;
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, now + 0.028);
    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.start(now);
    osc.stop(now + 0.035);
  } else if (kind === "happy") {
    osc.type = "sine";
    osc.frequency.setValueAtTime(380, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(960, now + 0.16);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.start(now);
    osc.stop(now + 0.19);
  } else if (kind === "angry") {
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.linearRampToValueAtTime(130, now + 0.14);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.start(now);
    osc.stop(now + 0.16);
  } else if (kind === "dizzy") {
    osc.type = "sine";
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.linearRampToValueAtTime(340, now + 0.11);
    osc.frequency.linearRampToValueAtTime(460, now + 0.22);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.start(now);
    osc.stop(now + 0.25);
  }
}

// ============================================================================
// Optional Real Computer Microphone Input (mirrors StickS3 ES8311 RMS + Crest)
// ============================================================================
let micStream = null;
let micAnalyser = null;
let micTimeBuf = null;
let prevMicRms = 0;
let lastMicTransientAt = 0;

async function toggleMicrophone() {
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    micAnalyser = null;
    micBtn.classList.remove("is-live");
    micBtn.textContent = "开启真机麦克风联动";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ac = ensureAudioCtx() || new (window.AudioContext || window.webkitAudioContext)();
    audioCtx = ac;
    const src = ac.createMediaStreamSource(stream);
    const analyser = ac.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    micStream = stream;
    micAnalyser = analyser;
    micTimeBuf = new Float32Array(analyser.fftSize);
    micBtn.classList.add("is-live");
    micBtn.textContent = "麦克风联动中 (点击关闭)";
    errorBox.textContent = "";
  } catch (err) {
    errorBox.textContent = `麦克风未授权或不可用：${err.message}`;
  }
}

function sampleLiveMicrophone(now) {
  if (!micAnalyser || !micTimeBuf) return;
  micAnalyser.getFloatTimeDomainData(micTimeBuf);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < micTimeBuf.length; i++) {
    const v = Math.abs(micTimeBuf[i]);
    sumSq += v * v;
    if (v > peak) peak = v;
  }
  const rms = Math.sqrt(sumSq / micTimeBuf.length);
  const crest = peak / Math.max(0.001, rms);
  const normLevel = clamp((rms - 0.012) * 7.5, 0, 1);

  voiceSlider.value = String(Math.round(normLevel * 100));
  voiceOut.textContent = `${Math.round(normLevel * 100)}%`;
  sim.voiceLevel = sim.voiceLevel * 0.65 + normLevel * 0.35;

  // Sharp mechanical keyboard transient vs sustained voice (same principle as StickS3 main.cpp!)
  if (rms > 0.03 && crest > 3.3 && rms > prevMicRms * 1.55 && now - lastMicTransientAt > 85) {
    lastMicTransientAt = now;
    triggerKeystroke("mic");
  } else if (normLevel > 0.22) {
    sim.lastActivityAt = now;
    if (sim.state === "sleeping") {
      setState("waking", now);
    } else if (sim.state === "idle") {
      setState("listening", now);
    }
  } else if (sim.state === "listening" && !sim.spaceListening && normLevel < 0.08 && now - sim.stateStartedAt > 900) {
    setState("idle", now);
  }
  prevMicRms = rms;
}

// ============================================================================
// Asset Decoding & Strip Integrity Gate (`sheet.width % count === 0`)
// ============================================================================
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("无法解码切片图像"));
    img.src = src;
  });
}

function extractImageData(img, samples = 1) {
  const c = document.createElement("canvas");
  c.width = img.width * samples;
  c.height = img.height * samples;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, c.width, c.height);
  return g.getImageData(0, 0, c.width, c.height).data;
}

async function decodePart(partMeta) {
  const [sImg, nImg, eImg] = await Promise.all([
    loadImage(partMeta.slicesUri),
    partMeta.normalsUri ? loadImage(partMeta.normalsUri) : Promise.resolve(null),
    partMeta.emissiveUri ? loadImage(partMeta.emissiveUri) : Promise.resolve(null),
  ]);

  const { w, l, h } = partMeta;
  // Sprite-stacking rule: validate strip dimensions at load time!
  if (sImg.width % h !== 0 || sImg.width / h !== w || sImg.height !== l) {
    throw new Error(
      `切片条带校验失败 [${partMeta.name}]：期望 ${w * h}×${l} (${h} 层)，实际 ${sImg.width}×${sImg.height}`,
    );
  }

  const sData = extractImageData(sImg);
  const nData = nImg ? extractImageData(nImg) : null;
  const eData = eImg ? extractImageData(eImg) : null;
  const sw = sImg.width;
  const total = w * l * h;
  const occ = new Uint8Array(total);
  const strideZ = w * l;

  for (let z = 0; z < h; z++) {
    const xOff = z * w;
    const zOff = z * strideZ;
    for (let y = 0; y < l; y++) {
      const rImg = y * sw + xOff;
      const rVol = zOff + y * w;
      for (let x = 0; x < w; x++) {
        if (sData[(rImg + x) * 4 + 3] > 127) occ[rVol + x] = 1;
      }
    }
  }

  // Keep only exposed shell voxels (hollow interior culling -> 3x faster software splatting!)
  let count = 0;
  const shell = new Uint8Array(total);
  for (let z = 0; z < h; z++) {
    const zOff = z * strideZ;
    for (let y = 0; y < l; y++) {
      const rOff = zOff + y * w;
      for (let x = 0; x < w; x++) {
        const idx = rOff + x;
        if (!occ[idx]) continue;
        if (
          x === 0 || x === w - 1 || y === 0 || y === l - 1 || z === 0 || z === h - 1 ||
          !occ[idx - 1] || !occ[idx + 1] || !occ[idx - w] || !occ[idx + w] ||
          !occ[idx - strideZ] || !occ[idx + strideZ]
        ) {
          shell[idx] = 1;
          count++;
        }
      }
    }
  }

  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const vz = new Float32Array(count);
  const vr = new Uint8Array(count);
  const vg = new Uint8Array(count);
  const vb = new Uint8Array(count);
  const vnx = new Float32Array(count);
  const vny = new Float32Array(count);
  const vnz = new Float32Array(count);
  const vemi = new Uint8Array(count);

  let k = 0;
  const [ox, oy, oz] = partMeta.offset;
  for (let z = 0; z < h; z++) {
    const xOff = z * w;
    const zOff = z * strideZ;
    for (let y = 0; y < l; y++) {
      const rImg = y * sw + xOff;
      const rVol = zOff + y * w;
      for (let x = 0; x < w; x++) {
        const idx = rVol + x;
        if (!shell[idx]) continue;
        const pi = (rImg + x) * 4;
        vx[k] = x + ox;
        vy[k] = y + oy;
        vz[k] = z + oz;
        vr[k] = sData[pi];
        vg[k] = sData[pi + 1];
        vb[k] = sData[pi + 2];
        if (nData) {
          vnx[k] = nData[pi] / 127.5 - 1.0;
          vny[k] = nData[pi + 1] / 127.5 - 1.0;
          vnz[k] = nData[pi + 2] / 127.5 - 1.0;
        } else {
          vnx[k] = 0;
          vny[k] = 0;
          vnz[k] = 1;
        }
        vemi[k] = eData && eData[pi + 3] > 127 ? 1 : 0;
        k++;
      }
    }
  }

  return {
    meta: partMeta,
    count,
    x: vx,
    y: vy,
    z: vz,
    r: vr,
    g: vg,
    b: vb,
    nx: vnx,
    ny: vny,
    nz: vnz,
    emi: vemi,
  };
}

function drawFace(faceMeta, name) {
  const canvas = document.createElement("canvas");
  const w = canvas.width = faceMeta.w * FACE_SAMPLES;
  const h = canvas.height = faceMeta.h * FACE_SAMPLES;
  const g = canvas.getContext("2d");
  g.scale(FACE_SAMPLES, FACE_SAMPLES);
  g.lineCap = g.lineJoin = "round";
  const cream = "#dcc8a6", ink = "#27222a";
  function oval(x, y, rx, ry, color) {
    g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    g.fillStyle = color; g.fill();
  }
  function arc(x, y, bend, width, color) {
    g.beginPath(); g.moveTo(x - 2.5, y);
    g.quadraticCurveTo(x, y + bend, x + 2.5, y);
    g.lineWidth = width; g.strokeStyle = color; g.stroke();
  }
  for (const x of [5.4, 16.2]) {
    if (["happy", "blink", "sleeping"].includes(name) || (name === "waking" && x > 11)) {
      arc(x, 7.2, name === "happy" ? -3 : name === "blink" ? 0 : 1.7, 0.95, cream);
      continue;
    }
    g.save();
    if (name === "angry" || name === "sleepy") {
      const slope = name === "angry" ? (x < 11 ? 1.1 : -1.1) : 0;
      g.beginPath(); g.moveTo(x-4, 6-slope); g.lineTo(x+4, 6+slope);
      g.lineTo(x+4, 12); g.lineTo(x-4, 12); g.closePath(); g.clip();
    }
    oval(x, 6.9, 2.85, 3.35, cream);
    const py = name === "listening" ? 6.35 : name === "working" ? 7.4 : 6.75;
    oval(x+0.1, py, 2.33, 2.63, ink);
    if (name === "dizzy") {
      g.beginPath();
      for (let i=0; i<=48; i++) {
        const angle=i/5, radius=0.2+i/34;
        g.lineTo(x+radius*Math.cos(angle), py+radius*Math.sin(angle));
      }
      g.strokeStyle=cream; g.lineWidth=0.45; g.stroke();
    } else oval(x-0.65, py-0.9, 0.58, 0.58, "#fff6de");
    g.restore();
    if (name === "working") {
      g.beginPath(); g.roundRect(x-3.7, 3, 7.4, 8, 1.4);
      g.strokeStyle="#8498a8"; g.lineWidth=0.65; g.stroke();
    }
  }
  if (name === "working") { g.fillStyle="#8498a8"; g.fillRect(9,6,3.6,0.65); }
  if (["happy","waking"].includes(name)) arc(10.8,10.5,2,0.65,"#bf867d");
  if (["dizzy","sleepy"].includes(name)) oval(10.8,11.4,0.8,name === "sleepy" ? 1.4 : 0.65,"#bf867d");
  const raw=g.getImageData(0,0,w,h).data;
  const pixels=new Uint32Array(w*h);
  for (let i=0;i<pixels.length;i++) {
    const j=i*4;
    if (raw[j+3]>100) pixels[i]=packRgba(raw[j],raw[j+1],raw[j+2]);
  }
  return { w, h, pixels };
}

// ============================================================================
// State Machine & Physical Impulses
// ============================================================================
function updateButtonSelection() {
  for (const btn of stateButtonsEl.querySelectorAll("button")) {
    btn.classList.toggle("active", btn.dataset.state === sim.state);
  }
}

function spawnInkDroplets(count, speedScale = 1.0) {
  for (let i = 0; i < count && sim.droplets.length < 10; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = (14 + Math.random() * 18) * speedScale;
    sim.droplets.push({
      x: Math.cos(ang) * 7,
      y: Math.sin(ang) * 7,
      z: 10 + Math.random() * 11,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      vz: 18 + Math.random() * 16,
      age: 0,
      returning: false,
    });
  }
}

function setState(nextState, now = performance.now()) {
  if (!bundle.animations[nextState]) return;
  const prevState = sim.state;
  sim.state = nextState;
  sim.stateStartedAt = now;

  const clip = bundle.animations[nextState];
  stateNameEl.textContent = `${nextState.toUpperCase()}`;
  canvas.classList.toggle("is-dimmed", nextState === "sleeping");
  updateButtonSelection();

  // State-entry physical impulses
  if (nextState === "happy") {
    sim.velSquashZ -= 1.8;
    sim.velJumpZ = 42;
    playBubbleSfx("happy");
  } else if (nextState === "angry") {
    sim.velSquashZ += 1.6;
    sim.velShearX += (Math.random() > 0.5 ? 1 : -1) * 2.8;
    playBubbleSfx("angry");
  } else if (nextState === "dizzy") {
    playBubbleSfx("dizzy");
  } else if (nextState === "waking") {
    sim.velSquashZ += 2.2;
    playBubbleSfx("happy");
  } else if (nextState === "sleeping" && prevState !== "sleeping") {
    sim.velSquashZ -= 0.9;
  }
}

function triggerShake(now = performance.now()) {
  sim.lastActivityAt = now;
  sim.velShearX += (Math.random() > 0.5 ? 1 : -1) * 4.6;
  sim.velShearY += (Math.random() - 0.5) * 3.4;
  sim.velSquashZ -= 2.1;
  spawnInkDroplets(4, 1.15);
  setState("angry", now);
}

function triggerPoke(now = performance.now()) {
  sim.lastActivityAt = now;
  sim.velSquashZ -= 2.8;
  sim.velShearX += (Math.random() - 0.5) * 2.4;
  playBubbleSfx("bloop");
  if (sim.state === "sleeping") {
    setState("waking", now);
  }
}

function triggerKeystroke(keyChar, now = performance.now()) {
  sim.lastActivityAt = now;
  sim.workingHoldUntil = now + 2200;
  if (sim.state !== "working") {
    setState("working", now);
  }
  // Alternate left & right paws pressing the holo-keyboard!
  if (sim.nextPawRight) {
    sim.pawPressR = 1.0;
  } else {
    sim.pawPressL = 1.0;
  }
  sim.nextPawRight = !sim.nextPawRight;

  // Deterministic or random keycap flash position across x = 8..27
  const code = keyChar && keyChar.length === 1 ? keyChar.charCodeAt(0) : Math.floor(Math.random() * 20);
  sim.activeKeyX = 8 + ((code * 7) % 19);
  sim.activeKeyFlash = 1.0;
  sim.velSquashZ -= 0.35;
  playBubbleSfx("key");
}

function toggleUsbFeed(now = performance.now()) {
  sim.usbCharging = !sim.usbCharging;
  usbBadge.classList.toggle("is-charging", sim.usbCharging);
  usbBadge.textContent = sim.usbCharging ? "USB ⚡ 充电中" : "BAT 86%";
  btnUsb.textContent = sim.usbCharging ? "拔出 USB" : "插入 USB 喂食";

  if (sim.usbCharging) {
    sim.lastActivityAt = now;
    for (let i = 0; i < 8; i++) {
      sim.energyMotes.push({
        x: (Math.random() - 0.5) * 18,
        y: 11 + Math.random() * 4,
        z: -6 - i * 2.5,
        speed: 22 + Math.random() * 10,
      });
    }
    setState("happy", now);
  }
}

// ============================================================================
// 60 FPS Continuous Soft-Body Jelly Physics Step
// ============================================================================
function stepPhysics(dt, now) {
  const st = sim.state;
  const elapsedMs = now - sim.stateStartedAt;
  const clip = bundle.animations[st];

  // State duration & auto-transitions
  if (!clip.loop && clip.durationMs > 0 && elapsedMs >= clip.durationMs) {
    if (clip.next) setState(clip.next, now);
  }
  if (st === "working" && sim.workingHoldUntil > 0 && now > sim.workingHoldUntil && !autoDemoChk.checked) {
    sim.workingHoldUntil = 0;
    setState("idle", now);
  }

  // Auto turntable
  if (autoTurntableChk.checked) {
    sim.yawDeg = ((sim.yawDeg + dt * 42 + 180) % 360) - 180;
    yawSlider.value = String(Math.round(sim.yawDeg));
    yawOut.textContent = `${Math.round(sim.yawDeg)}°`;
  }

  // Rotational inertia shear: turning Moku fast makes upper slices lag like real jelly!
  let yawDelta = sim.yawDeg - sim.prevYawDeg;
  if (yawDelta > 180) yawDelta -= 360;
  if (yawDelta < -180) yawDelta += 360;
  sim.prevYawDeg = sim.yawDeg;
  sim.velShearX -= clamp(yawDelta * 0.12, -3.2, 3.2);

  // Target vertical squash by state
  let targetSquash = 1.0 + Math.sin(now * 0.0034) * 0.035; // gentle idle breathing
  if (st === "sleeping") {
    targetSquash = 0.40 + Math.sin(now * 0.0018) * 0.02;
  } else if (st === "sleepy") {
    targetSquash = 0.85 + Math.sin(now * 0.0025) * 0.04;
  } else if (st === "angry") {
    targetSquash = 0.92 + Math.sin(now * 0.045) * 0.05;
  } else if (st === "waking") {
    const p = clamp(elapsedMs / 1300, 0, 1);
    targetSquash = p < 0.55 ? 1.18 : 1.0;
  } else if (st === "dizzy") {
    targetSquash = 0.90;
  }

  // Vertical jump physics (HAPPY bounce & upside-down ceiling slip!)
  if (sim.upsideDown) {
    sim.upsideDownHoldSec += dt;
    // Tremble while trying to cling to the floor before slipping
    if (sim.upsideDownHoldSec < 1.8) {
      sim.velShearX += Math.sin(now * 0.055) * 14 * dt;
    } else {
      // Lose grip and slide toward top edge of the StickS3 screen!
      if (!sim.ceilingSlipped) {
        sim.ceilingSlipped = true;
        setState("dizzy", now);
      }
      // Integrate here too: holding the device upside down must actually lift Moku.
      sim.velJumpZ += 85 * dt;
      sim.jumpZ += sim.velJumpZ * dt;
      if (sim.jumpZ > 24) {
        sim.jumpZ = 24;
        sim.velJumpZ = 0;
      }
    }
  } else {
    if (sim.ceilingSlipped) {
      sim.ceilingSlipped = false;
      sim.upsideDownHoldSec = 0;
    } else {
      sim.upsideDownHoldSec = Math.max(0, sim.upsideDownHoldSec - dt * 2);
    }

    if (sim.jumpZ > 0 || sim.velJumpZ > 0) {
      sim.velJumpZ -= 125 * dt; // gravity
      sim.jumpZ += sim.velJumpZ * dt;
      // Stretch while airborne
      targetSquash = clamp(1.0 + sim.velJumpZ * 0.0045, 0.85, 1.18);
      if (sim.jumpZ <= 0) {
        sim.jumpZ = 0;
        // Landing impact squish!
        if (sim.velJumpZ < -12) {
          sim.velSquashZ -= Math.min(2.6, Math.abs(sim.velJumpZ) * 0.052);
          playBubbleSfx("bloop");
          // Happy does a second smaller bounce
          if (st === "happy" && elapsedMs < 850) {
            sim.velJumpZ = 28;
          } else {
            sim.velJumpZ = 0;
          }
        } else {
          sim.velJumpZ = 0;
        }
      }
    }
  }

  // Spring-damper integration for vertical squashZ
  const kSpringZ = 150;
  const cDampZ = 11.5;
  const accZ = (targetSquash - sim.squashZ) * kSpringZ - sim.velSquashZ * cDampZ;
  sim.velSquashZ += accZ * dt;
  sim.squashZ = clamp(sim.squashZ + sim.velSquashZ * dt, 0.32, 1.38);

  // Gravity lateral tilt + dizzy wobble target shear
  const tiltTarget = Math.sin((sim.tiltDeg * Math.PI) / 180) * 0.34;
  const dizzyWobbleX = st === "dizzy" ? Math.cos(now * 0.0075) * 0.16 : 0;
  const dizzyWobbleY = st === "dizzy" ? Math.sin(now * 0.0075) * 0.12 : 0;
  const angryJitter = st === "angry" ? Math.sin(now * 0.065) * 0.08 : 0;

  const kShear = 120;
  const cShear = 9.2;
  sim.velShearX += ((tiltTarget + dizzyWobbleX + angryJitter - sim.shearX) * kShear - sim.velShearX * cShear) * dt;
  sim.velShearY += ((dizzyWobbleY - sim.shearY) * kShear - sim.velShearY * cShear) * dt;
  sim.shearX = clamp(sim.shearX + sim.velShearX * dt, -0.58, 0.58);
  sim.shearY = clamp(sim.shearY + sim.velShearY * dt, -0.45, 0.45);

  // Holo-keyboard slice-bloom reveal (sprite-stacking rule: smooth bottom-to-top bloom)
  const wantKbd = st === "working" ? 1.0 : 0.0;
  sim.kbdReveal = clamp(sim.kbdReveal + (wantKbd - sim.kbdReveal) * Math.min(1, dt * 10), 0, 1);

  // Paw typing spring decay
  sim.pawPressL = Math.max(0, sim.pawPressL - dt * 6.5);
  sim.pawPressR = Math.max(0, sim.pawPressR - dt * 6.5);
  sim.activeKeyFlash = Math.max(0, sim.activeKeyFlash - dt * 4.5);

  // Voice energy when holding Space or manual slider
  if (!micStream) {
    const sliderLevel = Number(voiceSlider.value) / 100;
    const spaceBoost = sim.spaceListening ? 0.55 + 0.25 * Math.sin(now * 0.015) : 0;
    sim.voiceLevel = sim.voiceLevel * 0.8 + Math.max(sliderLevel, spaceBoost) * 0.2;
  }

  // Autonomous eye blink every 2.5 - 4.8 seconds
  if (now >= sim.nextBlinkAt) {
    sim.blinkUntil = now + 130;
    sim.nextBlinkAt = now + 2400 + Math.random() * 2400;
  }

  // Update splashed ink droplets (bounce off 45x80 screen walls, then crawl back & merge!)
  for (let i = sim.droplets.length - 1; i >= 0; i--) {
    const d = sim.droplets[i];
    d.age += dt;
    if (d.age > 0.95) d.returning = true;

    if (!d.returning) {
      d.vz -= 90 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      if (d.z < 1.2) {
        d.z = 1.2;
        d.vz = Math.abs(d.vz) * 0.52;
        d.vx *= 0.78;
        d.vy *= 0.78;
      }
      if (Math.abs(d.x) > 19) {
        d.x = Math.sign(d.x) * 19;
        d.vx *= -0.7;
      }
      if (Math.abs(d.y) > 19) {
        d.y = Math.sign(d.y) * 19;
        d.vy *= -0.7;
      }
    } else {
      // Pull back into Moku's liquid body via surface tension
      d.x += (0 - d.x) * Math.min(1, dt * 6.5);
      d.y += (0 - d.y) * Math.min(1, dt * 6.5);
      d.z += (6 - d.z) * Math.min(1, dt * 6.5);
      if (Math.hypot(d.x, d.y) < 4.5) {
        sim.droplets.splice(i, 1);
        sim.velSquashZ += 0.48;
        playBubbleSfx("bloop");
      }
    }
  }

  // Update USB charging energy motes streaming up into the belly soul-flame
  if (sim.usbCharging && Math.random() < dt * 7 && sim.energyMotes.length < 12) {
    sim.energyMotes.push({
      x: (Math.random() - 0.5) * 16,
      y: 10 + Math.random() * 3,
      z: -8,
      speed: 24 + Math.random() * 10,
    });
  }
  for (let i = sim.energyMotes.length - 1; i >= 0; i--) {
    const m = sim.energyMotes[i];
    m.z += m.speed * dt;
    m.x += (0 - m.x) * Math.min(1, dt * 3.8);
    if (m.z >= 6.5) {
      sim.energyMotes.splice(i, 1);
    }
  }
}


/**
 * Front surface Y of the smooth-min metaball body at voxel-space (x, z).
 * Mirrors `_front_y` in tools/build_moku_3d.py so decals sit exactly on the ink surface.
 */
/** Bend factor applied to the jelly shear at height `z`. */
function vzPend(z) {
  return Math.pow(clamp(z / 32.0, 0, 1.35), 1.42);
}

// ============================================================================
// Shared-zBuf 3D Sprite-Stacking + Inverse-Mapped Decal Rasterizer (135x240 native LCD pixels)
// ============================================================================
function splatPoint3D(sx, sy, depth, packedCol, partId, isEmi, fillNeighbors = true) {
  const radius = fillNeighbors ? 2 : 1;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const distance = dx * dx + dy * dy;
      if (distance > radius * radius + 1) continue;
      const x = sx + dx, y = sy + dy;
      if (x < 1 || x >= ART_W - 1 || y < 1 || y >= ART_H - 1) continue;
      const idx = y * ART_W + x;
      const sampleDepth = depth - distance * 0.08;
      if (sampleDepth <= zBuf[idx]) continue;
      zBuf[idx] = sampleDepth;
      buf32[idx] = packedCol;
      idBuf[idx] = partId;
      emiBuf[idx] = isEmi;
    }
  }
}

function renderFrame(now) {
  const bgPacked = packRgba(5, 7, 11);
  buf32.fill(bgPacked);
  zBuf.fill(-1e9);
  idBuf.fill(0);
  emiBuf.fill(0);

  const st = sim.state;
  const [rcx, rcy] = bundle.center;

  // Camera projection basis
  const yaw = (sim.yawDeg * Math.PI) / 180;
  const pitch = (clamp(sim.pitchDeg, 6, 65) * Math.PI) / 180;
  const squash = Math.sin(pitch);
  const lift = Math.cos(pitch);
  const ct = Math.cos(yaw);
  const stSin = Math.sin(yaw);

  // Volume-conserving horizontal expansion: V = Z * X * Y = const => spreadXY = 1 / sqrt(squashZ)
  const squashZ = sim.squashZ;
  const spreadXY = 1.0 / Math.sqrt(Math.max(0.28, squashZ));
  const explodeGap = 1.0 + (sim.explode / 100) * 1.45;

  // Screen anchor (continuous float until final pixel rounding!)
  const cxScr = ART_W * 0.5 - 0.5;
  const cyScr = 60 * MODEL_SCALE;

  // Directional studio light in world space
  const lx = -0.52, ly = 0.48, lz = 0.70;

  // 1. Ground contact shadow (shrinks & fades as Moku jumps into the air)
  const shadowScale = spreadXY * clamp(1.0 - sim.jumpZ * 0.025, 0.38, 1.45);
  const shadowRx = 11.2 * MODEL_SCALE * shadowScale;
  const shadowRy = 9.8 * MODEL_SCALE * shadowScale * squash;
  const shCol = packRgba(2, 3, 5);
  const syCenter = cyScr + 1.2 * MODEL_SCALE;
  for (let sy = Math.max(1, Math.floor(syCenter - shadowRy)); sy <= Math.min(ART_H - 2, Math.ceil(syCenter + shadowRy)); sy++) {
    for (let sx = Math.max(1, Math.floor(cxScr - shadowRx)); sx <= Math.min(ART_W - 2, Math.ceil(cxScr + shadowRx)); sx++) {
      const nd2 = ((sx - cxScr) / Math.max(1, shadowRx)) ** 2 + ((sy - syCenter) / Math.max(1, shadowRy)) ** 2;
      if (nd2 <= 1.0) {
        const thresh = nd2 < 0.65 ? 14 : 7;
        if (BAYER4[(sy & 3) * 4 + (sx & 3)] < thresh) {
          buf32[sy * ART_W + sx] = shCol;
        }
      }
    }
  }

  // Determine visible sub-parts & soul-flame state
  const angryFlame = st === "angry";
  const flameActive = st !== "sleeping";
  const flameScale = 1.0 + sim.voiceLevel * 0.48 + (angryFlame ? 0.18 : 0) + Math.sin(now * 0.011) * 0.05;

  const activeParts = ["body", "ear_l", "ear_r"];
  if (st !== "sleeping") {
    activeParts.push("foot_l", "foot_r", "hand_l", "hand_r");
  }
  if (flameActive) {
    activeParts.push(angryFlame ? "flame_angry" : "flame_blue");
  }
  if (sim.kbdReveal > 0.02) {
    activeParts.push("holo_kbd");
  }

  let drawnVoxels = 0;

  // 2. Depth-buffered soft-body multi-part voxel splatting
  for (let pi = 0; pi < activeParts.length; pi++) {
    const pname = activeParts[pi];
    const part = partsMap.get(pname);
    if (!part) continue;
    const partId = pi + 1;
    const isFlame = pname === "flame_blue" || pname === "flame_angry";
    const isKbd = pname === "holo_kbd";

    // Holo-keyboard slice-bloom reveal frontier (extends past h + blendWidth so top layer reaches 1.0 cleanly!)
    const kbdH = part.meta.h;
    const blendW = 1.5;
    const revealFrontier = sim.kbdReveal * (kbdH + blendW);

    for (let i = 0; i < part.count; i++) {
      let vx = part.x[i] - rcx;
      let vy = part.y[i] - rcy;
      let vz = part.z[i];

      if (isKbd) {
        const localZ = vz - part.meta.offset[2];
        const bloom = clamp(revealFrontier - localZ, 0, 1);
        if (bloom <= 0.05) continue;
        vz = part.meta.offset[2] + localZ * bloom * explodeGap;
        // Hologram panel tilts up so the keycaps face the viewer at a low camera pitch.
        const pv = part.meta.pivot;
        const a = -0.58;
        const dyK = vy - pv[1];
        const dzK = vz - pv[2];
        vy = pv[1] + dyK * Math.cos(a) - dzK * Math.sin(a);
        vz = pv[2] + dyK * Math.sin(a) + dzK * Math.cos(a);
      } else {
        // Articulated sub-part motions
        if (pname === "ear_l" || pname === "ear_r") {
          const side = pname === "ear_l" ? -1 : 1;
          const dz = Math.max(0, vz - 33.4);
          // LISTENING radar right ear stretches tall & twitches toward voice!
          if (st === "listening" && pname === "ear_r") {
            const boost = 2.05 + sim.voiceLevel * 0.40;
            vz = 33.4 + dz * boost;
            vx += dz * (0.18 + Math.sin(now * 0.022) * 0.07);
          }
          // Upside-down hanging ears droop slightly outward
          if (sim.upsideDown) {
            vx += side * dz * 0.24;
            vz -= dz * 0.15;
          }
        } else if (pname === "hand_l" || pname === "hand_r") {
          const side = pname === "hand_l" ? -1 : 1;
          if (st === "happy" || st === "waking") {
            const wave = Math.sin(now * 0.016 + side) * 1.1;
            vx += side * 2.2;
            vz += 10.5 + wave;
            vy -= 2.4;
          } else if (st === "sleepy" && pname === "hand_l") {
            // Left paw rubs the tired eye!
            vx += 1.6 + Math.sin(now * 0.008) * 0.8;
            vz += 6.4;
            vy += 1.2;
          } else if (st === "working" || sim.kbdReveal > 0.3) {
            const press = pname === "hand_l" ? sim.pawPressL : sim.pawPressR;
            vy += 5.4 * sim.kbdReveal;
            vz -= (4.6 + press * 2.6) * sim.kbdReveal;
          }
        } else if ((pname === "foot_l" || pname === "foot_r") && sim.jumpZ > 0.5) {
          // Dangling little feet when jumping
          vz -= Math.min(1.6, sim.jumpZ * 0.18);
        } else if (isFlame) {
          // Live flickering & voice-reactive belly soul-flame
          const fz = Math.max(0, vz - 9.0);
          vz = 9.0 + fz * flameScale;
          vx *= 1.0 + sim.voiceLevel * 0.22;
          vx += Math.sin(now * 0.014 - fz * 0.55) * (fz * 0.14);
        }

        // Apply global soft-body jelly shear, organic wave & volume-conserving squash!
        const hNorm = clamp(vz / 32.0, 0, 1.35);
        const bend = Math.pow(hNorm, 1.42);
        const jellyRipple = Math.sin(now * 0.009 - vz * 0.26) * (Math.abs(sim.velShearX) * 0.045) * bend;

        vx = vx * spreadXY + (sim.shearX * 16.0) * bend + jellyRipple;
        vy = vy * spreadXY + (sim.shearY * 13.0) * bend;
        vz = vz * squashZ * explodeGap + sim.jumpZ;
      }

      const wx = ct * vx - stSin * vy;
      const wy = stSin * vx + ct * vy;
      const sx = Math.round(cxScr + wx * MODEL_SCALE);
      const sy = Math.round(cyScr + (wy * squash - vz * lift) * MODEL_SCALE);
      if (sx < 1 || sx >= ART_W - 1 || sy < 1 || sy >= ART_H - 1) continue;
      const depth = wy * lift + vz * squash;

      let cr = part.r[i];
      let cg = part.g[i];
      let cb = part.b[i];
      let isEmi = part.emi[i];

      // Flash individual holographic keycap when typing!
      if (isKbd && sim.activeKeyFlash > 0.05 && Math.abs(part.x[i] - sim.activeKeyX) <= 1.4 && part.z[i] >= 2) {
        cr = 235;
        cg = 252;
        cb = 255;
        isEmi = 1;
      }

      if (isEmi) {
        const pulse = 1.10 + sim.voiceLevel * 0.25;
        cr = Math.min(255, Math.round(cr * pulse + 10));
        cg = Math.min(255, Math.round(cg * pulse + 10));
        cb = Math.min(255, Math.round(cb * pulse + 10));
      } else {
        const wnx = ct * part.nx[i] - stSin * part.ny[i];
        const wny = stSin * part.nx[i] + ct * part.ny[i];
        const ndl = wnx * lx + wny * ly + part.nz[i] * lz;
        // Smooth 3-tone ramp: hard cel bands speckle at this voxel density.
        const shade = 0.86 + 0.30 * clamp(ndl * 0.5 + 0.5, 0, 1);
        cr = Math.round(cr * shade);
        cg = Math.round(cg * shade);
        cb = Math.round(cb * shade * 1.04);

        // Dynamic live bounce light cast by the belly soul-flame onto Moku's ink tummy
        if (flameActive && pname === "body") {
          const rawY = part.y[i] - rcy;
          const rawX = part.x[i] - rcx;
          const rawZ = part.z[i];
          if (rawY > 6.8 && rawZ >= 8 && rawZ <= 20 && Math.abs(rawX) < 6.4) {
            const atten =
              Math.max(0, 1.0 - Math.hypot(rawX / 6.4, (rawZ - 13.0) / 7.0)) *
              (0.52 + sim.voiceLevel * 0.35);
            if (angryFlame) {
              cr += Math.round(125 * atten);
              cg += Math.round(42 * atten);
            } else {
              cg += Math.round(48 * atten);
              cb += Math.round(115 * atten);
            }
          }
        }
        cr = clamp(cr, 0, 255);
        cg = clamp(cg, 0, 255);
        cb = clamp(cb, 0, 255);
      }

      splatPoint3D(sx, sy, depth, packRgba(cr, cg, cb), partId, isEmi, !isKbd);
      drawnVoxels++;
    }
  }
  sim.activeVoxels = drawnVoxels;

  // 3. Surface-hugging crisp facial decal: forward-splat every texel onto the real ellipsoid
  //    front (exported as bundle.bodyShape), so the face curves with the body and never floats.
  if (ct > -0.65) {
    let faceKey = st;
    if ((st === "idle" || st === "listening") && now < sim.blinkUntil) {
      faceKey = "blink";
    }
    const face = facesMap.get(faceKey) || facesMap.get("idle");
    if (face) {
      const fw = face.w;
      const fh = face.h;
      const uScale = bundle.facePlane.uScale;
      // vScale is measured in deformed space, so a flattened pancake needs a tighter step.
      const vScale = st === "sleeping" ? 0.50 : bundle.facePlane.vScale;
      const zTopRaw = st === "sleeping" ? bundle.facePlane.zTopSleeping : bundle.facePlane.zTop;
      const faceZTop = zTopRaw * squashZ * explodeGap + sim.jumpZ;

      // Wrap a continuous face around the cheeks. The old max(head, belly)
      // surface has a crease through the eyes wherever the two lobes meet.
      const radius = 12.4;
      for (let u = 0; u < fw; u++) {
        const angle = ((u - (fw - 1) * 0.5) * uScale / FACE_SAMPLES) / radius;
        const facing = Math.cos(yaw - angle);
        if (facing <= 0.10) continue;
        for (let v = 0; v < fh; v++) {
          const texel = face.pixels[v * fw + u];
          if (!texel) continue;
          const vz = faceZTop - ((v + 0.5) / FACE_SAMPLES - 0.5) * vScale;
          const lzRaw = (vz - sim.jumpZ) / (squashZ * explodeGap);
          const bend = vzPend(lzRaw);
          const vx = radius * Math.sin(angle) * spreadXY + sim.shearX * 16 * bend;
          const vy = (radius * Math.cos(angle) - 1.5) * spreadXY + sim.shearY * 13 * bend;
          const wx = ct * vx - stSin * vy;
          const wy = stSin * vx + ct * vy;
          const sx = Math.round(cxScr + wx * MODEL_SCALE);
          const sy = Math.round(cyScr + (wy * squash - vz * lift) * MODEL_SCALE);
          if (sx < 1 || sx >= ART_W - 1 || sy < 1 || sy >= ART_H - 1) continue;

          const depth = wy * lift + vz * squash + 0.9;
          const idx = sy * ART_W + sx;
          if (idBuf[idx] === 1 || idBuf[idx] === 99) {
            zBuf[idx] = Math.max(zBuf[idx], depth);
            buf32[idx] = texel;
            idBuf[idx] = 99;
          }
        }
      }
    }
  }

  // 4. 3D Space-Orbiting Special Effects (shared zBuf -> true front/back ear occlusion!)
  const projectAndSplatFx = (vx, vy, vz, packed, idTag = 90, emi = 1, thick = false) => {
    const wx = ct * vx - stSin * vy;
    const wy = stSin * vx + ct * vy;
    const sx = Math.round(cxScr + wx * MODEL_SCALE);
    const sy = Math.round(cyScr + (wy * squash - vz * lift) * MODEL_SCALE);
    const depth = wy * lift + vz * squash;
    splatPoint3D(sx, sy, depth, packed, idTag, emi, thick);
  };

  // 4a. DIZZY: True 3D orbiting halo ring + glowing cyan star orbiting around Moku's ears!
  if (st === "dizzy") {
    const ringZ = 28.5 * squashZ * explodeGap + sim.jumpZ;
    const ringR = 9.6;
    const starPhase = now * 0.0055;
    const ringCol = packRgba(48, 198, 255);
    const starCol = packRgba(215, 250, 255);

    for (let s = 0; s < 28; s++) {
      const a = (s / 28) * Math.PI * 2 + starPhase * 0.3;
      const rx = Math.cos(a) * ringR + sim.shearX * 11;
      const ry = Math.sin(a) * ringR;
      const rz = ringZ + Math.sin(a + 0.6) * 1.8;
      projectAndSplatFx(rx, ry, rz, ringCol, 91, 1, false);
    }
    // Orbiting bright 3D mini-planet on the ring
    const sx3 = Math.cos(starPhase) * ringR + sim.shearX * 11;
    const sy3 = Math.sin(starPhase) * ringR;
    const sz3 = ringZ + Math.sin(starPhase + 0.6) * 1.8;
    projectAndSplatFx(sx3, sy3, sz3, starCol, 92, 1, true);
  }

  // 4b. LISTENING: 3D cyan soundwave arcs radiating from the raised right radar ear
  if (st === "listening") {
    const waveCol1 = packRgba(68, 214, 255);
    const waveCol2 = packRgba(28, 148, 235);
    const earBaseZ = 33.0 * squashZ + sim.jumpZ;
    for (let w = 0; w < 2; w++) {
      const phase = ((now * 0.0022 + w * 0.5) % 1.0);
      const rad = 4.2 + phase * (5.2 + sim.voiceLevel * 3.4);
      const col = phase < 0.62 ? waveCol1 : waveCol2;
      // 4-degree steps plus neighbour fill keeps each arc a continuous 2px stroke.
      for (let aDeg = -38; aDeg <= 38; aDeg += 4) {
        const a = (aDeg * Math.PI) / 180;
        projectAndSplatFx(11.6 + Math.cos(a) * rad, 1.0, earBaseZ + Math.sin(a) * rad, col, 93, 1, true);
      }
    }
  }

  // 4c. SLEEPING: Floating 3D cyan pixel 'Z' spiralling gently upward
  if (st === "sleeping") {
    const zCol = packRgba(84, 214, 255);
    const p = (now * 0.00042) % 1.0;
    const baseX = 7.0 + Math.sin(p * Math.PI * 2.0) * 3.0;
    const baseZ = 13.0 + p * 20.0;
    for (let gy = 0; gy < GLYPH_Z.length; gy++) {
      for (let gx = 0; gx < GLYPH_Z[gy].length; gx++) {
        if (!GLYPH_Z[gy][gx]) continue;
        projectAndSplatFx(baseX + gx, 4.2, baseZ - gy, zCol, 94, 1, false);
      }
    }
  }

  // 4d. Splashed 3D liquid ink droplets
  const dropCol = packRgba(48, 58, 76);
  for (const d of sim.droplets) {
    projectAndSplatFx(d.x, d.y, d.z, dropCol, 88, 0, true);
  }

  // 4e. USB charging energy motes streaming into belly soul-flame
  const moteCol = packRgba(120, 236, 255);
  for (const m of sim.energyMotes) {
    projectAndSplatFx(m.x, m.y, m.z + sim.jumpZ, moteCol, 95, 1, false);
  }

  // 5. Single Crisp 1px Outer Silhouette Rim (excludes pure FX tags >= 90 so waves/halos stay clean!)
  const rimCol = packRgba(44, 56, 76);
  let halfWidth = 0;
  let top = ART_H, bottom = 0;
  for (let y = 1; y < ART_H - 1; y++) {
    const row = y * ART_W;
    for (let x = 1; x < ART_W - 1; x++) {
      const i = row + x;
      if (idBuf[i]) {
        halfWidth = Math.max(halfWidth, Math.abs(x - cxScr));
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      if (idBuf[i] === 0) {
        const nL = idBuf[i - 1], nR = idBuf[i + 1], nU = idBuf[i - ART_W], nD = idBuf[i + ART_W];
        if (
          (nL > 0 && nL < 90) ||
          (nR > 0 && nR < 90) ||
          (nU > 0 && nU < 90) ||
          (nD > 0 && nD < 90)
        ) {
          buf32[i] = rimCol;
        }
      }
    }
  }

  // 6. Ordered Bayer 4x4 Emissive Bloom Halo around soul-flame, holo-keyboard & 3D FX
  for (let y = 2; y < ART_H - 2; y++) {
    const row = y * ART_W;
    for (let x = 2; x < ART_W - 2; x++) {
      if (!emiBuf[row + x]) continue;
      const ec = buf32[row + x];
      const er = ec & 255;
      const eg = (ec >> 8) & 255;
      const eb = (ec >> 16) & 255;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        const bRow = (yy & 3) * 4;
        const rOff = yy * ART_W;
        for (let dx = -2; dx <= 2; dx++) {
          const d2 = dx * dx + dy * dy;
          if (d2 === 0 || d2 > 5) continue;
          const xx = x + dx;
          const idx = rOff + xx;
          if (idBuf[idx] !== 0) continue;
          if (BAYER4[bRow + (xx & 3)] < (d2 <= 2 ? 11 : 5)) {
            const dst = buf32[idx];
            const k = d2 <= 2 ? 0.34 : 0.16;
            buf32[idx] = packRgba(
              Math.min(255, Math.round((dst & 255) + er * k)),
              Math.min(255, Math.round(((dst >> 8) & 255) + eg * k)),
              Math.min(255, Math.round(((dst >> 16) & 255) + eb * k)),
            );
          }
        }
      }
    }
  }

  // 7. Present the native LCD raster with the existing camera framing
  artCtx.putImageData(artImg, 0, 0);
  // Frame the pet on the art grid, easing back for wide or airborne poses.
  const zoom = Math.max(1, Math.min(1.2, cxScr / (halfWidth + 2)));
  const viewW = ART_W / zoom, viewH = ART_H / zoom;
  const viewY = clamp((ART_H - viewH) / 2, Math.max(0, bottom + 2 - viewH), Math.max(0, top - 2));
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(artCanvas, (ART_W - viewW) / 2, viewY, viewW, viewH, 0, 0, ART_W, ART_H);

  // Update telemetry
  poseReadoutEl.textContent = `${Math.round(sim.yawDeg)}° / ${Math.round(sim.pitchDeg)}°`;
  jellyReadoutEl.textContent = `${squashZ.toFixed(2)} × ${spreadXY.toFixed(2)}`;
  fpsEl.textContent = `${Math.round(sim.fpsSmoothed)} FPS · ${sim.activeVoxels}v`;
}

// ============================================================================
// Main Loop & Interactive Controls (3D Orbit Drag, Rapid Shake, Buttons, Keys)
// ============================================================================
function tick(now) {
  const rawDt = sim.lastTickAt ? (now - sim.lastTickAt) / 1000 : 1 / 60;
  sim.lastTickAt = now;
  const dt = clamp(rawDt, 0.001, 0.05);
  sim.fpsSmoothed = sim.fpsSmoothed * 0.92 + (1 / Math.max(0.004, rawDt)) * 0.08;

  sampleLiveMicrophone(now);
  stepPhysics(dt, now);

  if (autoDemoChk.checked && now >= sim.nextDemoAt) {
    const states = Object.keys(bundle.animations);
    setState(states[sim.demoIndex % states.length], now);
    sim.demoIndex++;
    sim.nextDemoAt = now + DEMO_INTERVAL_MS;
  }

  renderFrame(now);
  requestAnimationFrame(tick);
}

function buildControls() {
  const states = Object.keys(bundle.animations);
  states.forEach((st, idx) => {
    const meta = bundle.animations[st];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.state = st;
    btn.innerHTML = `<span>${idx + 1}. ${st.toUpperCase()}</span><span class="state-sub">${meta.label || ""}</span>`;
    btn.addEventListener("click", () => setState(st));
    stateButtonsEl.append(btn);
  });

  yawSlider.addEventListener("input", () => {
    autoTurntableChk.checked = false;
    sim.yawDeg = Number(yawSlider.value);
    yawOut.textContent = `${sim.yawDeg}°`;
  });
  pitchSlider.addEventListener("input", () => {
    sim.pitchDeg = Number(pitchSlider.value);
    pitchOut.textContent = `${sim.pitchDeg}°`;
  });
  tiltSlider.addEventListener("input", () => {
    sim.tiltDeg = Number(tiltSlider.value);
    tiltOut.textContent = `${sim.tiltDeg}°`;
  });
  explodeSlider.addEventListener("input", () => {
    sim.explode = Number(explodeSlider.value);
    explodeOut.textContent = `${sim.explode}%`;
  });
  voiceSlider.addEventListener("input", () => {
    voiceOut.textContent = `${voiceSlider.value}%`;
  });

  upsideDownChk.addEventListener("change", () => {
    sim.upsideDown = upsideDownChk.checked;
    deviceShell.classList.toggle("is-upside-down", sim.upsideDown);
  });

  autoDemoChk.addEventListener("change", () => {
    sim.demoIndex = 0;
    sim.nextDemoAt = performance.now();
  });

  btnShake.addEventListener("click", () => triggerShake());
  btnPoke.addEventListener("click", () => triggerPoke());
  btnUsb.addEventListener("click", () => toggleUsbFeed());
  micBtn.addEventListener("click", () => toggleMicrophone());

  btnResetView.addEventListener("click", () => {
    autoTurntableChk.checked = false;
    upsideDownChk.checked = false;
    sim.upsideDown = false;
    deviceShell.classList.remove("is-upside-down");
    sim.yawDeg = 12;
    sim.pitchDeg = 22;
    sim.tiltDeg = 0;
    sim.explode = 0;
    yawSlider.value = "12"; yawOut.textContent = "12°";
    pitchSlider.value = "22"; pitchOut.textContent = "22°";
    tiltSlider.value = "0"; tiltOut.textContent = "0°";
    explodeSlider.value = "0"; explodeOut.textContent = "0%";
  });
}

function installInteractions() {
  // KEY1 (front blue button) = hold to LISTEN / wake
  const startKey1 = () => {
    deviceButton.classList.add("is-pressed");
    sim.spaceListening = true;
    if (sim.state === "sleeping") {
      setState("waking");
    } else {
      setState("listening");
    }
  };
  const stopKey1 = () => {
    deviceButton.classList.remove("is-pressed");
    sim.spaceListening = false;
    if (sim.state === "listening") setState("idle");
  };
  deviceButton.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    deviceButton.setPointerCapture(e.pointerId);
    startKey1();
  });
  deviceButton.addEventListener("pointerup", stopKey1);
  deviceButton.addEventListener("pointercancel", stopKey1);

  // KEY2 (side button) = click for HAPPY bounce, hold (>600ms) for SLEEPY -> SLEEPING
  let key2Timer = null;
  let key2Held = false;
  sideButton.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    sideButton.setPointerCapture(e.pointerId);
    sideButton.classList.add("is-pressed");
    key2Held = false;
    key2Timer = window.setTimeout(() => {
      key2Held = true;
      setState("sleepy");
    }, 600);
  });
  const endKey2 = () => {
    sideButton.classList.remove("is-pressed");
    if (key2Timer) {
      clearTimeout(key2Timer);
      key2Timer = null;
    }
    if (!key2Held) {
      setState("happy");
    }
  };
  sideButton.addEventListener("pointerup", endKey2);
  sideButton.addEventListener("pointercancel", endKey2);

  // Drag on 135x240 screen to orbit 3D Yaw/Pitch + detect rapid shake gesture!
  let drag = null;
  let lastMoveX = 0;
  let lastMoveT = 0;
  let shakeEnergy = 0;

  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    autoTurntableChk.checked = false;
    drag = { x: e.clientX, y: e.clientY, yaw: sim.yawDeg, pitch: sim.pitchDeg, moved: false };
    lastMoveX = e.clientX;
    lastMoveT = performance.now();
    shakeEnergy = 0;
  });

  canvas.addEventListener("pointermove", (e) => {
    // Subtle 3D eye-gaze tracking toward cursor even when hovering
    const rect = canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    sim.gazeX = clamp(nx, -1, 1);
    sim.gazeY = clamp(-ny, -1, 1);

    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;

    let nextYaw = ((drag.yaw + dx * 0.75 + 180) % 360 + 360) % 360 - 180;
    const nextPitch = clamp(drag.pitch + dy * 0.35, 6, 62);
    sim.yawDeg = nextYaw;
    sim.pitchDeg = nextPitch;
    yawSlider.value = String(Math.round(nextYaw));
    yawOut.textContent = `${Math.round(nextYaw)}°`;
    pitchSlider.value = String(Math.round(nextPitch));
    pitchOut.textContent = `${Math.round(nextPitch)}°`;

    // Detect rapid back-and-forth mouse shaking
    const now = performance.now();
    const dtMs = Math.max(4, now - lastMoveT);
    const vx = Math.abs(e.clientX - lastMoveX) / dtMs;
    if (vx > 2.2) {
      shakeEnergy += vx;
      if (shakeEnergy > 14) {
        shakeEnergy = 0;
        triggerShake(now);
      }
    } else {
      shakeEnergy *= 0.85;
    }
    lastMoveX = e.clientX;
    lastMoveT = now;
  });

  const endDrag = () => {
    if (drag && !drag.moved) {
      triggerPoke();
    }
    drag = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", () => {
    sim.gazeX = 0;
    sim.gazeY = 0;
  });

  // Keyboard shortcuts: 1-9 select state, Space = LISTENING, S = Shake, letters = WORKING keystroke!
  document.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement) return;

    if (e.code === "Space") {
      e.preventDefault();
      if (!e.repeat) startKey1();
      return;
    }

    const num = Number(e.key);
    const states = Object.keys(bundle.animations);
    if (!e.repeat && num >= 1 && num <= states.length) {
      setState(states[num - 1]);
      return;
    }

    if (!e.repeat && (e.key === "s" || e.key === "S") && e.shiftKey) {
      triggerShake();
      return;
    }

    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      triggerKeystroke(e.key);
    }
  });

  document.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      e.preventDefault();
      stopKey1();
    }
  });
}

async function loadBundle() {
  if (window.MOKU3D_BUNDLE) {
    return window.MOKU3D_BUNDLE;
  }
  const res = await fetch(BUNDLE_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function main() {
  try {
    bundle = await loadBundle();
    canvas.width = bundle.screen.width;
    canvas.height = bundle.screen.height;

    await Promise.all([
      ...bundle.parts.map(async (p) => {
        partsMap.set(p.name, await decodePart(p));
      }),
      ...Object.entries(bundle.faces).map(async ([name, meta]) => {
        facesMap.set(name, drawFace(meta, name));
      }),
    ]);

    buildControls();
    installInteractions();
    setState("idle");
    requestAnimationFrame(tick);
  } catch (err) {
    console.error(err);
    errorBox.textContent = `加载失败：${err.message}`;
  }
}

main();
