#!/usr/bin/env node
'use strict';
// Guest guard: a Claude Code PreToolUse hook.
//
// Messages that people you share a chat with send through the viewer always start with "[from <their login> ...]".
// Before Claude uses one of your personal tools (WhatsApp, Gmail, Calendar, Drive, your browser, ...), this hook looks
// at the newest message a person typed into that chat. If it came from a guest, the tool call is refused, whatever
// the message says. Project work (files, shell, web search) is not affected.
//
// Install it in each account's settings.json (scripts/install-guard.js does this for you):
//   "hooks": { "PreToolUse": [ { "matcher": "<the tool patterns>", "hooks": [ { "type": "command", "command": "node /path/to/claude-viewer/guard.js" } ] } ] }
const fs = require('fs');
const C = require('./config');

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
const tool = String(input.tool_name || '');
const blocked = C.guestBlockedTools.some(p => new RegExp('^(?:' + p + ')$').test(tool));
if (!blocked || !input.transcript_path) process.exit(0);

// the newest thing a person typed: a prompt, or a message Claude took in while it was working
function lastHumanText(file) {
  let buf;
  try {
    const st = fs.statSync(file), len = Math.min(st.size, 4 * 1024 * 1024), fd = fs.openSync(file, 'r');
    buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
  } catch { return null; }
  const lines = buf.toString('utf8').split('\n');
  const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b && b.type === 'text').map(b => b.text).join('\n') : '';
  for (let i = lines.length - 1; i >= 0; i--) {
    let j; try { j = JSON.parse(lines[i]); } catch { continue; }
    if (j.isSidechain || j.isMeta) continue;
    if (j.type === 'attachment' && j.attachment && j.attachment.type === 'queued_command' && j.attachment.origin && j.attachment.origin.kind === 'human') return textOf(j.attachment.prompt);
    if (j.type !== 'user' || !j.message) continue;
    const c = j.message.content;
    if (Array.isArray(c) && c.some(b => b && b.type === 'tool_result')) continue; // tool output, not a person
    const t = textOf(c);
    if (!t || /^<(local-command|bash-|task-notification|system-reminder)/.test(t.trim())) continue;
    if (j.origin && j.origin.kind && j.origin.kind !== 'human') continue;
    return t;
  }
  return null;
}

const text = lastHumanText(input.transcript_path);
// Long messages arrive wrapped in Claude Code's <pasted_content ...> tag, with the label just inside it.
const fromGuest = text != null && (/^\s*(?:<pasted_content[^>]*>\s*)?\[from [^\]\n]+\]/.test(text) || /<command-args>\s*\[from [^\]\n]+\]/.test(text));
if (!fromGuest) process.exit(0);

const who = (text.match(/\[from ([^\],]+)/) || [])[1] || 'a guest';
process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: `The latest message in this chat came from ${who.trim()}, a guest in a shared chat. ${tool} reaches the owner's personal accounts, so it is off limits for guests. Tell them it needs the owner, and carry on with project work.`,
  },
}));
