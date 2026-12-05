// Pure data helpers extracted from main.js (C01). No herdr imports, no
// element builders: every export is a pure function of its arguments, so the
// Node test suite can run without the app (zero-herdr/tests/).

/** Shorten an absolute path under home to "~/...". */
export function folder(cwd, homeDir) {
  if (!cwd) return "";
  return cwd === homeDir ? "~" : cwd.startsWith(homeDir + "/") ? "~" + cwd.slice(homeDir.length) : cwd;
}

/** "6m 59s" style elapsed text from milliseconds. */
export function formatDuration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Compact local timestamp for the next quota reset. */
export function formatResetTime(epochSeconds, now = Date.now()) {
  if (epochSeconds == null || epochSeconds === "" || typeof epochSeconds === "boolean") return null;
  const reset = new Date(Number(epochSeconds) * 1000);
  if (!Number.isFinite(reset.getTime())) return null;
  const current = new Date(now);
  const time = `${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")}`;
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
  if (sameDay(reset, current) || sameDay(reset, tomorrow)) return time;
  const year = reset.getFullYear() === current.getFullYear() ? "" : `${reset.getFullYear()}/`;
  return `${year}${reset.getMonth() + 1}/${reset.getDate()} ${time}`;
}

/** Compact remaining time until a quota reset: "28m", "4h 37m", "6d 15h". */
export function formatResetCountdown(epochSeconds, now = Date.now()) {
  if (epochSeconds == null || epochSeconds === "" || typeof epochSeconds === "boolean") return null;
  const target = Number(epochSeconds) * 1000;
  if (!Number.isFinite(target)) return null;
  const ms = target - now;
  if (ms <= 0) return "now";
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) return minutes ? `${totalHours}h ${minutes}m` : `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours ? `${days}d ${hours}h` : `${days}d`;
}

/** Combined quota + time pace model for a reset window. */
export function quotaPace(remainingQuota, epochSeconds, windowMs, now = Date.now()) {
  const target = Number(epochSeconds) * 1000;
  if (!Number.isFinite(target) || !Number.isFinite(windowMs) || windowMs <= 0) {
    return { elapsed: 0, remainingMs: 0, state: "healthy", label: "On pace" };
  }
  const remainingMs = Math.max(0, target - now);
  const remainingTimePct = Math.max(0, Math.min(100, (remainingMs / windowMs) * 100));
  const elapsed = 100 - remainingTimePct;
  const left = remainingQuota != null && Number.isFinite(Number(remainingQuota))
    ? Math.max(0, Math.min(100, Number(remainingQuota)))
    : null;
  const used = left != null ? 100 - left : null;
  const resettingThreshold = windowMs >= 24 * 60 * 60_000 ? 6 * 60 * 60_000 : 30 * 60_000;
  const resettingSoon = remainingMs <= resettingThreshold;

  if (left != null && (left <= 5 || (left <= 20 && remainingTimePct > 10))) {
    return { elapsed, remainingMs, state: "critical", label: "Low quota" };
  }
  if (resettingSoon) {
    return { elapsed, remainingMs, state: "resetting", label: "Resetting soon" };
  }
  if (used != null && (used > elapsed + 20 || (left <= 35 && remainingTimePct > 25))) {
    return { elapsed, remainingMs, state: "fast", label: "Burning fast" };
  }
  return { elapsed, remainingMs, state: "healthy", label: "On pace" };
}

/** Concise tooltip text for a quota reset (avoids wide Date.toString overflow). */
export function formatResetTooltip(epochSeconds, tzLabel = "", now = Date.now(), paceLabel = "") {
  if (epochSeconds == null || epochSeconds === "" || typeof epochSeconds === "boolean") return "";
  const reset = new Date(Number(epochSeconds) * 1000);
  if (!Number.isFinite(reset.getTime())) return "";
  const date = `${reset.getMonth() + 1}/${reset.getDate()}`;
  const time = `${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")}`;
  const left = formatResetCountdown(epochSeconds, now);
  const parts = [`Resets ${date} ${time}`];
  if (left) parts.push(`in ${left}`);
  if (paceLabel) parts.push(paceLabel);
  if (tzLabel) parts.push(tzLabel);
  return parts.join(" · ");
}

/** `git status --porcelain=v2 --branch` output -> {branch, changed, ahead, behind}. */
export function parseGitStatus(output) {
  const result = { branch: null, changed: 0, ahead: 0, behind: 0 };
  for (const line of output.split("\n")) {
    if (line.startsWith("# branch.head ")) result.branch = line.slice(14);
    if (line.startsWith("# branch.ab ")) {
      const match = line.match(/\+(\d+) -(\d+)/);
      if (match) {
        result.ahead = Number(match[1]);
        result.behind = Number(match[2]);
      }
    }
    if (/^(?:1|2|u|\?) /.test(line)) result.changed += 1;
  }
  return result;
}

/** Kimi terminal footer "context: 42% (90k / 256k)" -> {percent, used, total}. */
export function parseKimiUsage(output) {
  const match = output.match(/context:\s*(\d+(?:\.\d+)?)%\s*\((\d+(?:\.\d+)?[kKM]?)\s*\/\s*(\d+(?:\.\d+)?[kKM]?)\)/);
  if (!match) return null;
  return { percent: Number(match[1]), used: match[2], total: match[3] };
}

export function usagePercent(value) {
  return value != null && Number.isFinite(Number(value))
    ? Math.max(0, Math.min(100, Number(value)))
    : null;
}

/** Strip leading punctuation/symbols from terminal titles. */
export function cleanTitle(title) {
  return (title ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

/** Best human title for the session: the named tab, else the terminal title
 *  when it says something real, else the space name. */
export function taskTitle(agent, tab, space) {
  if (tab?.named && tab.name) return tab.name;
  const title = cleanTitle(agent?.title);
  const generic = [agent?.program?.name, agent?.app, agent?.address, space?.name]
    .filter(Boolean)
    .map((value) => value.toLowerCase());
  if (title && !generic.includes(title.toLowerCase()) && !/^t[0-9a-z]+$/i.test(title) && !/^[~/]/.test(title)) {
    return title;
  }
  return space?.name ?? "No active task";
}

/** Clean model display name and strip duplicate trailing effort suffix when effort is shown separately. */
export function normalizeModelName(rawModel, effort = null) {
  if (!rawModel) return null;
  let name = String(rawModel).trim().replace(/^gpt/i, "GPT").replace(/astra/i, "Astra");
  if (effort) {
    name = name.replace(/\s*\((?:none|off|minimal|min|low|medium|med|high|xhigh|x-high|extra[\s_-]*high|max|maximum)\)\s*$/i, "").trim();
  }
  return name || null;
}

/** Semantic profile (bars 0..5, label, short, hint, tier, colorKey) for a reasoning effort level. */
export function effortProfile(effort) {
  if (effort == null || effort === "") return null;
  const raw = String(effort).trim();
  const key = raw.toLowerCase().replace(/[\s_-]+/g, "");
  if (key === "none" || key === "off") return { level: 0, bars: 0, label: "Off", short: "Off", hint: "No extended thinking", tier: "idle", colorKey: "muted" };
  if (key === "minimal" || key === "min") return { level: 1, bars: 1, label: "Minimal", short: "Min", hint: "Fastest · minimal reasoning", tier: "low", colorKey: "done" };
  if (key === "low") return { level: 1, bars: 1, label: "Low", short: "Low", hint: "Fast & light reasoning", tier: "low", colorKey: "done" };
  if (key === "medium" || key === "med" || key === "default" || key === "normal") return { level: 2, bars: 2, label: "Medium", short: "Med", hint: "Balanced speed and depth", tier: "mid", colorKey: "teal" };
  if (key === "high") return { level: 3, bars: 3, label: "High", short: "High", hint: "Deep multi-step reasoning", tier: "high", colorKey: "amber" };
  if (key === "xhigh" || key === "extrahigh") return { level: 4, bars: 4, label: "X-High", short: "X-High", hint: "Extended reasoning depth", tier: "xhigh", colorKey: "accent" };
  if (key === "max" || key === "maximum") return { level: 5, bars: 5, label: "Max", short: "Max", hint: "Heavy maximum compute", tier: "max", colorKey: "blocked" };
  if (key === "ultra") return { level: 6, bars: 5, label: "Ultra", short: "Ultra", hint: "Unbounded frontier depth", tier: "ultra", colorKey: "plum" };
  const label = raw.charAt(0).toUpperCase() + raw.slice(1);
  return { level: 2, bars: 2, label, short: label, hint: "Reasoning effort", tier: "mid", colorKey: "accent" };
}

/** E02: model/effort/speed identifiers accepted into the switch command. */
export function isValidModelOption(value) {
  return /^[a-zA-Z0-9._-]+$/.test(String(value ?? ""));
}

/** Canonical Codex service tier key: default | priority | flex | ultrafast. */
export function normalizeServiceTier(tier) {
  if (tier == null || tier === "") return "default";
  const key = String(tier).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (key === "default" || key === "standard" || key === "normal" || key === "auto") return "default";
  if (key === "priority" || key === "fast") return "priority";
  if (key === "flex") return "flex";
  if (key === "ultrafast" || key === "ultra_fast") return "ultrafast";
  return key;
}

/** CLI value accepted by Codex `/model --speed=<tier>`. */
export function speedCliArg(tier) {
  const key = normalizeServiceTier(tier);
  if (key === "default") return "standard";
  if (key === "priority") return "fast";
  return key;
}

/** Extract compact multiplier badge ("2×", "1.5×") from a tier description. */
export function speedMultiplier(description) {
  const match = /\b(\d+(?:\.\d+)?)x\b/i.exec(String(description ?? ""));
  return match ? `${match[1]}×` : null;
}

/** Semantic profile for a Codex service tier / speed mode. */
export function speedProfile(tier, modelMeta = null) {
  const id = normalizeServiceTier(tier);
  const catalogTier = (modelMeta?.serviceTiers ?? []).find(
    (entry) => normalizeServiceTier(entry?.id ?? entry?.name) === id
  );
  const mult = speedMultiplier(catalogTier?.description);
  if (id === "priority") {
    return {
      id,
      cliArg: "fast",
      label: catalogTier?.name || "Fast",
      short: catalogTier?.name || "Fast",
      badge: mult || "Fast",
      bars: 2,
      hint: catalogTier?.description || "Faster responses, increased usage",
      colorKey: "accent",
      boosted: true,
      shimmer: 2200,
    };
  }
  if (id === "ultrafast") {
    return {
      id,
      cliArg: "ultrafast",
      label: catalogTier?.name || "Ultrafast",
      short: "Ultra",
      badge: mult || "Ultra",
      bars: 3,
      hint: catalogTier?.description || "Fastest available responses",
      colorKey: "plum",
      boosted: true,
      shimmer: 1350,
    };
  }
  if (id === "flex") {
    return {
      id,
      cliArg: "flex",
      label: catalogTier?.name || "Flex",
      short: "Flex",
      badge: "Flex",
      bars: 1,
      hint: catalogTier?.description || "Lower cost · flexible latency",
      colorKey: "teal",
      boosted: false,
      shimmer: 0,
    };
  }
  if (id === "default") {
    return {
      id: "default",
      cliArg: "standard",
      label: "Standard",
      short: "Standard",
      badge: "1×",
      bars: 1,
      hint: "Standard speed · baseline usage",
      colorKey: "muted",
      boosted: false,
      shimmer: 0,
    };
  }
  const label = catalogTier?.name || id.charAt(0).toUpperCase() + id.slice(1);
  return {
    id,
    cliArg: id,
    label,
    short: label,
    badge: mult || label,
    bars: 2,
    hint: catalogTier?.description || "Service tier",
    colorKey: "amber",
    boosted: true,
    shimmer: 2600,
  };
}

/** Ordered speed options for the active Codex model, always anchored by Standard. */
export function speedOptionsForModel(modelMeta, currentTier = "default") {
  const active = normalizeServiceTier(currentTier);
  const ids = ["default"];
  for (const entry of modelMeta?.serviceTiers ?? []) {
    const id = normalizeServiceTier(entry?.id ?? entry?.name);
    if (id && !ids.includes(id)) ids.push(id);
  }
  if (active && !ids.includes(active)) ids.push(active);
  return ids.map((id) => ({ ...speedProfile(id, modelMeta), selected: id === active }));
}

/** Parse live model/effort/speed from a Codex terminal screen (new sessions before first rollout). */
export function parseCodexTerminalState(screen, models = []) {
  if (!screen) return null;
  const EFFORT_SET = new Set(["none", "off", "minimal", "min", "low", "medium", "med", "high", "xhigh", "max", "ultra"]);
  const SPEED_SET = new Set(["standard", "default", "fast", "priority", "flex", "ultrafast"]);
  const aliasToId = new Map();
  for (const m of models ?? []) {
    if (m?.id) aliasToId.set(String(m.id).toLowerCase(), m.id);
    if (m?.name) aliasToId.set(String(m.name).toLowerCase(), m.id ?? m.name);
  }
  const resolveModel = (token) => aliasToId.get(String(token ?? "").toLowerCase()) ?? token;

  let found = null;
  for (const rawLine of String(screen).split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. Explicit switch confirmation line printed by Codex TUI:
    //    "• Model changed to gpt-6.2-sol low fast for this session only"
    const changed = /Model changed to\s+([a-zA-Z0-9._-]+)((?:\s+[a-zA-Z0-9_-]+){0,3})/i.exec(line);
    if (changed) {
      const model = resolveModel(changed[1]);
      const rest = (changed[2] ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
      let effort = null;
      let serviceTier = null;
      for (const tok of rest) {
        if (tok === "for" || tok === "this") break;
        const clean = tok.replace(/-/g, "");
        if (!effort && EFFORT_SET.has(clean)) effort = clean;
        else if (!serviceTier && SPEED_SET.has(clean)) serviceTier = normalizeServiceTier(clean);
      }
      found = {
        model: model || found?.model || null,
        effort: effort || found?.effort || null,
        serviceTier: serviceTier || found?.serviceTier || null,
      };
      continue;
    }

    // 2. Startup banner or bottom status bar line:
    //    "model: gpt-6.2-sol medium /model to change"
    //    "GPT-6.2-Sol medium fast · ~/code/gd_skills"
    const banner = /^model:\s+([a-zA-Z0-9._-]+)((?:\s+[a-zA-Z0-9_-]+){0,2})/i.exec(line);
    const footer = !banner && line.includes("·")
      ? /^([a-zA-Z0-9._-]+(?:\s+[a-zA-Z0-9._-]+)?)\s+(none|off|minimal|min|low|medium|med|high|xhigh|max|ultra)(?:\s+(standard|default|fast|priority|flex|ultrafast))?\s*·/i.exec(line)
      : null;
    if (banner) {
      const model = resolveModel(banner[1]);
      const rest = (banner[2] ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
      let effort = null;
      let serviceTier = null;
      for (const tok of rest) {
        const clean = tok.replace(/-/g, "");
        if (!effort && EFFORT_SET.has(clean)) effort = clean;
        else if (!serviceTier && SPEED_SET.has(clean)) serviceTier = normalizeServiceTier(clean);
      }
      found = {
        model: model || found?.model || null,
        effort: effort || found?.effort || null,
        serviceTier: serviceTier || found?.serviceTier || null,
      };
    } else if (footer) {
      const key = footer[1].trim().toLowerCase();
      if (aliasToId.size === 0 || aliasToId.has(key)) {
        found = {
          model: resolveModel(footer[1].trim()),
          effort: footer[2].toLowerCase().replace(/-/g, ""),
          serviceTier: footer[3] ? normalizeServiceTier(footer[3]) : "default",
        };
      }
    }
  }
  return found;
}

/** E06: true when a fresh session payload proves the switch landed. */
export function switchLanded(data, pick) {
  if (!data || (pick.kind !== "model" && pick.kind !== "effort" && pick.kind !== "speed")) return false;
  if (pick.kind === "model") return data.model === pick.value;
  if (pick.kind === "speed") return normalizeServiceTier(data.serviceTier) === normalizeServiceTier(pick.value);
  return data.effort === pick.value;
}
