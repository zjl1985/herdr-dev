// 面板头部（Claude 风格）。由 layouts/claude.json 的 pane.header 使用，reveal: hover。
// 按钮在按下时执行并阻止冒泡，避免被头部的聚焦点击或终端吞掉。
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { T, UI, MONO } from "./zero-tokens.js";
import { depthTokens, glassBg, glassOn, gradientLayer, motionOn, programIcon, withAlpha } from "./zero-kit.js";
import { DotLoaderView, StatusCapsuleView } from "./dot-loader.js";
import { panes, props, run, theme, home } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function button(t, id, name, tip, command, args, danger = false) {
  return div()
    .id(id)
    .size(24)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .text_color(t.muted)
    .hover((s) => s.bg(danger ? t.blocked + "1f" : t.hover).text_color(danger ? t.blocked : t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      run(command, args);
    })
    .on_click((_e, cx) => cx.stop_propagation())
    .child(svg(`mods/zero-ui/icons/${name}.svg`).size(14));
}

export default class ClaudePane extends View {
  init(_props, cx) {
    this.loaderState = { active: false, status: "idle", visible: false, program: null, sig: null };
    this.blockedState = { status: "blocked", label: "Needs input", sub: "", visible: false, compact: true, sig: null };
    this.dotLoader = typeof cx?.new === "function"
      ? cx.new(DotLoaderView, { state: this.loaderState, size: 16, interactive: false })
      : null;
    this.blockedCapsule = typeof cx?.new === "function"
      ? cx.new(StatusCapsuleView, { state: this.blockedState })
      : null;
  }

  async close() {
    if (this.dotLoader) try { this.dotLoader.release(); } catch {}
    if (this.blockedCapsule) try { this.blockedCapsule.release(); } catch {}
    this.dotLoader = null;
    this.blockedCapsule = null;
  }

  render() {
    const t = theme();
    const glass = glassOn();
    const d = depthTokens(t, { glass });
    const all = panes();
    const p = all.find((x) => x.pane === props()?.pane);
    if (!p) {
      if (this.loaderState) { this.loaderState.active = false; this.loaderState.visible = false; }
      if (this.blockedState) { this.blockedState.visible = false; }
      return div();
    }
    const pane = p.pane;
    const siblings = all.filter((x) => x.tab === p.tab).length;
    const name =
      ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = programIcon(p.program, 14, t.dim);
    const st = p.status;
    const motionEnabled = motionOn();
    const progKey = p.program?.key ?? p.app ?? null;
    if (this.loaderState) {
      const working = st === "working";
      this.loaderState.active = working;
      this.loaderState.status = st ?? "idle";
      this.loaderState.visible = working;
      this.loaderState.program = progKey;
      this.loaderState.sig = `${working}:${progKey ?? ""}:${motionEnabled}`;
    }
    if (this.blockedState) {
      const blocked = st === "blocked";
      this.blockedState.visible = blocked;
      this.blockedState.sig = `${blocked}:${motionEnabled}`;
    }

    const sheen = gradientLayer(d.paneHeaderTop, d.paneHeaderBottom);
    return h_flex()
      .id(`cpane-head-${pane}`)
      .relative()
      .overflow_hidden()
      .size_full()
      .pl(14)
      .pr(8)
      .gap(8)
      .items_center()
      .bg(glass ? glassBg(t.foreground, "08", true) : t.background)
      .border_t(0.5)
      .border_color(d.paneTopSheen)
      .rounded_t(11.5)
      .font_family(UI)
      .text_size(12)
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(sheen), (el) => el.child(sheen))
      .child(div().absolute().bottom(0).left(14).right(14).h(0.5).bg(glass ? withAlpha(t.foreground, "14") : withAlpha(t.border, d.dark ? "66" : "88")))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).font_family(MONO).text_size(10.5).tooltip(p.cwd ?? "").child(folder(p.cwd)))
      .when(st === "working", (el) =>
        el.child(this.dotLoader ?? svg("mods/zero-ui/icons/spinner.svg").size(12).flex_none().text_color(t.working).when(motionEnabled, s => s.spin(900)))
      )
      .when(st === "blocked", (el) =>
        el.child(
          this.blockedCapsule ?? div().flex_none().px(7).h(18).flex().items_center().rounded_full()
            .bg(t.blocked + "1f").text_size(10.5).font_medium().text_color(t.blocked).child("Needs input")
        )
      )
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded_full().bg(t.done)))
      .child(
        h_flex()
          .flex_none()
          .gap(1)
          .items_center()
          .child(button(t, `cp-r-${pane}`, "split-right", "Split right", "pane.split", { direction: "right", pane }))
          .child(button(t, `cp-d-${pane}`, "split-down", "Split down", "pane.split", { direction: "down", pane }))
          .when(siblings > 1 || p.zoomed, (el) =>
            el.child(
              button(t, `cp-z-${pane}`, p.zoomed ? "unzoom" : "zoom", p.zoomed ? "Show all" : "Zoom", "pane.zoom", { pane })
            )
          )
          .child(div().w(1).h(12).mx(3).bg(t.border))
          .child(button(t, `cp-x-${pane}`, "close", "Close", "pane.close", { pane }, true))
      );
  }
}
