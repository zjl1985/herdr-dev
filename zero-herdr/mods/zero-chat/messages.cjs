const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const SOURCE_LOCATION = /(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/;
const MARKDOWN_LINK = /!?\[((?:\\.|[^\]\\\n])+)\]\([ \t]*(?:<([^<>\n]+)>|((?:\\.|[^\\()\s]|\([^()\n]*\))+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)/g;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function present(file) {
  try { return fs.lstatSync(file, { throwIfNoEntry: false }); }
  catch { return null; }
}

function fileTarget(destination, cwd) {
  const raw = destination.replace(/\\([\\()[\] ])/g, '$1');
  if (raw.startsWith('#') || raw.startsWith('//') || !raw) return null;
  let file;
  try {
    if (/^file:/i.test(raw)) {
      file = fileURLToPath(raw);
    } else {
      file = decodeURIComponent(raw);
      if (!path.isAbsolute(file) && /^[a-z][a-z0-9+.-]*:/i.test(file)) return null;
      if (file.startsWith('~/')) file = path.join(os.homedir(), file.slice(2));
      if (!path.isAbsolute(file) && !cwd) return null;
      file = path.resolve(cwd || path.parse(file).root, file);
    }
  } catch { return null; }
  if (/[\x00-\x1f\x7f]/.test(file)) return null;

  // A literal filename wins over a source location suffix.
  let info = present(file);
  if (!info && SOURCE_LOCATION.test(file)) {
    file = file.replace(SOURCE_LOCATION, '');
    info = present(file);
  }
  // A bare relative link could be a heading or route. Existing files and
  // recognizably file-shaped destinations can be presented as file actions.
  if (!info && !path.isAbsolute(raw) && !/^(?:file:|~\/|\.\.?\/)/i.test(raw)
      && !raw.includes('/') && !path.extname(file)) return null;
  if (!info) {
    const folder = path.dirname(file);
    return { path: file, exists: false, dir: false, parent: present(folder)?.isDirectory() ? folder : null };
  }
  return { path: file, exists: Boolean(info), dir: info?.isDirectory() ?? false };
}

function messageParts(text, cwd) {
  const parts = [];
  const inline = new Map();
  let markdown = [];
  let fence = null;
  const flush = () => {
    const body = markdown.join('\n').trim();
    if (body) parts.push({ markdown: body });
    markdown = [];
  };

  for (const line of text.split('\n')) {
    const marker = CODE_FENCE.exec(line);
    if (marker) {
      const [run, info] = marker.slice(1);
      if (!fence) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length && !info.trim()) fence = null;
      markdown.push(line);
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) {
      markdown.push(line);
      continue;
    }

    let replaced = false;
    let plain = '';
    let at = 0;
    for (const match of line.matchAll(MARKDOWN_LINK)) {
      const prefix = line.slice(0, match.index);
      // Ignore examples inside inline code.
      if ((prefix.match(/`+/g)?.length ?? 0) % 2) continue;
      const target = fileTarget(match[2] ?? match[3], cwd);
      if (!target) continue;
      const name = path.basename(target.path);
      const label = match[1].replace(/\\([\\[\]])/g, '$1').trim() || name;
      const attachment = { ...target, label };
      const end = match.index + match[0].length;
      const suffix = line.slice(end);
      if (/^\s*(?:(?:[-+*]|\d+[.)])\s+)?$/.test(prefix) && !suffix.trim()) {
        flush();
        parts.push({ attachment });
        replaced = true;
        break;
      }
      inline.set(target.path, { ...attachment, label: path.isAbsolute(label) ? name : label });
      plain += line.slice(at, match.index) + match[1];
      at = end;
    }
    if (!replaced) markdown.push(plain + line.slice(at));
  }
  flush();
  const shown = new Set(parts.flatMap(part => part.attachment ? [part.attachment.path] : []));
  for (const attachment of inline.values()) {
    if (!shown.has(attachment.path)) parts.push({ attachment });
  }
  return parts;
}

function extractMessage(record) {
  const p = record.payload;
  if (!p || typeof p !== 'object') return null;
  if (record.type === 'response_item' && p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
    const content = Array.isArray(p.content) ? p.content : [];
    const text = content.filter(item => ['input_text', 'output_text'].includes(item?.type))
      .map(item => item.text ?? '').join('\n').trim();
    if (p.role === 'user' && /^(?:# AGENTS\.md instructions for |<environment_context>|<user_shell_command>)/.test(text)) return null;
    const message = text || (content.some(item => item?.type === 'input_image') ? 'Image attachment' : '');
    if (message) return { role: p.role, phase: p.phase, text: message };
  }
  // Older Codex releases can persist only the event description.
  if (record.type === 'event_msg' && ['user_message', 'agent_message'].includes(p.type)
      && typeof p.message === 'string' && p.message.trim()) {
    return { role: p.type === 'user_message' ? 'user' : 'assistant', phase: p.phase, text: p.message.trim() };
  }
  return null;
}

module.exports = { extractMessage, fileTarget, messageParts };
