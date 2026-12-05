import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as data from '../mods/zero-herdr/data.js';
import { cardMaterial } from '../mods/zero-herdr/material.js';
import { readKiroAccountUsage } from '../mods/zero-herdr/kiro-usage.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const codexStatus = require('../mods/zero-herdr/codex-status.cjs');
const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, globals, tail) {
  const source = fs.readFileSync(root + file, 'utf8').replace(/^import .*;$/gm, '').replace(/^export default /gm, '').replace(/^export /gm, '');
  const context = vm.createContext({ ...globals });
  vm.runInContext(source + '\n' + tail, context, { filename: file });
  return context;
}
function deferred() { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; }
function panel() {
  let current = { address: 'A', cwd: '/a', app: 'codex' }, calls = 0, confirmations = 0;
  const space = { id: 's', active: true, tabs: [{ id: 't', active: true }] };
  const agent = () => ({ ...current, space: 's', tab: 't', pane: current.address, program: { name: 'Codex' } });
  const children = [];
  const el = new Proxy({}, { get: (_, key) => key === 'when' ? (b, yes, no) => { if (b) yes(el); else if (no) no(el); return el; } : key === 'child' ? (...values) => { children.push(...values); return el; } : () => el });
  const sharedMap = new Map();
  const context = load('mods/zero-herdr/main.js', {
    ...data, cardMaterial, readKiroAccountUsage, renderStatusRail: () => el, DotLoaderView: class {}, StatusCapsuleView: class {}, hc: async () => { throw Error('No terminal'); }, View: class {}, PathBuilder: {}, Date, console, div: () => el, svg: () => el, image: () => el, h_flex: () => el, v_flex: () => el,
    spaces: () => [space], agents: () => [agent()], panes: () => [{ pane: current.address, cwd: current.cwd }], focused: () => ({ pane: current.address }),
    layout: () => ({ id: 'zero-herdr', hidden: false }), viewProps: () => null, appHome: () => '/tmp', home: () => '/home', settings: () => ({ zoom: 1 }),
    invalidateSwitch: () => {}, noteCodexData: () => { confirmations++; return true; }, switchState: () => null, closeOverlay: () => {},
    shared: (k) => sharedMap.get(k) ?? null, setShared: (k, v) => sharedMap.set(k, v), PICKER_KEY: 'picker', SWITCH_KEY: 'switch', CODEX_SPEED_KEY: 'codex-speed',
    palette: () => ({}), programIcon: () => null, motionOn: () => false, glassOn: () => false, withAlpha: (c) => c, statusInfo: () => ({ key: 'idle', label: 'Idle' }),
    closePanelSmooth: () => {}, openPanelSmooth: () => {}, panelClosing: () => false, panelMotion: (node) => node, trackPanelReveal: () => true,
    gradientLayer: () => null, depthTokens: () => ({ cardBorder: '#ffffff16', cardTop: '#2f2d29', cardBottom: '#252320', cardSheen: '#ffffff1e', paneHeaderTop: '#333333', paneHeaderBottom: '#222222', paneTopSheen: '#ffffff1a', pillBg: '#222222', pillTop: '#333333', pillBottom: '#1a1a1a', pillBorder: '#ffffff1c', pillSheen: '#ffffff24', keycapBg: '#222222', keycapTop: '#333333', keycapBottom: '#1a1a1a', keycapBorder: '#ffffff18', keycapSheen: '#ffffff20', wellBorder: '#00000058', wellTop: '#131210', wellBottom: '#1a1917', wellLip: '#ffffff0e' }),
    T: { type: {}, space: {}, radius: {}, hit: {}, icon: {}, duration: {} }, UI: '', MONO: '',
    exec: async () => { calls++; return { stdout: JSON.stringify({ model: 'test', effort: 'high', serviceTier: 'priority', models: [{ id: 'test', name: 'Test', efforts: ['high'], serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }] }], title: current.address }) }; },
  }, 'globalThis.Panel = ZeroHerdr;');
  const view = Object.assign(new context.Panel(), {
    compact: false, readings: { channels: {}, busy: {}, seq: {} }, lastRender: Date.now(), tasks: [],
  });
  view.readings.presenter = view;
  const cx = { notify() {}, spawn(fn) { return fn(cx); } };
  return { view, context, cx, children, sharedMap, read: () => view.readCodex(space, agent(), { cwd: current.cwd }, cx), switchTo: v => { current = { ...current, ...v }; }, calls: () => calls, confirmations: () => confirmations };
}
test('same session is polled repeatedly and confirms unchanged fresh data', async () => {
  const p = panel(); await p.read(); await p.read();
  assert.equal(p.calls(), 2); assert.equal(p.confirmations(), 2);
});
test('failed session reads release the lock and retry', async () => {
  const p = panel(); let n = 0;
  p.context.exec = async () => { if (++n === 1) throw Error('offline'); return { stdout: '{"model":"test"}' }; };
  await p.read(); assert.equal(p.view.channel('codex').state, 'error');
  await p.read(); assert.equal(p.view.channel('codex').state, 'ready');
});
test('late A response cannot populate B and B retries after A settles', async () => {
  const p = panel(), a = deferred(); p.context.exec = () => a.promise;
  const pending = p.read(); p.switchTo({ address: 'B', cwd: '/b' }); await p.read();
  a.resolve({ stdout: '{"model":"old-A"}' }); await pending;
  assert.equal(p.view.channel('codex').data, null);
  p.context.exec = async () => ({ stdout: '{"model":"new-B"}' }); await p.read();
  assert.equal(p.view.channel('codex').data.model, 'new-B');
});
test('A-B-A transitions reject the first A response', async () => {
  const p = panel(), a = deferred(); p.context.exec = () => a.promise;
  const pending = p.read(); p.switchTo({ address: 'B', cwd: '/b' }); await p.read();
  p.switchTo({ address: 'A', cwd: '/a' }); await p.read();
  a.resolve({ stdout: '{"model":"stale-A"}' }); await pending;
  assert.equal(p.view.channel('codex').data, null);
});
test('render with model and reasoning data succeeds and shell focus clears data immediately', async () => {
  const p = panel(); await p.read(); assert.doesNotThrow(() => p.view.render(p.cx));
  p.switchTo({ app: 'shell', address: 'B', cwd: '/b' });
  assert.equal(p.view.model().codex, null);
});
test('opening directly in the compact view reads usage and hands the same data to the expanded panel', async () => {
  const p = panel();
  let hidden = true;
  let rendered;
  p.context.layout = () => ({ id: 'zero-herdr', hidden });
  p.context.localStorage = { getItem: () => null };
  p.context.renderStatusRail = model => { rendered = model; };
  const response = deferred();
  let reads = 0;
  p.context.exec = (cmd) => {
    if (cmd === 'git') return Promise.resolve({ code: 0, stdout: '' });
    reads++;
    return response.promise;
  };
  const pending = [];
  const cx = { ...p.cx, spawn(fn) { pending.push(fn(cx)); } };
  const setup = { timer: { every() {} }, spawn() {} };
  const compact = new p.context.Panel();
  compact.init({ compact: true }, setup);
  compact.render(cx);
  assert.equal(rendered.context, null);
  assert.equal(reads, 1);

  const expanded = new p.context.Panel();
  expanded.init({}, setup);
  hidden = false;
  expanded.render(cx);
  assert.equal(reads, 1);
  response.resolve({ code: 0, stdout: JSON.stringify({
    context: { percent: 44 }, fiveHour: { left: 72 }, weekly: { left: 65 },
  }) });
  await Promise.all(pending);
  assert.equal(expanded.model().context.percent, 44);
  assert.equal(expanded.model().fiveHour, 72);

  hidden = true;
  compact.render(cx);
  assert.equal(rendered.weekly, 65);
  p.switchTo({ address: 'B', cwd: '/b' });
  compact.render(cx);
  assert.equal(rendered.context, null);
  assert.equal(rendered.weekly, null);
  await Promise.all(pending);
});
test('compact usage shows reported windows and preserves zero readings', () => {
  const context = load('mods/zero-herdr/status-rail.js', data, 'globalThis.meters = metersFor;');
  const colors = { accent: 'accent', blocked: 'blocked', done: 'done', track: 'track' };
  const readings = (model) => Array.from(context.meters({ adapter: 'codex', ...model }, colors), meter => [meter.id, meter.reading]);
  assert.deepEqual(readings({ context: { percent: 25 }, weekly: 74 }), [['context', '25%'], ['7d', '74%']]);
  assert.deepEqual(readings({ context: { percent: 0 }, fiveHour: 0, weekly: 100 }), [['context', '0%'], ['5h', '0%'], ['7d', '100%']]);
  assert.deepEqual(readings({}), [['context', '—'], ['quota', '—']]);
});
test('Kimi and Antigravity show reset timelines beside unchanged quota values', async () => {
  const now = Date.now();
  const fiveHourReset = Math.floor((now + 2 * 60 * 60 * 1000) / 1000);
  const weeklyReset = Math.floor((now + 3 * 24 * 60 * 60 * 1000) / 1000);
  const quotas = { fiveHour: { left: 80, resetsAt: fiveHourReset }, weekly: { left: 60, resetsAt: weeklyReset } };
  const p = panel();
  p.switchTo({ app: 'agy' });
  p.context.exec = async () => ({ stdout: JSON.stringify(quotas) });
  await p.view.refreshSession(p.cx);
  assert.equal(p.view.model().fiveHour, 80);
  assert.equal(p.view.model().weekly, 60);
  assert.equal(p.view.model().fiveHourReset, fiveHourReset);
  p.view.render(p.cx);
  assert.ok(p.children.includes(data.formatResetTime(fiveHourReset, now).split(' ').pop()));
  assert.ok(p.children.includes(data.formatResetTime(weeklyReset, now).split(' ').pop()));
  assert.ok(!p.children.includes('5-hour left'));
  assert.ok(!p.children.includes('Weekly left'));

  p.switchTo({ app: 'kimi-code' });
  p.view.readings.limits = { data: quotas, readAt: now, account: { credential: 'test' } };
  p.view.setChannel('usage', { state: 'ready', data: { percent: 42 }, observedAt: now });
  assert.equal(p.view.model().fiveHour, 80);
  assert.equal(p.view.model().fiveHourReset, fiveHourReset);
  assert.doesNotThrow(() => p.view.render(p.cx));
});
test('late Git result does not overwrite the next workspace', async () => {
  const p = panel(), a = deferred(); p.context.exec = () => a.promise;
  const pending = p.view.refreshGit(p.cx);
  p.switchTo({ address: 'B', cwd: '/b' }); await p.view.refreshGit(p.cx);
  a.resolve({ code: 0, stdout: '# branch.head old-A' }); await pending;
  assert.equal(p.view.channel('git').data, null);
});
test('Kiro credit card uses decimal session spend and never percentage quotas', async () => {
  const p = panel(); p.switchTo({ app: 'kiro-cli' });
  p.context.exec = async () => ({ stdout: JSON.stringify({ creditUsage: { used: 1234.56, unit: 'credits', scope: 'session' }, context: { percent: 42 }, weekly: { left: 50 } }) });
  await p.view.refreshSession(p.cx);
  assert.equal(p.view.model().credits, 1234.56);
  assert.equal(p.view.model().weekly, null);
  p.view.render(p.cx);
  assert.ok(p.children.includes('Kiro credits'));
  assert.ok(p.children.includes('1234.56 credits'));
  assert.ok(p.children.includes('本会话已用'));
  assert.ok(!p.children.includes('Available quota'));
  assert.ok(p.children.includes('Context'));
});
test('Kiro distinguishes zero credits from unavailable credits', async () => {
  for (const value of [0, null]) {
    const p = panel(); p.switchTo({ app: 'kiro' });
    p.context.exec = async () => ({ stdout: JSON.stringify({ credits: value }) });
    await p.view.refreshSession(p.cx); p.view.render(p.cx);
    assert.equal(p.children.includes('0.00 credits'), value === 0);
    assert.ok(p.children.includes('正在读取账户额度…'));
    assert.ok(!p.children.includes('Available quota'));
  }
});
test('Kiro account quota renders even when no matching session log exists', async () => {
  const p = panel(); p.switchTo({ app: 'kiro-cli' });
  p.context.exec = async (_cmd, args) => ({ stdout: JSON.stringify(args[0].endsWith('kiro-account.cjs')
    ? { state: 'ready', capturedAt: Date.now(), data: { planName: 'KIRO FREE', resetsOn: '2026-12-01',
      plan: { used: 0, total: 50, remaining: 50 }, bonus: [{ name: 'kiroween2026', used: 0, total: 4000, remaining: 4000 }] } }
    : { error: 'Waiting for matching Kiro session' }) });
  await p.view.refreshSession(p.cx); p.view.render(p.cx);
  assert.ok(p.children.includes('50'));
  assert.ok(p.children.includes('4000'));
  assert.ok(p.children.includes('Plan left'));
  assert.ok(p.children.includes('Bonus left'));
  assert.ok(p.children.includes('cr'));
  assert.ok(p.children.includes('Auto refresh'));
});
test('Kiro account errors remain visible even without a matching session log', async () => {
  const p = panel(); p.switchTo({ app: 'kiro-cli' });
  p.context.exec = async (_cmd, args) => ({ stdout: JSON.stringify(args[0].endsWith('kiro-account.cjs')
    ? { state: 'error', source: 'api', data: null, message: 'Kiro 登录已失效' }
    : { error: 'Waiting for matching Kiro session' }) });
  await p.view.refreshSession(p.cx); p.view.render(p.cx);
  assert.ok(p.children.includes('Kiro 登录已失效'));
  assert.ok(!p.children.includes('正在读取账户额度…'));
});
function switcher() {
  const state = new Map(); let writes = 0;
  const context = load('mods/zero-herdr/switcher.js', { ...data, Date, PICK_KEY: 'pick', SWITCH_KEY: 'switch',
    shared: k => state.get(k), setShared: (k, v) => state.set(k, v), notify() {},
    hc: async ([command]) => { if (command === 'get') return { stdout: '{"status":{"app":"codex"}}' }; if (command === 'read') return { stdout: '› Ask Codex to do anything' }; writes++; return { code: 0 }; },
  }, 'globalThis.api = { attemptSwitch, invalidateSwitch, noteCodexData };');
  return { context, api: context.api, state, writes: () => writes, pick: { seq: 1, address: 'A', kind: 'model', value: 'test' } };
}
test('cancellation during screen read prevents all keyboard injection', async () => {
  const s = switcher(), d = deferred(); let writes = 0;
  s.context.hc = async ([cmd]) => { if (cmd === 'get') return { stdout: '{"status":{"app":"codex"}}' }; if (cmd === 'read') return d.promise; writes++; return { code: 0 }; };
  const pending = s.api.attemptSwitch(s.pick); await new Promise(setImmediate);
  s.api.invalidateSwitch('target changed'); d.resolve({ stdout: '› Ask Codex to do anything' }); await pending;
  assert.equal(writes, 0); assert.equal(s.state.get('switch').state, 'error');
});
test('draft refuses keys; fresh confirmation changes awaiting to success; duplicates are ignored', async () => {
  const s = switcher(); await s.api.attemptSwitch(s.pick); await s.api.attemptSwitch(s.pick);
  assert.equal(s.writes(), 1); assert.equal(s.state.get('switch').state, 'awaiting');
  assert.equal(s.api.noteCodexData({ model: 'test' }, 'A'), true);
  assert.equal(s.state.get('switch').state, 'success');
  const d = switcher(); d.context.hc = async ([cmd]) => ({ stdout: cmd === 'get' ? '{"status":{"app":"codex"}}' : '› my unsent draft' });
  await d.api.attemptSwitch(d.pick); assert.equal(d.writes(), 0); assert.equal(d.state.get('switch').state, 'error');
});
test('speed switcher sends /model --speed=<cliArg> and confirms on matching serviceTier', async () => {
  const sent = [];
  const s = switcher();
  s.context.hc = async (args) => {
    if (args[0] === 'get') return { stdout: '{"status":{"app":"codex"}}' };
    if (args[0] === 'read') return { stdout: '› Ask Codex to do anything' };
    sent.push(args.slice(2, -1).map(ch => ch === 'space' ? ' ' : ch).join(''));
    return { code: 0 };
  };
  await s.api.attemptSwitch({ seq: 2, address: 'A', kind: 'speed', value: 'priority' });
  assert.deepEqual(sent, ['/model --speed=fast']);
  assert.equal(s.state.get('switch').state, 'awaiting');
  assert.equal(s.api.noteCodexData({ serviceTier: 'default' }, 'A'), false);
  assert.equal(s.api.noteCodexData({ serviceTier: 'priority' }, 'A'), true);
  assert.equal(s.state.get('switch').state, 'success');

  await s.api.attemptSwitch({ seq: 3, address: 'A', kind: 'speed', value: 'default' });
  assert.deepEqual(sent, ['/model --speed=fast', '/model --speed=standard']);
  assert.equal(s.api.noteCodexData({ serviceTier: 'default' }, 'A'), true);
});
test('Codex speed switch renders kinetic instrument and syncs shared status-bar indicator', async () => {
  const p = panel();
  await p.read();
  p.view.render(p.cx);
  assert.ok(p.children.includes('Fast'));
  assert.ok(p.children.includes('2×'));
  assert.deepEqual({ ...p.sharedMap.get('codex-speed') }, {
    address: 'A',
    id: 'priority',
    label: 'Fast',
    short: 'Fast',
    badge: '2×',
    boosted: true,
    colorKey: 'accent',
    hint: '2x speed, increased usage',
  });
  p.switchTo({ app: 'shell', address: 'B', cwd: '/b' });
  p.view.model();
  assert.equal(p.sharedMap.get('codex-speed'), null);
});
test('Codex pending session shows config/live defaults before first turn', async () => {
  const p = panel();
  p.context.exec = async () => ({
    stdout: JSON.stringify({
      pendingSession: true,
      model: 'gpt-6.2-sol',
      effort: 'medium',
      serviceTier: 'default',
      models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'], serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }] }],
    }),
  });
  let hcReads = 0;
  p.context.hc = async () => { hcReads++; return { stdout: '• Model changed to gpt-6.2-sol high fast for this session only' }; };
  await p.read();
  // Immediately ready with config defaults (no waiting on terminal read)
  assert.equal(p.view.model().codex.model, 'gpt-6.2-sol');
  assert.equal(p.view.model().codex.effort, 'medium');
  assert.equal(p.view.model().codex.serviceTier, 'default');
  // Async terminal refinement updates live overrides once settled
  await new Promise(setImmediate);
  assert.equal(p.view.model().codex.effort, 'high');
  assert.equal(p.view.model().codex.serviceTier, 'priority');
  assert.equal(hcReads, 1);
  // Subsequent poll reuses cached live override without bouncing back or re-spawning hc read
  await p.read();
  assert.equal(p.view.model().codex.serviceTier, 'priority');
  assert.equal(hcReads, 1);
  p.view.render(p.cx);
  assert.ok(p.children.includes('Standard'));
  assert.ok(p.children.includes('Fast'));
  assert.ok(p.children.includes('2×'));
});
test('non-Codex agent switches do not churn shared CODEX_SPEED_KEY', () => {
  const p = panel();
  let speedWrites = 0;
  const origSetShared = p.context.setShared;
  p.context.setShared = (k, v) => {
    if (k === 'codex-speed') speedWrites++;
    return origSetShared(k, v);
  };
  p.switchTo({ app: 'kiro', address: 'K1', cwd: '/k' });
  p.view.model();
  p.switchTo({ app: 'agy', address: 'G1', cwd: '/g' });
  p.view.model();
  p.switchTo({ app: 'shell', address: 'S1', cwd: '/s' });
  p.view.model();
  assert.equal(speedWrites, 0);
});
test('chooseThread prefers clearly newer active thread when duplicate titles exist', () => {
  const older = { id: 'old', name: 'Push changes', updated_at: 1000 };
  const newer = { id: 'new', name: 'Push changes', updated_at: 2000 };
  assert.equal(codexStatus.chooseThread([older, newer], 'Push changes | gd_skills').id, 'new');
  const tied = { id: 'tie', name: 'Push changes', updated_at: 1990 };
  assert.equal(codexStatus.chooseThread([newer, tied], 'Push changes | gd_skills'), null);
});
test('codex-status parseUsage tracks latest service_tier from thread_settings_applied', () => {
  const log = [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-sol', effort: 'medium' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6.2-sol', reasoning_effort: 'high', service_tier: 'priority' } } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 40000 }, model_context_window: 200000 } } }),
  ].join('\n');
  const parsed = codexStatus.parseUsage(log);
  assert.equal(parsed.model, 'gpt-6.2-sol');
  assert.equal(parsed.effort, 'high');
  assert.equal(parsed.serviceTier, 'priority');

  const cleared = log + '\n' + JSON.stringify({
    type: 'event_msg',
    payload: { type: 'thread_settings_applied', thread_settings: { service_tier: null } },
  });
  assert.equal(codexStatus.parseUsage(cleared).serviceTier, 'default');
});
test('file list renders read failures and loading status', () => {
  const labels = [];
  const el = new Proxy({}, { get: (_, key) => key === 'when' ? (b, yes, no) => { if (b) yes(el); else if (no) no(el); return el; } : key === 'child' ? (...v) => { labels.push(...v); return el; } : () => el });
  const ctx = load('mods/files/main.js', { View: class {}, div: () => el, svg: () => el, h_flex: () => el, v_flex: () => el, theme: () => ({}), T: { hit: {} }, UI: '', spaces: () => [{active: true, id:'s', folder:'/repo'}], panes: () => [], focused: () => ({}), layout: () => null, closePanelSmooth: () => {}, glassBg: (c) => c, glassOn: () => false, withAlpha: (c) => c, panelBezelFrame: (_id, node) => node, panelClosing: () => false, panelMotion: (node) => node, trackPanelReveal: () => true, gradientLayer: () => null, depthTokens: () => ({ cardBorder: '#ffffff16', bezelTrayBg: '#1b1a18', bezelTrayBorder: '#ffffff1c', panelBg: '#23221f', panelOuterRing: '#00000078', panelInnerRim: '#ffffff24', paneHeaderTop: '#333333', paneHeaderBottom: '#222222', paneTopSheen: '#ffffff1a' }) }, 'globalThis.Files = Files; globalThis.keyForTest = key;');
  const view = Object.assign(new ctx.Files(), { entries: new Map(), marks: {}, folders: new Set(), context: { key: ctx.keyForTest() }, root: '/repo', error: 'Permission denied' });
  view.render({}); assert.ok(labels.includes('Permission denied'));
  labels.length = 0; view.error = null; view.loading = true; view.render({}); assert.ok(labels.includes('Loading files…'));
});
test('3D dot loader and MetalForge LED capsule project valid frames for all presets', () => {
  const ctx = load('mods/zero-ui/dot-loader.js', {
    View: class {}, div: () => ({}), h_flex: () => ({}), palette: () => ({}),
    gradientLayer: () => null, motionOn: () => true, withAlpha: (c) => c, Date, Math,
  }, 'globalThis.api = { DOT_LOADER_PRESETS, CAPSULE_PATTERNS, presetIdForProgram, projectDots, evaluateLedMatrix, waveLetterColors };');
  assert.equal(ctx.api.DOT_LOADER_PRESETS.length, 10);
  assert.equal(ctx.api.presetIdForProgram('codex'), 'compiling');
  assert.equal(ctx.api.presetIdForProgram('antigravity'), 'loading');
  assert.equal(ctx.api.presetIdForProgram('kiro'), 'analyzing');
  for (const preset of ctx.api.DOT_LOADER_PRESETS) {
    for (const size of [15, 28]) {
      const dots = ctx.api.projectDots(preset, 0.35, size);
      assert.ok(dots.length >= 16, `${preset.id}@${size}`);
      for (let i = 1; i < dots.length; i++) assert.ok(dots[i].z >= dots[i - 1].z, preset.id);
      for (const d of dots) {
        assert.ok(Number.isFinite(d.x) && Number.isFinite(d.y));
        assert.ok(d.size >= 1.15 && d.size <= 3.1);
        assert.ok(d.opacity >= 0.16 && d.opacity <= 1);
      }
    }
  }
  for (const pat of ctx.api.CAPSULE_PATTERNS) {
    for (const status of ['working', 'blocked', 'done', 'idle']) {
      const cells = ctx.api.evaluateLedMatrix(pat, status, 0.4);
      assert.equal(cells.length, 25);
      for (const c of cells) assert.ok(c.level >= 0 && c.level <= 1);
    }
  }
  const letters = ctx.api.waveLetterColors('Working', 0.35, true, '#888', '#cc785c', '#fff');
  assert.equal(letters.length, 7);
  assert.ok(letters.some((l) => l.color === '#fff' || l.color === '#cc785c'));
});
