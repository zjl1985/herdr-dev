import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import reader from '../mods/zero-chat/session.cjs';
import parser from '../mods/zero-chat/messages.cjs';

const { messageParts } = parser;
const { readPage, run } = reader;

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'zero-chat-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function reply(text) {
  return { type: 'response_item', payload: {
    type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text }],
  } };
}

function records(items) {
  return items.map(item => JSON.stringify(item) + '\n').join('');
}

test('file links keep the exact decoded path and remain actionable when missing', t => {
  const folder = temporary(t);
  const file = join(folder, '用 户(2).docx');
  writeFileSync(file, '');
  const markdown = '- [下载 Word](<./用 户(2).docx>)\n\n[同一文件](' + pathToFileURL(file).href + ')';
  const items = messageParts(markdown, folder);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].attachment, { path: file, exists: true, dir: false, label: '下载 Word' });
  assert.equal(items[1].attachment.path, file);
  const missing = messageParts('[Old file](./deleted.docx)', folder);
  assert.equal(missing[0].attachment.path, join(folder, 'deleted.docx'));
  assert.equal(missing[0].attachment.exists, false);
  assert.equal(missing[0].attachment.parent, folder);
  const inline = messageParts('附件是 [Word 文件](<./用 户(2).docx>)。', folder);
  assert.equal(inline[0].markdown, '附件是 Word 文件。');
  assert.equal(inline[1].attachment.path, file);
  assert.deepEqual(messageParts('[Online](https://example.invalid/a.docx)\n\n```md\n[Example](./fake.docx)\n```', folder),
    [{ markdown: '[Online](https://example.invalid/a.docx)\n\n```md\n[Example](./fake.docx)\n```' }]);
});

test('page cursors preserve messages, skip metadata and wait for complete log records', t => {
  const folder = temporary(t);
  const log = join(folder, 'rollout.jsonl');
  const messages = Array.from({ length: 39 }, (_, index) => reply(`Reply ${index}`));
  const duplicate = { type: 'event_msg', payload: { type: 'agent_message', message: 'Reply 38' } };
  writeFileSync(log, records([...messages, duplicate, { type: 'function_call_output', payload: null }])
    + JSON.stringify(reply('Still writing')));
  const latest = readPage(log, folder, {});
  assert.equal(latest.messages.length, 30);
  assert.equal(latest.messages.at(-1).parts[0].markdown, 'Reply 38');
  assert.deepEqual(readPage(log, folder, { revision: latest.revision }), { unchanged: true });
  const earlier = readPage(log, folder, { before: latest.older, fileId: latest.fileId });
  assert.equal(earlier.older, null);
  assert.equal(earlier.messages.length, 9);
  assert.ok(earlier.messages.at(-1).id < latest.messages[0].id);
  appendFileSync(log, '\n');
  assert.equal(readPage(log, folder, {}).messages.at(-1).parts[0].markdown, 'Still writing');
});

test('conversation lookup asks for a choice when titles in a project are identical', t => {
  const folder = temporary(t);
  const id = '01944dff-1111-7111-8111-111111111111';
  const sameTitle = '01944dff-2222-7222-8222-222222222222';
  const otherFolder = '01944dff-3333-7333-8333-333333333333';
  execFileSync('sqlite3', [join(folder, 'state_5.sqlite'), `
    CREATE TABLE threads(id TEXT, name TEXT, title TEXT, cwd TEXT, rollout_path TEXT, updated_at INTEGER, archived INTEGER);
    INSERT INTO threads VALUES ('${id}', 'Build', '', '/one', '', 10, 0);
    INSERT INTO threads VALUES ('${sameTitle}', 'Build', '', '/one', '', 1000, 0);
    INSERT INTO threads VALUES ('${otherFolder}', 'Build', '', '/two', '', 2000, 0);
  `]);
  const request = { action: 'resolve', title: '✳ Build', folders: ['/one'] };
  const result = run(request, folder);
  assert.equal(result.thread, null);
  assert.deepEqual(result.choices.map(choice => choice.id), [sameTitle, id]);
  assert.notEqual(result.choices[0].detail, result.choices[1].detail);
  assert.equal(run({ ...request, folders: ['/two'] }, folder).thread, otherFolder);
});

test('file menu reveals the selected file and offers the parent and the exact path when it is gone', async () => {
  const contents = readFileSync(new URL('../mods/files-menu/main.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace('export default class FilesMenu', 'globalThis.FilesMenu = class FilesMenu');
  const target = {
    context: 'conversation', overlay: 'test-menu', path: '/docs/Word file.docx', exists: true,
  };
  const commands = [];
  const clipboard = [];
  const pending = [];
  const context = {
    View: class {},
    props: () => target,
    window: () => ({ platform: 'macos' }),
    closeOverlay() {},
    exec: async (command, args) => {
      commands.push([command, ...args]);
      return { code: 0 };
    },
  };
  const cx = {
    focus_handle: () => ({ focus() {} }),
    spawn: fn => pending.push(fn()),
    write_to_clipboard: text => clipboard.push(text),
  };
  runInNewContext(contents, context);
  const menu = new context.FilesMenu();
  menu.init({}, cx);
  menu.choose(menu.actions.find(action => action.id === 'finder'), cx);
  target.exists = false;
  target.parent = '/docs';
  menu.init({}, cx);
  assert.deepEqual(Array.from(menu.actions, action => action.id), ['parent', 'copy']);
  menu.choose(menu.actions[0], cx);
  menu.choose(menu.actions[1], cx);
  await Promise.all(pending);
  assert.deepEqual(commands, [['open', '-R', '/docs/Word file.docx'], ['open', '/docs']]);
  assert.deepEqual(clipboard, ['/docs/Word file.docx']);
});

test('idle conversations avoid starting the reader and leaving Chat cancels the file watch', async () => {
  const contents = readFileSync(new URL('../mods/zero-chat/main.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace('export default class ZeroChat', 'globalThis.ZeroChat = class ZeroChat');
  const log = { file: '/logs/current.jsonl', folder: '/logs' };
  const watches = [];
  const tasks = [];
  let now = 10_000;
  let reads = 0;
  let redraws = 0;
  let canceled = 0;
  const cx = {
    timer: { after() {}, every() {} },
    spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); },
    notify() { redraws++; },
  };
  const context = {
    View: class {},
    Date: { now: () => now },
    ScrollHandle: { new: () => ({
      offset: () => ({ y: 0 }), viewport_size: () => ({ height: 100 }),
      content_size: () => ({ height: 100 }), scroll_to_item() {},
    }) },
    checking: () => false,
    shared: () => ({ terminal: 't1', opened: 1 }),
    spaces: () => [{ active: true, tabs: [{ active: true, id: 'tab' }] }],
    panes: () => [{ tab: 'tab', terminal: 't1', app: 'codex', title: 'Task', cwd: '/repo' }],
    terminals: () => [],
    layout: () => ({ id: 'main-view', active: 'conversation' }),
    window: () => ({ visible: true }),
    appHome: () => '/app',
    run() {},
    exec: async (_command, args) => {
      const request = JSON.parse(args[1]);
      const data = request.action === 'resolve' ? { thread: 'thread', choices: [] }
        : ++reads === 1 ? { log, messages: [], fileId: 'file', size: 1, revision: 'r1', older: null }
          : { log, unchanged: true };
      return { code: 0, stdout: JSON.stringify(data) };
    },
    watchFolder: () => {
      let resolve;
      const pending = new Promise(done => { resolve = done; });
      pending.cancel = () => { canceled++; resolve([]); };
      watches.push(resolve);
      return pending;
    },
  };
  runInNewContext(contents, context);
  const view = new context.ZeroChat();
  view.init({}, cx);
  view.refresh(cx);
  await tasks[0];
  assert.equal(reads, 1);
  assert.equal(redraws, 1);
  assert.equal(watches.length, 1);

  now += 1800; // Reconcile any write that raced the initial watch registration.
  view.refresh(cx);
  assert.equal(tasks.length, 3);
  await tasks[2];
  assert.equal(reads, 2);
  assert.equal(redraws, 1);

  now += 3600;
  watches.at(-1)(['/logs/another-thread.jsonl']);
  await new Promise(setImmediate);
  view.refresh(cx);
  assert.equal(tasks.length, 3);

  watches.at(-1)([log.file]);
  await new Promise(setImmediate);
  view.refresh(cx);
  assert.equal(tasks.length, 4);
  await tasks[3];
  assert.equal(reads, 3);
  assert.equal(redraws, 1);

  view.showTerminal();
  await tasks[1];
  assert.equal(canceled, 1);
  assert.equal(view.state, null);
});
