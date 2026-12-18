#!/usr/bin/env node
// Claude Viewer: a nicely rendered, two-way mirror of your terminal Claude Code sessions,
// across every Claude account on this machine (see config.js for how accounts are found).
// Run: node server.js   ->  http://localhost:4545
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const crypto = require('crypto');
const zlib = require('zlib');

const HOME = os.homedir();
const C = require('./config');
fs.mkdirSync(C.DATA, { recursive: true });
const PORT = C.port;
const HOST = '127.0.0.1'; // never bind beyond loopback; remote access goes through tailscale serve
const ACCOUNTS = Object.fromEntries(Object.entries(C.accounts).map(([id, a]) => [id, a.dir])); // id -> config dir
for (const [id, a] of Object.entries(C.agy)) ACCOUNTS[id] = a.dir; // Antigravity: chats are read from its own logs (agy.js)
const AGY = require('./agy')({ C });
const SETUP = require('./setup')({ C }); // version, updates from GitHub, the accounts list
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RECENT_LIMIT = 60;
const MAX_TEXT = 20000; // truncate huge tool inputs/outputs
const TMUX_SOCK = C.tmuxSocket ? ['-L', C.tmuxSocket] : []; // optional: a separate tmux server
const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(p => fs.existsSync(p));

// ---------- helpers ----------
const cut = s => (typeof s === 'string' && s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + `\n… (${s.length - MAX_TEXT} more characters)` : s);
function cutDeep(v) {
  if (typeof v === 'string') return cut(v);
  if (Array.isArray(v)) return v.map(cutDeep);
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = cutDeep(v[k]); return o; }
  return v;
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function readJSON(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
const stripReminders = s => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
const tag = (s, t) => { const m = s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1].trim() : ''; };

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : '').join('\n');
  return '';
}

// ---------- tmux: process id -> tmux session name ----------
let tmuxCache = { at: 0, map: {} };
function tmuxMap() {
  if (Date.now() - tmuxCache.at < 3000) return tmuxCache.map;
  const map = {};
  if (TMUX) {
    try {
      const panes = execFileSync(TMUX, [...TMUX_SOCK, 'list-panes', '-a', '-F', '#{pane_pid}|#{pane_id}|#{session_name}'], { encoding: 'utf8', timeout: 2000 });
      const ps = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 });
      const kids = {};
      for (const l of ps.split('\n')) { const [p, pp] = l.trim().split(/\s+/); if (p && pp) (kids[pp] = kids[pp] || []).push(p); }
      for (const l of panes.trim().split('\n')) {
        const m = l.match(/^(\d+)\|(%\d+)\|(.*)$/); if (!m) continue; // tab separators get mangled under launchd
        const [, pid, pane, name] = m;
        const stack = [pid];
        while (stack.length) { const p = stack.pop(); if (!map[p]) map[p] = { name, pane }; stack.push(...(kids[p] || [])); }
      }
    } catch (e) {
      console.error("tmuxMap:", e.message.slice(0, 300));
      // a slow tmux/ps (ETIMEDOUT) must not make every window vanish for a moment: keep the last good map for up to 30 s
      if (tmuxCache.good && Date.now() - tmuxCache.good < 30000) { tmuxCache.at = Date.now(); return tmuxCache.map; }
    }
  }
  tmuxCache = { at: Date.now(), map, good: Object.keys(map).length ? Date.now() : tmuxCache.good };
  return map;
}

// ---------- transcripts: incremental parse, cached per file ----------
const cache = new Map();
function load(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  let c = cache.get(file);
  if (!c || st.size < c.size) {
    c = { size: 0, items: [], meta: { prompts: 0 }, seen: new Set(), decoder: new StringDecoder('utf8'), partial: '', sid: path.basename(file, '.jsonl'), btwDone: 0, side: file.includes(`${path.sep}subagents${path.sep}`), agy: AGY.isAgyFile(file) };
    if (c.agy) c.sid = file.split(path.sep).slice(-4)[0]; // brain/<conversation id>/.system_generated/logs/transcript…
    cache.set(file, c);
  }
  if (st.size > c.size) {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - c.size);
    fs.readSync(fd, buf, 0, buf.length, c.size);
    fs.closeSync(fd);
    c.size = st.size;
    const lines = (c.partial + c.decoder.write(buf)).split('\n');
    c.partial = lines.pop();
    for (const l of lines) {
      if (!l.trim()) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      if (c.agy) { AGY.ingest(c, j, push, cut); continue; }
      if (j.timestamp) flushBtw(c, j.timestamp);
      ingest(c, j);
    }
    if (!c.agy) flushBtw(c);
  }
  c.mtime = st.mtimeMs;
  return c;
}

const noAnsi = t => String(t || '').replace(/\u001b?\[(?:\d{1,3};)*\d{1,3}m/g, ''); // colour codes in command output
function push(c, item) { item.n = c.items.length; c.items.push(item); }

// ---------- /btw side questions ----------
// Claude Code shows /btw answers in a panel and never writes them to the chat file, so the viewer keeps them here
// and slots them into the chat at the time they were asked.
const BTW = path.join(C.DATA, 'btw.json');
let btwStore = readJSON(BTW) || {};
function recordBtw(sid, q, a) {
  const list = btwStore[sid] || (btwStore[sid] = []);
  if (list.some(x => x.q === q && x.a === a)) return;
  list.push({ q, a, ts: new Date().toISOString() }); if (list.length > 100) list.shift();
  try { const t = BTW + '.tmp'; fs.writeFileSync(t, JSON.stringify(btwStore)); fs.renameSync(t, BTW); } catch { }
  for (const c of cache.values()) if (c.sid === sid) flushBtw(c);
}
function flushBtw(c, upTo) {
  const list = btwStore[c.sid] || [];
  while ((c.btwDone || 0) < list.length && (upTo === undefined || list[c.btwDone || 0].ts <= upTo)) {
    const b = list[c.btwDone || 0]; c.btwDone = (c.btwDone || 0) + 1;
    push(c, { k: 'btw', q: b.q, a: b.a, ts: b.ts });
  }
}

function ingest(c, j) {
  const m = c.meta;
  if (j.type === 'custom-title' && j.customTitle) m.custom = j.customTitle;
  if (j.type === 'ai-title' && j.aiTitle) m.ai = j.aiTitle;
  if (j.cwd && !m.cwd) m.cwd = j.cwd; // the folder the chat was started in (later `cd`s don't change where it lives)
  // a message you sent while Claude was working, which Claude took in mid-turn
  if (j.type === 'attachment' && j.attachment && j.attachment.type === 'queued_command' && j.attachment.origin && j.attachment.origin.kind === 'human' && !j.isSidechain) {
    const pr = j.attachment.prompt;
    const text = stripReminders(typeof pr === 'string' ? pr : Array.isArray(pr) ? pr.filter(b => b && b.type === 'text').map(b => b.text).join('\n') : '');
    if (text && !(j.uuid && c.seen.has(j.uuid))) {
      if (j.uuid) c.seen.add(j.uuid);
      m.prompts++; if (!m.first) m.first = text.slice(0, 200); m.last = text.slice(0, 200);
      const t = Date.parse(j.timestamp || ''); if (t && !(t <= (m.lastTs || 0))) m.lastTs = t;
      push(c, { k: 'user', text: cut(text), ts: j.timestamp, midturn: true });
    }
    return;
  }
  if (j.type === 'system' && j.subtype === 'local_command' && typeof j.content === 'string' && !j.isSidechain) {
    if (j.uuid) { if (c.seen.has(j.uuid)) return; c.seen.add(j.uuid); }
    const s = j.content;
    if (s.includes('<command-name>')) {
      const name = tag(s, 'command-name'), args = tag(s, 'command-args');
      if (/^\/?btw$/.test(name)) return; // shown from the btw panel instead, with its answer
      return push(c, { k: 'cmd', text: `${name.startsWith('/') ? '' : '/'}${name}${args ? ' ' + args : ''}`, ts: j.timestamp });
    }
    if (s.includes('<local-command-stdout>')) { const out = noAnsi(tag(s, 'local-command-stdout')); if (out && !/forked /.test(out)) push(c, { k: 'cmdout', text: cut(out), ts: j.timestamp }); }
    return;
  }
  // Claude Code picking a chat back up by itself once a usage limit resets ("Usage limit reset · Continuing automatically")
  if (j.type === 'system' && j.subtype === 'informational' && typeof j.content === 'string' && /continuing automatically|limit reset/i.test(j.content) && !j.isSidechain) {
    if (j.uuid) { if (c.seen.has(j.uuid)) return; c.seen.add(j.uuid); }
    return push(c, { k: 'note', text: j.content.slice(0, 200), ts: j.timestamp });
  }
  if (j.type !== 'user' && j.type !== 'assistant') return;
  if (j.isSidechain && !c.side) return; // a subagent's own file (c.side) is all sidechain
  { const t = Date.parse(j.timestamp || ''); if (t && !(t <= (m.lastTs || 0))) m.lastTs = t; } // last real message, not housekeeping writes
  if (j.uuid) { if (c.seen.has(j.uuid)) return; c.seen.add(j.uuid); }
  const ts = j.timestamp;
  const content = j.message && j.message.content;

  if (j.type === 'user') {
    if (typeof content === 'string') {
      if (j.isMeta) return;
      const s = content;
      if (s.startsWith('<command-name>')) {
        const name = tag(s, 'command-name'), args = tag(s, 'command-args');
        return push(c, { k: 'cmd', text: `${name.startsWith('/') ? '' : '/'}${name}${args ? ' ' + args : ''}`, ts });
      }
      if (s.startsWith('<local-command-stdout>')) {
        const out = noAnsi(tag(s, 'local-command-stdout')); if (out) push(c, { k: 'cmdout', text: cut(out), ts }); return;
      }
      if (s.startsWith('<local-command-caveat>')) return;
      if (s.startsWith('<bash-input>')) return push(c, { k: 'bash', text: tag(s, 'bash-input'), ts });
      if (s.startsWith('<bash-stdout>') || s.startsWith('<bash-stderr>')) {
        const out = [tag(s, 'bash-stdout'), tag(s, 'bash-stderr')].filter(Boolean).join('\n');
        return push(c, { k: 'bashout', text: cut(out) || '(no output)', ts });
      }
      const text = stripReminders(s);
      if (!text) return;
      m.prompts++; if (!m.first) m.first = text.slice(0, 200); m.last = text.slice(0, 200);
      return push(c, { k: 'user', text: cut(text), ts });
    }
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b.type === 'tool_result') push(c, { k: 'result', id: b.tool_use_id, text: cut(resultText(b.content)), err: !!b.is_error, ts });
        else if (!j.isMeta && b.type === 'text') {
          const text = stripReminders(b.text || ''); if (!text) continue;
          m.prompts++; if (!m.first) m.first = text.slice(0, 200); m.last = text.slice(0, 200);
          push(c, { k: 'user', text: cut(text), ts });
        } else if (!j.isMeta && b.type === 'image') {
          const src = b.source || {};
          const img = src.type === 'base64' && src.data && src.data.length < 4e6 ? `data:${src.media_type || 'image/png'};base64,${src.data}` : null;
          push(c, { k: 'user', text: img ? '' : '🖼  [image]', img, ts });
        }
      }
    }
    return;
  }
  // assistant
  if (!Array.isArray(content)) return;
  for (const b of content) {
    if (b.type === 'text' && b.text && b.text.trim()) push(c, { k: 'asst', text: cut(b.text), ts });
    else if (b.type === 'tool_use') push(c, { k: 'tool', id: b.id, name: b.name, input: cutDeep(b.input), ts });
  }
}

// ---------- subagents ----------
// Each subagent a chat starts writes its own transcript next to the chat: <chat id>/subagents/agent-<id>.jsonl, with a
// .meta.json whose toolUseId is the Agent step that started it. The page shows that work inside the step.
const agentsCache = new Map(); // dir -> { at, list }
function agentsOf(file) {
  const dir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  let names = []; try { names = fs.readdirSync(dir); } catch { return []; }
  const hit = agentsCache.get(dir);
  if (hit && Date.now() - hit.at < 1500) return hit.list;
  const list = [];
  for (const f of names) {
    const m = f.match(/^agent-([\w-]+)\.jsonl$/); if (!m) continue;
    const meta = readJSON(path.join(dir, `agent-${m[1]}.meta.json`)) || {};
    let mtime = 0, size = 0; try { const st = fs.statSync(path.join(dir, f)); mtime = st.mtimeMs; size = st.size; } catch { }
    list.push({ agent: m[1], tool: meta.toolUseId || '', type: meta.agentType || '', desc: String(meta.description || '').slice(0, 200), model: meta.model || '', finished: !!meta.finished, bg: meta.requestShape === 'background', depth: meta.spawnDepth || 1, updated: mtime, size });
  }
  agentsCache.set(dir, { at: Date.now(), list });
  return list;
}
const agentFile = (file, agent) => path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents', `agent-${agent}.jsonl`);

// ---------- session discovery ----------
const fileIndex = new Map(); // "acct/id" -> path
function findTranscript(acct, id) {
  if (AGY.has(acct)) return AGY.transcript(acct, id);
  const key = acct + '/' + id;
  const hit = fileIndex.get(key);
  if (hit && fs.existsSync(hit)) return hit;
  const root = path.join(ACCOUNTS[acct], 'projects');
  let dirs = []; try { dirs = fs.readdirSync(root); } catch { return null; }
  for (const d of dirs) {
    const f = path.join(root, d, id + '.jsonl');
    if (fs.existsSync(f)) { fileIndex.set(key, f); return f; }
  }
  return null;
}

// After /clear (or /resume) the same Claude process carries on as a new chat. Anyone it was shared with keeps the
// same access to the new one, so a guest isn't locked out of the window they were working in.
const pidSid = new Map(); // "acct/pid" -> the chat that process was on last time we looked
function carryShares(acct, from, to) {
  let changed = false;
  for (const sh of store.shares.filter(x => x.kind === 'chat' && x.acct === acct && x.sid === from)) {
    const prev = store.shares.find(x => x.kind === 'chat' && x.login === sh.login && x.acct === acct && x.sid === to);
    if (prev) { if (sh.mode === 'chat' && prev.mode !== 'chat') { prev.mode = 'chat'; changed = true; } continue; }
    store.shares.push({ ...sh, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), sid: to, from, created: Date.now() });
    console.log(new Date().toISOString().slice(11, 19), `${sh.login} keeps ${sh.mode} access: ${acct}/${from} became ${to}`);
    changed = true;
  }
  if (changed) saveStore();
}
function listSessions() {
  const tm = tmuxMap();
  const byKey = new Map();
  const starting = []; // open in tmux, but nothing written yet (a new chat before its first message)

  // live sessions (a running claude process)
  for (const [acct, dir] of Object.entries(ACCOUNTS)) {
    const sdir = path.join(dir, 'sessions');
    let files = []; try { files = fs.readdirSync(sdir).filter(f => /^\d+\.json$/.test(f)); } catch { continue; }
    for (const f of files) {
      const s = readJSON(path.join(sdir, f));
      if (!s || !s.sessionId || !alive(s.pid)) continue;
      const pk = acct + '/' + s.pid, was = pidSid.get(pk);
      if (was && was !== s.sessionId) carryShares(acct, was, s.sessionId);
      pidSid.set(pk, s.sessionId);
      const file = findTranscript(acct, s.sessionId);
      const t0 = tm[String(s.pid)];
      if (!file) { if (t0) starting.push({ acct, id: s.sessionId, live: true, status: 'starting', starting: true, tmux: t0.name, where: 'tmux', canSend: true, title: (forks.get(acct + "/" + s.sessionId) || {}).title || `New chat · ${t0.name}`, first: '', last: '', cwd: s.cwd || '', updated: s.startedAt || Date.now(), count: 0 }); continue; }
      const key = acct + '/' + s.sessionId;
      const prev = byKey.get(key);
      const t = tm[String(s.pid)];
      const tmux = t && t.name;
      byKey.set(key, {
        acct, id: s.sessionId, file, live: true, status: s.status || 'idle', name: s.name,
        tmux: (prev && prev.tmux) || tmux, canSend: !!t || !!(prev && prev.canSend), where: s.entrypoint === 'claude-vscode' ? 'VS Code' : tmux ? 'tmux' : 'terminal',
      });
    }
  }

  // live Antigravity windows in tmux
  for (const x of AGY.live(tmuxMap)) {
    if (!x.acct) continue;
    const file = AGY.transcript(x.acct, x.id); if (!file) continue;
    let busy = false; try { busy = !!AGY.parseScreen(tmuxRun(['capture-pane', '-p', '-J', '-t', x.pane])).busy; } catch { }
    byKey.set(x.acct + '/' + x.id, { acct: x.acct, id: x.id, file, live: true, status: busy ? 'busy' : 'idle', tmux: x.name, canSend: true, where: 'tmux' });
  }

  // recent transcripts
  const recent = [];
  for (const a of Object.keys(C.agy)) for (const r of AGY.list(a)) recent.push(r);
  for (const [acct, dir] of Object.entries(ACCOUNTS)) {
    const root = path.join(dir, 'projects');
    let dirs = []; try { dirs = fs.readdirSync(root); } catch { continue; }
    for (const d of dirs) {
      let files = []; try { files = fs.readdirSync(path.join(root, d)); } catch { continue; }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        const id = f.slice(0, -6); if (!UUID.test(id)) continue;
        const file = path.join(root, d, f);
        try { recent.push({ acct, id, file, mtime: fs.statSync(file).mtimeMs }); fileIndex.set(acct + '/' + id, file); } catch { }
      }
    }
  }
  recent.sort((x, y) => y.mtime - x.mtime);
  for (const r of recent.slice(0, RECENT_LIMIT)) {
    const key = r.acct + '/' + r.id;
    if (!byKey.has(key)) byKey.set(key, { acct: r.acct, id: r.id, file: r.file, live: false });
  }

  for (const [k, L] of launching) {
    if (Date.now() - L.at > (L.agy ? AGY_LAUNCH_MS : LAUNCH_MS) || !launchAlive(L)) { if (L.agy) launching.delete(k); continue; }
    const prev = byKey.get(k); if (prev && prev.live) continue;
    const [acct, id] = k.split('/'); const file = L.agy ? null : findTranscript(acct, id);
    if (file) byKey.set(k, { acct, id, file, live: true, status: 'starting', tmux: L.name, canSend: true, where: 'tmux' });
    else starting.push({ acct, id, live: true, status: 'starting', starting: true, tmux: L.name, where: 'tmux', canSend: true, title: (forks.get(acct + "/" + id) || {}).title || `New chat · ${L.name}`, first: '', last: '', cwd: L.cwd || '', updated: L.at, count: 0, ...(L.agy ? { kind: 'agy' } : {}) });
  }
  for (const k of [...org.pins, ...org.groups.flatMap(g => g.items), ...org.archived]) {
    if (byKey.has(k)) continue;
    const [acct, id] = k.split('/'); const file = findTranscript(acct, id);
    if (file) byKey.set(k, { acct, id, file, live: false });
  }
  const out = [];
  for (const s of byKey.values()) {
    const c = load(s.file); if (!c) continue;
    if (!c.meta.prompts && !s.live) continue; // empty chats
    const am = AGY.has(s.acct) ? AGY.meta(s.acct, s.id) : null;
    if (am && !c.meta.cwd) c.meta.cwd = am.cwd;
    out.push({
      acct: s.acct, id: s.id, live: s.live, status: s.status, tmux: s.tmux || null, where: s.where || null, canSend: !!s.canSend,
      ...(am ? { kind: 'agy' } : {}),
      title: c.meta.custom || c.meta.ai || (am && am.title) || s.name || c.meta.first || 'Untitled',
      first: c.meta.first || '', last: c.meta.last || '', cwd: c.meta.cwd || '', updated: c.meta.lastTs || c.mtime, count: c.items.length,
    });
  }
  const seenS = new Set(out.map(o => o.acct + '/' + o.id));
  for (const x of starting) { const k = x.acct + '/' + x.id; if (!seenS.has(k)) { seenS.add(k); out.push(x); } }
  out.sort((x, y) => (y.live - x.live) || (y.updated - x.updated));
  return out;
}

// ---------- two-way: drive the tmux pane that runs a session ----------
// Find the tmux pane of the live Claude process for this chat (most recently active if several).
// ---------- chats the viewer just started (Move / Open in tmux) ----------
// Claude registers a session only after its start-up prompts (like "Do you trust this folder?"), so for two minutes
// we remember the pane we launched it in. The page can show those prompts, and folder trust is answered for you
// when the account the chat came from already trusts that folder.
const launching = new Map(); // "acct/id" -> { pane, name, at, cwd, trustFrom, answered, agy }
const LAUNCH_MS = 120000;
// A new Antigravity window has no chat id until its first message, so it shows under a temporary id until then.
const AGY_LAUNCH_MS = 30 * 60000;
function launchAlive(L) { if (!L.agy) return true; try { tmuxRun(['display-message', '-p', '-t', L.pane, '#{pane_id}']); } catch { return false; } const x = AGY.live(tmuxMap).find(v => v.pane === L.pane); return !(x && x.id); }
const claudeJson = acct => path.resolve(ACCOUNTS[acct]) === path.join(HOME, '.claude') ? path.join(HOME, '.claude.json') : path.join(ACCOUNTS[acct], '.claude.json');
function trusts(acct, dir) {
  const p = (readJSON(claudeJson(acct)) || {}).projects || {};
  for (let d = path.resolve(dir); ; d = path.dirname(d)) { if (p[d] && p[d].hasTrustDialogAccepted) return true; if (d === path.dirname(d)) return false; }
}
function registered(acct, id) {
  const sdir = path.join(ACCOUNTS[acct], 'sessions');
  let files = []; try { files = fs.readdirSync(sdir).filter(f => /^\d+\.json$/.test(f)); } catch { return false; }
  return files.some(f => { const s = readJSON(path.join(sdir, f)); return s && s.sessionId === id && alive(s.pid); });
}
function watchLaunch(acct, id, info) {
  const key = acct + '/' + id;
  launching.set(key, { ...info, at: Date.now(), answered: false });
  const tick = () => {
    const L = launching.get(key); if (!L) return;
    if (Date.now() - L.at > LAUNCH_MS || registered(acct, id)) { launching.delete(key); tmuxCache.at = 0; return; }
    let screen = ''; try { screen = tmuxRun(['capture-pane', '-p', '-J', '-t', L.pane]); } catch { launching.delete(key); return; }
    const lines = screen.split('\n');
    const yesAt = lines.findIndex(l => /Yes, I trust this folder/i.test(l)), noAt = lines.findIndex(l => /No, exit/i.test(l));
    if (!L.answered && yesAt >= 0 && L.trustFrom && trusts(L.trustFrom, L.cwd)) {
      L.answered = true;
      const num = lines[yesAt].match(/(\d+)\.\s+Yes, I trust/i);
      const keys = num ? [num[1]] : /❯/.test(lines[yesAt]) ? ['Enter'] : noAt >= 0 && /❯/.test(lines[noAt]) ? [yesAt > noAt ? 'Down' : 'Up', 'Enter'] : null;
      if (keys) (async () => { for (const k of keys) { try { tmuxRun(['send-keys', '-t', L.pane, k]); } catch { } await sleep(250); } })();
      console.log(`trusted ${L.cwd} on account ${acct} (already trusted on ${L.trustFrom})`);
    }
    setTimeout(tick, 700);
  };
  setTimeout(tick, 1200);
}

function paneFor(acct, id) {
  if (AGY.has(acct)) {
    const x = AGY.live(tmuxMap).find(v => v.acct === acct && v.id === id);
    if (x) return { pane: x.pane, name: x.name, at: 0, agy: true };
    const L = launching.get(acct + '/' + id);
    return L && L.agy && launchAlive(L) ? { pane: L.pane, name: L.name, at: L.at, agy: true, starting: false } : null;
  }
  const tm = tmuxMap();
  const sdir = path.join(ACCOUNTS[acct], 'sessions');
  let best = null;
  let files = []; try { files = fs.readdirSync(sdir).filter(f => /^\d+\.json$/.test(f)); } catch { return null; }
  for (const f of files) {
    const s = readJSON(path.join(sdir, f));
    if (!s || s.sessionId !== id || !alive(s.pid)) continue;
    const t = tm[String(s.pid)];
    if (t && (!best || (s.updatedAt || 0) > best.at)) best = { pane: t.pane, name: t.name, at: s.updatedAt || 0 };
  }
  if (!best) { const L = launching.get(acct + '/' + id); if (L && Date.now() - L.at < LAUNCH_MS) best = { pane: L.pane, name: L.name, at: L.at, starting: true }; }
  return best;
}

// ---------- live state, read from the terminal screen ----------
// Claude's screen ends with: conversation … [queued msgs] spinner, then a ─── box around the prompt, then the status/footer lines.
const RULE = /^─{10,}/;
const NOISE = l => !l.trim() || /^\s*\(ctrl\+/.test(l) || /focus-events/.test(l) || /^\s*⎿\s+Tip:/.test(l);
const DONE = /^\S\s+\S+ for .*· done\b/;
// A question Claude is asking in the terminal: permission prompts ("Do you want to…? 1. Yes 2. … 3. No"),
// AskUserQuestion (tabs, options with descriptions, checkboxes, "Type something", Submit) and similar menus.
const OPT = /^(\s*)(❯\s*)?(\d{1,2})\.\s+(.*)$/;
const HINT = /Esc to cancel|Enter to select|Enter to confirm|Tab to amend|to navigate/i;
function parseDialog(L, rules) {
  let hintAt = -1;
  for (let i = L.length - 1; i >= Math.max(0, L.length - 6); i--) if (HINT.test(L[i])) { hintAt = i; break; }
  if (hintAt < 0) { // the Submit step of AskUserQuestion has no hint line; recognise it by its tab bar
    let last = L.length - 1; while (last >= 0 && !L[last].trim()) last--;
    let lastOpt = -1; for (let i = last; i >= Math.max(0, last - 12); i--) if (OPT.test(L[i])) { lastOpt = i; break; }
    if (lastOpt < 0) return null;
    const tabs = L.slice(Math.max(0, lastOpt - 80), lastOpt).filter(l => /^←.*→$/.test(l.trim()));
    const submitStep = tabs.length && /Submit/.test(tabs[tabs.length - 1]);
    const bare = last - lastOpt <= 1 && !L.slice(lastOpt).some(l => RULE.test(l)); // nothing but the options at the bottom
    if (!submitStep && !bare) return null;
    hintAt = lastOpt + 1;
  }
  // the dialog sits below the last ─── line; AskUserQuestion has one more ─── just above "Chat about this"
  const prevRule = from => { for (let i = from - 1; i >= 0; i--) if (RULE.test(L[i]) || /^▔{10,}$/.test(String(L[i]).trim())) return i; return -1; };
  const r = prevRule(hintAt);
  if (r < 0 || hintAt - r > 80) return null;
  let start = r + 1;
  if (L.slice(r + 1, hintAt).every(l => !l.trim() || OPT.test(l))) { const r2 = prevRule(r); if (r2 >= 0 && hintAt - r2 < 80) start = r2 + 1; }
  if (!L.slice(start, hintAt).some(l => OPT.test(l))) return null;
  const d = { title: [], question: '', body: [], options: [], tabs: null, amend: /Tab to amend/i.test(L[hintAt] || ''), hint: (L[hintAt] || '').trim(), review: [], adjust: [], keys: [] };
  // single-letter keys the hint offers, e.g. "s to use this session only"
  for (const part of d.hint.split(/\s+·\s+/)) { const k = part.match(/^([a-z])\s+to\s+(.+)$/i); if (k) d.keys.push({ key: k[1], label: k[2].trim() }); }
  let opt = null, inOpts = false, quoted = '';
  for (let i = start; i < hintAt; i++) {
    let l = L[i];
    // long questions are drawn with a │ bar down the left and wrapped over several lines
    const qm = !inOpts && l.match(/^\s?│\s?(.*)$/);
    if (qm) {
      const t = qm[1];
      if (/^●\s/.test(t)) { d.review.push(t.trim()); quoted = 'review'; continue; }
      if (quoted === 'review' && d.review.length) { d.review[d.review.length - 1] += ' ' + t.trim(); continue; }
      d.question = quoted === 'q' ? d.question + ' ' + t.trim() : t.trim(); quoted = 'q'; continue;
    }
    quoted = '';
    if (!l.trim() || RULE.test(l) || /^╌+$/.test(l.trim()) || /^\s*Tip:/.test(l)) continue;
    if (/^←.*→$/.test(l.trim())) {
      d.tabs = l.trim().replace(/^←|→$/g, '').trim().split(/\s{2,}/).map(t => ({ done: /^[☒✔]/.test(t), submit: /Submit/.test(t), label: t.replace(/^[☐☒✔]\s*/, '') }));
      continue;
    }
    const m = l.match(OPT);
    if (m) {
      inOpts = true;
      let label = m[4].trim(), checked = null, desc = '';
      const cb = label.match(/^\[( |✔|x|X)\]\s*(.*)$/);
      if (cb) { checked = cb[1] !== ' '; label = cb[2]; }
      const cols = label.split(/\s{3,}/); if (cols.length > 1) { label = cols[0]; desc = cols.slice(1).join(' '); } // "Sonnet 5.5     Most efficient…" (menus like /model)
      opt = { n: +m[3], label, desc, cursor: !!m[2], checked, type: /^Type something\.?$/i.test(label) };
      d.options.push(opt); continue;
    }
    const ex = l.match(/^\s*(❯\s*)?▸\s+(.+)$/); // a row that opens more choices, e.g. "▸ More models"
    if (ex && inOpts) { opt = { n: null, expand: true, label: ex[2].trim(), desc: '', cursor: !!ex[1], checked: null, type: false }; d.options.push(opt); continue; }
    const adj = l.match(/^\s*(?:❯\s*)?(.*?)\s*←\/→ to (adjust|change|switch)\s*$/); // a setting changed with ← →, e.g. "● High effort"
    if (adj) { d.adjust.push(adj[1].replace(/^[^\w\s]+\s*/, '').trim() || 'Setting'); continue; }
    if (inOpts && opt && /^\s{3,}\S/.test(l)) { if (!/^\s*Submit\s*$/.test(l)) opt.desc = (opt.desc ? opt.desc + ' ' : '') + l.trim(); continue; }
    if (!inOpts) {
      if (/^\s*●\s/.test(l) || /^\s*→\s/.test(l)) { d.review.push(l.trim()); continue; }
      if (/\?\s*$/.test(l) || /^Review your answers/.test(l.trim())) d.question = l.trim();
      else if (!d.question) d.title.push(l.replace(/^ /, ''));
    }
  }
  if (!d.options.some(o => o.n)) return null;
  // the title block of a permission prompt also holds the preview (file contents, diff, command)
  d.body = d.title.slice(1, 40); d.title = (d.title[0] || '').trim();
  if (!d.question && d.title) { d.question = d.title; d.title = ''; d.lead = true; } // a heading with text under it
  return d;
}

// Typing into the /btw panel closes it and throws the text away, so close it first (after its answer is in)
async function closeBtw(pane, sid) {
  for (let tries = 0; tries < 40; tries++) {
    const b = parseBtw(tmuxRun(['capture-pane', '-p', '-J', '-t', pane]).split('\n').map(l => l.replace(/\s+$/, '')));
    if (!b) return;
    if (b.loading && tries < 30) { await sleep(700); continue; }
    if (b.a) recordBtw(sid, b.q, b.a);
    tmuxRun(['send-keys', '-t', pane, 'Escape']); await sleep(300);
  }
}
function parseBtw(L) {
  let foot = -1;
  for (let i = L.length - 1; i >= Math.max(0, L.length - 4); i--) if (/Esc to close$/.test(L[i].trim())) { foot = i; break; }
  if (foot < 0) return null;
  if (!/copy|fork|clear history|browse/.test(L[foot]) && !L.slice(Math.max(0, foot - 3), foot).some(l => /Answering/.test(l))) return null;
  let sep = -1; for (let i = foot - 1; i >= Math.max(0, foot - 120); i--) if (/^▔{10,}$/.test(L[i].trim())) { sep = i; break; }
  if (sep < 0) return null;
  let qi = -1; for (let i = foot - 1; i > sep; i--) if (/^\s{1,3}\/btw\s/.test(L[i])) { qi = i; break; }
  if (qi < 0) return null;
  const width = Math.max(...L.map(l => l.length));
  const wrapped = l => l.length >= width - 14; // a line that ran to the edge continues on the next one
  let q = L[qi].trim().replace(/^\/btw\s+/, ''), i = qi + 1;
  while (i < foot && wrapped(L[i - 1]) && !/^\s{4}/.test(L[i])) q += ' ' + L[i++].trim();
  const out = [];
  for (; i < foot; i++) {
    const t = L[i].replace(/^\s{4}/, '');
    if (out.length && wrapped(L[i - 1]) && t.trim()) out[out.length - 1] += ' ' + t.trim(); else out.push(t);
  }
  const a = out.join('\n').trim();
  const loading = /^\S?\s*Answering…?$/.test(a) || !/to copy/.test(L[foot]);
  return { q, a: loading ? '' : a, loading };
}
function parsePanel(L) {
  let last = L.length - 1; while (last >= 0 && !L[last].trim()) last--;
  if (last < 0 || !/Esc to (close|cancel|exit|go back)|Enter to (save|confirm|select)/i.test(L[last])) return null;
  let sep = -1; for (let i = last - 1; i >= Math.max(0, last - 150); i--) if (RULE.test(L[i]) || /^▔{10,}$/.test(L[i].trim())) { sep = i; break; }
  const lines = L.slice(sep + 1, last).map(l => l.replace(/^  /, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return { title: (lines[0] || '').trim().slice(0, 80), text: lines.slice(-40).join('\n'), hint: L[last].trim() };
}
// Is Claude's text box on screen? If not, something (a menu, a panel, start-up) is covering it and typing would go there.
function promptVisible(L, rules) {
  if (rules.length < 2) return false;
  const a = rules[rules.length - 2], b = rules[rules.length - 1];
  return b - a <= 30 && L.slice(b + 1).filter(l => l.trim()).length <= 6 && L.slice(a + 1, b).some(l => /^[❯!#>]/.test(l));
}
function parseScreen(screen) {
  const L = screen.split('\n').map(l => l.replace(/\s+$/, ''));
  const rules = []; L.forEach((l, i) => { if (RULE.test(l)) rules.push(i); });
  const st = { busy: null, spinner: null, activity: [], queued: [], status: [], mode: '', bg: [], btw: parseBtw(L), dialog: null };
  if (st.btw) return st; // the side-question panel covers the prompt box
  st.dialog = parseDialog(L, rules);
  if (st.dialog) { st.busy = true; return st; }
  st.prompt = promptVisible(L, rules);
  if (!st.prompt) { st.panel = parsePanel(L); return st; } // something else is covering the prompt box
  const end = rules[rules.length - 2];
  const footer = L.slice(rules[rules.length - 1] + 1).filter(l => l.trim());
  const modeLine = footer.find(l => /⏵|mode on|esc to interrupt|accept edits|plan mode/.test(l)) || '';
  st.busy = /esc to interrupt/.test(modeLine);
  st.status = footer.filter(l => l !== modeLine).join(' · ').split(' · ').map(x => x.trim()).filter(Boolean);
  const parts = modeLine.split(' · ').map(x => x.replace(/\((shift\+tab|ctrl\+)[^)]*\)/g, '').trim()).filter(Boolean);
  st.mode = (parts.find(x => /mode|⏵|accept|plan/i.test(x)) || '').replace(/^⏵+\s*/, '');
  st.bg = parts.filter(x => /^(←\s*)?\d+\s+(shells?|agents?|tasks?)\b/.test(x)).map(x => x.replace(/^←\s*/, ''));

  // spinner: "✻ Swirling… (12s · ↓ 121 tokens)" just above the prompt box
  let sp = -1;
  for (let i = end - 1; i >= Math.max(0, end - 8); i--) {
    const l = L[i];
    if (/^[^\s⏺❯⎿]\s+\S.*…/.test(l) && !DONE.test(l)) { sp = i; break; }
  }
  if (sp < 0) return st;
  const m = L[sp].match(/^\S\s+(.*?…)\s*(?:\((.*)\))?\s*$/);
  st.spinner = { verb: m ? m[1] : L[sp].slice(2), detail: m && m[2] ? m[2] : '' };
  st.busy = true;

  // queued messages sit right above the spinner: "❯ text" … "⎿  Queued · ctrl+x ctrl+s to send now"
  let i = sp - 1;
  while (i >= 0) {
    if (NOISE(L[i])) { i--; continue; }
    if (!/^\s*⎿\s+Queued\b/.test(L[i])) break;
    let j = i - 1; const buf = [];
    while (j >= 0 && !/^❯ /.test(L[j])) { buf.unshift(L[j].replace(/^  /, '')); j--; }
    if (j < 0) break;
    buf.unshift(L[j].slice(2));
    st.queued.unshift(buf.join('\n').trim());
    i = j - 1;
  }
  // what Claude is doing right now: the last block above that
  const act = [];
  for (; i >= 0 && act.length < 10; i--) {
    const l = L[i];
    if (NOISE(l)) continue;
    if (/^❯ /.test(l) || DONE.test(l) || RULE.test(l)) break;
    act.unshift(l);
    if (/^⏺/.test(l) || (/^  [^\s⎿]/.test(l) && /…$/.test(l))) break;
  }
  const finishedText = act.length && /^⏺/.test(act[0]) && !act.some(l => /⎿|…/.test(l));
  if (!finishedText) st.activity = act.map(l => l.replace(/^⏺ ?/, '● '));
  return st;
}

const tmuxRun = (args, input) => execFileSync(TMUX, [...TMUX_SOCK, ...args], { encoding: 'utf8', timeout: 4000, input });
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Keys the page may press in Claude's window: everything its menus, pickers and panels use.
const KEYS = new Set(['SendNow', 'Escape', 'Enter', 'Up', 'Down', 'Left', 'Right', 'Tab', 'BTab', 'Space', 'BSpace', 'PageUp', 'PageDown', 'Home', 'End',
  'C-o', 'C-t', 'C-b', 'C-r', 'C-c', ...'abcdefghijklmnopqrstuvwxyz0123456789']);
const OWNER_KEYS = new Set(['C-c', 'C-r']); // Ctrl+C twice quits Claude; Ctrl+R searches your own prompt history
// While Claude's message box is on screen a guest may only stop Claude, switch mode, push a queued message in, or open a
// view. Letters there would make a message without the guest's name on it, and ↑ ↓ would scroll through your old prompts.
const GUEST_BOX_KEYS = new Set(['Escape', 'BTab', 'SendNow', 'C-o', 'C-t', 'C-b']);
const typesChar = k => !GUEST_BOX_KEYS.has(k);
const boxShown = pane => !!parseScreen(tmuxRun(['capture-pane', '-p', '-J', '-t', pane]).replace(/\s+$/, '')).prompt;

async function sendText(pane, text) {
  // Bracketed paste keeps multi-line messages as one message; then Enter submits it.
  tmuxRun(['load-buffer', '-b', 'claude-viewer', '-'], text);
  tmuxRun(['paste-buffer', '-p', '-r', '-d', '-b', 'claude-viewer', '-t', pane]);
  await sleep(Math.min(1200, 150 + text.length / 20));
  tmuxRun(['send-keys', '-t', pane, 'Enter']);
  // Claude can still be turning pasted image paths into [Image #n] when that Enter arrives, and then it is swallowed and
  // the message just sits in the box. Watch the box for a while and press Enter again until it empties.
  // Only press again while the box still holds this message (its last words, or an image it became), never a greyed-out
  // suggestion Claude shows in an empty box.
  const flat = s => s.replace(/\s+/g, '');
  const tail = flat(text.split('\n').filter(l => !/^\s*\/\S+\.(png|jpe?g|gif|webp)\s*$/i.test(l)).join('\n')).slice(-24);
  const ours = s => (tail && flat(s).includes(tail)) || /\[Image #\d+\]/.test(s);
  for (let t = 0, last = Date.now(); t < 40; t++) {
    await sleep(300);
    const left = boxText(pane);
    if (!left || !ours(left)) return; // sent (or a dialog/panel took over the screen)
    if (Date.now() - last >= 1500) { tmuxRun(['send-keys', '-t', pane, 'Enter']); last = Date.now(); }
  }
}
// what is typed in Claude's message box right now: '' when empty, null when the box is not on screen
function boxText(pane) {
  let L; try { L = tmuxRun(['capture-pane', '-p', '-J', '-t', pane]).replace(/\s+$/, '').split('\n').map(l => l.replace(/\s+$/, '')); } catch { return null; }
  const rules = []; L.forEach((l, i) => { if (RULE.test(l)) rules.push(i); });
  if (parseBtw(L) || parseDialog(L, rules) || !promptVisible(L, rules)) return null;
  return L.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]).map(l => l.replace(/^[❯!#>] ?/, '')).join('\n').trim();
}

// tmux helpers: a new named session in a folder (shows in `tmux ls`; attach to it any time)
const tmuxNames = () => new Set((() => { try { return tmuxRun(['list-sessions', '-F', '#{session_name}']).split('\n'); } catch { return []; } })());
function freeName(title) {
  const slug = String(title || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'chat';
  const taken = tmuxNames(); let name = slug, i = 2; while (taken.has(name)) name = `${slug}-${i++}`; return name;
}
function newTmux(name, cwd) {
  tmuxRun(['new-session', '-d', '-s', name, '-c', cwd]);
  tmuxCache.at = 0;
  return tmuxRun(['display-message', '-p', '-t', name, '#{pane_id}']).trim();
}
// a command typed into a tmux window, exactly as you would type it
const typeCmd = (pane, cmd) => { tmuxRun(['send-keys', '-t', pane, '-l', cmd]); tmuxRun(['send-keys', '-t', pane, 'Enter']); };
// type a command once the new window's shell is ready (a slow shell start throws away keys typed too early),
// and type it again if the shell is still sitting there with nothing running a few seconds later
async function typeWhenReady(pane, cmd) {
  const cur = () => { try { return tmuxRun(['display-message', '-p', '-t', pane, '#{pane_current_command}']).trim(); } catch { return null; } };
  const prompt = () => { try { const l = tmuxRun(['capture-pane', '-p', '-t', pane]).split('\n').filter(x => x.trim()).pop() || ''; return /[%$#>❯]\s*$/.test(l); } catch { return false; } };
  for (let t = 0; t < 40 && !prompt(); t++) await sleep(250);
  await sleep(300);
  for (let tries = 0; tries < 2; tries++) {
    typeCmd(pane, cmd);
    for (let t = 0; t < 16; t++) { await sleep(250); const c = cur(); if (c == null) return; if (!/^-?(zsh|bash|sh|fish)$/.test(c)) return; }
    if (!prompt()) return; // something is still printing; leave it alone
  }
}
const shq = t => `'${String(t).replace(/'/g, `'\\''`)}'`;
const ansiq = t => `$'${String(t).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\t/g, '\\t')}'`;
const chatCwd = (acct, id, c) => { const d = (c && c.meta.cwd) || (AGY.has(acct) ? AGY.meta(acct, id).cwd : ''); return d && fs.existsSync(d) ? d : HOME; };

function openInTmux(acct, id, trustFrom = acct) {
  const file = findTranscript(acct, id); const c = file && load(file);
  if (!c) throw new Error('chat not found');
  const cwd = chatCwd(acct, id, c);
  const name = freeName(c.meta.custom || c.meta.ai || (AGY.has(acct) && AGY.meta(acct, id).title) || c.meta.first || 'chat');
  const pane = newTmux(name, cwd);
  if (AGY.has(acct)) { setTimeout(() => { try { typeCmd(pane, `${AGY.command(acct)} --conversation ${id}`); AGY.forget(); } catch { } }, 800); return name; }
  setTimeout(() => { try { typeCmd(pane, `${C.accounts[acct].command} --resume ${id}`); } catch { } }, 800);
  watchLaunch(acct, id, { pane, name, cwd, trustFrom });
  return name;
}

// ---------- Fork: a side chat that starts with everything the chat has so far, in its own tmux session ----------
// Claude copies the conversation into a new session (--fork-session); the original carries on untouched.
const forkTimes = new Map(); // login -> recent fork times, so a guest can't start dozens of windows
// "acct/new id" -> { parent, n, title }: Claude writes a fork's file only at its first message, so until then we show the part it
// copied. Kept with the shares, so a restart doesn't turn a fresh fork back into an empty "New chat".
const forks = { get: k => (store.forks || {})[k], set: (k, v) => { store.forks = store.forks || {}; store.forks[k] = v; saveStore(); },
  drop: k => { if (store.forks && store.forks[k]) { delete store.forks[k]; saveStore(); } } };
function forkChat(user, acct, id, wanted) {
  const file = findTranscript(acct, id); const c = file && load(file);
  if (!c) throw Object.assign(new Error('This chat has no history to fork yet.'), { code: 404 });
  const login = user.owner ? '' : user.login;
  if (login) {
    const recent = (forkTimes.get(login) || []).filter(t => Date.now() - t < 3600e3);
    if (recent.length >= 8) throw Object.assign(new Error('That is a lot of forks this hour. Ask the owner to start more.'), { code: 429 });
    forkTimes.set(login, [...recent, Date.now()]);
  }
  const parent = (paneFor(acct, id) || {}).name || c.meta.custom || c.meta.ai || c.meta.first || 'chat';
  let name = String(wanted || '').trim();
  if (name && !/^[A-Za-z0-9._-]{1,40}$/.test(name)) throw Object.assign(new Error('Name it with letters, digits, dots, dashes or underscores (no spaces).'), { code: 400 });
  if (name && tmuxNames().has(name)) throw Object.assign(new Error(`There is already a tmux session called “${name}”. Pick another name.`), { code: 409 });
  if (!name) name = freeName(String(parent).slice(0, 18) + '-fork');
  const cwd = chatCwd(acct, id, c), nid = crypto.randomUUID();
  const title = `${name} · fork of ${c.meta.custom || c.meta.ai || c.meta.first || 'a chat'}`.replace(/\s+/g, ' ').slice(0, 100);
  const pane = newTmux(name, cwd);
  typeWhenReady(pane, `${C.accounts[acct].command} --resume ${id} --fork-session --session-id ${nid} -n ${shq(title)}`).catch(e => console.error('fork:', e.message));
  watchLaunch(acct, nid, { pane, name, cwd, trustFrom: acct });
  forks.set(acct + '/' + nid, { parent: id, n: c.items.length, title });
  if (login) { store.shares.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind: 'chat', acct, sid: nid, login, mode: 'chat', title, from: id, created: Date.now() }); saveStore(); }
  console.log(new Date().toISOString().slice(11, 19), `${login || 'owner'} forked ${acct}/${id} into ${nid} in tmux ${name}`);
  return { acct, id: nid, tmux: name, title };
}

// ---------- New chat: Claude or Gemini, on the account, folder and tmux session name you pick ----------
async function newChat(kind, acct, cwd, name, text) {
  const pane = newTmux(name, cwd);
  const id = crypto.randomUUID();
  if (kind === 'claude') {
    const cmd = `${C.accounts[acct].command} --session-id ${id}`;
    await sleep(600); typeCmd(pane, cmd);
    watchLaunch(acct, id, { pane, name, cwd, trustFrom: acct });
    if (text) pasteWhenReady(acct, id, pane, text);
    console.log(new Date().toISOString().slice(11, 19), `new Claude chat ${acct}/${id} in tmux ${name}`);
    return { acct, id, tmux: name, command: cmd };
  }
  const cmd = AGY.command(acct) + (text ? ` -i ${ansiq(text)}` : '');
  await sleep(600); typeCmd(pane, cmd);
  launching.set(acct + '/' + id, { pane, name, cwd, at: Date.now(), agy: true });
  AGY.forget();
  console.log(new Date().toISOString().slice(11, 19), `new Gemini chat on ${acct} in tmux ${name}`);
  return { acct, id, tmux: name, command: cmd, askTrust: !AGY.trusted(acct, cwd) };
}
// once Claude's message box is up in a new window, paste a message in
function pasteWhenReady(acct, id, pane, text) {
  (async () => {
    for (let t = 0; t < 360; t++) { // up to 3 minutes, in case you answer a start-up question first
      await sleep(500);
      const box = registered(acct, id) ? boxText(pane) : null; // the empty box can show a grey example ("Try …"), which pasting replaces
      if (box === '' || (box != null && /^Try "/.test(box))) { await sleep(800); await sendText(pane, text); return; }
    }
    console.error(`new chat ${acct}/${id}: Claude's message box never came up, so the first message was not sent`);
  })().catch(e => console.error('new chat:', e.message));
}
// send a message to Antigravity's box: paste it, press Enter, and press again if it is still sitting there
async function sendAgy(pane, text) {
  tmuxRun(['load-buffer', '-b', 'claude-viewer', '-'], text);
  tmuxRun(['paste-buffer', '-p', '-r', '-d', '-b', 'claude-viewer', '-t', pane]);
  await sleep(Math.min(1200, 200 + text.length / 20));
  tmuxRun(['send-keys', '-t', pane, 'Enter']);
  const flat = s => String(s).replace(/\s+/g, ''), tail = flat(text).slice(-24);
  for (let t = 0; t < 12; t++) {
    await sleep(400);
    let st; try { st = AGY.parseScreen(tmuxRun(['capture-pane', '-p', '-J', '-t', pane])); } catch { return; }
    if (!st.prompt || !st.box || !flat(st.box).includes(tail)) return;
    if (t % 4 === 3) tmuxRun(['send-keys', '-t', pane, 'Enter']);
  }
}

// ---------- pins & groups (owner's sidebar layout, kept on the Mac so every device sees the same) ----------
const ORG = path.join(C.DATA, 'organize.json');
let org = readJSON(ORG) || {};
org.pins = org.pins || []; org.groups = org.groups || []; org.archived = org.archived || [];
const KEY = /^[a-z0-9]{1,12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function saveOrg() { const t = ORG + '.tmp'; fs.writeFileSync(t, JSON.stringify(org, null, 2)); fs.renameSync(t, ORG); }
function cleanOrg(o) {
  const uniq = a => [...new Set(a)];
  const pins = uniq((Array.isArray(o.pins) ? o.pins : []).filter(k => typeof k === 'string' && KEY.test(k))).slice(0, 300);
  const groups = (Array.isArray(o.groups) ? o.groups : []).slice(0, 60).map(g => ({
    id: String(g && g.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 24) || Math.random().toString(36).slice(2, 10),
    name: String(g && g.name || 'Group').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60) || 'Group',
    collapsed: !!(g && g.collapsed),
    items: uniq((Array.isArray(g && g.items) ? g.items : []).filter(k => typeof k === 'string' && KEY.test(k))).slice(0, 500),
  }));
  const archived = uniq((Array.isArray(o.archived) ? o.archived : []).filter(k => typeof k === 'string' && KEY.test(k))).slice(-3000);
  return { pins, groups, archived, archOpen: !!o.archOpen };
}
function renameKey(from, to) {
  org.pins = org.pins.map(k => k === from ? to : k);
  for (const g of org.groups) g.items = g.items.map(k => k === from ? to : k);
  org.archived = org.archived.map(k => k === from ? to : k);
  saveOrg();
}

// ---------- rename a chat (same as typing /rename) ----------
async function renameChat(acct, id, name) {
  name = String(name || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!name) throw new Error('Enter a name');
  const procs = liveProcs(acct, id);
  if (procs.length) {
    const p = procs.find(x => x.tmux);
    if (!p) throw new Error('This chat is open outside tmux (e.g. VS Code). Rename it there with /rename, or close it and rename here.');
    let screen = ''; try { screen = tmuxRun(['capture-pane', '-p', '-J', '-t', p.tmux.pane]); } catch { }
    const st = parseScreen(screen);
    if (st.dialog) throw new Error('Claude is asking a question in this chat. Answer it first.');
    if (p.status === 'busy' || st.busy) throw new Error('Claude is working in this chat. Rename it when it has finished.');
    tmuxRun(['send-keys', '-t', p.tmux.pane, 'C-u']);
    tmuxRun(['send-keys', '-t', p.tmux.pane, '-l', '/rename ' + name]); await sleep(350);
    tmuxRun(['send-keys', '-t', p.tmux.pane, 'Enter']);
    return { how: 'rename' };
  }
  const file = findTranscript(acct, id); if (!file) throw new Error('chat not found');
  fs.appendFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: name, sessionId: id }) + '\n' + JSON.stringify({ type: 'agent-name', agentName: name, sessionId: id }) + '\n');
  return { how: 'file' };
}

// ---------- move a chat to another account (what ~/claude-move.py does, for one exact chat) ----------
function liveProcs(acct, id) {
  if (AGY.has(acct)) return AGY.live(tmuxMap).filter(v => v.acct === acct && v.id === id).map(v => ({ pid: v.pid, status: '', tmux: { pane: v.pane, name: v.name }, agy: true }));
  const tm = tmuxMap(), out = [];
  const sdir = path.join(ACCOUNTS[acct], 'sessions');
  let files = []; try { files = fs.readdirSync(sdir).filter(f => /^\d+\.json$/.test(f)); } catch { return out; }
  for (const f of files) {
    const s = readJSON(path.join(sdir, f));
    if (s && s.sessionId === id && alive(s.pid)) out.push({ pid: s.pid, status: s.status, entrypoint: s.entrypoint, tmux: tm[String(s.pid)] || null });
  }
  return out;
}
function copyChat(from, to, id) {
  const file = findTranscript(from, id); if (!file) throw new Error('chat not found');
  const key = path.basename(path.dirname(file)); // the project folder name, exactly as Claude made it
  const srcDir = path.dirname(file), dstDir = path.join(ACCOUNTS[to], 'projects', key);
  fs.mkdirSync(dstDir, { recursive: true });
  fs.copyFileSync(file, path.join(dstDir, id + '.jsonl'));
  if (fs.existsSync(path.join(srcDir, id))) fs.cpSync(path.join(srcDir, id), path.join(dstDir, id), { recursive: true });   // subagent transcripts
  const fh = path.join(ACCOUNTS[from], 'file-history', id);
  if (fs.existsSync(fh)) fs.cpSync(fh, path.join(ACCOUNTS[to], 'file-history', id), { recursive: true });            // rewind history
  fileIndex.set(to + '/' + id, path.join(dstDir, id + '.jsonl'));
}
async function moveChat(from, to, id) {
  const procs = liveProcs(from, id);
  const outside = procs.find(p => !p.tmux);
  if (outside) throw new Error(`This chat is open in ${outside.entrypoint === 'claude-vscode' ? 'VS Code' : 'a terminal outside tmux'}. Close it there first, then move it.`);
  if (procs.length > 1) throw new Error('This chat is open in more than one tmux window. Close the extra ones first.');
  const p = procs[0];
  if (p) {
    let screen = ''; try { screen = tmuxRun(['capture-pane', '-p', '-J', '-t', p.tmux.pane]); } catch { }
    if (p.status === 'busy' || parseScreen(screen).busy) throw new Error('Claude is working in this chat. Stop it or wait until it finishes, then move it.');
    // close Claude: clear the prompt line, type /exit
    tmuxRun(['send-keys', '-t', p.tmux.pane, 'C-u']);
    tmuxRun(['send-keys', '-t', p.tmux.pane, '-l', '/exit']); await sleep(300);
    tmuxRun(['send-keys', '-t', p.tmux.pane, 'Enter']);
    for (let i = 0; i < 40 && alive(p.pid); i++) await sleep(250);
    if (alive(p.pid)) { try { process.kill(p.pid, 'SIGTERM'); } catch { } for (let i = 0; i < 20 && alive(p.pid); i++) await sleep(250); }
    if (alive(p.pid)) throw new Error('Claude did not close. Nothing was moved.');
  }
  copyChat(from, to, id);
  // shares of this exact chat follow it
  let changed = false;
  for (const sh of store.shares) if (sh.kind === 'chat' && sh.acct === from && sh.sid === id) { sh.acct = to; changed = true; }
  if (changed) saveStore();
  renameKey(from + '/' + id, to + '/' + id);
  let tmux;
  if (p) {
    await sleep(700); tmuxRun(['send-keys', '-t', p.tmux.pane, `${C.accounts[to].command} --resume ${id}`, 'Enter']); tmux = p.tmux.name;
    const c0 = load(findTranscript(to, id) || ''); watchLaunch(to, id, { pane: p.tmux.pane, name: tmux, cwd: (c0 && c0.meta.cwd) || HOME, trustFrom: from });
  } else tmux = openInTmux(to, id, from);
  tmuxCache.at = 0;
  return tmux;
}

// ---------- move a chat between Claude and Antigravity (or between Antigravity accounts) ----------
// Into Claude: the chat is written as a Claude chat file (Gemini's turns and tools included) and reopened with
// `claude --resume`, like a move between Claude accounts. Into Antigravity: it can't open another app's chat, so the
// conversation as the other side has it now goes in a file, and agy starts in tmux with a short note to read it.
const H = require('./handoff');
const contextText = (from, file, c) => AGY.has(from) ? H.itemsText(c.items) : H.claudeText(file);
async function closeIn(p, agy) { // type /exit into the window and wait for the process to end
  tmuxRun(['send-keys', '-t', p.tmux.pane, 'C-u']);
  tmuxRun(['send-keys', '-t', p.tmux.pane, '-l', '/exit']); await sleep(400);
  tmuxRun(['send-keys', '-t', p.tmux.pane, 'Enter']);
  for (let i = 0; i < 40 && alive(p.pid); i++) await sleep(250);
  if (alive(p.pid)) { try { process.kill(p.pid, 'SIGTERM'); } catch { } for (let i = 0; i < 20 && alive(p.pid); i++) await sleep(250); }
  if (alive(p.pid)) throw new Error(`${agy ? 'Antigravity' : 'Claude'} did not close. Nothing was moved.`);
  AGY.forget();
}
async function handoff(from, to, id) {
  const file = findTranscript(from, id), c = file && load(file);
  if (!c) throw new Error('chat not found');
  const cwd = chatCwd(from, id, c);
  const title = String(c.meta.custom || c.meta.ai || (AGY.has(from) && AGY.meta(from, id).title) || c.meta.first || 'chat').replace(/\s+/g, ' ').slice(0, 100);
  const procs = liveProcs(from, id);
  const outside = procs.find(x => !x.tmux);
  if (outside) throw new Error(`This chat is open in ${outside.entrypoint === 'claude-vscode' ? 'VS Code' : 'a terminal outside tmux'}. Close it there first, then move it.`);
  if (procs.length > 1) throw new Error('This chat is open in more than one tmux window. Close the extra ones first.');
  const p = procs[0];
  if (p) {
    let screen = ''; try { screen = tmuxRun(['capture-pane', '-p', '-J', '-t', p.tmux.pane]); } catch { }
    const busy = AGY.has(from) ? AGY.parseScreen(screen).busy : (p.status === 'busy' || parseScreen(screen).busy);
    if (busy) throw new Error(`${AGY.has(from) ? 'Gemini' : 'Claude'} is working in this chat. Stop it or wait until it finishes, then move it.`);
    await closeIn(p, AGY.has(from));
    await sleep(700);
  }
  if (!AGY.has(to)) { // into Claude
    if (AGY.has(from)) {
      const dir = path.join(ACCOUNTS[to], 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id + '.jsonl'), AGY.toClaude(file, id, cwd));
      fileIndex.set(to + '/' + id, path.join(dir, id + '.jsonl'));
    } else copyChat(from, to, id);
    const trustFrom = Object.keys(C.accounts).find(a => trusts(a, cwd)) || to; // any of your Claude accounts that trusts the folder
    let tmux;
    if (p) { typeCmd(p.tmux.pane, `${C.accounts[to].command} --resume ${id}`); tmux = p.tmux.name; watchLaunch(to, id, { pane: p.tmux.pane, name: tmux, cwd, trustFrom }); }
    else tmux = openInTmux(to, id, trustFrom);
    let changed = false; // shares of this exact chat follow it
    for (const sh of store.shares) if (sh.kind === 'chat' && sh.acct === from && sh.sid === id) { sh.acct = to; changed = true; }
    if (changed) saveStore();
    renameKey(from + '/' + id, to + '/' + id);
    tmuxCache.at = 0;
    console.log(new Date().toISOString().slice(11, 19), `moved ${from}/${id} to ${to} (tmux ${tmux})`);
    return { acct: to, id, tmux };
  }
  // into Antigravity
  const dir = path.join(C.DATA, 'handoff');
  const fromName = AGY.has(from) ? `Antigravity (${C.agy[from].label})` : `Claude Code (account ${from.toUpperCase()})`;
  const { note } = H.writeHandoff(dir, id, { title, fromName, cwd, text: contextText(from, file, c) });
  const pane = p ? p.tmux.pane : newTmux(freeName(title), cwd), name = p ? p.tmux.name : tmuxRun(['display-message', '-p', '-t', pane, '#{session_name}']).trim();
  if (!p) await sleep(600);
  typeCmd(pane, `${AGY.command(to)} --add-dir ${shq(dir)} -i ${ansiq(note)}`);
  const nid = crypto.randomUUID();
  launching.set(to + '/' + nid, { pane, name, cwd, at: Date.now(), agy: true });
  AGY.forget(); tmuxCache.at = 0;
  console.log(new Date().toISOString().slice(11, 19), `moved ${from}/${id} to ${to} (tmux ${name})`);
  return { acct: to, id: nid, tmux: name, askTrust: !AGY.trusted(to, cwd) };
}

// ---------- usage per account (saved by statusline.js) ----------
// Each account's latest 5-hour / weekly limits, saved by statusline.js (or any script writing the same files).
function usageAll() {
  const now = Date.now() / 1000, out = {};
  for (const a of Object.keys(C.accounts)) {
    const j = readJSON(path.join(C.usageDir, `limits-${a}.json`)) || readJSON(path.join(C.usageDir, `limits-claude-${a}.json`));
    const win = w => !w || typeof w.used_percentage !== 'number' ? null
      : w.resets_at && w.resets_at < now ? { pct: 0, resets_at: null, reset: true } : { pct: Math.round(w.used_percentage), resets_at: w.resets_at || null };
    out[a] = { five: j && win(j.five_hour), week: j && win(j.seven_day), updated: j ? j.updated_at : null, inactive: C.inactive.includes(a), note: C.notes[a] || '' };
  }
  for (const a of Object.keys(C.agy)) {
    const u = AGY.usage(a) || {};
    out[a] = { five: null, week: u.week || null, inactive: !!u.signedOut, note: u.signedOut ? `Not signed in. Run: ${AGY.command(a)}` : C.notes[a] || '', kind: 'agy' };
  }
  return out;
}

// ---------- stats for the Home page (computed in stats.js, a worker thread) ----------
const { Worker } = require('worker_threads');
let statsWorker = null, statsReq = 0; const statsWait = new Map();
function startStats() {
  statsWorker = new Worker(path.join(__dirname, 'stats.js'));
  statsWorker.on('message', m => { if (m.log) console.error(m.log); const w = statsWait.get(m.reqId); if (w) { statsWait.delete(m.reqId); w(m.data); } });
  statsWorker.on('error', e => console.error('stats worker:', e.message));
  statsWorker.on('exit', () => { statsWorker = null; for (const w of statsWait.values()) w({ ready: false, error: 'restarting' }); statsWait.clear(); setTimeout(startStats, 5000); });
}
startStats();
function getStats(range, login = '') {
  return new Promise(resolve => {
    if (!statsWorker) return resolve({ ready: false, error: 'starting' });
    const id = ++statsReq; statsWait.set(id, resolve);
    statsWorker.postMessage({ type: 'get', reqId: id, range, login });
    setTimeout(() => { if (statsWait.has(id)) { statsWait.delete(id); resolve({ ready: false, error: 'busy' }); } }, 15000);
  });
}

// ---------- attachments ----------
const UPLOADS = path.join(__dirname, 'uploads');
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8', '.json': 'application/json' };
function saveUpload(req) {
  return new Promise((resolve, reject) => {
    const raw = decodeURIComponent(String(req.headers['x-filename'] || 'file'));
    const ext = (path.extname(raw).toLowerCase().replace(/[^.a-z0-9]/g, '') || '').slice(0, 10);
    const stem = path.basename(raw, path.extname(raw)).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file';
    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(UPLOADS, day); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${Date.now().toString(36)}-${stem}${ext}`);
    const chunks = []; let size = 0;
    req.on('data', d => { size += d.length; if (size > 50e6) { reject(new Error('File is over 50 MB')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { fs.writeFileSync(file, Buffer.concat(chunks)); resolve({ path: file, url: '/uploads/' + path.relative(UPLOADS, file), size }); });
    req.on('error', reject);
  });
}
function serveUpload(res, rel) {
  const file = path.resolve(UPLOADS, decodeURIComponent(rel));
  if (!file.startsWith(UPLOADS + path.sep) || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" });
  fs.createReadStream(file).pipe(res);
}
// ----- files a chat made, for download -----
// Claude works on this Mac, so a PDF it makes in someone's chat lives here. The chat's Files list offers the files the
// chat names (in Claude's replies, its tool calls and their output; not in what people typed) that exist. A guest gets
// only files created or changed since the chat began, never hidden files or folders (.ssh, .env, .claude…), secrets-looking
// names, the Mac's Library, or this viewer's and LocalFlow's own folders.
const ABS_RE = /(?:~|\/(?:Users|tmp|private|Volumes|opt|var\/folders))\/[^\s'"`<>|*?;,()[\]{}\\]*[^\s'"`<>|*?;,()[\]{}\\.:]/g;
const REL_RE = /(?<![\w/.~-])(?:[\w.-]+\/)*[\w-][\w.-]*\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|png|jpe?g|gif|webp|svg|zip|tar|gz|tgz|md|txt|html?|json|mp3|mp4|m4a|wav|mov|tex|bib|ipynb|epub|rtf|odt|ods|py|js|ts|sh|yaml|yml|xml|log)\b/gi;
const SECRET_RE = /(^|\/)\.[^/]|(^|\/)(id_[a-z0-9_]+|[^/]*\.(pem|key|p12|pfx|keychain-db|kdbx|ovpn|bak|old|orig|plist|db|sqlite3?|keystore|cookies?)|[^/]*(credential|secret|token|password|passwd|config|history|cookie|session|keychain)[^/]*|settings(\.local)?\.json|auth[^/]*\.json)$/i;
const FILE_MAX = 500e6;
function fileOff(real) { // places a guest never gets a file from
  if (SECRET_RE.test(real)) return true;
  const inside = d => d && (real === d || real.startsWith(d + path.sep));
  return [path.join(HOME, 'Library'), __dirname, C.DATA, LF_DIR, UPLOADS].some(inside);
}
function chatFiles(acct, id, owner) {
  const file = findTranscript(acct, id), c = file && load(file); if (!c) return [];
  const cwd = chatCwd(acct, id, c);
  let sc = c.fileScan; if (!sc || sc.n > c.items.length) sc = c.fileScan = { n: 0, set: new Map() }; // path -> last time named
  for (; sc.n < c.items.length; sc.n++) {
    const it = c.items[sc.n]; if (!['asst', 'tool', 'result', 'bashout', 'cmdout', 'agent'].includes(it.k)) continue;
    const t = Date.parse(it.ts) || 0, add = p => { if (p.length < 400) sc.set.set(p, t); };
    if (it.k === 'tool' && it.input && typeof it.input.file_path === 'string') add(path.resolve(cwd, it.input.file_path));
    const text = it.k === 'tool' ? JSON.stringify(it.input || {}).replace(/\\n/g, ' ') : String(it.text || '');
    for (const m of text.matchAll(ABS_RE)) add(m[0].startsWith('~') ? HOME + m[0].slice(1) : m[0]);
    for (const m of text.matchAll(REL_RE)) add(path.resolve(cwd, m[0]));
  }
  const start = (Date.parse((c.items[0] || {}).ts) || 0) - 5 * 60e3, out = [], seen = new Set();
  for (const [p, t] of [...sc.set].reverse().slice(0, 600)) {
    let real, st; try { real = fs.realpathSync(p); st = fs.statSync(real); } catch { continue; }
    if (!st.isFile() || st.size > FILE_MAX || seen.has(real)) continue;
    if (!owner && (fileOff(real) || fileOff(p) || st.mtimeMs < start)) continue;
    seen.add(real); out.push({ path: p, name: path.basename(p), dir: p.startsWith(HOME) ? '~' + path.dirname(p).slice(HOME.length) : path.dirname(p), size: st.size, mtime: Math.round(st.mtimeMs), named: t });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
const FILE_TYPES = { ...MIME, '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.html': 'text/plain; charset=utf-8', '.htm': 'text/plain; charset=utf-8', '.py': 'text/plain; charset=utf-8', '.js': 'text/plain; charset=utf-8', '.ts': 'text/plain; charset=utf-8', '.sh': 'text/plain; charset=utf-8', '.tex': 'text/plain; charset=utf-8', '.bib': 'text/plain; charset=utf-8', '.yaml': 'text/plain; charset=utf-8', '.yml': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.tsv': 'text/plain; charset=utf-8', '.xml': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8', '.svg': 'text/plain; charset=utf-8' };
function serveFile(req, res, file, download) { // never runs as a page here: no scripts, and anything but a PDF in a sandbox
  let st; try { st = fs.statSync(file); } catch { return send(res, 404, { error: 'That file is no longer on the Mac.' }); }
  const ext = path.extname(file).toLowerCase(), type = FILE_TYPES[ext] || 'application/octet-stream';
  const inline = !download && /^(application\/pdf|image\/(png|jpeg|gif|webp)|audio\/|video\/|text\/plain)/.test(type);
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'" + (type === 'application/pdf' ? '' : '; sandbox') };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (!m || (!m[1] && !m[2])) { res.writeHead(200, { ...head, 'Content-Length': st.size }); return fs.createReadStream(file).pipe(res); }
  const start = m[1] ? +m[1] : Math.max(0, st.size - +m[2]), end = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
  if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
  res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
  fs.createReadStream(file, { start, end }).pipe(res);
}
// Video backgrounds added with scripts/add-video.sh: <id>.mp4, a still <id>.jpg and <id>.json with its name
const VIDEOS = path.join(C.DATA, 'videos');
function listVideos() { // tags (for the shuffle bundles) come from <id>.json, or from data/videos/tags.json: { "<id>": ["sky", ...] }
  let fs_ = []; try { fs_ = fs.readdirSync(VIDEOS).filter(f => /^[a-z0-9-]+\.mp4$/.test(f)); } catch { }
  const tagMap = readJSON(path.join(VIDEOS, 'tags.json')) || {};
  return fs_.map(f => { const id = f.slice(0, -4), j = readJSON(path.join(VIDEOS, id + '.json')) || {}; let v = 0; try { v = Math.round(fs.statSync(path.join(VIDEOS, f)).mtimeMs); } catch { } const tags = (Array.isArray(j.tags) ? j.tags : Array.isArray(tagMap[id]) ? tagMap[id] : []).map(String); let hd = false; try { hd = fs.statSync(path.join(VIDEOS, 'still', id + '.jpg')).isFile(); } catch { } let m = 0; try { m = Math.round(fs.statSync(path.join(VIDEOS, 'mobile', f)).mtimeMs); } catch { } return { id, name: String(j.name || id), v, tags, hd, m }; })
    .sort((a, b) => a.name.localeCompare(b.name));
}
function serveVideo(req, res, name, hd, mobile) { // with byte ranges, which browsers need to play and loop a video
  if (!/^[a-z0-9-]+\.(mp4|jpg)$/.test(name)) return send(res, 404, { error: 'not found' });
  // hd: the scene's high-quality picture in data/videos/still/ (what other devices show instead of the video), if there is one
  let file = path.join(VIDEOS, name), st;
  if (hd && name.endsWith('.jpg')) try { const l = path.join(VIDEOS, 'still', name); st = fs.statSync(l); file = l; } catch { st = undefined; }
  // mobile: the phone's copy in data/videos/mobile/, a 40-second loop of about 10 MB that a phone downloads whole before playing
  if (mobile && name.endsWith('.mp4')) try { const l = path.join(VIDEOS, 'mobile', name); st = fs.statSync(l); file = l; } catch { return send(res, 404, { error: 'not found' }); }
  if (!st) try { st = fs.statSync(file); } catch { return send(res, 404, { error: 'not found' }); }
  const head = { 'Content-Type': name.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'max-age=604800', 'X-Content-Type-Options': 'nosniff' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (!m || (!m[1] && !m[2])) { res.writeHead(200, { ...head, 'Content-Length': st.size }); return fs.createReadStream(file).pipe(res); }
  let start = m[1] ? +m[1] : Math.max(0, st.size - +m[2]), end = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
  if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
  res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
  fs.createReadStream(file, { start, end }).pipe(res);
}

// ---------- who is asking ----------
// Two listeners. LOCAL (127.0.0.1:4545) is this Mac only: always the owner.
// REMOTE (127.0.0.1:4546) is only reached through `tailscale serve`, which adds Tailscale-User-Login itself and strips
// any copy a visitor sends, so the login can be trusted. Owner rights go only to the Mac's own Tailscale login.
const REMOTE_PORT = C.remotePort;
// PUBLIC (127.0.0.1:4547) is for a public tunnel such as Tailscale Funnel. Nobody there has a Tailscale identity, so
// the only way in is a username and password you hand out, and it never gets owner rights.
const PUBLIC_PORT = C.publicPort;
const pubBase = () => (tsInfo().pubPath != null ? tsInfo().pubPath : C.publicPath); // the path the tunnel mounts us at
const publicUrl = () => C.publicUrl || tsInfo().pub;
const TS_PORT = C.tailscalePort; // the https port tailscale serves on
const TS_BIN = ['/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'].find(p => fs.existsSync(p));
let ts = { host: '', owner: '', pub: '', pubPath: null, at: 0 };
function tsInfo() {
  if (C.tailscale && TS_BIN && Date.now() - ts.at > 60000) {
    ts.at = Date.now();
    try {
      const d = JSON.parse(execFileSync(TS_BIN, ['status', '--json'], { encoding: 'utf8', timeout: 5000 }));
      ts.host = String(d.Self.DNSName || '').replace(/\.$/, '').toLowerCase() || ts.host;
      ts.owner = String((d.User[String(d.Self.UserID)] || {}).LoginName || ts.owner).toLowerCase();
    } catch (e) { console.error('tailscale status:', String(e.message).slice(0, 200)); }
    try { // is Funnel pointing at the public side? then that is the public link
      const sv = JSON.parse(execFileSync(TS_BIN, ['serve', 'status', '--json'], { encoding: 'utf8', timeout: 5000 }) || '{}');
      let pub = '', pubPath = null;
      for (const [hp, w] of Object.entries(sv.Web || {})) {
        if (!(sv.AllowFunnel || {})[hp]) continue;
        for (const [mount, h] of Object.entries(w.Handlers || {})) {
          const m = String(h.Proxy || '').match(/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/);
          if (m && +m[1] === PUBLIC_PORT) { pubPath = mount.replace(/\/+$/, ''); pub = `https://${hp.replace(/:443$/, '')}${pubPath}/`; }
        }
      }
      ts.pub = pub; ts.pubPath = pubPath;
    } catch { }
  }
  return ts;
}
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
function publicHosts() { const h = tsInfo().host; return new Set([h, `${h}:443`, `127.0.0.1:${PUBLIC_PORT}`, `localhost:${PUBLIC_PORT}`, ...C.publicHosts.map(x => String(x).toLowerCase())]); }
function remoteHosts() { const h = tsInfo().host; return new Set([h, `${h}:${TS_PORT}`, `127.0.0.1:${REMOTE_PORT}`, `localhost:${REMOTE_PORT}`]); }
function decodeHdr(v) { // non-ASCII names arrive RFC 2047 encoded (=?utf-8?q?...?=)
  v = String(v || '');
  const m = v.match(/^=\?utf-8\?([qb])\?(.*)\?=$/i);
  if (!m) return v;
  try { return m[1].toLowerCase() === 'b' ? Buffer.from(m[2], 'base64').toString('utf8') : decodeURIComponent(m[2].replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, '%$1')); } catch { return v; }
}
// Returns the user for an allowed request, or null. Also blocks other websites (Origin + custom header on writes)
// and DNS rebinding (Host must be one of ours).
function who(req, via) {
  const write = req.method === 'POST';
  const hosts = via === 'local' ? LOCAL_HOSTS : via === 'public' ? publicHosts() : remoteHosts();
  if (!hosts.has(String(req.headers.host || '').toLowerCase())) return null;
  if (write) {
    if (req.headers['x-claude-viewer'] !== '1') return null;
    const o = req.headers.origin;
    if (o && !hosts.has(o.replace(/^https?:\/\//, '').toLowerCase())) return null;
  }
  if (via === 'local') return { login: tsInfo().owner || 'local', name: 'You', owner: true };
  if (via === 'public') { // password logins only; any Tailscale headers here are ignored
    const pu = pwUser(req);
    if (pu) seen(pu);
    return pu || { login: '', name: '', owner: false, anon: true };
  }
  const login = String(req.headers['tailscale-user-login'] || '').trim().toLowerCase();
  if (!login) return null; // tagged devices / anything not through tailscale serve
  const user = { login, name: decodeHdr(req.headers['tailscale-user-name']) || login, owner: !!tsInfo().owner && login === tsInfo().owner };
  if (!user.owner) seen(user);
  return user;
}

// ---------- shares: who may see / chat in which chat or tmux session ----------
const SHARES = path.join(C.DATA, 'shares.json');
let store = readJSON(SHARES) || {};
store.shares = store.shares || []; store.people = store.people || {};
function saveStore() { const t = SHARES + '.tmp'; fs.writeFileSync(t, JSON.stringify(store, null, 2)); fs.renameSync(t, SHARES); }
let seenDirty = false;
function seen(user) {
  const p = store.people[user.login];
  if (!p || p.name !== user.name || Date.now() - (p.last || 0) > 60000) { store.people[user.login] = { name: user.name, last: Date.now() }; seenDirty = true; }
}
setInterval(() => { if (seenDirty) { seenDirty = false; saveStore(); } }, 15000).unref();

// ---------- activity: who is using the viewer now, and a log of sign-ins and messages (the owner sees it on Home) ----------
const ACTIVITY = path.join(C.DATA, 'activity.json');
let activity = Array.isArray(readJSON(ACTIVITY)) ? readJSON(ACTIVITY) : [], actDirty = false;
function logAct(who, what, extra = {}) {
  activity.push({ t: Date.now(), who: String(who || '').slice(0, 64), what, ...extra });
  if (activity.length > 500) activity.splice(0, activity.length - 500);
  actDirty = true;
}
setInterval(() => { if (actDirty) { actDirty = false; try { const t = ACTIVITY + '.tmp'; fs.writeFileSync(t, JSON.stringify(activity), { mode: 0o600 }); fs.renameSync(t, ACTIVITY); } catch { } } }, 10000).unref();
const live = new Map(); // login -> { at, via, chat, chatAt }; kept in memory only
function presence(user, via, u) {
  const p = live.get(user.login) || {}; p.at = Date.now(); p.via = user.pw ? 'password' : via === 'remote' ? 'tailscale' : via;
  const acct = u.searchParams.get('acct'), id = u.searchParams.get('id');
  if ((u.pathname === '/api/screen' || u.pathname === '/api/session') && okSession(acct, id)) {
    const k = acct + '/' + id;
    const last = activity.findLast(e => e.who === user.login && e.what === 'open');
    if (p.chat !== k && !(last && last.chat === k && Date.now() - last.t < 10 * 60000)) logAct(user.login, 'open', { chat: k });
    p.chat = k; p.chatAt = Date.now();
  }
  if (!p.since || Date.now() - (p.prev || 0) > 5 * 60000) p.since = Date.now(); // a new visit after 5 quiet minutes
  p.prev = Date.now();
  live.set(user.login, p);
}
// Each open viewer tab (a guest's laptop, tablet, phone…) says where it is every 15 s: which chat or Home, whether the
// tab is in front, and whether they're typing. Kept in memory only; the owner sees it on Home, in the chat list and in a chat.
const tabs = new Map(), goneTabs = new Map(); // tab id -> { login, name, chat, view, vis, dev, typingAt, at, since, chatSince }
const TAB_FRONT = 45e3, TAB_BACK = 150e3; // a background tab's timers may run only once a minute
const tabAlive = (t, now) => now - t.at < (t.vis ? TAB_FRONT : TAB_BACK);
function hereBeat(user, body) {
  const id = String(body.tab || ''); if (!/^[a-z0-9]{6,24}$/.test(id)) return;
  const now = Date.now();
  if (body.gone) { tabs.delete(id); goneTabs.set(id, now); for (const [k, at] of goneTabs) if (now - at > 600e3) goneTabs.delete(k); return; }
  if (goneTabs.has(id)) return; // a closing tab's last beats can land after its goodbye
  const t = tabs.get(id) || { since: now };
  if (t.login && t.login !== user.login) return;
  let chat = String(body.chat || ''); const [acct, sid] = chat.split('/');
  if (chat && !(okSession(acct, sid) && access(user, acct, sid))) chat = '';
  if (t.chat !== chat) t.chatSince = now;
  Object.assign(t, { login: user.login, name: user.name, chat, view: chat ? 'chat' : 'home', vis: body.vis !== false, dev: String(body.dev || '').replace(/[^a-z-]/g, '').slice(0, 24), at: now });
  if (body.typing) t.typingAt = now;
  tabs.set(id, t);
  if (tabs.size > 300) for (const [k, x] of tabs) if (!tabAlive(x, now)) tabs.delete(k);
}
function liveTabs() {
  const now = Date.now(), out = [];
  for (const [k, t] of tabs) {
    if (!tabAlive(t, now)) { if (now - t.at > 3600e3) tabs.delete(k); continue; }
    out.push({ login: t.login, name: t.name, chat: t.chat, vis: t.vis, dev: t.dev, typing: !!t.typingAt && now - t.typingAt < 6e3, since: t.chatSince || t.since, at: t.at });
  }
  return out;
}
function hereByChat() { // 'acct/id' -> people in it now, for the owner's chat list and chat header
  const m = {};
  for (const t of liveTabs()) {
    if (!t.chat) continue;
    const l = m[t.chat] = m[t.chat] || [], o = l.find(x => x.login === t.login);
    if (o) { o.vis = o.vis || t.vis; o.typing = o.typing || t.typing; if (!o.devs.includes(t.dev)) o.devs.push(t.dev); }
    else l.push({ login: t.login, name: t.name, vis: t.vis, typing: t.typing, devs: [t.dev] });
  }
  return m;
}
function chatTitle(k) {
  const [acct, id] = String(k || '').split('/'); if (!acct || !id) return '';
  try { const f = findTranscript(acct, id), c = f && cache.get(f); return c ? c.meta.custom || c.meta.ai || c.meta.first || '' : ''; } catch { return ''; }
}
function activityReport() {
  const now = Date.now(), out = new Map();
  const add = (login, kind, last, extra = {}) => { const o = out.get(login) || { login, name: login, kind, last: 0 }; o.last = Math.max(o.last, last || 0); Object.assign(o, extra); out.set(login, o); };
  for (const [login, p] of Object.entries(store.people)) add(login, 'tailscale', p.last, { name: p.name || login });
  for (const [login, x] of Object.entries(logins.users)) add(login, 'password', x.last, { kind: 'password', devices: Object.values(logins.sessions).filter(v => v.u === login && v.exp > now).length, created: x.created });
  for (const [login, p] of live) {
    const online = now - p.at < 90e3, viewing = online && p.chat && now - p.chatAt < 15e3;
    add(login, p.via, p.at, { ...(logins.users[login] ? {} : { kind: p.via }), online, since: online ? p.since : 0, chat: viewing ? p.chat : '', chatTitle: viewing ? chatTitle(p.chat) : '', lastChat: p.chat || '', lastChatTitle: chatTitle(p.chat) });
  }
  const byLogin = new Map();
  for (const t of liveTabs()) { const l = byLogin.get(t.login) || []; l.push({ ...t, title: t.chat ? chatTitle(t.chat) : '' }); byLogin.set(t.login, l); }
  for (const [login, l] of byLogin) {
    l.sort((a, b) => (b.vis - a.vis) || (b.typing - a.typing) || (b.at - a.at));
    const o = out.get(login), front = l.find(t => t.chat) || {};
    add(login, (o && o.kind) || 'tailscale', Math.max(...l.map(t => t.at)), { name: (o && o.name !== login && o.name) || l[0].name || login, online: true, since: (o && o.since) || Math.min(...l.map(t => t.since)), tabs: l, chat: front.chat || '', chatTitle: front.title || '', ...(front.chat ? { lastChat: front.chat, lastChatTitle: front.title } : {}) });
  }
  const people = [...out.values()].sort((a, b) => (b.online - a.online) || (b.last - a.last));
  const events = activity.slice(-150).reverse().map(e => e.chat ? { ...e, title: chatTitle(e.chat) } : e);
  return { people, events, now };
}

// ---------- password logins (the public side) ----------
// data/logins.json keeps a scrypt hash per username and a sha256 of each sign-in cookie, never the secrets themselves.
const LOGINS = path.join(C.DATA, 'logins.json');
let logins = readJSON(LOGINS) || {};
logins.users = logins.users || {}; logins.sessions = logins.sessions || {};
function saveLogins() { const t = LOGINS + '.tmp'; fs.writeFileSync(t, JSON.stringify(logins, null, 2), { mode: 0o600 }); fs.renameSync(t, LOGINS); }
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const SESSION_MS = 30 * 86400e3;
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => e ? no(e) : ok(k)));
function newPassword() { // 3 groups of 5 from 31 easy-to-read characters, about 74 bits
  const A = 'abcdefghjkmnpqrstuvwxyz23456789'; let out = '';
  for (let i = 0; i < 15; i++) out += (i && i % 5 === 0 ? '-' : '') + A[crypto.randomInt(A.length)];
  return out;
}
function endSessions(name) { for (const [k, v] of Object.entries(logins.sessions)) if (v.u === name) delete logins.sessions[k]; }
async function setPassword(name, chosen) {
  const pw = chosen || newPassword(), salt = crypto.randomBytes(16).toString('hex');
  const prev = logins.users[name] || { created: Date.now() };
  logins.users[name] = { ...prev, salt, hash: (await scrypt(pw, salt)).toString('hex') };
  endSessions(name); saveLogins(); fails.delete('u:' + name); // a fresh password also lifts a lockout
  return pw;
}
async function checkPassword(name, pw) {
  const x = logins.users[name];
  const k = await scrypt(String(pw || '').slice(0, 200), x ? x.salt : '00000000000000000000000000000000'); // same work either way
  return !!x && crypto.timingSafeEqual(k, Buffer.from(x.hash, 'hex'));
}
function cookieToken(req) { const m = String(req.headers.cookie || '').match(/(?:^|;\s*)cv_s=([A-Za-z0-9_-]{20,100})/); return m && m[1]; }
let loginsDirty = false;
function pwUser(req) {
  const t = cookieToken(req); if (!t) return null;
  const s = logins.sessions[sha(t)];
  if (!s || s.exp < Date.now() || !logins.users[s.u]) return null;
  const x = logins.users[s.u];
  if (Date.now() - (x.last || 0) > 60000) { x.last = Date.now(); loginsDirty = true; }
  return { login: s.u, name: s.u, owner: false, pw: true };
}
setInterval(() => {
  for (const [k, v] of Object.entries(logins.sessions)) if (v.exp < Date.now()) { delete logins.sessions[k]; loginsDirty = true; }
  if (loginsDirty) { loginsDirty = false; saveLogins(); }
}, 15000).unref();
// failed sign-ins: 6 per username and 20 per address in 15 minutes, then wait
const fails = new Map();
const recent = key => { const now = Date.now(), a = (fails.get(key) || []).filter(t => now - t < 15 * 60e3); if (a.length) fails.set(key, a); else fails.delete(key); return a; };
const tooMany = (key, max) => recent(key).length >= max;
const failed = key => fails.set(key, [...recent(key), Date.now()]);
setInterval(() => { for (const k of [...fails.keys()]) recent(k); }, 60000).unref();
const LOGIN = /^[^\s@<>"']{1,100}@[^\s@<>"']{1,200}$|^[A-Za-z0-9._-]{1,100}@github$/;
// 'owner' | 'chat' | 'view' | null
function access(user, acct, id, tmuxName) {
  if (user.owner) return 'owner';
  let best = null;
  for (const sh of store.shares) {
    if (sh.login !== user.login) continue;
    const hit = sh.kind === 'chat' ? sh.acct === acct && sh.sid === id
      : sh.kind === 'tmux' && !!sh.tmux && (tmuxName !== undefined ? tmuxName : (paneFor(acct, id) || {}).name) === sh.tmux;
    if (hit && best !== 'chat') best = sh.mode;
  }
  return best;
}
// A guest's message always says who sent it, with the house rule; guard.js relies on this label.
// Slash commands keep working: settings commands go in as typed, any command that passes text to Claude gets the label inside it.
const SETTING_CMDS = new Set(['model', 'effort', 'rename', 'resume', 'export', 'color', 'theme', 'output-style', 'add-dir', 'permissions', 'config', 'status', 'usage', 'help', 'context', 'clear', 'exit', 'remote-control', 'vim', 'fast', 'cost', 'doctor', 'agents', 'mcp', 'hooks', 'memory', 'todos', 'tasks']);
function guestText(user, text, acct, id) {
  const label = `[from ${user.name !== user.login ? user.name + ' <' + user.login + '>' : user.login}, ${C.guestNote}]`;
  const m = text.trim().match(/^\/([\w:.-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return `${label}\n${text}`;
  console.log(new Date().toISOString().slice(11, 19), `${user.login} ran /${m[1]} in ${acct}/${id}`);
  if (!m[2] || SETTING_CMDS.has(m[1].toLowerCase())) return text.trim();
  return `/${m[1]} ${label} ${m[2]}`;
}
// ---------- slash command suggestions ----------
const BUILTIN_CMDS = [
  ['btw', 'Ask a quick side question without interrupting'], ['clear', 'Start a fresh conversation'], ['compact', 'Summarise the chat to free up context'],
  ['context', 'See what is filling the context window'], ['model', 'Choose the model'], ['effort', 'Set how hard Claude thinks'],
  ['usage', 'Plan usage and limits'], ['status', 'Version, account and connection'], ['config', 'Open settings'],
  ['rename', 'Rename this chat'], ['resume', 'Open an earlier chat here'], ['rewind', 'Go back to an earlier point'],
  ['remote-control', 'Carry on from your phone or claude.ai'], ['review', 'Review a pull request'], ['security-review', 'Security review of your changes'],
  ['pr-comments', 'Fetch comments from a pull request'], ['init', 'Write a CLAUDE.md for this project'], ['memory', 'Edit memory files'],
  ['add-dir', 'Add another working folder'], ['agents', 'Manage subagents'], ['mcp', 'Manage MCP servers'], ['hooks', 'Manage hooks'],
  ['permissions', 'Manage tool permissions'], ['plugin', 'Manage plugins'], ['tasks', 'Background tasks'], ['todos', 'Current todo list'],
  ['export', 'Export the conversation'], ['output-style', 'Change the reply style'], ['statusline', 'Set up the status line'],
  ['keybindings', 'Customise keyboard shortcuts'], ['vim', 'Toggle vim keys'], ['fast', 'Toggle fast mode'], ['help', 'Help and shortcuts'],
  ['doctor', 'Check your Claude Code install'], ['release-notes', "What's new"], ['login', 'Sign in'], ['logout', 'Sign out'], ['exit', 'Quit Claude Code'],
];
function firstLine(t) { return String(t || '').replace(/\s+/g, ' ').trim().replace(/^(.{0,90}?[.!?])\s.*$/, '$1').slice(0, 100); }
function frontmatter(file) {
  let t = ''; try { const fd = fs.openSync(file, 'r'), b = Buffer.alloc(4096); const n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd); t = b.slice(0, n).toString('utf8'); } catch { return {}; }
  const m = t.match(/^---\n([\s\S]*?)\n---/); const fm = {};
  if (m) { const ls = m[1].split('\n'); for (let i = 0; i < ls.length; i++) { const kv = ls[i].match(/^(\w[\w-]*):\s*(.*)$/); if (!kv) continue;
    let v = kv[2]; if (/^[|>][-+]?$/.test(v)) { const more = []; while (i + 1 < ls.length && /^\s+\S/.test(ls[i + 1])) more.push(ls[++i].trim()); v = more.join(' '); } // multi-line YAML
    fm[kv[1]] = v.replace(/^["']|["']$/g, ''); } }
  if (!fm.description) fm.description = (t.replace(/^---[\s\S]*?---/, '').split('\n').find(l => l.trim() && !l.startsWith('#')) || '').trim();
  return fm;
}
function userCommands(acct, cwd) {
  const out = [];
  for (const base of [ACCOUNTS[acct], cwd && path.join(cwd, '.claude')].filter(Boolean)) {
    let skills = []; try { skills = fs.readdirSync(path.join(base, 'skills')); } catch { }
    for (const d of skills) { const f = path.join(base, 'skills', d, 'SKILL.md'); if (fs.existsSync(f)) { const fm = frontmatter(f); out.push({ name: fm.name || d, desc: firstLine(fm.description), kind: 'skill' }); } }
    const walk = (dir, pre) => { let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { } for (const e of es) {
      if (e.isDirectory()) walk(path.join(dir, e.name), pre + e.name + ':');
      else if (e.name.endsWith('.md')) out.push({ name: pre + e.name.slice(0, -3), desc: firstLine(frontmatter(path.join(dir, e.name)).description), kind: 'command' });
    } };
    walk(path.join(base, 'commands'), '');
  }
  return out;
}
const PREFS = path.join(C.DATA, 'prefs');
const PINS = path.join(C.DATA, 'pins'); // each person's pinned messages, per chat: { "<chat id>": [{ key, k, label, name, at }] }
const pinsFile = login => path.join(PINS, sha(String(login || 'local')) + '.json');
const cleanPins = list => (Array.isArray(list) ? list : []).slice(0, 300).filter(x => x && typeof x.key === 'string' && x.key.length <= 300)
  .map(x => ({ key: x.key, k: x.k === 'asst' ? 'asst' : 'user', label: String(x.label || '').slice(0, 200), name: String(x.name || '').slice(0, 120), at: +x.at || Date.now() }));
const prefsFile = login => path.join(PREFS, sha(String(login || 'local')) + '.json');
const DEVICE_KINDS = new Set(['computer', 'tablet', 'phone']);
const canDash = user => user.owner || store.shares.some(sh => sh.kind === 'home' && sh.login === user.login); // the Home stats page

// ---------- bug reports ----------
// Anyone signed in can report a bug from the page. Each report is one file in data/bugs/, so it can be read and fixed later.
// Logs come along only when the person ticks the box: their browser's recent errors and failed requests, plus this
// server's recent log and the screen of the chat they had open.
const BUGS = path.join(C.DATA, 'bugs');
const bugTimes = new Map(); // login -> recent report times
const BUG_ID = /^[0-9TZ-]{15,30}-[a-f0-9]{6}$/;
function tailLines(file, n) {
  try {
    const st = fs.statSync(file), len = Math.min(st.size, 96 * 1024), fd = fs.openSync(file, 'r'), b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, st.size - len); fs.closeSync(fd);
    return b.toString('utf8').split('\n').slice(-n).join('\n').trim();
  } catch { return ''; }
}
function listBugs() {
  let names = []; try { names = fs.readdirSync(BUGS).filter(f => f.endsWith('.json')); } catch {}
  return names.map(f => { const j = readJSON(path.join(BUGS, f)); return j && { id: f.slice(0, -5), at: j.at, by: j.owner ? 'you' : j.by, text: String(j.text || '').slice(0, 600), logs: !!j.logs, page: j.client && j.client.page || '', status: j.status || 'open' }; })
    .filter(Boolean).sort((a, b) => b.at - a.at);
}

function readBody(req, max = 300000) {
  return new Promise((resolve, reject) => {
    let b = ''; req.setEncoding('utf8');
    req.on('data', d => { b += d; if (b.length > max) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { reject(new Error('bad json')); } });
  });
}

// ---------- voice dictation through LocalFlow (Parakeet on this Mac) ----------
// The browser records (Opus in WebM, or AAC in MP4 on Safari), ffmpeg turns it into the 16 kHz mono PCM LocalFlow wants,
// and LocalFlow's own remote-dictation server runs it through the model it already has loaded. Its pairing token stays here.
const LF_DIR = C.localflow || path.join(os.homedir(), 'localflow');
const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', path.join(os.homedir(), 'miniconda3/bin/ffmpeg'), '/usr/bin/ffmpeg'].find(p => fs.existsSync(p));
let lfIp = { at: 0, ip: '' };
function localflow() {
  const c = readJSON(path.join(LF_DIR, 'config.json'));
  if (!c || !c.remote_enabled || !c.remote_token || !FFMPEG) return null;
  if (TS_BIN && Date.now() - lfIp.at > 300000) { lfIp.at = Date.now(); try { lfIp.ip = execFileSync(TS_BIN, ['ip', '-4'], { encoding: 'utf8', timeout: 3000 }).trim().split('\n')[0]; } catch { } }
  return lfIp.ip ? { url: `http://${lfIp.ip}:${c.remote_port || 8765}`, token: c.remote_token } : null;
}
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > max) { reject(new Error('Recording too long')); req.destroy(); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts))); req.on('error', reject);
  });
}
function toPcm(buf) { // any recording -> 16 kHz mono signed 16-bit PCM
  return new Promise((resolve, reject) => {
    const tmp = path.join(os.tmpdir(), `cv-dictate-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFile(tmp, buf, e => {
      if (e) return reject(e);
      require('child_process').execFile(FFMPEG, ['-v', 'error', '-i', tmp, '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1'], { encoding: 'buffer', maxBuffer: 256e6, timeout: 300000 }, (err, out) => {
        fs.unlink(tmp, () => { });
        if (err && !(out && out.length)) return reject(new Error('Could not read the recording'));
        resolve(out);
      });
    });
  });
}
const lfErr = (msg, code) => Object.assign(new Error(msg), { code });
// One request at a time goes to LocalFlow, whoever it's from: two people dictating at once queue for the speech model
// instead of running it side by side. A long recording takes its turn piece by piece, so a short one can go in between.
// Live previews never wait: while the model is busy they're skipped, so other people can't keep the Mac working hard.
let lfBusy = false; const lfWaiting = [];
const lfTurn = () => new Promise(ok => { if (!lfBusy) { lfBusy = true; ok(); } else lfWaiting.push(ok); });
const lfDone = () => { const next = lfWaiting.shift(); if (next) next(); else lfBusy = false; };
async function lfCall(pcm, preview, quiet) {
  if (preview && lfBusy) return null; // busy: no preview this time
  await lfTurn();
  try { return await lfCall1(pcm, preview, quiet); } finally { lfDone(); }
}
async function lfCall1(pcm, preview, quiet) { // one piece of audio through LocalFlow; quiet: not yours, so LocalFlow doesn't keep it
  const lf = localflow(); if (!lf) throw lfErr('LocalFlow dictation is not available on the Mac right now.', 503);
  const r = await fetch(lf.url + (preview ? '/v1/preview' : '/v1/transcribe'), { method: 'POST', headers: { Authorization: 'Bearer ' + lf.token, 'Content-Type': 'application/octet-stream', ...(quiet ? { 'X-LocalFlow-Quiet': '1' } : {}) }, body: pcm, signal: AbortSignal.timeout(preview ? 15000 : 180000) })
    .catch(() => { throw lfErr('LocalFlow is not answering on the Mac. Is it running?', 503); });
  if (r.status === 422) return ''; // nothing heard
  if (r.status === 503) throw lfErr('LocalFlow is still loading its speech model. Try again in a moment.', 503);
  if (!r.ok) throw lfErr('LocalFlow could not transcribe that (' + r.status + ')', 502);
  return String((await r.json()).text || '').trim();
}
async function preview(buf) { if (lfBusy) return null; const pcm = await toPcm(buf); return pcm.length < 1600 ? '' : lfCall(pcm, true); }
// A long recording goes through in pieces of at most a minute, each cut at the quietest moment between 40 and 60 seconds,
// so no single request runs long and a 30-minute dictation is no harder than thirty short ones
function pieces(pcm) {
  const S = 16000, n = pcm.length >> 1, out = [], F = S / 50; // 20 ms frames
  let start = 0;
  while (n - start > 60 * S) {
    // cut in the middle of the longest pause between 40 and 60 seconds in, where you most likely ended a sentence
    const a = start + 40 * S, frames = [];
    for (let w = a; w + F <= start + 60 * S; w += F) { let e = 0; for (let i = w; i < w + F; i += 2) { const v = pcm.readInt16LE(i * 2); e += v * v; } frames.push(e / (F / 2)); }
    const sorted = [...frames].sort((x, y) => x - y), quiet = Math.max(sorted[Math.floor(sorted.length * .1)] * 3, 2e4);
    let best = -1, bestLen = 0, run = 0;
    frames.forEach((e, i) => { run = e <= quiet ? run + 1 : 0; if (run > bestLen) { bestLen = run; best = i - Math.floor(run / 2); } });
    const cut = best >= 0 ? a + best * F : start + 60 * S;
    out.push(pcm.subarray(start * 2, cut * 2)); start = cut;
  }
  out.push(pcm.subarray(start * 2));
  return out.filter(p => p.length >= 1600);
}
// Every finished recording is saved on this Mac (data/dictations) before it is transcribed, and transcribed as a job the
// page checks on, so a dropped connection, a closed tab or LocalFlow being down loses nothing. Like LocalFlow's own
// recent_audio, only each person's last 5 recordings are kept (audio and text); older ones are deleted as new ones come in.
const DICTS = path.join(C.DATA, 'dictations');
const jobs = new Map(); // id -> meta while running
const djson = id => path.join(DICTS, id + '.json');
const dget = id => /^[a-z0-9]{6,40}$/.test(id) ? jobs.get(id) || readJSON(djson(id)) : null;
function dsave(m) { try { fs.mkdirSync(DICTS, { recursive: true, mode: 0o700 }); fs.writeFileSync(djson(m.id), JSON.stringify(m), { mode: 0o600 }); } catch { } }
async function runJob(m) {
  jobs.set(m.id, m); m.status = 'working'; m.error = ''; m.done = 0; m.total = 0; dsave(m);
  try {
    const pcm = await toPcm(fs.readFileSync(path.join(DICTS, m.id + '.' + m.ext)));
    let peak = 0; for (let i = 0; i + 1 < pcm.length; i += 2) { const v = Math.abs(pcm.readInt16LE(i)); if (v > peak) peak = v; }
    m.seconds = +(pcm.length / 32000).toFixed(1); m.loudest = +(peak / 327.68).toFixed(1);
    const parts = pieces(pcm); m.total = parts.length; const texts = [];
    for (const p of parts) { texts.push(await lfCall(p, false, !m.mine)); m.done++; }
    m.text = texts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(); m.status = 'done';
  } catch (e) { m.status = 'error'; m.error = e.message; m.code = e.code || 500; }
  m.finished = Date.now(); jobs.delete(m.id); dsave(m);
  console.log(new Date().toISOString().slice(11, 19), `dictation ${m.id} by ${m.login}${m.how ? ' (' + m.how + (m.dev ? ', ' + m.dev : '') + ')' : ''}: ${m.seconds || '?'} s in ${m.total || 0} piece(s), loudest ${m.loudest ?? '?'}%, ${m.status}${m.error ? ' (' + m.error + ')' : ''}`);
}
const DICT_KEEP = 5;
function dropDict(id) { try { for (const f of fs.readdirSync(DICTS)) if (f.split('.')[0] === id) fs.unlinkSync(path.join(DICTS, f)); } catch { } }
function pruneDicts() { // each login's newest DICT_KEEP recordings stay; anything without its .json goes too
  let files = []; try { files = fs.readdirSync(DICTS); } catch { return; }
  const by = {}, metas = new Set();
  for (const f of files.filter(f => f.endsWith('.json'))) { const m = readJSON(path.join(DICTS, f)); if (!m || !m.id) continue; metas.add(m.id); (by[m.login] = by[m.login] || []).push(m); }
  for (const list of Object.values(by)) list.sort((a, b) => b.created - a.created).slice(DICT_KEEP).forEach(m => { if (!jobs.has(m.id)) dropDict(m.id); });
  for (const f of files) { const id = f.split('.')[0]; if (!metas.has(id) && !jobs.has(id)) try { fs.unlinkSync(path.join(DICTS, f)); } catch { } }
}
pruneDicts();

// ---------- http ----------
const INDEX = path.join(__dirname, 'index.html');
const MANIFEST = JSON.stringify({ name: 'Claude Viewer', short_name: 'Claude', start_url: './', scope: './', display: 'standalone',
  background_color: '#1a1918', theme_color: '#1a1918', icons: [192, 512].map(n => ({ src: `app/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose: 'any' })) });
const pageVer = () => { try { return String(Math.floor(fs.statSync(INDEX).mtimeMs)); } catch { return ''; } }; // lets open pages notice an update
function send(res, code, body, type = 'application/json; charset=utf-8', cache = 'no-store') {
  const head = { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  const buf = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  // Over Tailscale the page and a long chat are megabytes of text: gzip makes them 3-4 times smaller (not needed on this Mac)
  if (res.gz && Buffer.byteLength(buf) > 2048) {
    return zlib.gzip(buf, { level: 6 }, (e, z) => {
      if (e) { res.writeHead(code, head); return res.end(buf); }
      res.writeHead(code, { ...head, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' }); res.end(z);
    });
  }
  res.writeHead(code, head);
  res.end(buf);
}
const okSession = (acct, id) => !!ACCOUNTS[acct] && UUID.test(id || '');
const uploadsBy = new Map(); // upload path -> login (so a guest can see what they themselves attached)

function sessionsFor(user) {
  const all = listSessions();
  if (user.owner) {
    for (const s of all) s.shared = store.shares.filter(sh => (sh.kind === 'chat' && sh.acct === s.acct && sh.sid === s.id) || (sh.kind === 'tmux' && s.tmux && sh.tmux === s.tmux)).length;
    return all.map(s => ({ ...s, access: 'owner' }));
  }
  const out = [];
  for (const s of all) {
    const a = access(user, s.acct, s.id, s.live ? s.tmux || null : null);
    if (a) out.push({ ...s, access: a, canSend: s.canSend && a === 'chat' && !AGY.has(s.acct), cwd: base(s.cwd) });
  }
  return out;
}
const base = p => String(p || '').split('/').filter(Boolean).pop() || '';

function sendIndex(req, res, via) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  let html = fs.readFileSync(INDEX, 'utf8');
  if (via === 'public') html = html.replace(/(href|content)="\/(manifest\.webmanifest|app\/)/g, `$1="${pubBase().replace(/[^\w\/.-]/g, '')}/$2`); // app links under the public mount
  if (via === 'public') html = html.replace('<head>', `<head>\n<meta name="cv-base" content="${pubBase().replace(/[^\w\/.-]/g, '')}">`);
  // A reload checks with the server instead of downloading the page again (115 KB over the public link): same page, no body
  const tag = '"' + crypto.createHash('sha1').update(html).digest('base64url').slice(0, 20) + '"';
  if (String(req.headers['if-none-match'] || '').split(/,\s*/).includes(tag)) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache' }); return res.end(); }
  res.setHeader('ETag', tag);
  return send(res, 200, html, 'text/html; charset=utf-8', 'no-cache');
}
const clientIp = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().slice(0, 64);
const cookie = (tok, age) => `cv_s=${tok}; Path=${pubBase() || '/'}; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;

async function handle(req, res, via) {
  res.gz = via !== 'local' && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  if (via === 'public') { // the tunnel may or may not strip its mount path; accept both
    const b = pubBase();
    if (b && (req.url === b || req.url.startsWith(b + '/') || req.url.startsWith(b + '?'))) req.url = req.url.slice(b.length) || '/';
    if (req.url.startsWith('?')) req.url = '/' + req.url;
  }
  const u = new URL(req.url, 'http://x');
  const user = who(req, via);
  if (!user) return send(res, 403, { error: 'forbidden' });
  if (!user.owner && !user.anon && user.login) presence(user, via, u);
  const write = req.method === 'POST';
  try {
    if (via === 'public' && write && u.pathname === '/api/login') {
      const body = await readBody(req);
      const name = String(body.username || '').trim().toLowerCase().slice(0, 40), ip = clientIp(req);
      if (tooMany('ip:' + ip, 20) || tooMany('u:' + name, 6)) return send(res, 429, { error: 'Too many tries. Wait 15 minutes, then try again.' });
      if (!USERNAME.test(name) || !(await checkPassword(name, body.password))) {
        failed('ip:' + ip); failed('u:' + name); await sleep(400);
        console.log(new Date().toISOString().slice(11, 19), `failed sign-in as "${name}" from ${ip}`); logAct(name, 'failed', { ip });
        return send(res, 401, { error: 'Wrong username or password.' });
      }
      const tok = crypto.randomBytes(32).toString('base64url');
      logins.sessions[sha(tok)] = { u: name, created: Date.now(), exp: Date.now() + SESSION_MS, ip };
      logins.users[name].last = Date.now(); saveLogins();
      console.log(new Date().toISOString().slice(11, 19), `${name} signed in from ${ip}`); logAct(name, 'signin', { ip });
      res.setHeader('Set-Cookie', cookie(tok, SESSION_MS / 1000));
      return send(res, 200, { ok: true });
    }
    if (via === 'public' && write && u.pathname === '/api/logout') {
      const t = cookieToken(req); if (t && logins.sessions[sha(t)]) { logAct(logins.sessions[sha(t)].u, 'signout'); delete logins.sessions[sha(t)]; saveLogins(); }
      res.setHeader('Set-Cookie', cookie('', 0));
      return send(res, 200, { ok: true });
    }
    // installable app: the manifest and icons are not private, so phones can add the page to the home screen even before signing in
    if (!write && u.pathname === '/manifest.webmanifest') return send(res, 200, MANIFEST, 'application/manifest+json');
    if (!write && /^\/app\/icon-(180|192|512)\.png$/.test(u.pathname)) return send(res, 200, fs.readFileSync(path.join(__dirname, u.pathname)), 'image/png');
    if (user.anon) { // public side, not signed in: the page itself (which shows the sign-in form) and nothing else
      if (!write && (u.pathname === '/' || u.pathname === '/index.html')) return sendIndex(req, res, via);
      if (u.pathname === '/api/me') return send(res, 200, { signin: true });
      return send(res, 401, { error: 'Please sign in again.', signin: true });
    }
    if (u.pathname === '/api/me') {
      const t = tsInfo();
      return send(res, 200, { login: user.login, name: user.name, owner: user.owner, remote: via !== 'local', pw: !!user.pw, publicUrl: user.owner || user.pw ? publicUrl() : '', url: user.pw ? publicUrl() : t.host ? `https://${t.host}${TS_PORT === 443 ? '' : ':' + TS_PORT}/` : '',
        accounts: [...Object.entries(C.accounts).map(([id, x]) => ({ id, label: x.label, ...(user.owner ? { command: x.command } : {}) })),
          ...Object.entries(C.agy).map(([id, x]) => ({ id, label: x.label, kind: 'agy', ...(user.owner ? { command: AGY.command(id) } : {}) }))], uploads: user.owner ? UPLOADS : '', home: user.owner ? C.HOME : '', dash: canDash(user), dictate: !!localflow(), version: SETUP.VERSION, ...(user.owner ? { firstRun: !SETUP.hasConfig() } : {}) });
    }
    if (u.pathname === '/api/dictate') { // POST ?preview=1: rough live text · POST: a recording, returns a job · GET ?job= · POST ?retry=
      if (!user.owner) {
        const a = access(user, String(req.headers['x-acct'] || ''), String(req.headers['x-id'] || ''));
        if (a !== 'chat') return send(res, 403, { error: 'You can only view this chat.' });
      }
      const pub = m => ({ job: m.id, status: m.status, text: m.text || '', error: m.error || '', done: m.done || 0, total: m.total || 0, seconds: m.seconds || 0 });
      const jid = u.searchParams.get('job') || u.searchParams.get('retry') || u.searchParams.get('ack') || u.searchParams.get('discard') || '';
      if (jid) {
        const m = dget(jid); if (!m || (m.login !== user.login && !user.owner)) return send(res, 404, { error: 'That dictation is no longer on the Mac.' });
        if (write && u.searchParams.get('ack')) { // the text is in the message box (it stays among their last 5)
          if (m.status !== 'working') { m.collected = Date.now(); dsave(m); }
          return send(res, 200, { ok: true });
        }
        if (write && u.searchParams.get('discard')) { // Discard in the bar: gone from the Mac too
          if (m.status === 'working') return send(res, 409, { error: 'still transcribing' });
          dropDict(m.id); return send(res, 200, { ok: true });
        }
        if (write && u.searchParams.get('retry') && m.status !== 'working') { if (!fs.existsSync(path.join(DICTS, m.id + '.' + m.ext))) return send(res, 410, { error: 'The audio is no longer on the Mac.' }); runJob(m); }
        return send(res, 200, pub(m));
      }
      if (!write) return send(res, 400, { error: 'job?' });
      if (u.searchParams.get('preview') === '1') {
        const buf = await readRaw(req, 8e6);
        try { const t = await preview(buf); return send(res, 200, t === null ? { text: '', busy: true } : { text: t }); } catch (e) { return send(res, e.code || 500, { error: e.message }); }
      }
      const buf = await readRaw(req, 40e6); // ~80 minutes of Opus, far past the 30-minute cap
      if (buf.length < 200) return send(res, 400, { error: 'The recording is empty.' });
      const ext = /mp4|m4a|aac/i.test(String(req.headers['content-type'] || '')) ? 'm4a' : /ogg/i.test(String(req.headers['content-type'] || '')) ? 'ogg' : 'webm';
      const m = { id: Date.now().toString(36) + crypto.randomBytes(4).toString('hex'), login: user.login, mine: !!user.owner, acct: String(req.headers['x-acct'] || '').slice(0, 12), chat: String(req.headers['x-id'] || '').slice(0, 40), ext, bytes: buf.length, created: Date.now(), status: 'saved', how: String(u.searchParams.get('how') || '').replace(/[^a-z]/g, '').slice(0, 10), dev: String(u.searchParams.get('dev') || '').replace(/[^a-z-]/g, '').slice(0, 24) };
      try { fs.mkdirSync(DICTS, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(DICTS, m.id + '.' + ext), buf, { mode: 0o600 }); } catch (e) { return send(res, 500, { error: 'Could not save the recording on the Mac: ' + e.message }); }
      dsave(m); pruneDicts(); runJob(m);
      return send(res, 200, pub(m));
    }
    if (write && u.pathname === '/api/upload') {
      if (!user.owner) {
        const a = access(user, String(req.headers['x-acct'] || ''), String(req.headers['x-id'] || ''));
        if (a !== 'chat') return send(res, 403, { error: 'You can only view this chat.' });
      }
      const r = await saveUpload(req);
      uploadsBy.set(path.relative(UPLOADS, r.path), user.login);
      return send(res, 200, r);
    }
    if (write) {
      const body = await readBody(req, u.pathname === '/api/prefs' ? 4e6 : u.pathname === '/api/bug' ? 1e6 : 3e5);
      if (u.pathname === '/api/here') { if (!user.owner && !user.anon && user.login) hereBeat(user, body); return send(res, 200, { ok: true }); }
      if (u.pathname === '/api/update' || u.pathname === '/api/setup') { // owner: check for or apply an update; save the accounts
        if (!user.owner) return send(res, 403, { error: 'owner only' });
        if (u.pathname === '/api/setup') {
          try { SETUP.saveAccounts(body); } catch (e) { return send(res, 400, { error: e.message }); }
          send(res, 200, { ok: true, restarting: true }); return SETUP.restart();
        }
        if (body.action === 'check') return send(res, 200, await SETUP.check());
        if (body.action === 'apply') {
          try { const v = await SETUP.apply(); send(res, 200, { ok: true, version: v, restarting: true }); return SETUP.restart(); }
          catch (e) { return send(res, 409, { error: e.message }); }
        }
        return send(res, 400, { error: 'unknown action' });
      }
      if (u.pathname === '/api/prefs') { // appearance, per login and per kind of device (computer, tablet, phone)
        const ap = body.appearance;
        if (!ap || typeof ap !== 'object' || Array.isArray(ap)) return send(res, 400, { error: 'bad prefs' });
        fs.mkdirSync(PREFS, { recursive: true });
        const f = prefsFile(user.login), t = f + '.tmp', p = readJSON(f) || {}, kind = DEVICE_KINDS.has(body.kind) ? body.kind : '';
        if (kind) {
          const { fav, mix, ...look } = ap; // favourite scenes and your mix are yours on every device; the rest suits the screen
          p.kinds = { ...(p.kinds || {}), [kind]: { appearance: look, at: Date.now() } };
          p.shared = { fav, mix, at: ap.at || Date.now() };
        } else { p.appearance = ap; p.at = Date.now(); } // a page from before this version
        fs.writeFileSync(t, JSON.stringify(p)); fs.renameSync(t, f);
        return send(res, 200, { ok: true });
      }
      if (u.pathname === '/api/diag') { // owner only: how a tablet's keyboard reports keys, to fix hold-Space there
        if (!user.owner) return send(res, 403, { error: 'owner only' });
        const f = path.join(C.DATA, 'keys.log');
        try { if (fs.existsSync(f) && fs.statSync(f).size > 2e5) fs.unlinkSync(f); fs.appendFileSync(f, new Date().toISOString() + ' ' + JSON.stringify(body).slice(0, 500) + '\n'); } catch { }
        return send(res, 200, { ok: true });
      }
      if (u.pathname === '/api/bug') { // a bug report from anyone signed in
        const text = String(body.text || '').trim().slice(0, 8000);
        if (!text) return send(res, 400, { error: 'Say what went wrong first.' });
        const times = (bugTimes.get(user.login) || []).filter(t => t > Date.now() - 3600e3);
        if (times.length >= 10) return send(res, 429, { error: 'That is a lot of reports in one hour. Try again a bit later.' });
        times.push(Date.now()); bugTimes.set(user.login, times);
        const at = Date.now(), id = new Date(at).toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
        const rep = { at, by: user.login, name: user.name || '', via, owner: !!user.owner, text, logs: !!body.logs, status: 'open' };
        if (rep.logs) {
          let client = body.client && typeof body.client === 'object' ? body.client : {};
          if (JSON.stringify(client).length > 800000) client = { note: 'browser logs were too large and were dropped' };
          rep.client = client;
          const m = String(client.page || '').match(/#(?:c\/)?([a-z0-9_-]+)\/([0-9a-f-]{36})/i);
          let screen = '';
          if (m && okSession(m[1], m[2]) && access(user, m[1], m[2])) { const p = paneFor(m[1], m[2]); if (p) screen = tmuxRun(['capture-pane', '-p', '-J', '-t', p.pane]).replace(/\s+$/, ''); }
          rep.server = { version: pageVer(), node: process.version, platform: process.platform, uptime: Math.round(process.uptime()), screen,
            log: tailLines(path.join(__dirname, 'logs', 'server.log'), 150), err: tailLines(path.join(__dirname, 'logs', 'server.err'), 80) };
        } else if (body.client && body.client.page) rep.client = { page: String(body.client.page).slice(0, 300) };
        fs.mkdirSync(BUGS, { recursive: true });
        fs.writeFileSync(path.join(BUGS, id + '.json'), JSON.stringify(rep, null, 1), { mode: 0o600 });
        console.log(new Date().toISOString().slice(11, 19), `${user.login || 'owner'} reported a bug (${id}${rep.logs ? ', with logs' : ''})`);
        return send(res, 200, { ok: true, id });
      }
      if (u.pathname === '/api/bugs') { // owner: mark fixed, reopen, delete
        if (!user.owner) return send(res, 403, { error: 'owner only' });
        const id = String(body.id || ''), f = path.join(BUGS, id + '.json');
        if (!BUG_ID.test(id) || !fs.existsSync(f)) return send(res, 404, { error: 'No such report.' });
        if (body.action === 'delete') fs.unlinkSync(f);
        else if (body.action === 'fixed' || body.action === 'open') { const j = readJSON(f) || {}; j.status = body.action; fs.writeFileSync(f, JSON.stringify(j, null, 1), { mode: 0o600 }); }
        else return send(res, 400, { error: 'bad action' });
        return send(res, 200, { ok: true, bugs: listBugs() });
      }
      if (u.pathname === '/api/pins') { // pin or unpin messages in a chat you can see
        const acct = String(body.acct || ''), id = String(body.id || '');
        if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
        if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
        const f = pinsFile(user.login), all = readJSON(f) || {}, list = cleanPins(body.pins);
        if (list.length) all[id] = list; else delete all[id];
        fs.mkdirSync(PINS, { recursive: true });
        const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(all)); fs.renameSync(t, f);
        return send(res, 200, { ok: true, pins: list });
      }
      // sharing (owner only)
      if (u.pathname === '/api/share' || u.pathname === '/api/unshare') {
        if (!user.owner) return send(res, 403, { error: 'Only the owner can share.' });
        if (u.pathname === '/api/unshare') {
          store.shares = store.shares.filter(sh => sh.id !== body.shareId); saveStore();
          return send(res, 200, { ok: true });
        }
        const login = String(body.login || '').trim().toLowerCase();
        const isPw = USERNAME.test(login);
        if (!LOGIN.test(login) && !isPw) return send(res, 400, { error: 'Enter their Tailscale login (name@example.com), or a username for the public link: 2 to 32 letters, digits, dots, dashes or underscores.' });
        if (login === tsInfo().owner) return send(res, 400, { error: 'That is you; you already see everything.' });
        let mode = body.mode === 'chat' ? 'chat' : 'view';
        let sh;
        if (body.kind === 'home') sh = { kind: 'home' };
        else if (body.kind === 'tmux') {
          const name = String(body.tmux || ''); if (!name || name.length > 200) return send(res, 400, { error: 'bad tmux session' });
          sh = { kind: 'tmux', tmux: name };
        } else {
          if (!okSession(body.acct, body.id)) return send(res, 400, { error: 'bad session' });
          sh = { kind: 'chat', acct: body.acct, sid: body.id };
        }
        const same = x => x.login === login && x.kind === sh.kind && (sh.kind === 'home' ? true : sh.kind === 'tmux' ? x.tmux === sh.tmux : x.acct === sh.acct && x.sid === sh.sid);
        const prev = store.shares.find(same);
        if (sh.kind === 'home') mode = 'view'; // the dashboard is read-only
        if (prev) { prev.mode = mode; prev.title = String(body.title || prev.title || '').slice(0, 200); }
        else store.shares.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...sh, login, mode, title: String(body.title || '').slice(0, 200), created: Date.now() });
        saveStore();
        let created = null;
        if (isPw && !logins.users[login]) { created = { username: login, password: await setPassword(login), url: publicUrl() }; console.log(new Date().toISOString().slice(11, 19), `created password login ${login}`); logAct(login, 'created'); }
        return send(res, 200, { ok: true, created });
      }
      if (u.pathname === '/api/pwuser') { // owner: new password, or delete a password login with all its shares
        if (!user.owner) return send(res, 403, { error: 'owner only' });
        const name = String(body.username || '').toLowerCase();
        if (body.action === 'create') {
          if (!USERNAME.test(name)) return send(res, 400, { error: 'Usernames are 2 to 32 lowercase letters, digits, dots, dashes or underscores.' });
          if (logins.users[name]) return send(res, 409, { error: `${name} already exists` });
          const chosen = String(body.password || '');
          if (chosen && (chosen.length < 8 || chosen.length > 200)) return send(res, 400, { error: 'Passwords need at least 8 characters. Leave it empty to get a strong one made for you.' });
          console.log(new Date().toISOString().slice(11, 19), `created password login ${name}`); logAct(name, 'created');
          return send(res, 200, { ok: true, username: name, password: await setPassword(name, chosen), url: publicUrl() });
        }
        if (!logins.users[name]) return send(res, 404, { error: 'No such login' });
        if (body.action === 'setpw') {
          const chosen = String(body.password || '');
          if (chosen.length < 8 || chosen.length > 200) return send(res, 400, { error: 'Passwords need at least 8 characters.' });
          await setPassword(name, chosen);
          return send(res, 200, { ok: true, username: name, password: chosen, url: publicUrl() });
        }
        if (body.action === 'reset') return send(res, 200, { ok: true, username: name, password: await setPassword(name), url: publicUrl() });
        if (body.action === 'signout') { endSessions(name); saveLogins(); return send(res, 200, { ok: true }); }
        if (body.action === 'delete') {
          delete logins.users[name]; endSessions(name); saveLogins();
          store.shares = store.shares.filter(sh => sh.login !== name); delete store.people[name]; saveStore();
          try { fs.unlinkSync(prefsFile(name)); } catch { }
          try { fs.unlinkSync(pinsFile(name)); } catch { }
          return send(res, 200, { ok: true });
        }
        return send(res, 400, { error: 'bad action' });
      }
      if (u.pathname === '/api/organize') {
        if (!user.owner) return send(res, 403, { error: 'owner only' });
        org = cleanOrg(body); saveOrg();
        return send(res, 200, { ok: true, org });
      }
      if (u.pathname === '/api/newchat') { // owner: Claude or Gemini in a new tmux session you name
        if (!user.owner) return send(res, 403, { error: 'owner only' });
        const kind = body.kind === 'agy' ? 'agy' : 'claude', acct = String(body.acct || '');
        if (kind === 'agy' ? !AGY.has(acct) : !C.accounts[acct]) return send(res, 400, { error: 'Pick an account.' });
        const name = String(body.name || '').trim();
        if (!/^[A-Za-z0-9._-]{1,40}$/.test(name)) return send(res, 400, { error: 'Name the tmux session with letters, digits, dots, dashes or underscores (no spaces).' });
        if (tmuxNames().has(name)) return send(res, 409, { error: `There is already a tmux session called “${name}”. Pick another name.` });
        const cwd = C.expand(String(body.cwd || '').trim()) || HOME;
        if (!path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return send(res, 400, { error: 'That folder does not exist.' });
        const text = String(body.text || '').replace(/\r\n?/g, '\n').trim();
        return send(res, 200, { ok: true, ...(await newChat(kind, acct, cwd, name, text)) });
      }
      const { acct, id } = body;
      if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
      const a = access(user, acct, id);
      if (!a) return send(res, 403, { error: 'This chat is not shared with you.' });
      if (u.pathname === '/api/answer') {
        if (a !== 'owner' && a !== 'chat') return send(res, 403, { error: 'You can only view this chat.' });
        if (a === 'chat') console.log(new Date().toISOString().slice(11, 19), `${user.login} answered a question in ${acct}/${id}`);
        const steps = Array.isArray(body.steps) ? body.steps.slice(0, 40) : [];
        const pp = paneFor(acct, id);
        if (!pp) return send(res, 409, { error: 'This chat is not running in tmux.' });
        for (const st of steps) {
          if (st && typeof st.key === 'string') {
            if (!KEYS.has(st.key) || st.key === 'SendNow' || (a !== 'owner' && OWNER_KEYS.has(st.key))) return send(res, 400, { error: 'key not allowed' });
            if (a !== 'owner' && typesChar(st.key) && boxShown(pp.pane)) return send(res, 409, { error: 'The menu closed, so that key would have gone into the message box instead.' });
            tmuxRun(['send-keys', '-t', pp.pane, st.key]);
          } else if (st && typeof st.text === 'string') {
            const t = st.text.replace(/[\r\n]+/g, ' ').slice(0, 4000);
            if (t && a !== 'owner' && boxShown(pp.pane)) return send(res, 409, { error: 'The menu closed, so your text would have gone into the message box. Send it as a message instead.' });
            if (t) tmuxRun(['send-keys', '-t', pp.pane, '-l', t]);
          } else continue;
          await sleep(st && st.text ? 250 : 120);
        }
        return send(res, 200, { ok: true });
      }
      if (u.pathname === '/api/rename') {
        if (a !== 'owner' && a !== 'chat') return send(res, 403, { error: 'You can only view this chat.' });
        return send(res, 200, { ok: true, ...(await renameChat(acct, id, body.name)) });
      }
      if (u.pathname === '/api/move') {
        if (a !== 'owner') return send(res, 403, { error: 'Only the owner can move chats.' });
        if (!ACCOUNTS[body.to] || body.to === acct) return send(res, 400, { error: 'pick another account' });
        if (AGY.has(acct) || AGY.has(body.to)) return send(res, 200, { ok: true, ...(await handoff(acct, body.to, id)) });
        return send(res, 200, { ok: true, tmux: await moveChat(acct, body.to, id), acct: body.to, id });
      }
      if (u.pathname === '/api/open') {
        if (a !== 'owner') return send(res, 403, { error: 'Only the owner can start chats.' });
        return send(res, 200, { ok: true, tmux: openInTmux(acct, id) });
      }
      if (u.pathname === '/api/fork') {
        if (a === 'view') return send(res, 403, { error: 'You can only view this chat, so you cannot fork it.' });
        if (AGY.has(acct)) return send(res, 400, { error: 'Gemini chats cannot be forked.' });
        try { return send(res, 200, { ok: true, ...forkChat(user, acct, id, body.name) }); }
        catch (e) { return send(res, e.code || 500, { error: e.message }); }
      }
      if (a === 'view') return send(res, 403, { error: 'You can only view this chat.' });
      if (AGY.has(acct) && a !== 'owner') return send(res, 403, { error: 'Only the owner can write in Gemini chats.' }); // guard.js can't watch Antigravity
      if (AGY.has(acct) && u.pathname === '/api/send') {
        const p = paneFor(acct, id);
        if (!p) return send(res, 409, { error: 'This chat is not running in tmux. Open it in tmux first.' });
        const text = String(body.text || '').replace(/\r\n?/g, '\n').trimEnd();
        if (!text) return send(res, 400, { error: 'empty message' });
        const st = AGY.parseScreen(tmuxRun(['capture-pane', '-p', '-J', '-t', p.pane]));
        if (!st.prompt) return send(res, 409, { error: 'Antigravity is asking something or showing a menu. Answer it in the terminal view, then send again.', covered: true });
        await sendAgy(p.pane, text);
        AGY.forget();
        return send(res, 200, { ok: true, tmux: p.name });
      }
      const p = paneFor(acct, id);
      if (!p) return send(res, 409, { error: 'This chat is not running in tmux, so it can only be viewed.' });
      if (u.pathname === '/api/send') {
        if (p.starting) return send(res, 409, { error: 'Claude is still starting in that window. Try again in a moment.' });
        let text = String(body.text || '').replace(/\r\n?/g, '\n').trimEnd();
        if (!text) return send(res, 400, { error: 'empty message' });
        // A guest's message is labelled, which also stops it starting with / (commands), ! (shell) or # (memory).
        // label guests' messages with their name; slash commands go in as typed so they still work, and are logged instead
        // A resend (or a held message another tab already sent) must not go in twice: if the chat got this text after
        // it was first sent, say so instead.
        if (+body.since > 0) {
          const c = load(findTranscript(acct, id)), core = text.split('\n').filter(l => !/^\s*\/\S+\.\w{2,5}\s*$/.test(l)).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
          if (c && core && c.items.some(it => it.k === 'user' && Date.parse(it.ts) >= +body.since - 3000 && String(it.text || '').replace(/\s+/g, ' ').includes(core)))
            return send(res, 409, { error: 'Claude already has this message, so it was not sent again.' });
        }
        if (!user.owner) { text = guestText(user, text, acct, id); console.log(new Date().toISOString().slice(11, 19), `${user.login} sent a message in ${acct}/${id}`); logAct(user.login, 'message', { chat: acct + '/' + id }); }
        await closeBtw(p.pane, id);
        let scr = null;
        for (let t = 0; t < 12; t++) { // a moment for transient screens (start-up, a just-closed panel) to clear
          scr = parseScreen(tmuxRun(['capture-pane', '-p', '-J', '-t', p.pane]).replace(/\s+$/, ''));
          if (scr.prompt || scr.dialog || scr.panel) break;
          await sleep(250);
        }
        if (!scr.prompt) return send(res, 409, { error: scr.dialog ? 'Claude is asking something first. Answer it above, then send again.' : scr.panel ? `Claude is showing ${scr.panel.title ? '“' + scr.panel.title + '”' : 'a panel'}. Close it above, then send again.` : 'Claude\'s text box is not on screen right now. Open Terminal to see why, then send again.', covered: true });
        await sendText(p.pane, text);
        if (body.now) { // "Send now": once Claude Code has it in its queue, push it in mid-task (Ctrl+X Ctrl+S), all in one click
          for (let t = 0; t < 16; t++) {
            await sleep(200);
            const st = parseScreen(tmuxRun(['capture-pane', '-p', '-J', '-t', p.pane]).replace(/\s+$/, ''));
            if (st.queued && st.queued.length) { tmuxRun(['send-keys', '-t', p.pane, 'C-x', 'C-s']); break; }
            if (st.busy === false) break; // Claude finished meanwhile and took it as a normal message
          }
        }
        return send(res, 200, { ok: true, tmux: p.name });
      }
      if (u.pathname === '/api/key') {
        if (!KEYS.has(body.key) || (!user.owner && OWNER_KEYS.has(body.key))) return send(res, 400, { error: 'key not allowed' }); // Can chat guests press the same keys you can
        if (!user.owner && typesChar(body.key) && boxShown(p.pane)) return send(res, 409, { error: 'That key only works in Claude\'s menus. To write to Claude, send a message.' });
        tmuxRun(['send-keys', '-t', p.pane, ...(body.key === 'SendNow' ? ['C-x', 'C-s'] : [body.key])]);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'not found' });
    }
    if (u.pathname === '/api/stats') {
      const range = ['7', '30', '90', 'all'].includes(u.searchParams.get('range')) ? u.searchParams.get('range') : '30';
      // ?mine=1: just your own messages and the work Claude did on them (everyone has this Home)
      // ?login=x: the owner looking at someone's Home
      const of = user.owner ? String(u.searchParams.get('login') || '').toLowerCase().slice(0, 200) : u.searchParams.get('mine') ? user.login : null;
      if (of != null && of !== '') {
        const st = await getStats(range, of);
        if (user.owner || !st.ready) return send(res, 200, st);
        return send(res, 200, { ...st, projects: (st.projects || []).map(p => ({ ...p, project: base(p.project) })), topChats: (st.topChats || []).filter(c => access(user, c.acct, c.id)) });
      }
      if (!canDash(user)) return send(res, 403, { error: 'owner only' });
      const st = await getStats(range);
      if (user.owner || !st.ready) return send(res, 200, st);
      // guests with dashboard access: folder names instead of full paths, chat titles without links
      return send(res, 200, { ...st, projects: (st.projects || []).map(p => ({ ...p, project: base(p.project) })), topChats: (st.topChats || []).map(({ id, ...c }) => c) });
    }
    if (u.pathname === '/api/update') return user.owner ? send(res, 200, SETUP.state()) : send(res, 403, { error: 'owner only' });
    if (u.pathname === '/api/setup') return user.owner ? send(res, 200, SETUP.accounts()) : send(res, 403, { error: 'owner only' });
    if (u.pathname === '/api/usage') {
      if (!canDash(user)) return send(res, 403, { error: 'owner only' });
      return send(res, 200, { usage: usageAll(), now: Date.now() });
    }
    if (u.pathname === '/api/prefs') {
      const p = readJSON(prefsFile(user.login)) || {}, kind = u.searchParams.get('kind');
      if (!DEVICE_KINDS.has(kind)) return send(res, 200, { appearance: p.appearance, at: p.at }); // a page from before this version
      const sh = p.shared || (p.appearance ? { fav: p.appearance.fav, mix: p.appearance.mix, at: 0 } : null), share = sh ? { fav: sh.fav, mix: sh.mix } : {};
      const k = (p.kinds || {})[kind];
      if (!k) return send(res, 200, { fresh: true, shared: share }); // first time on this kind of device: it keeps the look it has
      return send(res, 200, { appearance: { ...k.appearance, ...share, at: Math.max(k.appearance.at || 0, (sh && sh.at) || 0) } });
    }
    if (u.pathname === '/api/pins') {
      const acct = u.searchParams.get('acct'), id = u.searchParams.get('id');
      if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
      if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
      return send(res, 200, { pins: (readJSON(pinsFile(user.login)) || {})[id] || [] });
    }
    if (u.pathname === '/api/bugs') { if (!user.owner) return send(res, 403, { error: 'owner only' }); return send(res, 200, { bugs: listBugs(), folder: BUGS }); }
    if (u.pathname === '/api/activity') { if (!user.owner) return send(res, 403, { error: 'owner only' }); return send(res, 200, activityReport()); }
    if (u.pathname === '/api/shares') {
      if (!user.owner) return send(res, 403, { error: 'owner only' });
      const people = Object.entries(store.people).map(([login, p]) => ({ login, name: p.name, last: p.last }));
      const pw = Object.entries(logins.users).map(([username, x]) => ({ username, created: x.created, last: x.last || 0, devices: Object.values(logins.sessions).filter(v => v.u === username && v.exp > Date.now()).length }));
      return send(res, 200, { shares: store.shares, people, logins: pw, publicUrl: publicUrl() });
    }
    if (u.pathname === '/api/screen') {
      const acct = u.searchParams.get('acct'), id = u.searchParams.get('id');
      if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
      if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
      if (AGY.has(acct)) {
        const p = paneFor(acct, id), c = load(findTranscript(acct, id) || '');
        if (!p) return send(res, 200, { screen: null });
        const screen = tmuxRun(['capture-pane', '-p', '-J', '-t', p.pane]).replace(/\s+$/, '');
        const st = AGY.parseScreen(screen); st.status = AGY.statusLine(acct, st, c);
        return send(res, 200, { screen, tmux: p.name, state: st });
      }
      const p = paneFor(acct, id);
      if (!p) return send(res, 200, { screen: null });
      const screen = tmuxRun(['capture-pane', '-p', '-J', '-t', p.pane]).replace(/\s+$/, '');
      const state = parseScreen(screen);
      if (state.btw && state.btw.a) recordBtw(id, state.btw.q, state.btw.a);
      return send(res, 200, { screen, tmux: p.name, state });
    }
    // Scenes: you get the videos; people you share with get each scene's pictures to use as their background, never the videos
    if (u.pathname === '/api/videos') return send(res, 200, user.owner ? listVideos() : user.anon ? [] : listVideos().map(v => ({ ...v, m: 0 })));
    if (u.pathname.startsWith('/videos/')) {
      const name = u.pathname.slice(8);
      if (!user.owner && (user.anon || !/^[a-z0-9-]+\.jpg$/.test(name))) return send(res, 403, { error: 'forbidden' });
      return serveVideo(req, res, name, u.searchParams.get('q') === 'hd', user.owner && u.searchParams.get('q') === 'm');
    }
    if (u.pathname.startsWith('/uploads/')) {
      const rel = decodeURIComponent(u.pathname.slice(9));
      if (!user.owner) { // guests: only files that appear in a chat shared with them, or that they uploaded
        const [acct, id] = String(u.searchParams.get('s') || '').split('/');
        const mine = uploadsBy.get(rel) === user.login;
        let ok = mine;
        if (!ok && okSession(acct, id) && access(user, acct, id)) {
          const c = load(findTranscript(acct, id) || '');
          ok = !!c && c.items.some(it => it.k === 'user' && typeof it.text === 'string' && it.text.includes(path.join(UPLOADS, rel)));
        }
        if (!ok) return send(res, 404, { error: 'not found' });
      }
      return serveUpload(res, u.pathname.slice(9));
    }
    if (u.pathname === '/api/files' || u.pathname === '/api/file') { // the files a chat made, and one of them
      const acct = u.searchParams.get('acct'), id = u.searchParams.get('id');
      if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
      if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
      const list = chatFiles(acct, id, user.owner);
      if (u.pathname === '/api/files') return send(res, 200, { files: list });
      const want = String(u.searchParams.get('p') || ''), f = list.find(x => x.path === want);
      if (!f) return send(res, 404, { error: user.owner ? 'That file is not on the Mac any more.' : 'That file is not available from this chat.' });
      if (!user.owner && !req.headers.range) { logAct(user.login, 'download', { chat: acct + '/' + id, file: f.name }); console.log(new Date().toISOString().slice(11, 19), `${user.login} downloaded ${f.name} from ${acct}/${id}`); }
      return serveFile(req, res, fs.realpathSync(f.path), u.searchParams.get('dl') === '1');
    }
    if (u.pathname === '/' || u.pathname === '/index.html') return sendIndex(req, res, via);
    if (u.pathname === '/api/sessions') return send(res, 200, { sessions: sessionsFor(user), now: Date.now(), ver: pageVer(), ...(user.owner && SETUP.state().behind ? { upd: SETUP.state().latest } : {}), ...(user.owner ? { org, here: hereByChat() } : {}) });
    if (u.pathname === '/api/commands') {
      const acct = u.searchParams.get('acct'), id = u.searchParams.get('id');
      if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
      if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
      const file = findTranscript(acct, id), c = file && load(file);
      const recent = []; if (c) for (let i = c.items.length - 1; i >= 0 && recent.length < 8; i--) { const it = c.items[i]; if (it.k === 'cmd') { const n = it.text.slice(1).split(/\s/)[0]; if (n && !recent.includes(n)) recent.push(n); } else if (it.k === 'btw' && !recent.includes('btw')) recent.push('btw'); }
      const seen = new Set(), list = [];
      for (const x of [...userCommands(acct, c && c.meta.cwd), ...BUILTIN_CMDS.map(([name, desc]) => ({ name, desc, kind: 'builtin' }))]) if (!seen.has(x.name)) { seen.add(x.name); list.push(x); }
      return send(res, 200, { commands: list, recent });
    }
    if (u.pathname === '/api/agent') { // one subagent's own transcript
      const acct = u.searchParams.get('acct'), id = u.searchParams.get('id'), agent = u.searchParams.get('agent') || '';
      const from = Math.max(0, parseInt(u.searchParams.get('from') || '0', 10) || 0);
      if (!okSession(acct, id) || !/^[\w-]{1,80}$/.test(agent)) return send(res, 400, { error: 'bad agent' });
      if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
      const file = findTranscript(acct, id); if (!file) return send(res, 404, { error: 'not found' });
      const c = load(agentFile(file, agent)); if (!c) return send(res, 404, { error: 'This agent has not written anything yet.' });
      const info = agentsOf(file).find(a => a.agent === agent) || {};
      return send(res, 200, { items: c.items.slice(from), total: c.items.length, info });
    }
    if (u.pathname === '/api/session') {
      const acct = u.searchParams.get('acct'), id = u.searchParams.get('id');
      const from = Math.max(0, parseInt(u.searchParams.get('from') || '0', 10) || 0);
      if (!okSession(acct, id)) return send(res, 400, { error: 'bad session' });
      if (!access(user, acct, id)) return send(res, 403, { error: 'not shared with you' });
      const file = findTranscript(acct, id);
      let c = file && load(file);
      if (c) forks.drop(acct + '/' + id);
      const fk = !c && forks.get(acct + '/' + id), pf = fk && findTranscript(acct, fk.parent), pc = pf && load(pf);
      if (pc) c = { items: pc.items.slice(0, fk.n), meta: { ...pc.meta, custom: fk.title } }; // a fork before its first message: the part it copied
      if (!c && (launching.has(acct + '/' + id) || paneFor(acct, id))) return send(res, 200, { items: [], total: 0, agents: [], meta: { title: 'New chat', cwd: '' } });
      if (!c) return send(res, 404, { error: 'not found' });
      // tail=N: only the last N items, starting at one of your prompts, so a phone isn't sent a whole long chat at once
      const tail = Math.max(0, parseInt(u.searchParams.get('tail') || '0', 10) || 0);
      let start = from;
      if (tail && !from && c.items.length > tail) {
        start = c.items.length - tail;
        for (let i = start; i >= 0 && i > start - 800; i--) if (c.items[i].k === 'user') { start = i; break; }
      }
      return send(res, 200, {
        items: c.items.slice(start), start, total: c.items.length, agents: file ? agentsOf(file) : [],
        meta: { title: c.meta.custom || c.meta.ai || c.meta.first || 'Untitled', cwd: user.owner ? c.meta.cwd || '' : base(c.meta.cwd) },
      });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: String(e && e.message || e) });
  }
}

// After an update or a settings change the new copy can start a moment before the old one lets go of its ports: wait for them
function listen(via, port, host, msg, tries = 40) {
  const srv = http.createServer((req, res) => handle(req, res, via));
  srv.on('error', e => { if (e.code === 'EADDRINUSE' && tries > 0) setTimeout(() => srv.listen(port, host), 250, tries--); else { console.error(e.message); process.exit(1); } });
  srv.listen(port, host, () => console.log(msg));
}
listen('local', PORT, HOST, `Claude Viewer ${SETUP.VERSION} on http://localhost:${PORT}`);
listen('remote', REMOTE_PORT, '127.0.0.1', `Tailscale side on 127.0.0.1:${REMOTE_PORT} (reach it via tailscale serve)`);
listen('public', PUBLIC_PORT, '127.0.0.1', `Public sign-in side on 127.0.0.1:${PUBLIC_PORT} (point Tailscale Funnel at it)`);
tsInfo();
