import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings } from "herdr";
import { UI } from "./zero-tokens.js";
import { closePanelSmooth, depthTokens, glassOn, motionOn, openPanelSmooth, programIcon, withAlpha } from "./zero-kit.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class ZeroTabs extends View {
  init() {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) openPanelSmooth("panel", want);
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const glass = glassOn();
    const d = depthTokens(t, { glass });
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const hoverBg = d.hoverPill;
    const idleBg = "#00000000";
    const activeTabBg = d.pillBg;
    const barBg = d.deskBg;
    const mutedFg = glass ? withAlpha(t.foreground, "cc") : t.muted;
    const dimFg = glass ? withAlpha(t.foreground, "aa") : t.dim;
    const animate = motionOn();

    const button = (id, content, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(7)
      .text_color(mutedFg).cursor_pointer()
      .hover(s => s.bg(hoverBg).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(content);

    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const showSep = i > 0 && !c.active && !shown[i - 1]?.active;
      const tabNode = h_flex().id(`tab-${c.id}`).relative().overflow_hidden().h(24).px(10).gap(6).rounded(7).items_center().flex_none().text_size(12).cursor_pointer()
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .bg(c.active ? activeTabBg : idleBg).text_color(c.active ? t.foreground : mutedFg)
        .when(!c.active, el => el.hover(s => s.bg(hoverBg).text_color(t.foreground)))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(programIcon(program, 13, c.active ? t.foreground : mutedFg)))
        .child(div().max_w(170).truncate().when(c.active, el => el.font_medium()).child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/zero-ui/icons/spinner.svg").size(11.5).flex_none().text_color(t.working).when(animate, s => s.spin(900))))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(5.5).rounded_full().bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).size(15).rounded(5).flex().items_center().justify_center().text_color(dimFg).hover(s => s.bg(hoverBg).text_color(t.foreground)).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/zero-ui/icons/close.svg").size(10.5))))
        .when(c.active, el => el.child(
          div().absolute().bottom(0).left(0).right(0).h(1.5).flex().justify_center()
            .child(div().w(14).h(1.5).rounded_full().bg(t.accent))
        ));
      if (!showSep) return tabNode;
      return h_flex().id(`tab-slot-${c.id}`).h_full().items_center().flex_none()
        .child(div().w(1).h(10).mx(1).flex_none().bg(d.divider))
        .child(tabNode);
    };

    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 66) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);

    const panelItems = [
      enabled.includes("files") ? { id: "files", text: "Files", icon: "mods/zero-ui/icons/file.svg" } : null,
      enabled.includes("changes") ? { id: "changes", text: "Changes", icon: "mods/zero-ui/icons/branch.svg" } : null,
    ].filter(Boolean);
    const activePanelIdx = panel && !panel.hidden ? panelItems.findIndex(p => p.id === body?.active) : -1;
    if (activePanelIdx >= 0) this.lastPanelIdx = activePanelIdx;
    const thumbIdx = activePanelIdx >= 0 ? activePanelIdx : (this.lastPanelIdx ?? 0);
    const SEG_W = 78;
    const SEG_GAP = 2;

    const panelSegment = ({ id, text, icon: iconPath }) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).w(SEG_W).h(24).gap(5).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
        .text_size(11.5).text_color(on ? t.foreground : mutedFg)
        .when(on, el => el.font_medium())
        .when(!on, el => el.hover(s => s.bg(hoverBg).text_color(t.foreground)))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          if (on) closePanelSmooth("panel", cx);
          else openPanelSmooth("panel", id);
        })
        .child(svg(iconPath).size(12.5).text_color(on ? t.accent : mutedFg))
        .child(text);
    };

    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(6).items_center().font_family(UI)
      .bg(barBg)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(
        h_flex().flex_1().min_w(0).h_full().items_center().gap(4)
          .child(
            h_flex().id("tab-dock").max_w_full().min_w(0).h(28).p(2).items_center().rounded(9)
              .bg(d.dockTrackBg)
              .child(h_flex().id("tab-scroll").min_w(0).h(24).items_center().gap(1).overflow_x_scrollbar().track_scroll(this.scroll)
                .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
                .children(shown.map(item)))
          )
          .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      )
      .when(panelItems.length > 0, el =>
        el.child(
          h_flex().id("panel-dock").relative().flex_none().h(28).p(2).gap(SEG_GAP).items_center().rounded(9)
            .bg(d.dockTrackBg)
            .child(
              div().id("panel-switch-thumb").absolute().top(2).left(2 + thumbIdx * (SEG_W + SEG_GAP)).w(SEG_W).h(24).rounded(7)
                .bg(d.pillBg)
                .opacity(activePanelIdx >= 0 ? 1 : 0)
                .when(animate, thumb => thumb
                  .spring("left", { response: 220, damping: 0.82 })
                  .transition("opacity", { duration: 140, easing: "ease-out" })
                )
                .child(
                  div().absolute().bottom(0).left(0).right(0).h(1.5).flex().justify_center()
                    .child(div().w(12).h(1.5).rounded_full().bg(t.accent))
                )
            )
            .children(panelItems.map(panelSegment))
        )
      )
      .when(w?.buttons, el => el.child(button("minimize", "−", () => run("window.minimize")))
        .child(button("maximize", w.maximized ? "❐" : "□", () => run("window.maximize")))
        .child(button("close-window", svg("mods/zero-ui/icons/close.svg").size(13), () => run("window.close"))));
  }
}
