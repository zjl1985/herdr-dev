// Read-only bridge: independent of the Codex terminal footer.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

function matchingThreads(rows, title) {
  const clean = title.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  return rows.filter(r => [r.name, r.title].filter(Boolean).some(name => clean === name || clean.startsWith(name + ' | ')));
}

function chooseThread(rows, title) {
  const matches = matchingThreads(rows, title);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const sorted = [...matches].sort((a, b) => Number(b?.updated_at ?? 0) - Number(a?.updated_at ?? 0));
    const first = Number(sorted[0]?.updated_at);
    const second = Number(sorted[1]?.updated_at);
    if (Number.isFinite(first) && Number.isFinite(second) && first - second > 60) {
      return sorted[0];
    }
  }
  return null;
}
function parseUsage(text) {
  let info = null, limits = null, model = null, effort = null, serviceTier = null, updatedAt = null;
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type === 'turn_context' && row.payload) {
      if (row.payload.model) model = row.payload.model;
      if (row.payload.effort) effort = row.payload.effort;
      if (Object.prototype.hasOwnProperty.call(row.payload, 'service_tier')) {
        serviceTier = row.payload.service_tier || 'default';
      }
      continue;
    }
    if (row.type !== 'event_msg') continue;
    if (row.payload?.type === 'thread_settings_applied' && row.payload.thread_settings) {
      const settings = row.payload.thread_settings;
      if (settings.model) model = settings.model;
      if (settings.reasoning_effort) effort = settings.reasoning_effort;
      if (Object.prototype.hasOwnProperty.call(settings, 'service_tier')) {
        serviceTier = settings.service_tier || 'default';
      }
      continue;
    }
    if (row.payload?.type !== 'token_count') continue;
    if (row.payload.info) info = row.payload.info;
    if (row.payload.rate_limits) limits = row.payload.rate_limits;
    updatedAt = row.timestamp;
  }
  const used = info?.last_token_usage?.total_tokens;
  const total = info?.model_context_window;
  const windows = [limits?.primary, limits?.secondary].filter(Boolean);
  const weekly = windows.find(w => w.window_minutes === 10080);
  const fiveHour = windows.find(w => w.window_minutes === 300);
  return {
    model,
    effort,
    serviceTier,
    context: Number.isFinite(used) && total > 0 ? { used, total, percent: total <= 12000 ? 100 : 100 - Math.round(100 * Math.max(0, total - 12000 - Math.max(0, used - 12000)) / (total - 12000)) } : null,
    weekly: weekly ? { left: Math.max(0, Math.min(100, 100 - weekly.used_percent)), resetsAt: weekly.resets_at } : null,
    fiveHour: fiveHour ? { left: Math.max(0, Math.min(100, 100 - fiveHour.used_percent)), resetsAt: fiveHour.resets_at } : null,
    updatedAt,
  };
}
function readConfigDefaults(root) {
  const result = { model: null, effort: null, serviceTier: null };
  try {
    const raw = fs.readFileSync(path.join(root, 'config.toml'), 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[')) break;
      const modelMatch = /^model\s*=\s*"([^"]+)"/.exec(trimmed);
      if (modelMatch) result.model = modelMatch[1];
      const effortMatch = /^model_reasoning_effort\s*=\s*"([^"]+)"/.exec(trimmed);
      if (effortMatch) result.effort = effortMatch[1];
      const tierMatch = /^service_tier\s*=\s*"([^"]+)"/.exec(trimmed);
      if (tierMatch) result.serviceTier = tierMatch[1];
    }
  } catch {}
  return result;
}
function readConfigServiceTier(root) {
  return readConfigDefaults(root).serviceTier;
}
function readModels(root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'models_cache.json'), 'utf8')).models
      .filter(m => m.visibility === 'list')
      .map(m => ({
        id: m.slug,
        name: m.display_name,
        efforts: (m.supported_reasoning_levels || []).map(r => r.effort),
        serviceTiers: (m.service_tiers || []).map(t => ({
          id: t.id,
          name: t.name,
          description: t.description || '',
        })),
        defaultServiceTier: m.default_service_tier || null,
      }));
  } catch { return []; }
}
function queryThreads(dbPath, query) {
  // A running Codex holds the WAL -shm, so a plain -readonly open fails with
  // CANTOPEN. immutable=1 skips shared memory (limitation: WAL frames that
  // are not checkpointed yet stay invisible until the next checkpoint).
  try {
    return JSON.parse(execFileSync('sqlite3', ['-readonly', '-json', dbPath, query], { encoding: 'utf8', timeout: 2500 }) || '[]');
  } catch (error) {
    if (!/unable to open database file/i.test(String(error.message ?? error))) throw error;
    return JSON.parse(execFileSync('sqlite3', ['-readonly', '-json', `file:${dbPath}?immutable=1`, query], { encoding: 'utf8', timeout: 2500 }) || '[]');
  }
}
function readStatus(cwd, title) {
  const root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const query = `SELECT id, name, title, cwd, model, reasoning_effort, rollout_path, updated_at FROM threads WHERE archived=0 AND cwd=${quote(cwd)} ORDER BY updated_at DESC LIMIT 100`;
  let rows = [];
  try {
    rows = queryThreads(path.join(root, 'state_5.sqlite'), query);
  } catch {}
  const thread = chooseThread(rows, title);
  const models = readModels(root);
  const defaults = readConfigDefaults(root);
  if (!thread) {
    if (!defaults.model && models.length === 0) {
      return { error: 'Waiting for matching Codex session' };
    }
    const modelId = defaults.model || models[0]?.id || null;
    const modelMeta = models.find(m => m.id === modelId);
    const serviceTier = defaults.serviceTier || modelMeta?.defaultServiceTier || 'default';
    return {
      pendingSession: true,
      model: modelId,
      effort: defaults.effort || null,
      serviceTier,
      context: null,
      weekly: null,
      fiveHour: null,
      updatedAt: null,
      cwd: cwd || null,
      models,
    };
  }
  const fd = fs.openSync(thread.rollout_path, 'r');
  let text;
  try {
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
    fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    text = buffer.toString('utf8');
  } finally { fs.closeSync(fd); }
  const usage = parseUsage(text);
  const modelId = usage.model || thread.model;
  const modelMeta = models.find(m => m.id === modelId);
  const serviceTier = usage.serviceTier || defaults.serviceTier || modelMeta?.defaultServiceTier || 'default';
  return {
    ...usage,
    id: thread.id,
    title: thread.name || thread.title,
    cwd: thread.cwd,
    model: modelId,
    effort: usage.effort || thread.reasoning_effort,
    serviceTier,
    models,
  };
}
if (require.main === module) {
  try { console.log(JSON.stringify(readStatus(process.argv[2] || '', process.argv[3] || ''))); }
  catch { console.log(JSON.stringify({ error: 'Codex session data unavailable' })); }
}
module.exports = { chooseThread, matchingThreads, parseUsage, queryThreads, readConfigDefaults, readConfigServiceTier, readStatus };
