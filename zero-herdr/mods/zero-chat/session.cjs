// Read-only bridge for the conversation view. The terminal still owns input.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { matchingThreads, queryThreads } = require('../zero-herdr/codex-status.cjs');
const { extractMessage, messageParts } = require('./messages.cjs');

const PAGE_SIZE = 30;
const SCAN_SIZE = 2 * 1024 * 1024;
const FIELDS = 'id, name, title, cwd, rollout_path, updated_at';
const THREAD_ID = /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|thr_[a-z\d]+)$/i;
const sql = text => "'" + text.replaceAll("'", "''") + "'";

function findThread(root, id) {
  if (typeof id !== 'string' || !THREAD_ID.test(id)) return null;
  return queryThreads(path.join(root, 'state_5.sqlite'),
    `SELECT ${FIELDS} FROM threads WHERE id=${sql(id)}`)[0] ?? null;
}

function resolveThread(root, request) {
  const input = Array.isArray(request.folders) ? request.folders : [];
  const folders = [...new Set(input.filter(folder => typeof folder === 'string' && path.isAbsolute(folder)))];
  if (!folders.length) return { thread: null, choices: [] };

  const matches = queryThreads(path.join(root, 'state_5.sqlite'),
    `SELECT ${FIELDS} FROM threads WHERE archived=0 AND cwd IN (${folders.map(sql).join(',')})
     ORDER BY updated_at DESC LIMIT 100`);
  const named = matchingThreads(matches, typeof request.title === 'string' ? request.title : '');
  if (named.length === 1) return { thread: named[0].id, choices: [] };
  const choices = (named.length ? named : matches).slice(0, 16).map(row => ({
    id: row.id,
    title: row.name || row.title || 'Untitled conversation',
    detail: Number.isFinite(row.updated_at) ? new Date(row.updated_at * 1000).toLocaleString() : row.cwd,
  }));
  return { thread: null, choices };
}

function rolloutFile(root, thread) {
  const file = fs.realpathSync(thread.rollout_path);
  const relative = path.relative(fs.realpathSync(root), file);
  if (!['sessions', 'archived_sessions'].includes(relative.split(path.sep)[0])
      || path.isAbsolute(relative) || !file.endsWith(`-${thread.id}.jsonl`)) {
    throw new Error('Invalid Codex rollout path');
  }
  return file;
}

function parsePage(bytes, offset, first, last, initialCwd) {
  const messages = [];
  let cwd = initialCwd;
  for (let at = first; at < last;) {
    const newline = bytes.indexOf(10, at);
    if (newline < 0 || newline >= last) break;
    const position = offset + at;
    const line = bytes.toString('utf8', at, newline);
    at = newline + 1;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || typeof record !== 'object') continue;
    if (record.type === 'turn_context' && typeof record.payload?.cwd === 'string') {
      cwd = record.payload.cwd;
    }
    const message = extractMessage(record);
    if (!message) continue;
    const previous = messages.at(-1);
    if (previous?.role === message.role && previous?.text === message.text && previous.source !== record.type) {
      if (record.type === 'response_item') {
        previous.phase = message.phase;
        previous.source = record.type;
      }
      continue;
    }
    messages.push({ ...message, id: position, cwd, source: record.type });
  }
  return messages;
}

function readPage(file, cwd, request) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const fileId = `${stat.dev}:${stat.ino}`;
    const revision = `${fileId}:${stat.size}:${stat.mtimeMs}`;
    const before = Number.isSafeInteger(request.before) ? request.before : null;
    if (before === null && request.revision === revision) return { unchanged: true };
    if (before !== null && (before <= 0 || before > stat.size || request.fileId !== fileId)) return { reset: true };
    const end = before ?? stat.size;
    const start = Math.max(0, end - SCAN_SIZE);
    const offset = Math.max(0, start - 1);
    const buffer = Buffer.alloc(end - offset);
    const size = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const bytes = buffer.subarray(0, size);
    const first = start > 0 ? bytes.indexOf(10) + 1 : 0;
    const last = bytes.lastIndexOf(10) + 1;
    const scanned = start > 0 && first === 0 ? [] : parsePage(bytes, offset, first, last, cwd);
    const recent = scanned.slice(-PAGE_SIZE);
    const older = scanned.length > recent.length ? recent[0].id : offset + first || null;
    return {
      fileId, revision, older, size: stat.size,
      messages: recent.map(({ id, role, phase, text, cwd: folder }) => ({
        id, role, phase, parts: messageParts(text, role === 'assistant' ? folder : null),
      })),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function run(request, root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  if (request.action === 'resolve') return resolveThread(root, request);
  if (request.action !== 'read') throw new Error('Unknown conversation request');
  const thread = findThread(root, request.thread);
  if (!thread) return { error: 'This conversation is no longer available.' };
  const file = rolloutFile(root, thread);
  return { ...readPage(file, thread.cwd, request), log: { file, folder: path.dirname(file) } };
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(run(JSON.parse(process.argv[2])))); }
  catch { process.stdout.write(JSON.stringify({ error: 'Could not read the local Codex conversation.' })); }
}

module.exports = { run, readPage };
