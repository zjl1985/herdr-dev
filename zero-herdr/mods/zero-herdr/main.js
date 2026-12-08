import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, closeOverlay, exec, focused, hc, home, layout, nextCommand, notify, openOverlay, panes, props as viewProps, run, settings, shared, setShared, spaces, theme, window as appWindow } from "herdr";
// C11: Z no longer calls setAgentOrder — the drawer owns traversal order.
import { effortProfile, folder, formatDuration, formatResetCountdown, formatResetTime, formatResetTooltip, normalizeModelName, normalizeServiceTier, parseCodexTerminalState, parseGitStatus, parseKimiUsage, quotaPace, speedOptionsForModel, speedProfile, taskTitle, cleanTitle, usagePercent } from "./data.js";
import { T, UI, MONO } from "./zero-tokens.js";
import { palette, statusInfo } from "./zero-theme.js";
import { closePanelSmooth, glassOn, gradientLayer, motionOn, openPanelSmooth, panelClosing, panelMotion, programIcon, trackPanelReveal, withAlpha } from "./zero-kit.js";
import { attemptSwitch, invalidateSwitch, noteCodexData, switchState } from "./switcher.js";
import { PICK_KEY, SWITCH_KEY, PICKER_KEY, CODEX_SPEED_KEY } from "./switch-shared.js";
import { cardMaterial } from "./material.js";
import { readKiroAccountUsage } from "./kiro-usage.js";
import { DotLoaderView } from "./dot-loader.js";
import { renderStatusRail } from "./status-rail.js";

// Resume immediately after a view has been out of use for this long.
const HIDDEN_AFTER = 60_000;
// C08/C09: cached quota data older than this renders as stale, not fresh.
const STALE_AFTER = 10 * 60_000;

const SESSION_ADAPTERS = ["codex", "kiro", "antigravity", "kimi-code"];
let sessionReadings = null;

function createReadings() {
  const readings = { channels: {}, busy: {}, seq: {}, views: 0, limits: null };
  try {
    const cached = JSON.parse(localStorage.getItem("kimi.limits") ?? "null");
    if (cached?.data?.fiveHour?.left != null || cached?.data?.weekly?.left != null) readings.limits = cached;
    else if (cached?.fiveHour?.left != null || cached?.weekly?.left != null) {
      readings.limits = { data: cached, readAt: null, account: null };
    }
  } catch {}
  return readings;
}

// Intl is unavailable in the mod shell; derive a UTC offset label from Date.
const TZ_LABEL = (() => {
  const minutes = -new Date().getTimezoneOffset();
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
})();

function programKey(lead) {
  const key = lead?.app ?? lead?.program?.key ?? null;
  if (key === "kiro-cli" || lead?.program?.key === "kiro") return "kiro";
  return key === "agy" || lead?.program?.key === "antigravity" ? "antigravity" : key;
}

function targetKey({ space, lead, pane }) {
  return JSON.stringify([space?.id, space?.machine, programKey(lead), lead?.address, pane?.cwd]);
}

function gitTargetKey({ space, pane }) {
  return JSON.stringify([space?.machine, pane?.cwd ?? space?.folder]);
}

/** C02: the panel only describes what the keyboard is actually on. Resolve
 *  the active space/tab, then match the focused agent — a focused shell or
 *  empty pane yields no lead instead of borrowing the first agent's quota. */
function activeTarget() {
  const spaceList = spaces();
  const space = spaceList.find((s) => s.active) ?? null;
  const tab = space?.tabs?.find((t) => t.active) ?? null;
  const foc = focused();
  const list = agents().filter((a) => a.space === space?.id && a.tab === tab?.id);
  let lead = null;
  if (foc?.agent) lead = list.find((a) => a.address === foc.agent) ?? null;
  if (!lead && foc?.pane) lead = list.find((a) => a.pane === foc.pane) ?? null;
  if (!lead && foc?.terminal) lead = list.find((a) => a.address === foc.terminal) ?? null;
  const pane = lead
    ? panes().find((p) => p.pane === lead.pane) ?? null
    : foc?.pane
      ? panes().find((p) => p.pane === foc.pane) ?? null
      : null;
  return { space, tab, lead, pane };
}

/** C08: bridge payloads -> read state. "Waiting for matching X" is empty (no
 *  session yet); anything else the bridge reports is an error. */
function classifyChannel(payload) {
  if (!payload) return { state: "error" };
  if (payload.error) {
    return /waiting for matching/i.test(payload.error)
      ? { state: "empty" }
      : { state: "error", message: payload.error };
  }
  return { state: "ready" };
}

/** True only when Herdr reports the window hidden/minimized/covered. */
function windowHidden() {
  try { return typeof appWindow === "function" && appWindow()?.visible === false; } catch { return false; }
}

/** The working-elapsed label. Ticks itself at 1Hz while it has a start time,
 *  so the status panel does not rebuild every card each second. */
class ElapsedView extends View {
  init(props, cx) {
    this.state = props?.state ?? { since: null, color: null, visible: false };
    this.text = null;
    this.timer = cx?.timer?.every ? cx.timer.every(1000, (cx) => {
      if (!this.state.since || this.state.visible === false || windowHidden()) return;
      if (formatDuration(Date.now() - this.state.since) !== this.text) cx.notify();
    }) : null;
  }

  async close() {
    if (this.timer) try { this.timer.cancel(); } catch {}
    this.timer = null;
  }

  render() {
    this.text = this.state.since ? formatDuration(Date.now() - this.state.since) : "";
    return div().font_family(MONO).text_size(10).text_color(this.state.color ?? palette().muted).child(this.text);
  }
}

export default class ZeroHerdr extends View {
  init(props, cx) {
    this.compact = Boolean(viewProps()?.compact ?? props?.compact);
    // Both presentations share the current target, cache and in-flight locks.
    this.readings = sessionReadings ??= createReadings();
    this.readings.views += 1;
    this.lastRender = Date.now();
    this.tasks = [];
    this.every(cx, 5000, (cx) => this.refreshSession(cx));
    this.every(cx, 60_000, (cx) => this.refreshLimits(cx));
    if (this.compact) return;

    this.pickerOverlay = null;
    this.pickSeq = null;
    this.switchWatchdog = null;
    this.switchRefresh = null;
    this.speedTrackWidth = 274;
    this.contextRulerWidth = 274;
    this.copied = null;
    this.copyTimer = null;
    this.loaderState = { active: false, status: "idle", visible: true, program: null, sig: null };
    this.dotLoader = typeof cx?.new === "function"
      ? cx.new(DotLoaderView, { state: this.loaderState, size: 28, interactive: true })
      : null;
    // Working elapsed lives in its own tiny view: the 1Hz tick repaints one
    // text run instead of rebuilding every card in the panel.
    this.elapsedState = { since: null, color: null, visible: false };
    this.elapsedView = typeof cx?.new === "function"
      ? cx.new(ElapsedView, { state: this.elapsedState })
      : null;
    this.every(cx, 2000, (cx) => this.refreshGit(cx));

    // E01: the picker mod wakes this loop via run("zero-herdr.pick"); the
    // payload rides shared(PICK_KEY). Only the current target is accepted.
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command !== "pick") continue;
        if (!this.visible()) continue;
        const pick = shared(PICK_KEY);
        if (!pick || pick.seq === this.pickSeq) continue;
        this.pickSeq = pick.seq;
        await this.runSwitch(pick, cx);
      }
    });
  }

  async runSwitch(pick, cx) {
    const { lead } = activeTarget();
    if (!lead || lead.address !== pick.address || programKey(lead) !== "codex") return;
    const identity = targetKey(activeTarget());
    await attemptSwitch(pick, () => targetKey(activeTarget()) === identity);
    if (switchState()?.state === "awaiting") {
      if (this.switchRefresh) try { this.switchRefresh.cancel(); } catch {}
      this.switchRefresh = cx.timer?.after?.(700, (cx) => {
        if (this.visible() && switchState()?.state === "awaiting" && switchState()?.seq === pick.seq) {
          this.refreshSession(cx);
        }
      }) ?? null;
      if (this.switchWatchdog) try { this.switchWatchdog.cancel(); } catch {}
      this.switchWatchdog = cx.timer?.after?.(10_000, () => {
        const current = switchState();
        if (current?.state === "awaiting" && current.seq === pick.seq) {
          invalidateSwitch("10 秒内未确认，保留原值；未自动重发。");
          cx.notify();
        }
      }) ?? null;
    }
    cx.notify();
  }

  selectSpeed(tierId, address, cx) {
    const sw = switchState();
    if (sw?.state === "sending" || sw?.state === "awaiting") return;
    const m = this.model();
    const codex = m.adapter === "codex" ? m.codex : null;
    if (!codex || !address) return;
    if (normalizeServiceTier(codex.serviceTier) === normalizeServiceTier(tierId)) return;
    if (this.pickerOverlay) {
      try { closeOverlay(this.pickerOverlay); } catch {}
      this.pickerOverlay = null;
    }
    setShared(SWITCH_KEY, null);
    const pick = { seq: Date.now(), kind: "speed", value: tierId, address };
    this.pickSeq = pick.seq;
    cx.spawn((cx) => this.runSwitch(pick, cx));
  }

  syncSharedSpeed(data, address) {
    let next = null;
    if (data && address && (data.serviceTier != null || data.model != null)) {
      const modelMeta = (data.models ?? []).find((mx) => mx.id === data.model) ?? null;
      const profile = speedProfile(data.serviceTier, modelMeta);
      next = {
        address,
        id: profile.id,
        label: profile.label,
        short: profile.short,
        badge: profile.badge,
        boosted: profile.boosted,
        colorKey: profile.colorKey,
        hint: profile.hint,
      };
    }
    const serialized = JSON.stringify(next);
    if (serialized === this.readings.sharedSpeedJson) return;
    // Avoid triggering global cross-mod re-renders when clearing an already empty key
    // (e.g. switching between Kiro, Antigravity, Kimi, or shell panes).
    if (next === null && shared(CODEX_SPEED_KEY) == null) {
      this.readings.sharedSpeedJson = serialized;
      return;
    }
    this.readings.sharedSpeedJson = serialized;
    setShared(CODEX_SPEED_KEY, next);
  }

  /** C10: tasks die with the view (hot reload, layout hide, tab close). */
  every(cx, ms, fn) {
    const task = cx.timer.every(ms, (cx) => {
      if (windowHidden()) return;
      if (this.visible()) fn(cx);
    });
    this.tasks.push(task);
  }

  visible() {
    const find = (node) => node?.id === "zero-herdr" ? node : (node?.children ?? []).map(find).find(Boolean);
    const panel = find(layout());
    return Boolean(panel && Boolean(panel.hidden) === this.compact);
  }

  notifyReading(cx) {
    const presenter = this.readings.presenter;
    const win = globalThis.window;
    if (presenter && presenter !== this && win?.refresh) win.refresh();
    else cx.notify();
  }

  copyValue(key, value, cx) {
    if (!value || !cx?.write_to_clipboard) return;
    cx.write_to_clipboard(String(value));
    this.copied = key;
    if (this.copyTimer) try { this.copyTimer.cancel(); } catch {}
    this.copyTimer = cx.timer?.after?.(1500, () => {
      if (this.copied === key) {
        this.copied = null;
        cx.notify();
      }
    }) ?? null;
    cx.notify();
  }

  toggleSidePanel(tabId, cx) {
    const find = (node, id) => node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean);
    const root = layout();
    const panel = find(root, "panel");
    const body = find(root, "panel-body");
    const isOpen = panel && !panel.hidden && body?.active === tabId;
    if (isOpen) {
      closePanelSmooth("panel", cx);
    } else {
      openPanelSmooth("panel", tabId);
    }
  }

  async close(_cx) {
    this.closed = true;
    if (!this.compact) {
      invalidateSwitch("状态面板已关闭，切换已取消。");
      this.syncSharedSpeed(null, null);
    }
    if (this.readings.presenter === this) this.readings.presenter = null;
    this.readings.views -= 1;
    if (!this.readings.views && sessionReadings === this.readings) sessionReadings = null;
    for (const task of [this.switchRefresh, this.switchWatchdog, this.copyTimer, ...this.tasks]) {
      if (task) try { task.cancel(); } catch {}
    }
    this.switchRefresh = null;
    this.switchWatchdog = null;
    this.copyTimer = null;
    if (this.dotLoader) try { this.dotLoader.release(); } catch {}
    if (this.elapsedView) try { this.elapsedView.release(); } catch {}
    this.dotLoader = null;
    this.elapsedView = null;
    this.tasks = [];
  }

  // ---- channel machinery (C03/C04/C06/C08) ----

  /** Bump the request counter; only the latest request for a channel may
   *  write, so late responses from A can never overwrite B. */
  seqStart(name) {
    this.readings.seq[name] = (this.readings.seq[name] ?? 0) + 1;
    return this.readings.seq[name];
  }

  seqCurrent(name, seq) {
    return !this.closed && seq === (this.readings.seq[name] ?? 0);
  }

  /** Merge a patch into a channel and notify only on a real change (C06). */
  setChannel(name, patch) {
    const prev = this.readings.channels[name] ?? { state: "idle", data: null, message: null, observedAt: null };
    const next = { ...prev, ...patch };
    const changed =
      next.state !== prev.state ||
      next.message !== prev.message ||
      JSON.stringify(next.data) !== JSON.stringify(prev.data);
    this.readings.channels[name] = next;
    return changed;
  }

  /** Shared body for one guarded read: in-flight lock, seq check, result
   *  classification. `read` resolves to a bridge payload or throws. */
  async guarded(name, read, { timeoutMs = 6000, cx = null, isCurrent = () => true } = {}) {
    if (this.readings.busy[name]) return;
    const seq = this.seqStart(name);
    this.readings.busy[name] = true;
    let notify = false;
    try {
      const payload = await this.withTimeout(read(), timeoutMs, cx);
      if (!this.seqCurrent(name, seq) || !isCurrent()) return;
      const verdict = classifyChannel(payload);
      notify = this.setChannel(name, {
        state: verdict.state,
        message: verdict.message ?? (payload?.error ?? null),
        data: verdict.state === "ready" ? payload : null,
        observedAt: verdict.state === "ready" ? Date.now() : null,
      });
      // Freshness/confirmation matters even when the payload is unchanged.
      return verdict.state === "ready" ? payload : null;
    } catch (error) {
      if (!this.seqCurrent(name, seq) || !isCurrent()) return;
      const message = error?.name === "TimeoutError" ? "Read timed out" : String(error?.message ?? error);
      notify = this.setChannel(name, { state: "error", message, data: null, observedAt: null });
    } finally {
      this.readings.busy[name] = false;
      if (notify) this.notifyReading(cx);
    }
  }

  /** hc() has no timeout of its own; race one so the in-flight lock always
   *  releases (C04). Uses the native timer (setTimeout/clearTimeout do not
   *  exist in the mod shell); the Task is cancelled once the race settles. */
  withTimeout(promise, ms, cx = null) {
    if (!cx?.timer) return promise;
    let cancel = null;
    const timeout = new Promise((_, reject) => {
      const task = cx.timer.after(ms, () => {
        const error = new Error("timeout");
        error.name = "TimeoutError";
        reject(error);
      });
      cancel = () => { try { task.cancel(); } catch {} };
    });
    return Promise.race([promise, timeout]).finally(cancel);
  }

  channel(name) {
    return this.readings.channels[name] ?? { state: "idle", data: null, message: null, observedAt: null };
  }

  /** True when the cached data exists but has passed its freshness window. */
  isStale(ch) {
    return Boolean(ch.data) && ch.observedAt != null && Date.now() - ch.observedAt > STALE_AFTER;
  }

  // ---- session adapters (C05: exactly one runs per tick) ----

  // Invalidate immediately on identity changes, even while a previous read
  // is busy. Keep its in-flight lock until it settles; never overlap reads.
  syncTarget(target) {
    const identity = targetKey(target);
    if (identity === this.readings.targetIdentity) return false;
    this.readings.targetIdentity = identity;
    const app = programKey(target.lead);
    this.readings.adapter = SESSION_ADAPTERS.includes(app) ? app : null;
    for (const name of ["codex", "kiro", "agy", "usage"]) {
      this.seqStart(name);
      this.setChannel(name, { state: "idle", data: null, message: null, observedAt: null });
    }
    this.readings.kiroCache = null;
    this.readings.codexLiveOverride = null;
    this.readings.codexLiveChecked = null;
    invalidateSwitch("目标已切换，切换已取消。");
    this.syncSharedSpeed(null, null);
    if (this.pickerOverlay) closeOverlay(this.pickerOverlay);
    this.pickerOverlay = null;
    return true;
  }

  async refreshSession(cx) {
    const target = activeTarget();
    const { space, lead, pane } = target;
    if (this.syncTarget(target)) cx.notify();
    const app = programKey(lead);
    if (!lead) return;
    if (space?.machine) {
      const name = { codex: "codex", kiro: "kiro", antigravity: "agy", "kimi-code": "usage" }[app];
      if (name && this.setChannel(name, { state: "unsupported", message: "Available on local terminals only", data: null, observedAt: null })) cx.notify();
      return;
    }
    if (app === "codex") await this.readCodex(space, lead, pane, cx);
    else if (app === "kiro") await this.readKiro(space, lead, pane, cx);
    else if (app === "antigravity") await this.readAgy(space, lead, pane, cx);
    else if (app === "kimi-code") await this.readUsage(space, lead, pane, cx);
  }

  async readSessionChannel(name, space, lead, pane, read, cx, timeoutMs = 6500) {
    const target = { space, lead, pane };
    if (this.syncTarget(target)) cx.notify();
    const identity = targetKey(target);
    if (this.channel(name).state === "idle" &&
        this.setChannel(name, { state: "loading" })) cx.notify();
    return this.guarded(name, read, {
      timeoutMs, cx,
      isCurrent: () => identity === this.readings.targetIdentity && identity === targetKey(activeTarget()),
    });
  }

  async readCodex(space, lead, pane, cx) {
    const identity = targetKey({ space, lead, pane });
    const payload = await this.readSessionChannel("codex", space, lead, pane, async () => {
      const data = await exec("node", [appHome() + "/mods/zero-herdr/codex-status.cjs", pane?.cwd ?? "", lead.title ?? ""], { timeout: 5000 }).then((r) => JSON.parse(r.stdout));
      if (!data || data.error) return data;
      if (!data.pendingSession) {
        if (identity === this.readings.targetIdentity) this.readings.codexLiveOverride = null;
        return data;
      }
      if (this.readings.codexLiveOverride?.identity === identity) {
        const live = this.readings.codexLiveOverride.live;
        return {
          ...data,
          model: live.model || data.model,
          effort: live.effort || data.effort,
          serviceTier: live.serviceTier || data.serviceTier,
        };
      }
      return data;
    }, cx);
    if (!payload) {
      if (identity === this.readings.targetIdentity && this.channel("codex").state !== "ready") {
        this.syncSharedSpeed(null, null);
      }
      return;
    }
    this.applyCodexPayload(payload, lead, cx);
    // Only read the live terminal screen once on first entry to a brand-new
    // session, or while actively confirming a switch — never on every 3s tick.
    const awaiting = switchState()?.state === "awaiting" && switchState()?.address === lead?.address;
    const needInitialLive = Boolean(payload.pendingSession && this.readings.codexLiveChecked !== identity);
    if ((awaiting || needInitialLive) && lead?.address) {
      this.readings.codexLiveChecked = identity;
      this.refineCodexFromTerminal(payload, lead, identity, cx);
    }
  }

  applyCodexPayload(payload, lead, cx) {
    this.syncSharedSpeed(payload, lead?.address);
    if (noteCodexData(payload, lead?.address)) {
      if (this.switchRefresh) try { this.switchRefresh.cancel(); } catch {}
      this.switchRefresh = null;
      if (this.switchWatchdog) try { this.switchWatchdog.cancel(); } catch {}
      this.switchWatchdog = null;
      cx.notify();
    }
  }

  async refineCodexFromTerminal(basePayload, lead, identity, cx) {
    if (this.readings.busy.codexLive) return;
    const seq = this.readings.seq.codex ?? 0;
    this.readings.busy.codexLive = true;
    try {
      const screen = (await this.withTimeout(hc(["read", lead.address, "--lines", "40"]), 900, cx))?.stdout ?? "";
      if (!this.seqCurrent("codex", seq) || identity !== this.readings.targetIdentity || identity !== targetKey(activeTarget())) return;
      const live = parseCodexTerminalState(screen, basePayload.models);
      if (!live) return;
      const prevLive = this.readings.codexLiveOverride?.identity === identity ? this.readings.codexLiveOverride.live : {};
      const mergedLive = {
        model: live.model || prevLive.model || null,
        effort: live.effort || prevLive.effort || null,
        serviceTier: live.serviceTier || prevLive.serviceTier || null,
      };
      if (basePayload.pendingSession) {
        this.readings.codexLiveOverride = { identity, live: mergedLive };
      }
      const merged = {
        ...basePayload,
        model: mergedLive.model || basePayload.model,
        effort: mergedLive.effort || basePayload.effort,
        serviceTier: mergedLive.serviceTier || basePayload.serviceTier,
      };
      const changed = this.setChannel("codex", {
        state: "ready",
        message: null,
        data: merged,
        observedAt: Date.now(),
      });
      this.applyCodexPayload(merged, lead, cx);
      if (changed) this.notifyReading(cx);
    } catch {
      // Optional refinement: never surface terminal read errors on top of valid config/rollout data.
    } finally {
      this.readings.busy.codexLive = false;
    }
  }

  async readKiro(space, lead, pane, cx) {
    const payload = await this.readSessionChannel("kiro", space, lead, pane, async () => {
      const [sessionResult, accountResult] = await Promise.allSettled([
        exec("node", [appHome() + "/mods/zero-herdr/kiro-status.cjs", pane?.cwd ?? "", lead.title ?? "", JSON.stringify(this.readings.kiroCache ?? null)], { timeout: 5000 }).then((r) => JSON.parse(r.stdout)),
        readKiroAccountUsage(exec, appHome(), this.readings.kiroAccountCache),
      ]);
      const session = sessionResult.status === 'fulfilled' ? sessionResult.value : { error: 'Kiro session data unavailable' };
      const account = accountResult.status === 'fulfilled' ? accountResult.value
        : { state: 'error', source: 'api', data: null, message: 'Kiro 额度读取失败，将自动重试' };
      // An empty/new session can still have a valid account credit balance.
      return { ...session, error: null, accountCredits: account };
    }, cx, 10_000);
    if (payload?.cache) this.readings.kiroCache = payload.cache;
    if (payload) this.readings.kiroAccountCache = payload.accountCredits;
  }

  async readAgy(space, lead, pane, cx) {
    await this.readSessionChannel("agy", space, lead, pane, () =>
      exec("node", [appHome() + "/mods/zero-herdr/agy-status.cjs", pane?.cwd ?? "", lead.title ?? ""], { timeout: 5000 }).then((r) => JSON.parse(r.stdout)), cx);
  }

  async readUsage(space, lead, pane, cx) {
    await this.readSessionChannel("usage", space, lead, pane, () =>
      hc(["read", lead.address, "--lines", "45"]).then((r) => {
        const usage = parseKimiUsage(r.stdout ?? "");
        if (!usage) throw new Error("No context line in Kimi terminal");
        return usage;
      }), cx, 4000);
  }

  // ---- independent channels ----

  async refreshGit(cx) {
    const { space, pane } = activeTarget();
    const cwd = pane?.cwd ?? space?.folder ?? null;
    const key = gitTargetKey({ space, pane });
    if (key !== this.gitKey) {
      this.gitKey = key;
      this.seqStart("git");
      if (this.setChannel("git", { state: "loading", data: null, message: null, observedAt: null })) cx.notify();
    }
    if (!cwd) return;
    if (this.readings.busy.git) return;
    const seq = this.seqStart("git");
    this.readings.busy.git = true;
    let changed = false;
    try {
      // C07: --no-optional-locks keeps polling from taking git's index locks.
      const result = await exec("git", ["--no-optional-locks", "status", "--porcelain=v2", "--branch"], { cwd, on: space?.machine, timeout: 5000 });
      if (!this.seqCurrent("git", seq) || key !== gitTargetKey(activeTarget())) return;
      if (result.code === 0) {
        changed = this.setChannel("git", { state: "ready", data: parseGitStatus(result.stdout), message: null, observedAt: Date.now() });
      } else {
        changed = this.setChannel("git", { state: "empty", data: null, message: "Not a git repository", observedAt: null });
      }
    } catch (error) {
      if (!this.seqCurrent("git", seq) || key !== gitTargetKey(activeTarget())) return;
      changed = this.setChannel("git", { state: "error", message: String(error?.message ?? error), data: null, observedAt: null });
    } finally {
      this.readings.busy.git = false;
      if (changed) cx.notify();
    }
  }

  /** C09: quota cache carries account identity; a mismatching account
   *  replaces it, and unknown ownership only ever shows as stale. */
  async refreshLimits(cx) {
    const { space, lead } = activeTarget();
    if (programKey(lead) !== "kimi-code" || space?.machine || this.readings.busy.limits) return;
    this.readings.busy.limits = true;
    let changed = false;
    try {
      const result = await exec("node", [appHome() + "/mods/zero-herdr/kimi-status.cjs"], { timeout: 10000 });
      const payload = JSON.parse(result.stdout);
      if (!payload.error) {
        const account = payload.account ?? null;
        const keepData = { fiveHour: payload.fiveHour, weekly: payload.weekly };
        const prev = this.readings.limits;
        this.readings.limits = { data: keepData, readAt: Date.now(), account };
        localStorage.setItem("kimi.limits", JSON.stringify(this.readings.limits));
        changed = JSON.stringify(prev) !== JSON.stringify(this.readings.limits);
      } else {
        changed = this.setChannel("limits", { state: "error", message: payload.error, data: null, observedAt: null });
      }
    } catch (error) {
      changed = this.setChannel("limits", { state: "error", message: String(error?.message ?? error), data: null, observedAt: null });
    } finally {
      this.readings.busy.limits = false;
      if (changed) this.notifyReading(cx);
    }
  }

  // ---- picker (kept as-is until E reworks the guard) ----

  // E04: the picker is a popup overlay, out of the right panel's flow.
  togglePicker(kind, address, cx) {
    const existing = shared(PICKER_KEY);
    if (this.pickerOverlay && existing?.overlay === this.pickerOverlay) {
      try { closeOverlay(this.pickerOverlay); } catch {}
      this.pickerOverlay = null;
      cx.notify();
      return;
    }
    const sw = switchState();
    if (sw?.state === "sending" || sw?.state === "awaiting") return;
    setShared(SWITCH_KEY, null);
    const m = this.model();
    const codex = m.adapter === "codex" ? m.codex : null;
    if (!codex) return;
    const options = kind === "model"
      ? (codex.models ?? []).map((mx) => ({ value: mx.id, label: mx.name, selected: mx.id === codex.model }))
      : (codex.models?.find((mx) => mx.id === codex.model)?.efforts ?? []).map((e) => ({ value: e, label: e, selected: e === codex.effort }));
    this.pickerOverlay = openOverlay({
      mod: "zero-picker",
      kind: "popup",
      at: "pointer",
      width: kind === "effort" ? 296 : 250,
      height: kind === "effort" ? 284 : Math.min(360, 60 + options.length * 30),
      props: { kind, address, options },
    });
    setShared(PICKER_KEY, { overlay: this.pickerOverlay, kind, address });
    cx.notify();
  }


  // ---- derived view model (visuals unchanged in C; D reworks these) ----

  model() {
    const target = activeTarget();
    this.syncTarget(target);
    const { space, tab, lead, pane } = target;
    const codexCh = this.channel("codex");
    const kiroCh = this.channel("kiro");
    const agyCh = this.channel("agy");
    const usageCh = this.channel("usage");
    const gitCh = this.gitKey === gitTargetKey(target) ? this.channel("git") : { state: "loading", data: null };
    const adapter = this.readings.adapter;
    const active =
      adapter === "codex" ? codexCh
      : adapter === "kiro" ? kiroCh
      : adapter === "antigravity" ? agyCh
      : adapter === "kimi-code" ? usageCh
      : null;
    const sessionError = active?.state === "error" ? active.message : null;
    const sessionUnsupported = active?.state === "unsupported";
    const sessionEmpty = active?.state === "empty";
    const sessionLoading = active?.state === "loading" || (active?.state === "idle" && Boolean(lead));
    const data = active?.data ?? {};
    const limitsData = !space?.machine ? this.readings.limits?.data ?? {} : {};
    const isKimi = adapter === "kimi-code";
    const context = data.context ?? (isKimi ? usageCh.data : null);
    const isKiro = adapter === "kiro";
    const weekly = isKiro ? null : data.weekly?.left ?? (isKimi ? limitsData.weekly?.left : null);
    const fiveHour = isKiro ? null : data.fiveHour?.left ?? (isKimi ? limitsData.fiveHour?.left : null);
    const fiveHourReset = isKiro ? null : data.fiveHour?.resetsAt ?? (isKimi ? limitsData.fiveHour?.resetsAt : null);
    const weeklyReset = isKiro ? null : data.weekly?.resetsAt ?? (isKimi ? limitsData.weekly?.resetsAt : null);
    const creditValue = data.creditUsage?.used ?? data.credits;
    const credits = creditValue != null && Number.isFinite(Number(creditValue)) && Number(creditValue) >= 0 ? Number(creditValue) : null;
    const quotaStale =
      (isKimi && this.readings.limits && (!this.readings.limits.account || this.readings.limits.readAt == null || Date.now() - this.readings.limits.readAt > STALE_AFTER)) ||
      this.isStale(active ?? {});
    const working = lead?.status === "working";
    return {
      space, tab, lead, pane,
      adapter, sessionError, sessionUnsupported, sessionEmpty, sessionLoading, quotaStale,
      codex: adapter === "codex" ? data : null,
      kiro: adapter === "kiro" ? data : null,
      agy: adapter === "antigravity" ? data : null,
      context, weekly, fiveHour, fiveHourReset, weeklyReset, credits, isKimi, isKiro,
      accountCredits: isKiro ? data.accountCredits : null,
      git: gitCh,
      working,
      gitKey: this.gitKey,
      cwd: data.cwd ?? pane?.cwd ?? space?.folder,
      title: data.title ?? taskTitle(lead, tab, space),
      programName: lead?.program?.name ?? (adapter === "antigravity" ? "Antigravity" : "Status"),
    };
  }


  // Context uses a position scale; quota keeps its original remaining dots.
  // Every color follows theme().
  render(cx) {
    const visible = this.visible();
    if (this.compact && !visible) return div();
    const gone = Date.now() - this.lastRender > HIDDEN_AFTER;
    this.lastRender = Date.now();
    const revealed = visible && this.readings.presenter !== this;
    if (revealed) this.readings.presenter = this;
    const targetChanged = this.syncTarget(activeTarget());
    if ((revealed || gone || targetChanged) && visible && cx?.spawn) {
      cx.spawn((cx) => this.refreshSession(cx));
      cx.spawn((cx) => this.refreshLimits(cx));
      if (!this.compact) cx.spawn((cx) => this.refreshGit(cx));
    }
    const p = palette(), m = this.model();
    if (this.compact) {
      const settled = trackPanelReveal(this, "status-rail", visible, cx);
      return renderStatusRail(m, p, settled);
    }
    const glass = glassOn();
    const material = cardMaterial(p, { glass });
    const { space, tab, lead, pane } = m;
    const list = agents().filter(a => a.space === space?.id);
    const info = statusInfo(lead?.status);
    const stateColor = lead ? p[info.key] : p.idle;
    const working = m.working;
    const elapsed = working && tab?.working_since ? formatDuration(Date.now() - tab.working_since) : null;
    if (this.elapsedState) {
      this.elapsedState.since = elapsed ? tab.working_since : null;
      this.elapsedState.color = p.muted;
      this.elapsedState.visible = visible;
    }
    const codex = m.codex;
    const isCodex = m.adapter === 'codex';
    const codexModelMeta = isCodex && codex ? (codex.models ?? []).find(mx => mx.id === codex.model) ?? null : null;
    const hasCodexSpeed = Boolean(isCodex && codex && (codex.serviceTier != null || codex.model != null));
    const speedInfo = hasCodexSpeed ? speedProfile(codex.serviceTier, codexModelMeta) : null;
    const speedOptions = hasCodexSpeed ? speedOptionsForModel(codexModelMeta, codex.serviceTier) : [];
    const effort = codex?.effort ?? m.agy?.effort;
    const effortInfo = effortProfile(effort);
    const rawModel = normalizeModelName(codex?.model ?? m.kiro?.model ?? m.agy?.model, effort);
    const model = rawModel && rawModel.toLowerCase() !== m.programName.toLowerCase() ? rawModel : null;
    const sw = isCodex ? switchState() : null;
    const switchNotice = sw && sw.address === lead?.address && sw.state !== 'success' ? sw : null;
    const pickerOpen = kind => {
      const picker = shared(PICKER_KEY);
      return picker?.overlay === this.pickerOverlay && picker?.kind === kind && picker?.address === lead?.address;
    };
    const txt = (value, size = 12, color = p.text) => div().font_family(UI).text_size(size).text_color(color).child(String(value ?? ''));
    const mono = (value, size = 11, color = p.muted) => txt(value, size, color).font_family(MONO);
    const dot = (color, size = 5, pulse = false) => div().size(size).flex_none().rounded_full().bg(color)
      .when(pulse && motionOn(), el => el.loop('opacity', { from: 0.35, to: 1, period: 1600 }));
    const icon = (name, size = 14, color = p.muted) => svg('mods/zero-ui/icons/' + name + '.svg').size(size).flex_none().text_color(color);
    const grad = (a, b) => gradientLayer(a, b, 180);
    // Single crisp floating panel shell (no double-bezel wireframe clutter, pure GPUI quads)
    const slab = (id, inner) => div().id(id + '-slab').w_full().flex_none().rounded(12)
      .when(!glass, el => el.shadow_sm())
      .child(inner);
    const card = id =>
      v_flex().id(id).w_full().flex_none().relative().overflow_hidden().p(14).gap(12).rounded(12)
        .bg(material.panelBase ?? material.top)
        .border(1).border_color(material.outerRim);
    const heading = (name, right = null) => h_flex().w_full().items_center().gap(7)
      .child(txt(name, 12).font_weight(500)).child(div().flex_1())
      .when(Boolean(right), el => el.child(right));
    const action = (id, glyph, tip, fn) => div().id(id).size(24).flex_none().flex().items_center().justify_center()
      .rounded(7).cursor_pointer().hover(s => s.bg(p.hover)).tooltip(tip).on_click(fn).child(icon(glyph));
    const percent = usagePercent;
    const dots = (value, count = 18, color = p.accent) => {
      const n = percent(value);
      const filled = n == null ? 0 : Math.max(n > 0 ? 1 : 0, Math.round(n * count / 100));
      return h_flex().w_full().items_center().justify_between().children(Array.from({ length: count }, (_, i) => dot(i < filled ? color : p.track, 5)));
    };
    const contextRuler = (value, color, nearCapacity = false) => {
      const n = percent(value) ?? 0;
      const rulerW = this.contextRulerWidth || 274;
      const fillPx = n > 0 ? Math.max(8, Math.round((rulerW - 2) * n / 100)) : 0;
      const innerTrackW = Math.max(40, rulerW - 16);
      const needleLeft = Math.max(0, Math.min(innerTrackW - 4, Math.round(innerTrackW * n / 100) - (n === 0 ? 0 : 2)));
      const wellFill = grad(material.wellTop, material.wellBottom);
      const animate = motionOn();
      return div().id('context-ruler').relative().w_full().h(28).rounded(7).overflow_hidden()
        .bg(material.well).border(0.5).border_color(nearCapacity ? withAlpha(color, '66') : material.wellTopRim)
        .on_size_change((size, cx) => {
          const zoom = (typeof settings === 'function' ? settings()?.zoom : 1) || 1;
          const logical = Math.round((size?.width ?? 0) / zoom);
          if (logical > 80 && Math.abs(logical - (this.contextRulerWidth || 0)) >= 2) {
            this.contextRulerWidth = logical;
            cx.notify();
          }
        })
        .when(Boolean(wellFill), el => el.child(wellFill))
        // Clean inset rounded liquid wash gliding on native GPU spring
        .child(div().id('context-ruler-fill').absolute().top(1).bottom(1).left(1).w(fillPx).rounded(6)
          .when(animate, el => el.spring('width', { response: 300, damping: 0.78 }))
          .bg(withAlpha(color, nearCapacity ? '2c' : '1a')))
        // Ticks + precision needle gliding on native GPU spring
        .child(div().relative().w_full().h_full().px(8)
          .child(div().relative().w_full().h_full()
            .children(Array.from({ length: 21 }, (_, i) => {
              const tickPct = i * 5;
              const major = i % 5 === 0;
              const passed = tickPct <= n;
              const dangerTick = tickPct >= 80;
              const tickBg = passed
                ? withAlpha(color, major ? 'aa' : '4c')
                : dangerTick
                  ? withAlpha(p.blocked, major ? '55' : '2c')
                  : major ? p.dim : p.track;
              return div().absolute().left(tickPct + '%')
                .ml(i === 20 ? -1 : 0).bottom(7).w(1).h(major ? 10 : i % 2 === 0 ? 7 : 4)
                .rounded_full().bg(tickBg);
            }))
            .child(div().id('context-needle').absolute().left(needleLeft)
              .top(3).w(4).h(20)
              .when(animate, el => el.spring('left', { response: 300, damping: 0.78 }))
              .flex().flex_col().items_center()
              .when(nearCapacity && animate, el => el.loop('opacity', { from: 0.5, to: 1, period: 1400 }))
              .child(div().size(4).flex_none().rounded_full().bg(color))
              .child(div().w(1.5).flex_1().rounded_full().bg(color)))));
    };
    const valueText = (value, size = 23, color = p.text) => h_flex().flex_none().items_baseline().gap(3)
      .child(txt(percent(value) == null ? '—' : Math.round(percent(value)), size, color).font_weight(500))
      .when(percent(value) != null, el => el.child(txt('%', 11, p.muted)));
    const modelChip = (value, caption) => {
      const capFill = !pickerOpen('model') ? grad(material.keycapTop, material.keycapBottom) : null;
      return h_flex().id('codex-model-picker').relative().overflow_hidden().min_w(0).flex_1().h(31).px(10).gap(6)
        .items_center().rounded(8)
        .bg(pickerOpen('model') ? p.selected : material.keycap)
        .border(0.5).border_color(pickerOpen('model') ? withAlpha(p.accent, '88') : material.keycapRim)
        .when(!glass, el => el.shadow_sm())
        .when(Boolean(capFill), el => el.child(capFill))
        .tooltip(isCodex ? caption : value)
        .when(isCodex, el => el.cursor_pointer().hover(s => s.bg(p.hover))
          .on_click((_e, cx) => this.togglePicker('model', lead.address, cx)))
        .child(txt(value, 11.5).font_weight(500).min_w(0).flex_1().truncate())
        .when(isCodex, el => el.child(icon('chevron-down', 10)));
    };
    const effortTone = (colorKey) => {
      if (colorKey === 'done') return p.done;
      if (colorKey === 'teal') return p.ansi?.(6) ?? p.done;
      if (colorKey === 'amber') return p.ansi?.(3) ?? p.accent;
      if (colorKey === 'blocked') return p.blocked;
      if (colorKey === 'plum') return p.ansi?.(5) ?? p.accent;
      if (colorKey === 'muted') return p.muted;
      return p.accent;
    };
    const effortBars = (info, tone) => h_flex().h(13).items_end().gap(1.5).flex_none()
      .children([4, 6, 8.5, 11, 13].map((height, i) => {
        const active = i < info.bars;
        const barColor = !active ? p.track : tone;
        const animate = active && motionOn() && (
          info.tier === 'ultra' ||
          (working && info.level >= 4) ||
          (working && info.tier === 'high' && i === info.bars - 1)
        );
        return div().id('effort-bar-' + i).w(2).h(height).rounded_full().bg(barColor)
          .when(animate, el => el.loop('opacity', { from: info.tier === 'ultra' ? 0.3 : 0.42, to: 1, period: (info.tier === 'ultra' ? 820 : 1100) + i * 150 }));
      }));
    const effortChip = (info) => {
      const open = pickerOpen('effort');
      const tone = effortTone(info.colorKey);
      const borderAlpha = info.level >= 5 ? '80' : info.level >= 3 ? '58' : '38';
      const tip = `${info.label} reasoning · ${info.hint}` + (isCodex ? '\nClick to change effort' : '');
      const capFill = !open ? grad(material.keycapTop, material.keycapBottom) : null;
      return h_flex().id('codex-effort-picker').relative().overflow_hidden().flex_none().h(31).px(9).gap(6)
        .items_center().rounded(8)
        .border(0.5).border_color(open ? tone : info.level >= 1 ? withAlpha(tone, borderAlpha) : material.keycapRim)
        .bg(open ? p.selected : material.keycap)
        .when(!glass, el => el.shadow_sm())
        .when(Boolean(capFill), el => el.child(capFill))
        .tooltip(tip)
        .when(isCodex, el => el.cursor_pointer().hover(s => s.bg(p.hover))
          .on_click((_e, cx) => this.togglePicker('effort', lead.address, cx)))
        .child(effortBars(info, tone))
        .child(txt(info.short, 11, info.level >= 3 ? p.text : p.muted).font_weight(500))
        .when(isCodex, el => el.child(icon('chevron-down', 10, p.muted)));
    };

    const motionEnabled = motionOn();
    const speedTone = speedInfo ? effortTone(speedInfo.colorKey) : p.muted;
    const speedSwitchRow = () => {
      const busy = switchNotice?.state === 'sending' || switchNotice?.state === 'awaiting';
      const pendingSpeed = Boolean(busy && switchNotice?.kind === 'speed');
      const activeTier = pendingSpeed ? normalizeServiceTier(switchNotice.value) : speedInfo.id;
      const count = Math.max(1, speedOptions.length);
      const rawIndex = speedOptions.findIndex(opt => opt.id === activeTier);
      const activeIndex = rawIndex >= 0 ? rawIndex : 0;
      const activeOpt = speedOptions[activeIndex] ?? speedProfile(activeTier, codexModelMeta);
      const activeTone = effortTone(activeOpt.colorKey);
      const isBoosted = Boolean(activeOpt.boosted);
      const isColored = isBoosted || activeOpt.id === 'flex';
      const canSwitch = count > 1 && Boolean(lead?.address) && !busy;
      const pad = 3;
      const trackW = this.speedTrackWidth || 274;
      const innerW = Math.max(120, trackW - pad * 2);
      const slotW = innerW / count;
      const pillLeft = pad + activeIndex * slotW;
      const compact = count > 2;
      const pillGrad = isColored
        ? grad(withAlpha('#ffffff', '28'), withAlpha('#000000', '22'))
        : grad(material.switchThumbOffTop ?? p.text, material.switchThumbOffBottom ?? p.text);
      const activeTextColor = isColored ? p.onAccent : (material.switchThumbOffText ?? p.text);
      const flapActiveText = isColored ? p.onAccent : p.muted;
      const flapActiveBg = isColored ? withAlpha('#000000', '24') : (material.flapBg ?? withAlpha('#000000', '24'));
      const flapActiveCrease = isColored ? withAlpha('#000000', '34') : (material.flapCrease ?? withAlpha('#000000', '38'));

      return div().id('codex-speed-row').relative().overflow_hidden().w_full().h(38).p(pad).rounded_full()
        .bg(material.switchTrackOff ?? material.well)
        .border(0.5).border_color(isColored ? withAlpha(activeTone, '66') : (material.switchTrackRim ?? material.wellTopRim))
        .on_size_change((size, cx) => {
          const zoom = (typeof settings === 'function' ? settings()?.zoom : 1) || 1;
          const logical = Math.round((size?.width ?? 0) / zoom);
          if (logical > 80 && Math.abs(logical - (this.speedTrackWidth || 0)) >= 2) {
            this.speedTrackWidth = logical;
            cx.notify();
          }
        })
        // Single physical liquid pill sliding across the track on native GPU springs
        .child(div().id('codex-speed-liquid-pill').absolute().top(pad).left(pillLeft).w(slotW).h(32).rounded_full().overflow_hidden()
          .when(motionEnabled, el => el.spring('left', { response: 260, damping: 0.68 }))
          .bg(isColored ? activeTone : (material.switchThumbOffTop ?? p.text))
          .border(0.5).border_color(isColored ? withAlpha('#ffffff', '44') : (material.switchThumbOffRim ?? withAlpha('#ffffff', 'cc')))
          .when(!glass, el => el.shadow_md())
          .when(Boolean(pillGrad), el => el.child(pillGrad))
          .when(pendingSpeed && motionEnabled, el =>
            el.loop('opacity', { from: 0.72, to: 1, period: 680 })))
        // Interactive foreground labels sitting cleanly over the sliding pill
        .child(h_flex().relative().size_full().items_center()
          .children(speedOptions.map((opt, idx) => {
            const isSelected = idx === activeIndex;
            const optTone = effortTone(opt.colorKey);
            const label = compact ? opt.short : opt.label;
            const showBadge = Boolean(opt.badge) && opt.badge !== label;
            const labelColor = isSelected ? activeTextColor : p.muted;
            const tip = `${opt.label} · ${opt.hint}` + (
              isSelected && !pendingSpeed ? '\nCurrent speed mode'
                : canSwitch ? `\nClick to switch (/model --speed=${opt.cliArg})`
                  : ''
            );
            const flapFrames = opt.boosted ? ['1×', '·×', opt.badge] : ['2×', '·×', opt.badge];
            return h_flex().id('codex-speed-' + opt.id).flex_1().min_w(0).h_full()
              .px(compact ? 6 : 10).gap(5.5).rounded_full().items_center().justify_center()
              .tooltip(tip)
              .when(!isSelected && canSwitch, el => el.cursor_pointer()
                .hover(s => s.bg(withAlpha(p.text, '0a')))
                .on_click((_e, cx) => this.selectSpeed(opt.id, lead.address, cx)))
              .when(opt.boosted, row => row.child(
                icon('bolt', 11.5, isSelected ? activeTextColor : withAlpha(optTone, 'cc'))
                  .when(isSelected && working && motionEnabled, glyph =>
                    glyph.loop('opacity', { from: 0.55, to: 1, period: 1000 }))
              ))
              .when(!opt.boosted, row => row.child(
                div().size(5).flex_none().rounded_full().bg(
                  isSelected
                    ? activeTextColor
                    : opt.id === 'flex' ? withAlpha(optTone, 'aa') : p.dim
                )
              ))
              .child(txt(label, 11.5, labelColor).font_weight(isSelected ? 600 : 500).line_height(1).truncate())
              .when(showBadge, row => row.child(
                isSelected
                  ? div().id('speed-flap-' + opt.id).relative().overflow_hidden().flex_none()
                    .h(18).px(5).rounded(5).flex().items_center().justify_center()
                    .bg(flapActiveBg)
                    .child(div().absolute().left(0).right(0).top(8.75).h(0.5).bg(flapActiveCrease))
                    .child(mono(opt.badge, 9.5, flapActiveText).font_weight(600).line_height(1)
                      .when(pendingSpeed && motionEnabled, el => el.frames(flapFrames, 100)))
                  : mono(opt.badge, 9.5, p.dim).line_height(1).flex_none()
              ));
          })));
    };
    const isResting = !lead || lead.status === 'idle' || lead.status === 'unknown';
    const bannerColor = isResting ? (material.idleText ?? stateColor) : stateColor;
    const panelVisible = visible;
    const leadProgram = programKey(lead);
    const nextStatus = lead?.status ?? 'idle';
    if (this.loaderState) {
      this.loaderState.active = working;
      this.loaderState.status = nextStatus;
      this.loaderState.visible = panelVisible;
      this.loaderState.program = leadProgram;
      this.loaderState.sig = `${working}:${nextStatus}:${panelVisible}:${motionEnabled}:${leadProgram ?? ''}`;
    }
    const session = card('session-card')
      .child(h_flex().w_full().items_center().gap(7)
        .child(programIcon(lead?.program, 16, p.muted) ?? dot(stateColor, 6))
        .child(txt(m.programName, 12).font_weight(500).flex_1().min_w(0).truncate())
        .child(div().id('status-motion').relative().size(24).flex_none().flex().items_center().justify_center()
          .rounded(7).cursor_pointer().hover(s => s.bg(p.hover))
          .when(!motionEnabled, el => el.bg(p.selected).border(.5).border_color(withAlpha(p.blocked, '66')))
          .tooltip(motionEnabled ? 'Motion on · Click to pause animations' : 'Motion paused · Click to resume animations')
          .on_click((_e, cx) => {
            localStorage.setItem('zero.reducedMotion', motionOn() ? '1' : '0');
            if (this.dotLoader) cx.notify(this.dotLoader);
            cx.notify();
          })
          .child(icon('motion', 14, motionEnabled ? p.muted : p.dim))
          .when(!motionEnabled, el => el.child(div().absolute().top(3).right(3).size(4.5).rounded_full().bg(p.blocked))))
        .child(action('status-close', 'panel-right', 'Hide status panel', (_e, cx) => closePanelSmooth('zero-herdr', cx))))
      .child(h_flex().id('session-signal-banner').relative().overflow_hidden().w_full().h(38).px(8).rounded(8)
        .border(0.5).border_color(
          working || lead?.status === 'blocked' ? withAlpha(stateColor, '48')
            : speedInfo?.boosted ? withAlpha(speedTone, '44')
              : material.wellTopRim
        )
        .bg(material.well).items_center().gap(7)
        .when(Boolean(grad(material.wellTop, material.wellBottom)), el => el.child(grad(material.wellTop, material.wellBottom)))
        .when(Boolean(this.dotLoader), el => el.child(this.dotLoader))
        .child(txt(lead ? info.label : 'No agent', 11.5, bannerColor).font_weight(500))
        .when(Boolean(elapsed), el => el.child(this.elapsedView ?? mono(elapsed, 10, p.muted)))
        .when(Boolean(speedInfo?.boosted), el => el.child(
          h_flex().id('session-speed-badge').h(18).px(5.5).gap(3.5).rounded(5).flex_none().items_center()
            .bg(withAlpha(speedTone, '1c'))
            .border(0.5).border_color(withAlpha(speedTone, '58'))
            .tooltip(`${speedInfo.label} mode · ${speedInfo.hint}`)
            .child(icon('bolt', 9.5, speedTone)
              .when(working && motionEnabled, glyph => glyph.loop('opacity', { from: 0.45, to: 1, period: 1050 })))
            .child(mono(speedInfo.badge, 9.5, speedTone).font_weight(600).line_height(1))
        ))
        .child(div().flex_1())
        .child(h_flex().h(16).items_end().gap(2).flex_none().tooltip('Session activity')
          .children([7, 12, 16, 10, 14, 8, 11].map((height, i) => div().id('signal-bar-' + i).w(2).h(working ? height : 3).rounded_full().bg(bannerColor)
            .when(working && motionEnabled, el => el.loop('height', { from: 3 + i % 3, to: height, period: 880 + i * 137 }))))))
      .child(txt(m.title, 16).font_weight(500).line_height(1.3).max_h(42).overflow_hidden().tooltip(String(m.title)))
      .child(h_flex().w_full().items_center().gap(4)
        .child(h_flex().id('session-cwd-copy').min_w(0).flex_1().h(24).px(5).gap(6).rounded(6).items_center()
          .when(Boolean(m.cwd), el => el.cursor_pointer().hover(s => s.bg(p.hover))
            .tooltip((m.cwd ?? '') + '\nClick to copy path')
            .on_click((_e, cx) => this.copyValue('cwd', m.cwd, cx)))
          .child(icon('folder', 12, this.copied === 'cwd' ? p.done : p.muted))
          .child(mono(this.copied === 'cwd' ? 'Copied path' : (folder(m.cwd, home()) || 'No folder'), 10.5, this.copied === 'cwd' ? p.done : p.muted)
            .min_w(0).flex_1().truncate()))
        .when(Boolean(m.cwd), el => el.child(action('session-open-files', 'sidebar', 'Toggle files panel', (_e, cx) => this.toggleSidePanel('files', cx)))))
      .when(Boolean(model || effortInfo || (hasCodexSpeed && speedOptions.length > 0)), el => el.child(
        v_flex().w_full().gap(6)
          .when(Boolean(model || effortInfo), col => col.child(h_flex().w_full().gap(6)
            .when(Boolean(model), row => row.child(modelChip(model, 'Select model')))
            .when(Boolean(effortInfo), row => row.child(effortChip(effortInfo)))))
          .when(hasCodexSpeed && speedOptions.length > 0, col => col.child(speedSwitchRow()))
      ))
      .when(Boolean(switchNotice), el => el.child(txt(
        switchNotice.state === 'error' ? (switchNotice.message ?? 'Switch failed')
          : switchNotice.state === 'sending' ? (switchNotice.kind === 'speed' ? 'Switching speed…' : 'Switching…')
            : 'Waiting for Codex confirmation…',
        10.5, switchNotice.state === 'error' ? p.blocked : p.muted)));
    const sessionNotice = m.sessionUnsupported ? 'Remote session · local metrics unavailable'
      : m.sessionEmpty ? 'Waiting for a matching session'
      : m.sessionLoading ? 'Reading session…'
      : m.sessionError;
    if (sessionNotice) session.child(txt(sessionNotice, 11, m.sessionError ? p.blocked : p.muted));

    const contextPercent = percent(m.context?.percent);
    const hasContext = contextPercent != null;
    const contextNearCapacity = hasContext && contextPercent >= 80;
    const contextColor = contextNearCapacity ? p.blocked : p.accent;
    const tokenCount = value => Math.round(Number(value)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const contextPercentLabel = hasContext ? Number(contextPercent.toFixed(1)) : null;
    const contextDetail = hasContext ? 'Conversation context · ' + contextPercentLabel + '% used'
      + (Number.isFinite(m.context.used) && Number.isFinite(m.context.total) && m.context.total > 0
        ? '\n' + tokenCount(m.context.used) + ' / ' + tokenCount(m.context.total) + ' tokens' : '') : '';
    const hasQuota = m.fiveHour != null || m.weekly != null;
    const metrics = card('metrics-card')
      .when(hasContext, el => el.child(v_flex().id('context-usage').w_full().gap(8).tooltip(contextDetail)
        .child(h_flex().id('context-readout').w_full().items_center().gap(8)
          .child(txt('Context', 12).font_weight(500).line_height(1).flex_1())
          .child(h_flex().flex_none().items_center().gap(5)
            .child(txt('used', 10.5, p.muted).line_height(1))
            .child(h_flex().relative().overflow_hidden().h(24).px(8).items_center().rounded(6)
              .bg(contextNearCapacity ? withAlpha(contextColor, '18') : material.keycap)
              .border(0.5).border_color(contextNearCapacity ? withAlpha(contextColor, '66') : material.keycapRim)
              .when(!glass, el => el.shadow_xs())
              .when(!contextNearCapacity && Boolean(grad(material.keycapTop, material.keycapBottom)), el => el.child(grad(material.keycapTop, material.keycapBottom)))
              .child(txt(Math.round(contextPercent) + '%', 15, contextNearCapacity ? p.blocked : p.text).font_weight(500).line_height(1).font_family(MONO)))))
        .child(contextRuler(contextPercent, contextColor, contextNearCapacity))
        .when(contextNearCapacity, row => row.child(txt('Near capacity', 10.5, p.blocked)))))
      .when(hasContext && hasQuota, el => el.child(div().w_full().h(.5).bg(p.line)))
      .when(hasQuota, el => el.child(heading('Available quota')));
    const quotaRow = (id, name, value, badge, credit = null, resetAt = null) => {
      const low = value != null && value <= 20;
      const color = low ? p.blocked : p.accent;
      const reset = formatResetTime(resetAt);
      const resetParts = reset?.split(' ') ?? [];
      const resetTime = resetParts.pop() ?? '';
      const resetDate = resetParts.join(' ');
      const windowMs = id === 'quota-weekly' ? 7 * 24 * 60 * 60_000 : 5 * 60 * 60_000;
      const pace = reset ? quotaPace(value, resetAt, windowMs) : { elapsed: 0, state: 'healthy', label: '' };
      const remaining = reset ? formatResetCountdown(resetAt) : null;
      const activeState = pace.state !== 'healthy';
      const tone = pace.state === 'critical' ? p.blocked : pace.state === 'resetting' ? p.done : p.accent;
      const fillPercent = Math.max(4, Math.min(99, pace.elapsed));
      const fillAlpha = pace.state === 'critical' ? '34' : pace.state === 'resetting' ? '26' : pace.state === 'fast' ? '28' : '1c';
      const wellFill = grad(material.wellTop, material.wellBottom);
      const badgeFill = grad(material.keycapTop, material.keycapBottom);
      const resetCapsule = reset ? div().id(id + '-reset-rail').relative().min_w(0).flex_1().h(24).rounded(7)
        .overflow_hidden().bg(material.well)
        .border(0.5).border_color(pace.state === 'critical' ? withAlpha(tone, '88') : activeState ? withAlpha(tone, '55') : material.wellTopRim)
        .tooltip(formatResetTooltip(resetAt, TZ_LABEL, Date.now(), pace.label))
        .when(Boolean(wellFill), el => el.child(wellFill))
        // Clean inset rounded liquid fill (no blocky shimmer stripes or cutting lines)
        .child(div().absolute().top(1).bottom(1).left(1).w(fillPercent + '%').min_w(8).rounded(6)
          .bg(withAlpha(tone, fillAlpha)))
        // Clean single-row readout: reset time left, remaining countdown right
        .child(h_flex().relative().w_full().h_full().px(8).items_center().gap(4)
          .when(Boolean(resetDate), el => el.child(txt(resetDate, 9.5, activeState ? p.muted : p.dim).line_height(1)))
          .child(mono(resetTime, 11, activeState ? p.text : p.muted).font_weight(500).line_height(1))
          .child(div().flex_1())
          .when(Boolean(remaining), el => el.child(mono(remaining, 10, activeState ? tone : p.dim).font_weight(activeState ? 500 : 400).line_height(1).flex_none()))) : null;
      return h_flex().id(id).w_full().items_center().gap(10)
        .when(Boolean(credit), el => el.tooltip(credit.tip))
        .child(div().relative().overflow_hidden().size(28).flex_none().rounded(8).bg(material.keycap)
          .border(0.5).border_color(pace.state === 'critical' ? withAlpha(tone, '88') : activeState ? withAlpha(tone, '55') : material.keycapRim)
          .when(!glass, el => el.shadow_xs())
          .when(Boolean(badgeFill), el => el.child(badgeFill))
          .flex().items_center().justify_center()
          .child(mono(badge, 10, activeState ? tone : p.muted).font_weight(activeState ? 500 : 400)))
        .child(v_flex().flex_1().min_w(0).gap(7)
          .child(h_flex().w_full().items_center().justify_between().gap(8)
            .when(Boolean(reset), el => el.child(resetCapsule))
            .when(!reset, el => el.child(txt(name, 12).min_w(0).truncate()))
            .child(credit ? h_flex().flex_none().items_baseline().gap(3)
              .child(txt(credit.remaining.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1'), 19, low ? p.blocked : p.text).font_weight(500))
              .child(txt('cr', 10.5, p.muted)) : valueText(value, 19, low ? p.blocked : p.text)))
          .child(dots(value, 18, color))
          .when(low, el => el.child(txt('Low remaining quota', 10.5, p.blocked))));
    };
    if (m.fiveHour != null) metrics.child(quotaRow('quota-5h', '5-hour left', m.fiveHour, '5h', null, m.fiveHourReset));
    if (m.weekly != null) metrics.child(quotaRow('quota-weekly', 'Weekly left', m.weekly, '7d', null, m.weeklyReset));
    if (m.quotaStale) metrics.child(txt('Cached reading · waiting for refresh', 10.5, p.muted));

    const account = m.accountCredits?.data;
    const snapshotTip = m.accountCredits?.capturedAt ? '账户额度 · ' + new Date(m.accountCredits.capturedAt).toLocaleString()
      + '\n每分钟自动刷新' + (m.accountCredits.message ? '\n' + m.accountCredits.message : '') : '';
    const creditCard = card('kiro-credits-card').child(heading('Kiro credits',
      txt(account?.planName ?? '积分', 10.5, p.muted).max_w(100).truncate().tooltip(snapshotTip)));
    const creditPool = (id, name, pool, badge, extra = '') => quotaRow(id, name,
      pool.total > 0 ? pool.remaining / pool.total * 100 : null, badge,
      { remaining: pool.remaining, tip: extra + '\n剩余 ' + pool.remaining.toFixed(2) + ' credits\n已用 '
        + pool.used.toFixed(2) + ' / ' + pool.total.toFixed(2) + ' credits\n' + snapshotTip });
    if (account) {
      if (account.plan) creditCard.child(creditPool('kiro-plan-quota', 'Plan left', account.plan, 'P', account.planName));
      for (const [i, bonus] of (account.bonus ?? []).entries()) {
        creditCard.child(creditPool('kiro-bonus-' + i, account.bonus.length > 1 ? 'Bonus ' + (i + 1) + ' left' : 'Bonus left', bonus, '+',
          bonus.name + (bonus.expiresOn ? '\n到期 ' + bonus.expiresOn : '')));
      }
      for (const [i, addOn] of (account.addOn ?? []).entries()) {
        creditCard.child(creditPool('kiro-addon-' + i, account.addOn.length > 1 ? 'Add-on ' + (i + 1) + ' left' : 'Add-on left', addOn, '+',
          addOn.expiresOn ? '到期 ' + addOn.expiresOn : '加购积分'));
      }
      creditCard.child(h_flex().w_full().items_center().gap(6).pt(2)
        .when(Boolean(account.resetsOn), el => el.child(txt('Reset ' + account.resetsOn.slice(5), 10.5, p.muted).tooltip('套餐重置 ' + account.resetsOn)))
        .child(div().flex_1())
        .child(txt(m.accountCredits.state === 'stale' ? 'Cached · retrying' : 'Auto refresh', 10.5, p.muted).tooltip(snapshotTip)));
    } else {
      creditCard.child(txt(m.accountCredits?.message ?? '正在读取账户额度…', 11, p.muted));
    }
    if (m.credits != null) creditCard.child(div().w_full().h(1).bg(p.line))
      .child(h_flex().w_full().justify_between().gap(6).child(txt('本会话已用', 11, p.muted))
        .child(mono(m.credits.toFixed(2) + ' credits', 12, p.text)));

    const git = m.git.state === 'ready' ? m.git.data : null;
    const branch = git?.branch ?? pane?.branch;
    const syncPill = (id, label, color) => h_flex().id(id).h(21).px(7).rounded(6).items_center()
      .bg(material.well).border(.5).border_color(material.wellEdge)
      .child(mono(label, 10, color).line_height(1));
    const workspace = card('workspace-card')
      .child(heading('Workspace', icon('branch', 15, git?.changed ? p.accent : p.muted)))
      .child(h_flex().w_full().gap(10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().id('workspace-branch-copy').min_w(0).px(4).py(2).ml(-4).rounded(6).items_center().gap(5)
            .when(Boolean(branch), el => el.cursor_pointer().hover(s => s.bg(p.hover))
              .tooltip(branch + '\nClick to copy branch')
              .on_click((_e, cx) => this.copyValue('branch', branch, cx)))
            .child(mono(this.copied === 'branch' ? 'Copied branch' : (branch ?? (m.git.state === 'empty' ? 'No repository' : '—')),
              12.5, this.copied === 'branch' ? p.done : p.text).font_weight(500).min_w(0).truncate()))
          .child(txt(space?.machine ?? 'Local workspace', 10.5, p.muted).truncate()))
        .when(Boolean(git), el => el.child(v_flex().id('workspace-open-changes').flex_none().items_end().gap(1)
          .px(8).py(4).mr(-4).rounded(8).cursor_pointer().hover(s => s.bg(p.hover))
          .tooltip('Toggle Git changes panel')
          .on_click((_e, cx) => this.toggleSidePanel('changes', cx))
          .child(txt(git.changed, 24, git.changed ? p.text : p.muted).font_weight(500).line_height(1))
          .child(txt(git.changed ? 'changed' : 'clean', 10, git.changed ? p.accent : p.muted)))))
      .when(Boolean(git?.ahead || git?.behind), el => el.child(h_flex().w_full().gap(6).items_center()
        .when(Boolean(git.ahead), row => row.child(syncPill('git-ahead', '↑ ' + git.ahead + ' ahead', p.accent)))
        .when(Boolean(git.behind), row => row.child(syncPill('git-behind', '↓ ' + git.behind + ' behind', p.muted)))))
      .when(m.git.state === 'error', el => el.child(txt(m.git.message, 10.5, p.blocked)));
    const tabsById = new Map((space?.tabs ?? []).map((t) => [t.id, t]));
    const agentCard = card('agents-card').child(heading('Agents', mono(list.length, 10.5)))
      .child(v_flex().w_full().gap(4).max_h(168).overflow_y_scrollbar().children(list.map(agent => {
        const st = statusInfo(agent.status);
        const stColor = p[st.key];
        const isBlocked = agent.status === 'blocked';
        const isWorking = agent.status === 'working';
        const progName = agent.program?.name ?? 'Agent';
        const sub = taskTitle(agent, tabsById.get(agent.tab), space);
        const showSub = Boolean(sub) && sub.toLowerCase() !== progName.toLowerCase() && sub.toLowerCase() !== (space?.name ?? '').toLowerCase();
        // Native spin for working agents: no per-frame JS render.
        const miniOrb = isWorking
          ? icon('dots-spin', 11, stColor).when(motionEnabled, s => s.spin(1100))
          : null;
        return h_flex().id('status-agent-' + agent.address).relative().overflow_hidden().w_full().min_h(showSub ? 38 : 30).px(8).py(4).gap(7).rounded(8).items_center()
          .when(agent.focused, el => el.bg(material.keycap).border(0.5).border_color(material.keycapRim).when(!glass, s => s.shadow_xs()).when(Boolean(grad(material.keycapTop, material.keycapBottom)), s => s.child(grad(material.keycapTop, material.keycapBottom))))
          .when(!agent.focused && isBlocked, el => el.bg(withAlpha(p.blocked, '14')).border(.5).border_color(withAlpha(p.blocked, '44')))
          .cursor_pointer().hover(s => s.bg(agent.focused ? material.keycap : p.hover))
          .on_click(() => run('pane.focus', { pane: agent.pane }))
          .child(div().w(2).h(showSub ? 18 : 14).flex_none().rounded_full()
            .when(agent.focused || isBlocked, el => el.bg(agent.focused ? p.accent : p.blocked)))
          .child(programIcon(agent.program, 13, agent.focused ? p.text : p.muted) ?? dot(stColor, 5, isWorking))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(txt(progName, 11.5, agent.focused ? p.text : p.muted).font_weight(agent.focused ? 500 : 400).line_height(1.1).truncate())
            .when(showSub, col => col.child(txt(sub, 10, p.dim).line_height(1.1).truncate())))
          .child(h_flex().flex_none().items_center().gap(4)
            .child(miniOrb ?? dot(stColor, 4.5, isWorking))
            .child(txt(st.label, 10, isBlocked || isWorking || agent.status === 'done' ? stColor : p.muted)));
      })));
    const settled = trackPanelReveal(this, 'zero-herdr', visible, cx);
    const closing = panelClosing('zero-herdr');
    return panelMotion(v_flex().id('zero-herdr-root').size_full().font_family(UI)
      // Reserve generous shadow gutter inside the scroll viewport so 3D slabs
      // cast full unclipped shadows on all sides.
      .child(v_flex().id('zero-herdr-body').w_full().flex_1().min_h(0).overflow_y_scrollbar().px(1).pb(8).gap(8)
        .child(slab('session', session))
        .when(hasContext || hasQuota || m.quotaStale, el => el.child(slab('metrics', metrics)))
        .when(m.isKiro, el => el.child(slab('kiro-credits', creditCard)))
        .when(m.git.state !== 'idle' || Boolean(branch), el => el.child(slab('workspace', workspace)))
        .when(list.length > 1, el => el.child(slab('agents', agentCard)))), { settled, closing });
  }
}
