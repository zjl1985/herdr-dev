import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, panes, focused, layout, home, theme, run, window as appWindow, keys, shared } from "herdr";

import { UI, MONO } from "./zero-tokens.js";
import { closePanelSmooth, depthTokens, glassOn, motionOn, openPanelSmooth, setGlassMode, syncGlassLayout, withAlpha } from "./zero-kit.js";
import { StatusCapsuleView } from "./dot-loader.js";
import { CODEX_SPEED_KEY } from "./switch-shared.js";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function shortPath(cwd, homeDir) {
  if (!cwd) return "";
  if (cwd === homeDir) return "~";
  if (homeDir && cwd.startsWith(homeDir + "/")) return "~" + cwd.slice(homeDir.length);
  return cwd;
}

function keyHint(action, mac) {
  const mod = {
    cmd: mac ? "⌘" : "Ctrl+",
    ctrl: mac ? "⌃" : "Ctrl+",
    shift: mac ? "⇧" : "Shift+",
    alt: mac ? "⌥" : "Alt+",
    option: mac ? "⌥" : "Alt+",
  };
  const binding = keys().find((k) => k.section === "global" && k.action === action);
  if (!binding?.keys) return null;
  const parts = binding.keys.endsWith("--")
    ? [...binding.keys.slice(0, -2).split("-"), "-"]
    : binding.keys.split("-");
  return parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
}

function sep(d) {
  return div().w(1).h(10).flex_none().bg(d.divider);
}

function pill(id, t, d, tip, onClick) {
  return h_flex()
    .id(id)
    .h(20)
    .px(6)
    .gap(5)
    .rounded(6)
    .flex_none()
    .items_center()
    .cursor_pointer()
    .hover((s) => s.bg(d.hoverPill).text_color(t.foreground))
    .tooltip(tip)
    .on_click(onClick);
}

function miniSwitch(id, on, t, d, animate) {
  return div()
    .id(id)
    .relative()
    .w(22)
    .h(12)
    .flex_none()
    .rounded_full()
    .bg(on ? t.accent : d.switchTrackOff)
    .border(0.5)
    .border_color(on ? withAlpha("#ffffff", "28") : d.switchTrackBorder)
    .child(
      div()
        .id(`${id}-knob`)
        .absolute()
        .top(1.5)
        .left(on ? 11.5 : 1.5)
        .size(8)
        .rounded_full()
        .bg(on ? (t.accent_foreground ?? "#ffffff") : d.switchThumbOff)
        .when(animate, (k) => k.spring("left", { response: 200, damping: 0.82 }))
    );
}

export default class ZeroStatus extends View {
  init(_props, cx) {
    this._syncedGlassBg = null;
    this.capsuleState = {
      status: "idle",
      label: "0 agents",
      sub: "",
      visible: true,
      compact: true,
      tooltip: "No active agents",
      onClick: null,
      sig: null,
    };
    this.agentCapsule = typeof cx?.new === "function"
      ? cx.new(StatusCapsuleView, { state: this.capsuleState })
      : null;
  }

  async close() {
    if (this.agentCapsule) try { this.agentCapsule.release(); } catch {}
    this.agentCapsule = null;
  }

  toggleSidePanel(tabId, cx) {
    const root = layout();
    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    const isOpen = panel && !panel.hidden && body?.active === tabId;
    if (isOpen) {
      closePanelSmooth("panel", cx);
    } else {
      openPanelSmooth("panel", tabId);
    }
  }

  render() {
    const t = theme();
    const glass = glassOn();
    const d = depthTokens(t, { glass });
    if (glass) {
      const syncKey = `${t.chrome ?? ""}:${t.surface ?? ""}`;
      if (this._syncedGlassBg !== syncKey) {
        this._syncedGlassBg = syncKey;
        syncGlassLayout(t);
      }
    } else {
      this._syncedGlassBg = null;
    }
    const spaceList = spaces();
    const space = spaceList.find((s) => s.active) ?? spaceList[0];
    const foc = focused();
    const allPanes = panes();
    const activePane =
      (foc?.pane ? allPanes.find((p) => p.pane === foc.pane) : null) ??
      allPanes.find((p) => p.focused);
    const list = agents();

    const blockedAgents = list.filter((a) => a.status === "blocked");
    const workingAgents = list.filter((a) => a.status === "working");
    const doneAgents = list.filter((a) => a.status === "done");
    const total = list.length;

    const spaceName = space?.name === "~" ? "Home" : space?.name || "Workspace";
    const hostLabel = space?.machine ? `${space.machine} / ${spaceName}` : spaceName;
    const branch = activePane?.branch ?? space?.branch ?? null;
    const rawCwd = activePane?.cwd ?? space?.folder ?? "";
    const cwd = shortPath(rawCwd, home());
    const cwdLeaf = rawCwd.replace(/\/+$/, "").split("/").pop() || "";
    const showCwd =
      Boolean(cwd) &&
      cwd !== "~" &&
      cwdLeaf.toLowerCase() !== spaceName.toLowerCase();

    const win = appWindow();
    const mac = win?.platform === "macos";
    const paletteKey = keyHint("app.palette", mac);
    const pickerKey = keyHint("mod.open:picker", mac);

    const rootTree = layout();
    const statusPanel = findNode(rootTree, "zero-herdr");
    const statusOpen = Boolean(statusPanel && !statusPanel.hidden);

    const activeAgent =
      (foc?.agent ? list.find((a) => a.address === foc.agent) : null) ??
      (foc?.pane ? list.find((a) => a.pane === foc.pane) : null) ??
      (foc?.terminal ? list.find((a) => a.address === foc.terminal) : null) ??
      null;
    const codexSpeed = shared(CODEX_SPEED_KEY);
    const showCodexSpeed = Boolean(
      codexSpeed &&
      activeAgent &&
      activeAgent.address === codexSpeed.address &&
      (activeAgent.app === "codex" || activeAgent.program?.key === "codex")
    );
    const speedColor =
      codexSpeed?.colorKey === "plum" ? (t.ansi5 ?? t.accent)
      : codexSpeed?.colorKey === "teal" ? (t.ansi6 ?? t.done)
      : codexSpeed?.colorKey === "amber" ? (t.ansi3 ?? t.accent)
      : codexSpeed?.boosted ? t.accent
      : t.dim;

    // 动态 Agent 聚合状态色与文案
    const urgentStatus =
      blockedAgents.length > 0
        ? "blocked"
        : workingAgents.length > 0
          ? "working"
          : doneAgents.length > 0
            ? "done"
            : "idle";
    const dotColor =
      urgentStatus === "blocked"
        ? t.blocked ?? t.ansi3
        : urgentStatus === "working"
          ? t.accent ?? t.working
          : urgentStatus === "done"
            ? t.done ?? t.ansi2
            : total > 0
              ? t.dim
              : t.border;

    const capsuleLabel =
      blockedAgents.length > 0 ? `${blockedAgents.length} needs input`
      : workingAgents.length > 0 ? `${workingAgents.length} working`
      : doneAgents.length > 0 ? `${doneAgents.length} finished`
      : `${total} ${total === 1 ? "agent" : "agents"}`;
    const capsuleSub =
      blockedAgents.length > 0 && total > blockedAgents.length ? `· ${total}`
      : workingAgents.length > 0 && total > workingAgents.length ? `· ${total} agents`
      : doneAgents.length > 0 && total > doneAgents.length ? `· ${total} agents`
      : total > 0 && urgentStatus === "idle" ? "· idle"
      : "";
    const capsuleTip =
      blockedAgents.length > 0 ? "All spaces · jump to the agent waiting for input"
      : workingAgents.length > 0 ? "All spaces · cycle working agents"
      : total > 0 ? "All spaces · cycle agents"
      : "No active agents";
    const jumpAgent = () => {
      const target = blockedAgents[0] ?? doneAgents[0];
      if (target) run("agent.focus", { terminal: target.address });
      else if (total > 0) run("agent.next");
    };
    if (this.capsuleState) {
      this.capsuleState.status = urgentStatus;
      this.capsuleState.label = capsuleLabel;
      this.capsuleState.sub = capsuleSub;
      this.capsuleState.tooltip = capsuleTip;
      this.capsuleState.onClick = jumpAgent;
      this.capsuleState.visible = true;
      this.capsuleState.compact = true;
      this.capsuleState.sig = `${urgentStatus}:${capsuleLabel}:${capsuleSub}:${motionOn()}`;
    }

    const animate = motionOn();
    const agentPill = this.agentCapsule ?? pill("zero-status-agents", t, d, capsuleTip, jumpAgent)
      .child(div().id("zero-status-agent-dot").size(5).flex_none().rounded_full().bg(dotColor))
      .child(div().text_color(dotColor).font_medium().child(capsuleLabel))
      .when(Boolean(capsuleSub), (el) => el.child(div().text_color(t.dim).child(capsuleSub)));

    return h_flex()
      .id("zero-status-bar")
      .size_full()
      .px(10)
      .gap(6)
      .items_center()
      .bg(d.deskBg)
      .border_t(0.5)
      .border_color(d.divider)
      .font_family(UI)
      .text_size(11)
      .text_color(t.muted)
      .child(
        pill(
          "zero-status-space",
          t,
          d,
          (space?.machine ? `Remote: ${space.machine}` : "This computer") +
            (pickerKey ? ` · Switch (${pickerKey})` : " · Switch space"),
          () => run("mod.open", { name: "picker" })
        )
          .child(
            svg(`mods/zero-ui/icons/${space?.machine ? "server" : "monitor"}.svg`)
              .size(11.5)
              .text_color(t.dim)
          )
          .child(div().max_w(160).truncate().font_medium().text_color(t.foreground).child(hostLabel))
      )
      .when(Boolean(branch), (bar) =>
        bar
          .child(sep(d))
          .child(
            pill(
              "zero-status-branch",
              t,
              d,
              "Toggle Git changes",
              (_e, cx) => this.toggleSidePanel("changes", cx)
            )
              .child(svg("mods/zero-ui/icons/branch.svg").size(11.5).text_color(t.accent))
              .child(div().max_w(140).truncate().text_color(t.muted).child(branch))
          )
      )
      .when(showCwd, (bar) =>
        bar
          .child(sep(d))
          .child(
            pill(
              "zero-status-cwd",
              t,
              d,
              `${rawCwd || cwd} · Toggle files`,
              (_e, cx) => this.toggleSidePanel("files", cx)
            ).child(div().max_w(200).truncate().text_color(t.dim).child(cwd))
          )
      )
      .child(sep(d))
      .child(agentPill)
      .when(showCodexSpeed, (bar) =>
        bar
          .child(sep(d))
          .child(
            pill(
              "zero-status-codex-speed",
              t,
              d,
              `Codex ${codexSpeed.label} · ${codexSpeed.hint}` +
                (statusOpen ? "" : "\nClick to open Telemetry panel"),
              () => {
                if (!statusOpen && statusPanel) openPanelSmooth("zero-herdr");
              }
            )
              .h(19)
              .px(codexSpeed.boosted ? 7 : 6)
              .gap(5)
              .rounded_full()
              .when(Boolean(codexSpeed.boosted), (el) =>
                el
                  .bg(speedColor)
                  .border(0.5)
                  .border_color(withAlpha("#ffffff", "33"))
                  .hover((s) => s.bg(withAlpha(speedColor, "dd")).text_color(t.accent_foreground ?? "#ffffff"))
              )
              .when(!codexSpeed.boosted, (el) =>
                el
                  .bg(withAlpha(t.canvas ?? t.background, "aa"))
                  .border(0.5)
                  .border_color(withAlpha(t.foreground, "16"))
              )
              .when(Boolean(codexSpeed.boosted), (el) =>
                el.child(
                  svg("mods/zero-ui/icons/bolt.svg")
                    .size(10)
                    .flex_none()
                    .text_color(t.accent_foreground ?? "#ffffff")
                )
              )
              .when(!codexSpeed.boosted, (el) =>
                el.child(
                  div()
                    .size(5)
                    .flex_none()
                    .rounded_full()
                    .bg(codexSpeed.id === "flex" ? speedColor : t.foreground)
                )
              )
              .child(
                div()
                  .text_color(codexSpeed.boosted ? (t.accent_foreground ?? "#ffffff") : t.foreground)
                  .font_medium()
                  .child(codexSpeed.short)
              )
              .when(Boolean(codexSpeed.badge) && codexSpeed.badge !== codexSpeed.short, (el) =>
                el.child(
                  div()
                    .font_family(MONO)
                    .text_size(9.5)
                    .text_color(codexSpeed.boosted ? withAlpha(t.accent_foreground ?? "#ffffff", "dd") : t.muted)
                    .child(codexSpeed.badge)
                )
              )
          )
      )
      .child(div().flex_1().min_w(8))
      .child(
        pill(
          "zero-status-glass-toggle",
          t,
          d,
          glass ? "Frosted glass on · click for solid UI" : "Solid UI · click for frosted glass",
          (_e, cx) => {
            this._syncedGlassBg = null;
            setGlassMode(!glass, t);
            cx.notify();
          }
        )
          .gap(6)
          .child(miniSwitch("zero-switch-glass", glass, t, d, animate))
          .child(
            div()
              .text_color(glass ? t.foreground : t.dim)
              .child("Glass")
          )
      )
      .child(sep(d))
      .when(Boolean(statusPanel), (bar) =>
        bar
          .child(
            pill(
              "zero-status-panel-toggle",
              t,
              d,
              statusOpen ? "Hide telemetry panel" : "Show telemetry panel",
              (_e, cx) => (statusOpen ? closePanelSmooth("zero-herdr", cx) : openPanelSmooth("zero-herdr"))
            )
              .gap(6)
              .child(miniSwitch("zero-switch-telemetry", statusOpen, t, d, animate))
              .child(
                div()
                  .text_color(statusOpen ? t.muted : t.dim)
                  .child("Telemetry")
              )
          )
          .child(sep(d))
      )
      .child(
        pill("zero-status-palette", t, d, "Command palette", () => run("app.palette"))
          .when(Boolean(paletteKey), (el) =>
            el.child(
              div()
                .px(5)
                .h(16)
                .rounded(4.5)
                .bg(d.keycapBg)
                .border(0.5)
                .border_color(d.keycapBorder)
                .flex()
                .items_center()
                .font_family(MONO)
                .text_size(9.5)
                .text_color(t.muted)
                .child(paletteKey)
            )
          )
          .child(div().text_color(t.dim).child("Commands"))
      );
  }
}
