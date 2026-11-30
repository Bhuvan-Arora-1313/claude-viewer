'use strict';
// Usage stats for the Home page, computed in a worker thread so the viewer stays responsive.
// Reads every Claude Code transcript of every account once, then only the bytes appended since,
// and keeps a per-file summary in stats-cache.json.
const { parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const os = require('os');

const C = require('./config');
const ACCOUNTS = Object.fromEntries(Object.entries(C.accounts).map(([id, a]) => [id, a.dir]));
const CACHE = path.join(C.DATA, 'stats-cache.json');
const VERSION = 9;
const GAP = 10 * 60 * 1000;          // a pause longer than this ends a stretch of screen time
const TURN_CAP = 3 * 3600 * 1000;    // one turn of Claude working never counts for more than this
const CHUNK = 8 * 1024 * 1024;

let cache = (() => { try { const c = JSON.parse(fs.readFileSync(CACHE, 'utf8')); return c.v === VERSION ? c : null; } catch { return null; } })() || { v: VERSION, files: {} };
let progress = { done: 0, total: 0, scanning: false, at: 0 };

const dayOf = ts => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const lines = s => (typeof s === 'string' && s.length ? s.split('\n').length : 0);
const words = s => (s.match(/\S+/g) || []).length;

function listFiles() {
  const out = [];
  for (const [acct, dir] of Object.entries(ACCOUNTS)) {
    const root = path.join(dir, 'projects');
    let projects = []; try { projects = fs.readdirSync(root); } catch { continue; }
    for (const p of projects) {
      const pd = path.join(root, p);
      let ents = []; try { ents = fs.readdirSync(pd, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: path.join(pd, e.name), acct, main: true });
        else if (e.isDirectory()) { // <session>/subagents/*.jsonl
          const sd = path.join(pd, e.name, 'subagents');
          let subs = []; try { subs = fs.readdirSync(sd); } catch { continue; }
          for (const s of subs) if (s.endsWith('.jsonl')) out.push({ file: path.join(sd, s), acct, main: false });
        }
      }
    }
  }
  return out;
}

function fresh(acct, main) {
  return { size: 0, offset: 0, partial: '', acct, main, project: '', title: '', first: 0, last: 0,
    days: {}, hours: Array(24).fill(0), tools: {}, models: {}, segs: [], turn: null, lastIds: [], actor: '', g: {} };
}
// People you share chats with: their messages start with "[from Name <login>, ...]" or "[from login, ...]".
// Each turn they start (and Claude's work on it) is also counted under r.g[login], so they get a Home of their own.
const guestOf = t => { const m = String(t || '').match(/^\s*(?:<pasted_content[^>]*>\s*)?\[from (?:[^<\]\n]*<([^>\]\n]+)>|([^,\]\n<]+))[,\]]/); return m ? (m[1] || m[2]).trim().toLowerCase() : ''; };
const unlabel = t => String(t || '').replace(/^\s*(?:<pasted_content[^>]*>\s*)?\[from [^\]\n]*\]\n?/, '').replace(/<\/?pasted_content[^>]*>/g, '');
const gfresh = () => ({ days: {}, hours: Array(24).fill(0), tools: {}, models: {}, segs: [], first: 0, last: 0 });
const G = (r, who = r.actor) => who ? (r.g[who] || (r.g[who] = gfresh())) : null;
function both(r, ts, fn) { fn(day(r, ts)); const g = G(r); if (g) { const k = dayOf(ts); fn(g.days[k] || (g.days[k] = blank())); } }
const blank = () => ({ p: 0, w: 0, out: 0, inp: 0, work: 0, lines: 0, edits: 0, auto: 0 });
function day(r, ts) { const k = dayOf(ts); return r.days[k] || (r.days[k] = blank()); }
function closeTurn(r) {
  if (r.turn && r.turn.last > r.turn.start) {
    const w = Math.min(TURN_CAP, r.turn.last - r.turn.start);
    day(r, r.turn.start).work += w;
    const g = G(r, r.turn.actor); if (g) { const k = dayOf(r.turn.start); (g.days[k] || (g.days[k] = blank())).work += w; }
  }
  r.turn = null;
}
function addSeg(segs, ts) {
  const s = segs[segs.length - 1];
  if (s && ts - s[1] <= GAP && ts >= s[0]) { if (ts > s[1]) s[1] = ts; }
  else segs.push([ts, ts]);
}
function activity(r, ts, auto) {
  if (!r.main) return;
  if (r.turn) r.turn.last = ts;
  if (auto) return; // headless runs started by your apps aren't screen time
  addSeg(r.segs, ts);
  const g = G(r); if (g) { addSeg(g.segs, ts); if (!g.first || ts < g.first) g.first = ts; if (ts > g.last) g.last = ts; }
}
const isPrompt = t => t && (!/^\s*</.test(t) || /^\s*<pasted_content/.test(t)); // commands, task notifications, bash mode, caveats all start with "<"

function ingest(r, j) {
  if (j.type === 'custom-title' && j.customTitle) { r.title = j.customTitle; return; }
  if (j.type === 'ai-title' && j.aiTitle && !r.title) { r.title = j.aiTitle; return; }
  if (j.type === 'attachment' && j.attachment && j.attachment.type === 'queued_command' && j.attachment.origin && j.attachment.origin.kind === 'human' && r.main && !j.isSidechain) {
    const ts = Date.parse(j.timestamp || ''), pr = j.attachment.prompt;
    const text = typeof pr === 'string' ? pr : Array.isArray(pr) ? pr.filter(b => b && b.type === 'text').map(b => b.text).join('\n') : '';
    if (ts && text) {
      const who = guestOf(text), d = day(r, ts), h = new Date(ts).getHours(), w = words(unlabel(text));
      d.p++; d.w += w; r.hours[h]++;
      const g = G(r, who); if (g) { const k = dayOf(ts), gd = g.days[k] || (g.days[k] = blank()); gd.p++; gd.w += w; g.hours[h]++; addSeg(g.segs, ts); if (!g.first || ts < g.first) g.first = ts; if (ts > g.last) g.last = ts; }
      activity(r, ts, false);
    }
    return;
  }
  if (j.type !== 'user' && j.type !== 'assistant') return;
  const ts = Date.parse(j.timestamp || ''); if (!ts) return;
  if (j.cwd && !r.project) r.project = j.cwd;
  if (!r.first || ts < r.first) r.first = ts; if (ts > r.last) r.last = ts;
  const c = j.message && j.message.content;
  const auto = j.entrypoint === 'sdk-cli'; // `claude -p` runs from scripts and apps
  if (j.type === 'user') {
    let text = '';
    if (!j.isMeta && !j.isSidechain && !j.isCompactSummary && r.main && (!j.origin || j.origin.kind === 'human')) {
      if (typeof c === 'string') text = isPrompt(c) ? c : '';
      else if (Array.isArray(c)) text = c.filter(b => b && b.type === 'text' && isPrompt(b.text)).map(b => b.text).join('\n');
    }
    if (text) {
      closeTurn(r);
      r.actor = auto ? '' : guestOf(text);
      r.turn = { start: ts, last: ts, actor: r.actor };
      if (auto) day(r, ts).auto++;
      else { const w = words(unlabel(text)), h = new Date(ts).getHours(); both(r, ts, d => { d.p++; d.w += w; }); r.hours[h]++; const g = G(r); if (g) g.hours[h]++; }
    }
    activity(r, ts, auto);
    return;
  }
  // assistant: count each API message once (its content arrives split over several lines)
  const m = j.message || {};
  if (m.usage && m.id && !r.lastIds.includes(m.id)) {
    r.lastIds.push(m.id); if (r.lastIds.length > 8) r.lastIds.shift();
    const u = m.usage;
    const out = u.output_tokens || 0, inp = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    both(r, ts, d => { d.out += out; d.inp += inp; });
    if (m.model && m.model !== '<synthetic>') { r.models[m.model] = (r.models[m.model] || 0) + out; const g = G(r); if (g) g.models[m.model] = (g.models[m.model] || 0) + out; }
  }
  if (Array.isArray(c)) for (const b of c) {
    if (!b || b.type !== 'tool_use') continue;
    r.tools[b.name] = (r.tools[b.name] || 0) + 1;
    const g = G(r); if (g) g.tools[b.name] = (g.tools[b.name] || 0) + 1;
    const i = b.input || {}; let n = 0;
    if (b.name === 'Write') n = lines(i.content);
    else if (b.name === 'Edit') n = lines(i.new_string);
    else if (b.name === 'MultiEdit' && Array.isArray(i.edits)) n = i.edits.reduce((t, e) => t + lines(e && e.new_string), 0);
    else if (b.name === 'NotebookEdit') n = lines(i.new_source);
    if (n || /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name)) both(r, ts, d => { d.lines += n; d.edits++; });
  }
  activity(r, ts, auto);
}

const breathe = () => new Promise(r => setImmediate(r));
async function scanFile(f, st) {
  let r = cache.files[f.file];
  if (!r || st.size < r.size) r = cache.files[f.file] = fresh(f.acct, f.main);
  if (st.size === r.size) return 0;
  const fd = fs.openSync(f.file, 'r');
  const { StringDecoder } = require('string_decoder');
  const dec = new StringDecoder('utf8');
  let pos = r.offset, partial = r.partial || '', read = 0;
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, st.size - pos) || 1);
    while (pos < st.size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
      if (!n) break;
      pos += n; read += n; progress.done += n;
      const parts = (partial + dec.write(buf.subarray(0, n))).split('\n');
      partial = parts.pop();
      for (const l of parts) { if (l.length < 2) continue; let j; try { j = JSON.parse(l); } catch { continue; } ingest(r, j); }
      await breathe(); // let progress requests through
    }
  } finally { fs.closeSync(fd); }
  r.offset = pos; r.size = st.size; r.partial = partial.length < 4e6 ? partial : '';
  return read;
}

async function scan() {
  if (progress.scanning) return;
  progress.scanning = true;
  try {
    const files = listFiles(), seen = new Set();
    const stats = files.map(f => { try { return [f, fs.statSync(f.file)]; } catch { return null; } }).filter(Boolean);
    progress.total = stats.reduce((t, [f, st]) => { const r = cache.files[f.file]; return t + (r && st.size >= r.size ? st.size - r.size : st.size); }, 0);
    progress.done = 0;
    let changed = false;
    for (const [f, st] of stats) { seen.add(f.file); if (await scanFile(f, st)) changed = true; }
    for (const k of Object.keys(cache.files)) if (!seen.has(k)) { delete cache.files[k]; changed = true; }
    if (changed || !progress.at) { const t = CACHE + '.tmp'; fs.writeFileSync(t, JSON.stringify(cache)); fs.renameSync(t, CACHE); agg.clear(); }
    progress.at = Date.now();
  } catch (e) { parentPort.postMessage({ log: 'stats scan: ' + e.message }); }
  finally { progress.scanning = false; }
}

// ---------- aggregate for a date range ----------
const agg = new Map();
function addInto(o, k, v) { o[k] = (o[k] || 0) + v; }
function mergeSegs(list) {
  list.sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const s of list) { const l = out[out.length - 1]; if (l && s[0] <= l[1] + GAP) { if (s[1] > l[1]) l[1] = s[1]; } else out.push([s[0], s[1]]); }
  return out;
}
function splitByDay(segs, into) { // ms of screen time per local day
  for (let [s, e] of segs) {
    e = Math.max(e, s + 60 * 1000); // a lone message still counts as a minute
    while (s < e) {
      const d = new Date(s); const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      const end = Math.min(e, next); addInto(into, dayOf(s), end - s); s = end;
    }
  }
}
function streaks(activeDays) {
  const set = new Set(activeDays); let longest = 0, run = 0, prev = null;
  for (const d of [...set].sort()) {
    const t = new Date(d + 'T12:00:00').getTime();
    run = prev !== null && Math.round((t - prev) / 86400000) === 1 ? run + 1 : 1; prev = t; if (run > longest) longest = run;
  }
  let cur = 0; const today = new Date();
  for (let i = 0; ; i++) {
    const k = dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i).getTime());
    if (set.has(k)) cur++; else if (i === 0) continue; else break; // today not used yet doesn't break the streak
  }
  return { current: cur, longest };
}

// login: just that person's turns (see guestOf); empty: everything
function aggregate(range, login = '') {
  const key = range + '|' + login; if (agg.has(key)) return agg.get(key);
  const view = r => login ? (r.g && r.g[login] ? { ...r.g[login], turn: r.turn && r.turn.actor === login ? r.turn : null } : null) : r;
  const now = new Date();
  const from = range === 'all' ? '0000-00-00' : dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (Number(range) - 1)).getTime());
  const T = { prompts: 0, words: 0, out: 0, inp: 0, work: 0, lines: 0, edits: 0, screen: 0, chats: 0, auto: 0 };
  const perDay = {}, screenDay = {}, hours = Array(24).fill(0), tools = {}, models = {}, projects = {}, accounts = {};
  const allSegs = [], chats = [];
  let firstEver = 0;
  for (const [file, r0] of Object.entries(cache.files)) {
    const v = view(r0); if (!v) continue;
    const r = { ...r0, days: v.days, segs: v.segs, tools: v.tools, models: v.models, hours: v.hours, first: v.first || r0.first, last: v.last || r0.last, turn: v.turn };
    if (r.first && (!firstEver || r.first < firstEver)) firstEver = r.first;
    const days = { ...r.days };
    if (r.turn && r.turn.last > r.turn.start) { const k = dayOf(r.turn.start); days[k] = { ...(days[k] || blank()) }; days[k].work += Math.min(TURN_CAP, r.turn.last - r.turn.start); }
    let fp = 0, fo = 0, fw = 0, fs = 0;
    for (const [k, d] of Object.entries(days)) {
      if (k < from) continue;
      const pd = perDay[k] || (perDay[k] = blank());
      for (const f of Object.keys(pd)) pd[f] += d[f] || 0;
      fp += d.p; fo += d.out; fw += d.work;
    }
    const segs = r.segs.filter(s => dayOf(s[1]) >= from);
    if (segs.length) { allSegs.push(...segs); const sd = {}; splitByDay(segs, sd); for (const [k, v] of Object.entries(sd)) if (k >= from) fs += v; }
    if (!(fp || fo || fw || fs)) continue;
    if (r.main) {
      const proj = r.project || '(unknown)';
      const P = projects[proj] || (projects[proj] = { prompts: 0, out: 0, work: 0, screen: 0, chats: 0 });
      P.prompts += fp; P.out += fo; P.work += fw; P.screen += fs; P.chats++;
      if (fp) { T.chats++; chats.push({ title: r.title || '', project: proj, acct: r.acct, prompts: fp, work: fw, screen: fs, id: path.basename(file, '.jsonl') }); }
    }
    const A = accounts[r.acct] || (accounts[r.acct] = { prompts: 0, out: 0, work: 0, screen: 0 });
    A.prompts += fp; A.out += fo; A.work += fw; A.screen += fs;
    if (range === 'all' || (r.last && dayOf(r.last) >= from)) {
      for (const [t, n] of Object.entries(r.tools)) addInto(tools, t, n);
      for (const [m, n] of Object.entries(r.models)) addInto(models, m, n);
      if (r.main) r.hours.forEach((n, h) => { hours[h] += n; });
    }
  }
  splitByDay(mergeSegs(allSegs), screenDay);
  for (const [k, v] of Object.entries(screenDay)) if (k >= from) { (perDay[k] || (perDay[k] = blank())).screen = v; }
  for (const d of Object.values(perDay)) { T.prompts += d.p; T.words += d.w; T.out += d.out; T.inp += d.inp; T.work += d.work; T.lines += d.lines; T.edits += d.edits; T.auto += d.auto || 0; T.screen += d.screen || 0; }
  const active = Object.entries(perDay).filter(([, d]) => d.p > 0).map(([k]) => k);
  // streaks always look at all history
  const allActive = new Set(); for (const r0 of Object.values(cache.files)) { const v = view(r0); if (v && r0.main) for (const [k, d] of Object.entries(v.days)) if (d.p) allActive.add(k); }
  const busiest = Object.entries(perDay).sort((x, y) => (y[1].screen || 0) - (x[1].screen || 0))[0];
  const res = {
    range, from, totals: T, days: perDay, hours, firstEver,
    streak: streaks([...allActive]), activeDays: active.length, busiest: busiest ? { day: busiest[0], screen: busiest[1].screen || 0, prompts: busiest[1].p } : null,
    projects: Object.entries(projects).map(([p, v]) => ({ project: p, ...v })).sort((x, y) => y.screen - x.screen || y.prompts - x.prompts).slice(0, 12),
    accounts, tools: Object.entries(tools).sort((x, y) => y[1] - x[1]).slice(0, 10), models: Object.entries(models).sort((x, y) => y[1] - x[1]).slice(0, 6),
    topChats: chats.sort((x, y) => y.screen - x.screen).slice(0, 8),
  };
  agg.set(key, res);
  return res;
}

parentPort.on('message', msg => {
  if (msg.type === 'get') {
    const ready = !!progress.at;
    parentPort.postMessage({ reqId: msg.reqId, data: ready ? { ...aggregate(String(msg.range || '30'), String(msg.login || '')), ready: true, scannedAt: progress.at } : { ready: false, progress: { done: progress.done, total: progress.total } } });
  }
});
setTimeout(() => { scan(); setInterval(scan, 60 * 1000); }, 200);
