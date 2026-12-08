// Shared micro-motion components for Zero mods:
// 1) DotLoaderView: 10 Quix-inspired procedural 3D point-cloud loaders with
//    per-agent auto-mapping and click-to-cycle presets.
// 2) StatusCapsuleView: MetalForge-inspired LED 5x5 dot-matrix status capsule
//    with wave-illuminated letter-by-letter typography.
// Both run inside retained GPUI View entities so 20-24fps updates never
// re-render their parent view, and read 100% live theme() colors.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { palette } from "./zero-theme.js";
import { gradientLayer, motionOn, withAlpha } from "./zero-kit.js";

const TAU = Math.PI * 2;
const LOADER_STORAGE_KEY = "zero.dotLoader.preset";
const CAPSULE_STORAGE_KEY = "zero.capsule.pattern";
const FRAME_MS = 66; // ~15 fps while active
const IDLE_MS = 250; // at rest: only watch for state changes from the parent
const PERIOD_MS = 3400;

/** Keep one interval per view, switching between frame and idle cadence so a
 *  resting loader wakes JS 4x a second instead of ~22x. */
function retime(view, cx, ms, tick) {
  if (view.timer && view.tickMs === ms) return;
  if (view.timer) try { view.timer.cancel(); } catch {}
  view.tickMs = ms;
  view.timer = cx?.timer?.every ? cx.timer.every(ms, tick) : null;
}

function fibSphere(count) {
  return Array.from({ length: count }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.39996323;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });
}

function hash01(i, seed = 0) {
  const n = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function rotY([x, y, z], a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [x * c + z * s, y, -x * s + z * c];
}

function rotX([x, y, z], a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [x, y * c - z * s, y * s + z * c];
}

function rotZ([x, y, z], a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [x * c - y * s, x * s + y * c, z];
}

const SPHERE_52 = fibSphere(52);
const SPHERE_22 = fibSphere(22);
const CORE_10 = fibSphere(10);
const CORE_18 = fibSphere(18);
const CUBE_FULL = (() => {
  const pts = [];
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      for (let z = 0; z < 4; z++) {
        const edges = (x === 0 || x === 3 ? 1 : 0) + (y === 0 || y === 3 ? 1 : 0) + (z === 0 || z === 3 ? 1 : 0);
        if (edges >= 2) pts.push([((x / 3) * 2 - 1) * 0.66, ((y / 3) * 2 - 1) * 0.66, ((z / 3) * 2 - 1) * 0.66]);
      }
    }
  }
  return pts;
})();
const CUBE_MINI = (() => {
  const pts = [];
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < 3; y++) {
      for (let z = 0; z < 3; z++) {
        const edges = (x === 0 || x === 2 ? 1 : 0) + (y === 0 || y === 2 ? 1 : 0) + (z === 0 || z === 2 ? 1 : 0);
        if (edges >= 2) pts.push([(x - 1) * 0.66, (y - 1) * 0.66, (z - 1) * 0.66]);
      }
    }
  }
  return pts;
})();

export const DOT_LOADER_PRESETS = [
  {
    id: "syncing",
    name: "Syncing",
    hint: "3D scanning globe",
    dots(t, mini = false) {
      const pts = mini ? SPHERE_22 : SPHERE_52;
      return pts.map((pt) => {
        const p = rotX(rotY(pt, -t * TAU * 0.5), 0.34);
        const angle = Math.atan2(pt[2], pt[0]);
        const lit = Math.cos(angle - t * TAU * 2) > 0.5;
        return { p, accent: lit, a: lit ? 1.25 : 0.9, s: lit ? 1.18 : 0.96 };
      });
    },
  },
  {
    id: "loading",
    name: "Loading",
    hint: "3D atomic orbital",
    dots(t, mini = false) {
      const out = [];
      const perRing = mini ? 8 : 16;
      for (let ring = 0; ring < 3; ring++) {
        const dir = ring % 2 ? -1 : 1;
        for (let i = 0; i < perRing; i++) {
          const frac = i / perRing;
          const a = frac * TAU + t * TAU * dir * 0.65;
          const tail = ((frac - t * 0.65 * dir) % 1 + 1) % 1;
          const head = (1 - tail) ** 2.6;
          out.push({
            p: rotZ(rotX([Math.cos(a) * 0.86, 0, Math.sin(a) * 0.86], 1.12), (ring * TAU) / 3),
            accent: head > 0.56,
            a: 0.42 + head * 0.9,
            s: 0.82 + head * 0.5,
          });
        }
      }
      const core = mini ? [[0, 0, 0]] : CORE_10;
      for (const pt of core) {
        out.push({ p: [pt[0] * 0.2, pt[1] * 0.2, pt[2] * 0.2], accent: true, a: 1.25, s: mini ? 1.35 : 1.1 });
      }
      return out;
    },
  },
  {
    id: "compiling",
    name: "Compiling",
    hint: "3D double helix",
    dots(t, mini = false) {
      const out = [];
      const steps = mini ? 10 : 16;
      for (let i = 0; i < steps; i++) {
        const u = (i / (steps - 1)) * 2 - 1;
        const y = u * 0.88;
        const a = u * 3.1 + t * TAU * 0.6;
        out.push({ p: rotZ([Math.cos(a) * 0.58, y, Math.sin(a) * 0.58], 0.42), accent: false, a: 1.05, s: 1.04 });
        out.push({ p: rotZ([Math.cos(a + Math.PI) * 0.58, y, Math.sin(a + Math.PI) * 0.58], 0.42), accent: true, a: 1.15, s: 1.08 });
        if (!mini && i % 3 === 1) {
          for (const f of [-0.45, 0, 0.45]) {
            out.push({ p: rotZ([Math.cos(a) * 0.58 * f, y, Math.sin(a) * 0.58 * f], 0.42), accent: false, a: 0.48, s: 0.72 });
          }
        }
      }
      return out;
    },
  },
  {
    id: "analyzing",
    name: "Analyzing",
    hint: "3D wireframe dot cube",
    dots(t, mini = false) {
      const rx = 0.52 + Math.sin(t * TAU) * 0.16;
      const ry = t * TAU * 0.35 + 0.55;
      const pts = mini ? CUBE_MINI : CUBE_FULL;
      return pts.map((pt, i) => ({
        p: rotX(rotY(pt, ry), rx),
        accent: i % 5 === 0,
        a: 1,
        s: i % 5 === 0 ? 1.12 : 0.95,
      }));
    },
  },
  {
    id: "searching",
    name: "Searching",
    hint: "3D radar scan sphere",
    dots(t, mini = false) {
      const bandY = Math.cos(t * TAU) * 0.78;
      const pts = mini ? SPHERE_22 : SPHERE_52;
      return pts.map((pt) => {
        const p = rotX(rotY(pt, t * TAU * 0.5), 0.28);
        const pulse = Math.exp(-((pt[1] - bandY) ** 2) / 0.05);
        return { p, accent: pulse > 0.45, a: 0.42 + pulse * 0.95, s: 0.82 + pulse * 0.5 };
      });
    },
  },
  {
    id: "thinking",
    name: "Thinking",
    hint: "3D Fibonacci sphere",
    dots(t, mini = false) {
      const pts = mini ? SPHERE_22 : SPHERE_52;
      return pts.map((pt, i) => ({
        p: rotX(rotY(pt, t * TAU * 0.5), 0.38),
        accent: i % 7 === 0,
        a: 1,
        s: i % 7 === 0 ? 1.1 : 0.96,
      }));
    },
  },
  {
    id: "processing",
    name: "Processing",
    hint: "3D rippling pulse sphere",
    dots(t, mini = false) {
      const pts = mini ? SPHERE_22 : SPHERE_52;
      return pts.map((pt) => {
        const wave = Math.sin(pt[1] * 6 - t * TAU * 2);
        const r = 0.84 + wave * 0.12;
        return {
          p: rotX(rotY([pt[0] * r, pt[1] * r, pt[2] * r], t * TAU * 0.5), 0.4),
          accent: wave > 0.55,
          a: 0.65 + wave * 0.35,
          s: 0.9 + Math.max(0, wave) * 0.28,
        };
      });
    },
  },
  {
    id: "connecting",
    name: "Connecting",
    hint: "3D twin-node data bridge",
    dots(t, mini = false) {
      const out = [];
      const sphere = mini ? CORE_10 : CORE_18;
      for (const offset of [-0.6, 0.6]) {
        for (const pt of sphere) {
          const r = rotY(pt, t * TAU * 0.5);
          out.push({ p: rotX([r[0] * 0.32 + offset, r[1] * 0.32, r[2] * 0.32], 0.25), accent: false, a: 0.92, s: 0.92 });
        }
      }
      const bridgeCount = mini ? 7 : 12;
      for (let i = 0; i < bridgeCount; i++) {
        const frac = i / (bridgeCount - 1);
        const x = -0.3 + frac * 0.6;
        const lit = Math.abs((t * 1.5) % 1 - frac) < 0.12 || Math.abs((t * 1.5 + 0.5) % 1 - frac) < 0.12;
        out.push({ p: [x, 0, 0], accent: lit, a: lit ? 1.3 : 0.42, s: lit ? 1.3 : 0.82 });
      }
      return out;
    },
  },
  {
    id: "uploading",
    name: "Uploading",
    hint: "3D vortex stream",
    dots(t, mini = false) {
      const out = [];
      const ringN = mini ? 14 : 26;
      for (let i = 0; i < ringN; i++) {
        const a = (i / ringN) * TAU;
        const p = rotX([Math.cos(a) * 0.76, 0, Math.sin(a) * 0.76], 0.36);
        out.push({ p: [p[0], p[1] + 0.45, p[2]], accent: false, a: 0.78, s: 0.9 });
      }
      const streamN = mini ? 12 : 24;
      for (let i = 0; i < streamN; i++) {
        const r = (t * 1.8 + hash01(i)) % 1;
        const a = hash01(i, 1) * TAU;
        const rad = hash01(i, 2) * 0.56;
        out.push({
          p: [Math.cos(a) * rad * (1 - r * 0.5), 0.48 - r * 1.35, Math.sin(a) * rad * 0.4],
          accent: r > 0.35 && r < 0.78,
          a: Math.sin(r * Math.PI) * 1.25,
          s: 1.05,
        });
      }
      return out;
    },
  },
  {
    id: "reasoning",
    name: "Reasoning",
    hint: "3D counter-rotating rings",
    dots(t, mini = false) {
      const out = [];
      const n1 = mini ? 12 : 24;
      const n2 = mini ? 10 : 20;
      for (let i = 0; i < n1; i++) {
        const a = (i / n1) * TAU + t * TAU * 0.7;
        const lead = Math.cos(a - t * TAU * 1.4) > 0.6;
        out.push({
          p: rotZ(rotX([Math.cos(a) * 0.84, 0, Math.sin(a) * 0.84], 0.62), 0.32),
          accent: lead,
          a: lead ? 1.25 : 0.85,
          s: lead ? 1.2 : 0.95,
        });
      }
      for (let i = 0; i < n2; i++) {
        const a = (i / n2) * TAU - t * TAU * 0.9;
        out.push({
          p: rotZ(rotX([Math.cos(a) * 0.54, 0, Math.sin(a) * 0.54], 1.15), -0.58),
          accent: i % 4 === 0,
          a: 0.95,
          s: 0.92,
        });
      }
      return out;
    },
  },
];

const PROGRAM_PRESET_MAP = {
  antigravity: "loading",
  agy: "loading",
  codex: "compiling",
  kiro: "analyzing",
  "kiro-cli": "analyzing",
  "kimi-code": "searching",
  kimi: "searching",
  claude: "syncing",
  "claude-code": "syncing",
};

export function presetIdForProgram(programKey) {
  const key = String(programKey ?? "").trim().toLowerCase();
  return PROGRAM_PRESET_MAP[key] ?? "syncing";
}

function presetById(id) {
  return DOT_LOADER_PRESETS.find((p) => p.id === id) ?? DOT_LOADER_PRESETS[0];
}

function readSavedLoaderPreset() {
  try {
    const id = localStorage.getItem(LOADER_STORAGE_KEY);
    if (!id || id === "auto") return null;
    return DOT_LOADER_PRESETS.some((p) => p.id === id) ? id : null;
  } catch {
    return null;
  }
}

export function projectDots(preset, t, size) {
  const mini = size <= 18;
  const half = size / 2;
  const radius = size * (mini ? 0.45 : 0.42);
  const cam = 2.65;
  const baseDot = mini ? Math.max(1.35, size * 0.115) : Math.max(1.5, size * 0.072);
  const raw = preset.dots(t, mini);
  const projected = raw.map((d) => {
    const [x, y, z] = d.p;
    const persp = cam / (cam - z);
    const depth = Math.max(0, Math.min(1, (z + 1) * 0.5));
    const dotSize = Math.max(1.15, Math.min(3.1, baseDot * (0.64 + depth * 0.5) * (d.s ?? 1)));
    const opacity = Math.max(0.16, Math.min(1, (0.22 + depth * 0.78) * (d.a ?? 1)));
    return {
      x: half + x * radius * persp - dotSize / 2,
      y: half - y * radius * persp - dotSize / 2,
      z,
      size: dotSize,
      opacity,
      accent: Boolean(d.accent),
    };
  });
  projected.sort((a, b) => a.z - b.z);
  return projected;
}

export class DotLoaderView extends View {
  init(props, cx) {
    this.state = props?.state ?? { active: false, status: "idle", visible: true, program: null };
    this.size = props?.size ?? 28;
    this.interactive = props?.interactive ?? (this.size >= 22);
    this.overrideId = this.interactive ? readSavedLoaderPreset() : null;
    this.phase = 0.14;
    this.lastTick = Date.now();
    this.previewUntil = 0;
    this.lastSig = this.state.sig ?? null;
    this.timer = null;
    retime(this, cx, FRAME_MS, (cx) => this.tick(cx));
  }

  tick(cx) {
    const now = Date.now();
    const sigChanged = this.state.sig !== this.lastSig;
    if (sigChanged) this.lastSig = this.state.sig;
    const running = (Boolean(this.state.active) || now < this.previewUntil) && (this.state.visible !== false) && motionOn();
    retime(this, cx, running ? FRAME_MS : IDLE_MS, (cx) => this.tick(cx));
    if (!running) {
      this.lastTick = now;
      if (sigChanged) cx.notify();
      return;
    }
    const dt = Math.min(120, Math.max(0, now - this.lastTick));
    this.lastTick = now;
    this.phase = (this.phase + dt / PERIOD_MS) % 1;
    cx.notify();
  }

  activePreset() {
    if (this.state.preset) return presetById(this.state.preset);
    if (this.overrideId) return presetById(this.overrideId);
    return presetById(presetIdForProgram(this.state.program));
  }

  cyclePreset(cx) {
    const cur = this.activePreset();
    const idx = DOT_LOADER_PRESETS.findIndex((p) => p.id === cur.id);
    const nextIdx = (idx + 1) % (DOT_LOADER_PRESETS.length + 1);
    if (nextIdx === DOT_LOADER_PRESETS.length) {
      // Final step returns to per-agent auto mode
      this.overrideId = null;
      try { localStorage.setItem(LOADER_STORAGE_KEY, "auto"); } catch {}
    } else {
      this.overrideId = DOT_LOADER_PRESETS[nextIdx].id;
      try { localStorage.setItem(LOADER_STORAGE_KEY, this.overrideId); } catch {}
    }
    this.lastTick = Date.now();
    this.previewUntil = Date.now() + 2000;
    retime(this, cx, FRAME_MS, (cx) => this.tick(cx));
    cx.notify();
  }

  async close() {
    if (this.timer) try { this.timer.cancel(); } catch {}
    this.timer = null;
  }

  render() {
    const p = palette();
    const preset = this.activePreset();
    const active = Boolean(this.state.active);
    const previewing = Date.now() < this.previewUntil;
    const energized = active || previewing;
    const status = this.state.status ?? "idle";
    const accentColor = status === "blocked" ? p.blocked : status === "done" ? p.done : p.accent;
    const baseColor = energized ? p.text : p.muted;
    const dots = projectDots(preset, energized ? this.phase : 0.14, this.size);
    const modeTag = this.overrideId ? "Pinned" : "Auto per agent";

    const box = div()
      .id(`dot-loader-${this.size}-${preset.id}`)
      .relative()
      .size(this.size)
      .flex_none()
      .opacity(energized ? 1 : 0.62)
      .children(
        dots.map((d) =>
          div()
            .absolute()
            .left(d.x)
            .top(d.y)
            .size(d.size)
            .rounded_full()
            .bg(d.accent ? accentColor : baseColor)
            .opacity(d.opacity)
        )
      );

    if (!this.interactive) return box;
    return box
      .rounded(7)
      .cursor_pointer()
      .hover((s) => s.bg(p.hover))
      .tooltip(`${preset.name} · ${preset.hint} (${modeTag})\nClick to switch 3D dot loader (${DOT_LOADER_PRESETS.length} styles)`)
      .on_click((_e, cx) => this.cyclePreset(cx));
  }
}

// ---- MetalForge-inspired LED 5x5 Status Capsules ----

const CHECK_MASK = new Set([
  "0,2", "1,3", "2,4", "3,2", "4,1", "4,0",
]);

export const CAPSULE_PATTERNS = [
  {
    id: "wave",
    name: "Diagonal Wave",
    cell(x, y, t) {
      const v = Math.sin((x + y) * 0.85 - t * TAU * 2);
      return Math.max(0, (v + 1) * 0.5) ** 1.8;
    },
  },
  {
    id: "ripple",
    name: "Pulse Ripple",
    cell(x, y, t) {
      const d = Math.hypot(x - 2, y - 2);
      const v = Math.sin(d * 2.1 - t * TAU * 2);
      return Math.max(0, (v + 1) * 0.5) ** 2;
    },
  },
  {
    id: "orbit",
    name: "Perimeter Orbit",
    cell(x, y, t) {
      const dx = x - 2, dy = y - 2;
      if (dx === 0 && dy === 0) return 0.55 + 0.45 * Math.sin(t * TAU * 2);
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      if (dist !== 2) return 0.12;
      const ang = (Math.atan2(dy, dx) / TAU + 1) % 1;
      const diff = ((ang - t * 2) % 1 + 1) % 1;
      return Math.max(0.08, (1 - diff) ** 2.8);
    },
  },
  {
    id: "matrix",
    name: "Spark Matrix",
    cell(x, y, t) {
      const phase = hash01(x * 7 + y * 13, 3);
      const v = Math.sin((t * 2 + phase) * TAU);
      return Math.max(0, (v + 1) * 0.5) ** 2.4;
    },
  },
];

function readSavedCapsulePattern() {
  try {
    const id = localStorage.getItem(CAPSULE_STORAGE_KEY);
    const idx = CAPSULE_PATTERNS.findIndex((p) => p.id === id);
    return idx >= 0 ? idx : 0;
  } catch {
    return 0;
  }
}

export function evaluateLedMatrix(pattern, status, t) {
  const cells = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      let level = 0;
      if (status === "done") {
        level = CHECK_MASK.has(`${x},${y}`) ? 1 : 0.08;
      } else if (status === "blocked") {
        const d = Math.abs(x - 2) + Math.abs(y - 2);
        const pulse = 0.5 + 0.5 * Math.sin(t * TAU * 2.4);
        level = d === 2 ? 0.35 + 0.65 * pulse : d === 0 ? 1 : 0.08;
      } else if (status === "working") {
        level = pattern.cell(x, y, t);
      } else {
        // Calm idle emblem: soft centered 3x3 cross
        const d = Math.abs(x - 2) + Math.abs(y - 2);
        level = d === 0 ? 0.72 : d === 1 ? 0.28 : 0.06;
      }
      cells.push({ x, y, level: Math.max(0, Math.min(1, level)) });
    }
  }
  return cells;
}

export function waveLetterColors(word, t, active, baseColor, accentColor, brightColor) {
  const chars = Array.from(String(word ?? ""));
  if (!active || chars.length === 0) return chars.map((ch) => ({ ch, color: baseColor }));
  const wavePos = ((t * 1.65) % 1.6) - 0.3;
  return chars.map((ch, i) => {
    const pos = chars.length <= 1 ? 0.5 : i / (chars.length - 1);
    const dist = Math.abs(pos - wavePos);
    const k = Math.exp(-(dist * dist) / 0.055);
    const color = k > 0.65 ? brightColor : k > 0.25 ? accentColor : baseColor;
    return { ch, color };
  });
}

/** Merge adjacent letters that share a color into one `{ ch, color }` run. */
export function letterRuns(letters) {
  const runs = [];
  for (const item of letters) {
    const last = runs[runs.length - 1];
    if (last && last.color === item.color) last.ch += item.ch;
    else runs.push({ ch: item.ch, color: item.color });
  }
  return runs;
}

export class StatusCapsuleView extends View {
  init(props, cx) {
    this.state = props?.state ?? {
      status: "idle",
      label: "Idle",
      sub: "",
      visible: true,
      compact: false,
      tooltip: "",
      onClick: null,
    };
    this.patternIndex = readSavedCapsulePattern();
    this.phase = 0;
    this.lastTick = Date.now();
    this.lastSig = this.state.sig ?? null;
    this.timer = null;
    retime(this, cx, FRAME_MS, (cx) => this.tick(cx));
  }

  tick(cx) {
    const now = Date.now();
    const sigChanged = this.state.sig !== this.lastSig;
    if (sigChanged) this.lastSig = this.state.sig;
    const st = this.state.status ?? "idle";
    const running = (st === "working" || st === "blocked") && (this.state.visible !== false) && motionOn();
    retime(this, cx, running ? FRAME_MS : IDLE_MS, (cx) => this.tick(cx));
    if (!running) {
      this.lastTick = now;
      if (sigChanged) cx.notify();
      return;
    }
    const dt = Math.min(120, Math.max(0, now - this.lastTick));
    this.lastTick = now;
    this.phase = (this.phase + dt / PERIOD_MS) % 1;
    cx.notify();
  }

  cyclePattern(cx) {
    this.patternIndex = (this.patternIndex + 1) % CAPSULE_PATTERNS.length;
    try { localStorage.setItem(CAPSULE_STORAGE_KEY, CAPSULE_PATTERNS[this.patternIndex].id); } catch {}
    cx.notify();
  }

  async close() {
    if (this.timer) try { this.timer.cancel(); } catch {}
    this.timer = null;
  }

  render() {
    const p = palette();
    const st = this.state.status ?? "idle";
    const compact = Boolean(this.state.compact);
    const label = String(this.state.label ?? "Idle");
    const sub = this.state.sub ? String(this.state.sub) : "";
    const active = (st === "working" || st === "blocked") && motionOn();
    const tone = st === "blocked" ? p.blocked : st === "done" ? p.done : st === "working" ? p.accent : p.muted;
    const pattern = CAPSULE_PATTERNS[this.patternIndex] ?? CAPSULE_PATTERNS[0];
    const cells = evaluateLedMatrix(pattern, st, this.phase);

    const cellPx = compact ? 1.8 : 2.1;
    const gapPx = compact ? 0.9 : 1.1;
    const gridPx = Math.ceil(5 * cellPx + 4 * gapPx);
    const ledOff = withAlpha(p.track, "aa");
    const ledMid = withAlpha(tone, "88");
    const ledLit = st === "working" ? p.text : tone;

    const matrix = div()
      .relative()
      .size(gridPx)
      .flex_none()
      .children(
        cells.map((c) => {
          const col = c.level > 0.78 ? ledLit : c.level > 0.36 ? tone : c.level > 0.14 ? ledMid : ledOff;
          const op = c.level > 0.78 ? 1 : c.level > 0.36 ? 0.92 : c.level > 0.14 ? 0.65 : 0.35;
          return div()
            .absolute()
            .left(c.x * (cellPx + gapPx))
            .top(c.y * (cellPx + gapPx))
            .size(cellPx)
            .rounded_full()
            .bg(col)
            .opacity(op);
        })
      );

    const letters = waveLetterColors(
      label,
      this.phase,
      active,
      st === "idle" ? p.muted : tone,
      tone,
      p.text
    );

    const sheen = gradientLayer(withAlpha(p.text, "0e"), withAlpha("#000000", "14"), 180);
    const pillBg = st === "blocked"
      ? withAlpha(p.blocked, "18")
      : st === "working"
        ? withAlpha(p.accent, "16")
        : st === "done"
          ? withAlpha(p.done, "14")
          : withAlpha(p.inset, "cc");
    const pillBorder = st === "blocked"
      ? withAlpha(p.blocked, "66")
      : st === "working"
        ? withAlpha(p.accent, "58")
        : st === "done"
          ? withAlpha(p.done, "55")
          : withAlpha(p.line, "cc");

    const tip = this.state.tooltip || (
      this.state.onClick
        ? label
        : `${label} · LED Capsule (${pattern.name})\nClick to switch LED matrix style`
    );

    return h_flex()
      .id(`status-capsule-${compact ? "sm" : "md"}`)
      .relative()
      .overflow_hidden()
      .h(compact ? 20 : 24)
      .px(compact ? 7 : 8.5)
      .gap(compact ? 5.5 : 6.5)
      .rounded_full()
      .flex_none()
      .items_center()
      .bg(pillBg)
      .border(0.5)
      .border_color(pillBorder)
      .when(Boolean(sheen), (el) => el.child(sheen))
      .cursor_pointer()
      .hover((s) => s.bg(p.hover))
      .tooltip(tip)
      .on_click((e, cx) => {
        if (typeof this.state.onClick === "function") this.state.onClick(e, cx);
        else this.cyclePattern(cx);
      })
      .child(matrix)
      .child(
        h_flex()
          .items_center()
          .children(
            // Same-colored neighbours share one text run: fewer elements to
            // shape per frame, identical look.
            letterRuns(letters).map((item) =>
              div()
                .text_size(compact ? 10.5 : 11)
                .font_weight(st === "idle" ? 400 : 500)
                .line_height(1)
                .text_color(item.color)
                .child(item.ch)
            )
          )
      )
      .when(Boolean(sub), (el) =>
        el.child(
          div()
            .text_size(compact ? 10 : 10.5)
            .line_height(1)
            .text_color(p.dim)
            .child(sub)
        )
      );
  }
}
