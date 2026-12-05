import { View, div, svg } from "gpui-kit";
import { v_flex } from "gpui-base";
import { agents, layout, run, theme } from "herdr";
import { depthTokens, glassOn, openPanelSmooth } from "./zero-kit.js";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class ZeroHerdrToggle extends View {
  syncRail(cx) {
    if (this.railSync) return;
    this.railSync = true;
    cx.timer.after(0, () => {
      this.railSync = false;
      const tree = layout();
      const panel = findNode(tree, "zero-herdr");
      const rail = findNode(tree, "status-rail");
      if (!panel || !rail || Boolean(panel.hidden) !== Boolean(rail.hidden)) return;
      if (panel.hidden) openPanelSmooth("status-rail");
      else run("layout.hide", { id: "status-rail" });
    });
  }

  render(cx) {
    const tree = layout();
    const panel = findNode(tree, "zero-herdr");
    const rail = findNode(tree, "status-rail");
    if (panel && rail) {
      if (Boolean(panel.hidden) === Boolean(rail.hidden)) this.syncRail(cx);
      return div();
    }
    if (!panel || !panel.hidden) return div();

    const t = theme();
    const glass = glassOn();
    const d = depthTokens(t, { glass });
    const agentList = agents();
    const status = agentList.some((agent) => agent.status === "blocked")
      ? "blocked"
      : agentList.some((agent) => agent.status === "working")
        ? "working"
        : agentList.some((agent) => agent.status === "done")
          ? "done"
          : "idle";
    const color = t[status] ?? t.dim;

    return v_flex()
      .id("status-toggle-open")
      .w(28)
      .h(56)
      .items_center()
      .justify_center()
      .gap(9)
      .rounded(10)
      .bg(d.panelBg)
      .border(1)
      .border_color(d.cardBorder)
      .when(!glass, (el) => el.shadow_sm())
      .cursor_pointer()
      .text_color(t.dim)
      .hover((style) => style.bg(d.hoverPill).text_color(t.foreground))
      .tooltip("All spaces' agent status · open the panel")
      .on_click(() => openPanelSmooth("zero-herdr"))
      .child(
        div()
          .size(5)
          .rounded_full()
          .bg(color)
          .when(status === "working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1600 }))
      )
      .child(svg("mods/zero-ui/icons/panel-right.svg").size(14));
  }
}
