import { test } from "node:test";
import assert from "node:assert/strict";
import { effortProfile, folder, formatDuration, formatResetCountdown, formatResetTime, formatResetTooltip, normalizeModelName, normalizeServiceTier, parseCodexTerminalState, parseGitStatus, parseKimiUsage, quotaPace, speedCliArg, speedMultiplier, speedOptionsForModel, speedProfile, taskTitle, cleanTitle, isValidModelOption, switchLanded } from "../mods/zero-herdr/data.js";

test("folder shortens home paths", () => {
  assert.equal(folder(null, "/h"), "");
  assert.equal(folder("/h", "/h"), "~");
  assert.equal(folder("/h/code/x", "/h"), "~/code/x");
  assert.equal(folder("/other", "/h"), "/other");
});

test("formatDuration representative outputs", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(45_000), "45s");
  assert.equal(formatDuration(419_000), "6m 59s");
  assert.equal(formatDuration(3_600_000 + 120_000), "1h 2m");
  assert.equal(formatDuration(-5), "0s");
});

test("formatResetTime shows an absolute local reset timestamp", () => {
  const now = new Date(2026, 10, 25, 18, 0).getTime();
  const at = (year, month, day, hour, minute) => new Date(year, month, day, hour, minute).getTime() / 1000;
  assert.equal(formatResetTime(at(2026, 10, 25, 23, 5), now), "23:05");
  assert.equal(formatResetTime(at(2026, 10, 26, 8, 9), now), "08:09");
  assert.equal(formatResetTime(at(2026, 11, 2, 14, 55), now), "12/2 14:55");
  assert.equal(formatResetTime(at(2027, 0, 1, 0, 0), now), "2027/1/1 00:00");
  assert.equal(formatResetTime(null, now), null);
  assert.equal(formatResetTime("invalid", now), null);
});

test("formatResetCountdown, quotaPace and formatResetTooltip combine quota and time", () => {
  const now = new Date(2026, 10, 25, 23, 0).getTime();
  const inMinutes = (m) => (now + m * 60_000) / 1000;
  assert.equal(formatResetCountdown(inMinutes(0), now), "now");
  assert.equal(formatResetCountdown(inMinutes(0.5), now), "<1m");
  assert.equal(formatResetCountdown(inMinutes(28), now), "28m");
  assert.equal(formatResetCountdown(inMinutes(4 * 60 + 37), now), "4h 37m");
  assert.equal(formatResetCountdown(inMinutes(6 * 24 * 60 + 15 * 60), now), "6d 15h");
  assert.equal(formatResetCountdown(null, now), null);

  const fiveH = 5 * 60 * 60_000;
  // 90% left with 4.5h remaining -> healthy
  assert.equal(quotaPace(90, inMinutes(270), fiveH, now).state, "healthy");
  // 45% left (55% used) when only 20% of window elapsed -> burning fast
  assert.equal(quotaPace(45, inMinutes(240), fiveH, now).state, "fast");
  // 15% left with 3h remaining -> critical
  assert.equal(quotaPace(15, inMinutes(180), fiveH, now).state, "critical");
  // 90% left with 20m remaining -> resetting soon (good news, not critical)
  assert.equal(quotaPace(90, inMinutes(20), fiveH, now).state, "resetting");
  // 12% left with 10m remaining -> resetting soon (about to refill)
  assert.equal(quotaPace(12, inMinutes(10), fiveH, now).state, "resetting");
  // 3% left with 10m remaining -> critical (nearly empty right now)
  assert.equal(quotaPace(3, inMinutes(10), fiveH, now).state, "critical");

  const tip = formatResetTooltip(inMinutes(4 * 60 + 37), "UTC+08:00", now, "On pace");
  assert.equal(tip, "Resets 11/26 03:37 · in 4h 37m · On pace · UTC+08:00");
});

test("parseGitStatus handles branch, ahead/behind and changes", () => {
  const out = [
    "# branch.head main",
    "# branch.ab +2 -1",
    "1 .M N... path",
    "? untracked",
    "u A... U path2",
  ].join("\n");
  assert.deepEqual(parseGitStatus(out), { branch: "main", changed: 3, ahead: 2, behind: 1 });
  assert.deepEqual(parseGitStatus(""), { branch: null, changed: 0, ahead: 0, behind: 0 });
  assert.deepEqual(parseGitStatus("# branch.head (detached)"), { branch: "(detached)", changed: 0, ahead: 0, behind: 0 });
});

test("parseKimiUsage parses footer line, else null", () => {
  assert.deepEqual(parseKimiUsage("context: 42% (90k / 256k)"), { percent: 42, used: "90k", total: "256k" });
  assert.deepEqual(parseKimiUsage("context: 10.5% (1.2k / 8k) more"), { percent: 10.5, used: "1.2k", total: "8k" });
  assert.equal(parseKimiUsage("no data"), null);
  assert.equal(parseKimiUsage(""), null);
});

test("taskTitle prefers named tab, real titles, space name fallback", () => {
  const agent = { title: "› Fix the login bug", program: { name: "Codex" }, app: "codex", address: "t1" };
  assert.equal(taskTitle(agent, { named: true, name: "My task" }, { name: "repo" }), "My task");
  assert.equal(taskTitle(agent, { named: false }, { name: "repo" }), "Fix the login bug");
  assert.equal(taskTitle({ ...agent, title: "› Codex" }, { named: false }, { name: "repo" }), "repo");
  assert.equal(taskTitle({ ...agent, title: "› t2p" }, { named: false }, { name: "repo" }), "repo");
  assert.equal(taskTitle(null, null, { name: "repo" }), "repo");
  assert.equal(taskTitle(null, null, null), "No active task");
  assert.equal(cleanTitle("› › hello"), "hello");
});

test("normalizeModelName strips duplicate effort suffix and effortProfile maps tiers", () => {
  assert.equal(normalizeModelName("Gemini 4 Neon (High)", "high"), "Gemini 4 Neon");
  assert.equal(normalizeModelName("Gemini 4 Neon (Medium)", "medium"), "Gemini 4 Neon");
  assert.equal(normalizeModelName("Gemini 4 Neon (High)", null), "Gemini 4 Neon (High)");
  assert.equal(normalizeModelName("gpt-6-astra", "high"), "GPT-6-Astra");
  assert.equal(normalizeModelName(null, "high"), null);

  assert.equal(effortProfile("low").bars, 1);
  assert.equal(effortProfile("low").colorKey, "done");
  assert.equal(effortProfile("medium").bars, 2);
  assert.equal(effortProfile("medium").colorKey, "teal");
  assert.equal(effortProfile("high").bars, 3);
  assert.equal(effortProfile("high").short, "High");
  assert.equal(effortProfile("high").colorKey, "amber");
  assert.equal(effortProfile("xhigh").bars, 4);
  assert.equal(effortProfile("xhigh").short, "X-High");
  assert.equal(effortProfile("xhigh").colorKey, "accent");
  assert.equal(effortProfile("max").bars, 5);
  assert.equal(effortProfile("max").colorKey, "blocked");
  assert.equal(effortProfile("ultra").bars, 5);
  assert.equal(effortProfile("ultra").short, "Ultra");
  assert.equal(effortProfile("ultra").colorKey, "plum");
  assert.equal(effortProfile("none").bars, 0);
  assert.equal(effortProfile(null), null);
});

test("isValidModelOption guards the switch command", () => {
  assert.equal(isValidModelOption("gpt-6-astra"), true);
  assert.equal(isValidModelOption("high"), true);
  assert.equal(isValidModelOption(""), false);
  assert.equal(isValidModelOption("a b"), false);
  assert.equal(isValidModelOption("../x"), false);
  assert.equal(isValidModelOption(null), false);
});

test("switchLanded detects confirmed model/effort/speed only", () => {
  const pick = { kind: "model", value: "gpt-6-astra" };
  assert.equal(switchLanded({ model: "gpt-6-astra", effort: "high" }, pick), true);
  assert.equal(switchLanded({ model: "gpt-5" }, pick), false);
  assert.equal(switchLanded(null, pick), false);
  assert.equal(switchLanded({ effort: "high" }, { kind: "effort", value: "high" }), true);
  assert.equal(switchLanded({ effort: "low" }, { kind: "effort", value: "high" }), false);
  assert.equal(switchLanded({ serviceTier: "priority" }, { kind: "speed", value: "priority" }), true);
  assert.equal(switchLanded({ serviceTier: "priority" }, { kind: "speed", value: "fast" }), true);
  assert.equal(switchLanded({ serviceTier: "default" }, { kind: "speed", value: "standard" }), true);
  assert.equal(switchLanded({ serviceTier: "default" }, { kind: "speed", value: "priority" }), false);
  assert.equal(switchLanded({ model: "x" }, { kind: "banana", value: "x" }), false);
});

test("speed tier helpers map Codex service_tier values, multipliers and options", () => {
  assert.equal(normalizeServiceTier(null), "default");
  assert.equal(normalizeServiceTier("standard"), "default");
  assert.equal(normalizeServiceTier("fast"), "priority");
  assert.equal(normalizeServiceTier("priority"), "priority");
  assert.equal(normalizeServiceTier("flex"), "flex");
  assert.equal(normalizeServiceTier("ultra-fast"), "ultrafast");

  assert.equal(speedCliArg("default"), "standard");
  assert.equal(speedCliArg("priority"), "fast");
  assert.equal(speedCliArg("flex"), "flex");
  assert.equal(speedCliArg("ultrafast"), "ultrafast");

  assert.equal(speedMultiplier("2x speed, increased usage"), "2×");
  assert.equal(speedMultiplier("1.5x speed"), "1.5×");
  assert.equal(speedMultiplier("no multiplier"), null);

  const meta = {
    id: "gpt-6.2-sol",
    serviceTiers: [{ id: "priority", name: "Fast", description: "2x speed, increased usage" }],
  };
  const fast = speedProfile("priority", meta);
  assert.equal(fast.label, "Fast");
  assert.equal(fast.badge, "2×");
  assert.equal(fast.boosted, true);
  assert.equal(fast.colorKey, "accent");

  const std = speedProfile("default", meta);
  assert.equal(std.label, "Standard");
  assert.equal(std.badge, "1×");
  assert.equal(std.boosted, false);

  const options = speedOptionsForModel(meta, "priority");
  assert.deepEqual(options.map((o) => [o.id, o.selected, o.badge]), [
    ["default", false, "1×"],
    ["priority", true, "2×"],
  ]);

  const withFlex = speedOptionsForModel(meta, "flex");
  assert.deepEqual(withFlex.map((o) => [o.id, o.selected]), [
    ["default", false],
    ["priority", false],
    ["flex", true],
  ]);
});

test("parseCodexTerminalState reads live model, effort and speed from Codex TUI screen", () => {
  const models = [
    { id: "gpt-6.2-sol", name: "GPT-6.2-Sol" },
    { id: "gpt-6.2-astra", name: "GPT-6.2-Astra" },
  ];
  assert.deepEqual(
    parseCodexTerminalState("• Model changed to gpt-6.2-sol low fast for this session only", models),
    { model: "gpt-6.2-sol", effort: "low", serviceTier: "priority" }
  );
  assert.deepEqual(
    parseCodexTerminalState("GPT-6.2-Sol medium fast · ~/code/gd_skills", models),
    { model: "gpt-6.2-sol", effort: "medium", serviceTier: "priority" }
  );
  assert.deepEqual(
    parseCodexTerminalState("GPT-6.2-Astra high · ~/code/gd_skills", models),
    { model: "gpt-6.2-astra", effort: "high", serviceTier: "default" }
  );
  assert.deepEqual(
    parseCodexTerminalState("model: gpt-6.2-sol high /model to change", models),
    { model: "gpt-6.2-sol", effort: "high", serviceTier: null }
  );
  assert.equal(parseCodexTerminalState("just normal chat text fast", models), null);
});
