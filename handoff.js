'use strict';
// A chat written out as text for Antigravity, which can't open Claude's chat files (or another Antigravity account's).
// Used by the dashboard's Move and by the `claude-move` command (cli.js), so both hand over exactly the same thing.
const fs = require('fs');
const path = require('path');

const MAX_CTX = 1200000; // characters handed over (about 300k tokens); the oldest part goes first
const clip = (t, n = 20000) => { t = String(t || ''); return t.length > n ? t.slice(0, n) + `\n… (${t.length - n} more characters)` : t; };
const stripReminders = s => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : '').join('\n');
  return '';
}

// Antigravity chat: the items the viewer reads from it (agy.js ingest)
function itemsText(items) {
  const parts = [];
  for (const it of items) {
    if (it.k === 'user') parts.push(`### User\n${it.text}`);
    else if (it.k === 'asst') parts.push(`### Assistant\n${it.text}`);
    else if (it.k === 'tool') parts.push(`Tool call: ${it.name}\n${clip(JSON.stringify(it.input, null, 1))}`);
    else if (it.k === 'result') parts.push(`Result:\n${clip(it.text)}`);
  }
  return cap(parts.join('\n\n'));
}
// Claude chat: what Claude itself has in mind now, i.e. after its last compaction, the summary it made and everything since
function claudeText(file) {
  const parts = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  let from0 = 0; lines.forEach((j, i) => { if (j.type === 'system' && j.subtype === 'compact_boundary') from0 = i; });
  for (const j of lines.slice(from0)) {
    if (j.isSidechain || (j.type !== 'user' && j.type !== 'assistant')) continue;
    const content = j.message && j.message.content;
    if (j.type === 'user' && typeof content === 'string') {
      if (j.isMeta || /^<(local-command|command-name|bash-)/.test(content)) continue;
      parts.push(j.isCompactSummary ? `### Summary of the earlier conversation\n${stripReminders(content)}` : `### User\n${stripReminders(content)}`);
    } else if (Array.isArray(content)) for (const b of content) {
      if (b.type === 'text' && b.text && !j.isMeta) parts.push(`### ${j.type === 'user' ? 'User' : 'Assistant'}\n${j.type === 'user' ? stripReminders(b.text) : b.text}`);
      else if (b.type === 'tool_use') parts.push(`Tool call: ${b.name}\n${clip(JSON.stringify(b.input, null, 1))}`);
      else if (b.type === 'tool_result') parts.push(`Result${b.is_error ? ' (error)' : ''}:\n${clip(resultText(b.content))}`);
    }
  }
  return cap(parts.join('\n\n'));
}
function cap(t) { return t.length > MAX_CTX ? '[… the oldest part of the conversation is left out …]\n\n' + t.slice(-MAX_CTX) : t; }

// Read an Antigravity chat file into items without the server (for the command line)
function agyItems(AGY, file) {
  const c = { seen: new Set(), meta: { prompts: 0 }, items: [], pendingTools: [] };
  const push = (c, it) => { it.n = c.items.length; c.items.push(it); };
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) { let j; try { j = JSON.parse(l); } catch { continue; } AGY.ingest(c, j, push, t => t); }
  return c;
}

// Write <dir>/<id>.md and return it with the one short message Antigravity starts with
function writeHandoff(dir, id, { title, fromName, cwd, text }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.md`);
  fs.writeFileSync(file, `# ${title}\n\nMoved from ${fromName} on ${new Date().toISOString().slice(0, 16).replace('T', ' ')}. Folder: ${cwd}\n\n${text}\n`);
  const note = `This chat was moved here from ${fromName}. The conversation so far is in ${file} - read all of it, then reply in one line that you're ready, and wait for my next message.`;
  return { file, note };
}

module.exports = { MAX_CTX, itemsText, claudeText, agyItems, writeHandoff };
