import { PathBuilder, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { formatResetTime, usagePercent } from "./data.js";
import { motionOn, openPanelSmooth, withAlpha } from "./zero-kit.js";
import { MONO, T } from "./zero-tokens.js";

const WIDTH = 54; // The status-rail slot in zero-herdr.json.
const CAP = 27;
const GAP = 7;
const METER_HEIGHT = 48;
const RING_SIZE = 30;
const RING_INSET = 2;

function railPath(height) {
  const bottom = height - CAP;
  return PathBuilder.fill()
    .move_to(WIDTH, 0)
    .cubic_bezier_to(29, 15, WIDTH, 11, 44, 15)
    .line_to(15, 15)
    .cubic_bezier_to(0, CAP, 6, 15, 0, 20)
    .line_to(0, bottom)
    .cubic_bezier_to(15, height - 15, 0, height - 20, 6, height - 15)
    .line_to(29, height - 15)
    .cubic_bezier_to(WIDTH, height, 44, height - 15, WIDTH, height - 11)
    .close()
    .build();
}

function meterArc(value) {
  const center = RING_SIZE / 2;
  const radius = center - RING_INSET;
  const angle = value * Math.PI / 50;
  return PathBuilder.stroke(1.75)
    .move_to(center, RING_INSET)
    .arc_to(radius, radius, 0, value > 50, true,
      center + radius * Math.sin(angle), center - radius * Math.cos(angle))
    .build();
}

function unavailable(model) {
  if (model.sessionUnsupported) return "Available on local terminals only";
  if (!model.adapter) return "Focus a supported agent session";
  if (model.sessionLoading || model.sessionEmpty || model.codex?.pendingSession) return "Waiting for session data";
  return model.sessionError ?? "Unavailable for this session";
}

function percentMeter(id, label, meaning, value, color, error, detail = null) {
  const reading = value != null ? `${Math.round(value)}%` : "—";
  const tip = `${meaning} · ${value != null ? reading : error}${detail ? "\n" + detail : ""}`;
  return { id, label, reading, value, color, tip };
}

function creditMeter(model, p, error) {
  const account = model.accountCredits?.data;
  const pools = [account?.plan, ...(account?.bonus ?? []), ...(account?.addOn ?? [])]
    .filter((pool) => Number.isFinite(pool?.remaining) && Number.isFinite(pool?.total));
  const remaining = pools.reduce((sum, pool) => sum + pool.remaining, 0);
  const total = pools.reduce((sum, pool) => sum + pool.total, 0);
  const value = total > 0 ? usagePercent(remaining / total * 100) : null;
  const reading = remaining >= 1000 ? `${Number((remaining / 1000).toFixed(1))}k` : String(Number(remaining.toFixed(2)));
  const balance = pools.length ? `${Number(remaining.toFixed(2))} cr${model.accountCredits?.state === "stale" ? " · cached" : ""}`
    : model.accountCredits?.message ?? error;
  return { id: "credits", label: "Cr", reading: pools.length ? reading : "—", value,
    color: value != null && value <= 20 ? p.blocked : p.done, tip: `Kiro credits left · ${balance}` };
}

function metersFor(model, p) {
  const error = unavailable(model);
  const context = usagePercent(model.context?.percent);
  const meters = [percentMeter("context", "Ctx", "Context used", context,
    context != null && context >= 80 ? p.blocked : p.accent, error)];
  if (model.isKiro) return [...meters, creditMeter(model, p, error)];

  for (const [id, label, meaning, raw, resetAt] of [
    ["5h", "5h", "5-hour quota left", model.fiveHour, model.fiveHourReset],
    ["7d", "7d", "Weekly quota left", model.weekly, model.weeklyReset],
  ]) {
    const value = usagePercent(raw);
    if (value == null) continue;
    const reset = formatResetTime(resetAt);
    const detail = [reset && `Reset ${reset}`, model.quotaStale && "Cached reading"].filter(Boolean).join(" · ");
    meters.push(percentMeter(id, label, meaning, value, value <= 20 ? p.blocked : p.done, error, detail));
  }
  if (meters.length === 1) meters.push(percentMeter("quota", "Quota", "Available quota", null, p.track, error));
  return meters;
}

function meterView(meter, p) {
  const win = globalThis.window;
  const visible = meter.value != null && meter.value > 0;
  return v_flex().id(`status-rail-${meter.id}`).h(METER_HEIGHT).w_full().flex_none()
    .items_center().justify_center().gap(3).tooltip(meter.tip)
    .child(div().relative().size(RING_SIZE).flex_none().rounded_full().bg(withAlpha(p.text, "0a"))
      .flex().items_center().justify_center()
      .child(div().absolute().inset(RING_INSET - 0.875).rounded_full().border(1.75)
        .border_color(meter.value === 100 ? meter.color : p.track))
      .when(visible && meter.value < 100 && Boolean(win?.paint_path), (el) =>
        el.child(div().absolute().inset_0().child(win.paint_path(meterArc(meter.value), meter.color))))
      .child(div().text_size(9).font_medium().text_color(p.muted).child(meter.label)))
    .child(div().font_family(MONO).text_size(11).text_color(meter.reading === "—" ? p.dim : p.text).child(meter.reading));
}

export function renderStatusRail(model, p, settled) {
  const meters = metersFor(model, p);
  const height = CAP * 2 + meters.length * METER_HEIGHT + (meters.length - 1) * GAP;
  const win = globalThis.window;
  const rail = v_flex().id("status-rail-open").relative().w(WIDTH).h(height).flex_none()
    .py(CAP).gap(GAP).items_center().cursor_pointer()
    .on_click(() => openPanelSmooth("zero-herdr"))
    .when(Boolean(win?.paint_path), (el) =>
      el.child(div().absolute().inset_0().child(win.paint_path(railPath(height), p.popover))))
    .when(!win?.paint_path, (el) => el.bg(p.popover).rounded(12))
    .when(motionOn(), (el) => el.opacity(settled ? 1 : 0).left(settled ? 0 : 8)
      .transition("opacity", { duration: T.duration.drawer, easing: "ease-out" })
      .transition("left", { duration: T.duration.drawer, easing: "ease-out" }))
    .children(meters.map((meter) => meterView(meter, p)));
  return v_flex().size_full().justify_center().items_end().child(rail);
}
