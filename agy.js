'use strict';
// Antigravity (Google's Gemini agent, the `agy` command) chats in the viewer.
// Each message runs `agy -p <text> --conversation <id> --output-format stream-json` in the chat's folder, and what
// Antigravity does is written to a transcript in Claude Code's own format (data/agy/<account>/projects/…/<chat>.jsonl),
// so the page shows it like any other chat. While a message runs, sessions/<pid>.json marks the chat as working.
// Extra accounts each get their own home folder (~/.agy-homes/<id>) whose entries link back to your real home, except
// .gemini, and keep their sign-in in a file there instead of the Keychain, so they never touch each other's login.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

module.exports = function makeAgy({ C, load, findTranscript, fileIndex }) {
  const HOME = C.HOME;
  const BIN = [path.join(HOME, '.local/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'].find(p => fs.existsSync(p)) || 'agy';
  const accounts = C.agy; // id -> { dir, home, label }
  const has = acct => !!accounts[acct];
  const now = () => new Date().toISOString();
  const uuid = () => crypto.randomUUID();

  // ---------- account environment ----------
  function syncHome(home) {
    fs.mkdirSync(home, { recursive: true });
    let names = []; try { names = fs.readdirSync(HOME); } catch { }
    for (const n of names) {
      if (n === '.gemini' || n === '.agy-homes' || n === '.Trash') continue;
      const dst = path.join(home, n);
      try { fs.lstatSync(dst); } catch { try { fs.symlinkSync(path.join(HOME, n), dst); } catch { } }
    }
  }
  function env(acct) {
    const a = accounts[acct];
    const e = { ...process.env, PATH: `${path.dirname(BIN)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` };
    delete e.CLAUDE_CONFIG_DIR; delete e.CLAUDECODE; delete e.CLAUDE_CODE_ENTRYPOINT;
    if (a.home) { syncHome(a.home); e.HOME = a.home; e.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'; }
    return e;
  }
  // the command that opens this account's Antigravity in a terminal
  const command = acct => accounts[acct].home ? `HOME=${JSON.stringify(accounts[acct].home)} AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 ${BIN}` : BIN;

  // ---------- chats: viewer chat id <-> Antigravity conversation id ----------
  const indexFile = acct => path.join(accounts[acct].dir, 'chats.json');
  const idx = {};
  const chats = acct => idx[acct] || (idx[acct] = C.readJSON(indexFile(acct)) || {});
  function saveChats(acct) { const f = indexFile(acct); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(chats(acct), null, 1)); fs.renameSync(f + '.tmp', f); }
  const conv = (acct, sid) => (chats(acct)[sid] || {}).conv || null;
  function fileFor(acct, sid, cwd) {
    const hit = findTranscript(acct, sid); if (hit) return hit;
    const dir = path.join(accounts[acct].dir, 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, sid + '.jsonl'); fileIndex.set(acct + '/' + sid, f); return f;
  }
  // Lines are written exactly the way Claude Code writes its own chats (each one pointing at the one before it), so a
  // Gemini chat can be opened in Claude with `claude --resume`, the same as moving a chat between Claude accounts.
  const chain = new Map(); // file -> { last: uuid of the last message line, version }
  function chainOf(f) {
    let st = chain.get(f); if (st) return st;
    st = { last: null, version: '2.1.0' };
    let text = ''; try { text = fs.readFileSync(f, 'utf8'); } catch { }
    for (const l of text.split('\n')) {
      if (!l.includes('"uuid"')) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      if (j.uuid && !j.isSidechain && ['user', 'assistant', 'system', 'attachment'].includes(j.type)) st.last = j.uuid;
      if (j.version) st.version = j.version;
    }
    chain.set(f, st); return st;
  }
  function write(acct, sid, cwd, rec) {
    const f = fileFor(acct, sid, cwd), st = chainOf(f);
    const line = { parentUuid: st.last, isSidechain: false, ...rec, uuid: uuid(), timestamp: now(), userType: 'external', entrypoint: 'cli', cwd, sessionId: sid, version: st.version };
    st.last = line.uuid;
    fs.appendFileSync(f, JSON.stringify(line) + '\n');
    return line.uuid;
  }
  const userLine = text => ({ type: 'user', message: { role: 'user', content: text } });
  // one reply from Gemini (text, then any tools it used) shares a message id, as one Claude reply does
  const asstLine = (content, msgId, stop) => ({ type: 'assistant', message: { model: 'gemini (antigravity)', id: msgId || 'msg_agy' + crypto.randomBytes(9).toString('hex'), type: 'message', role: 'assistant', content, stop_reason: stop || 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  const msgOf = run => run.msgId || (run.msgId = 'msg_agy' + crypto.randomBytes(9).toString('hex'));

  // ---------- running a message ----------
  const runs = new Map();   // "acct/sid" -> { child, state, queue }
  const sessDir = acct => path.join(accounts[acct].dir, 'sessions');
  const busy = (acct, sid) => runs.has(acct + '/' + sid);

  // Antigravity's tools, shown with the names the page already knows how to draw
  function tool(name, p = {}) {
    if (name === 'run_command') return { name: 'Bash', input: { command: p.CommandLine || p.command || '', ...(p.Cwd ? { description: 'in ' + p.Cwd } : {}) } };
    const file = p.AbsolutePath || p.Path || p.TargetFile || p.FilePath || p.File;
    if (/^(view_file|read_file)$/.test(name) && file) return { name: 'Read', input: { file_path: file } };
    if (/^(write_file|write_to_file)$/.test(name) && file) return { name: 'Write', input: { file_path: file, content: p.CodeContent || p.Content || '' } };
    if (/replace_file_content|sed_file/.test(name) && file) return { name: 'Edit', input: { file_path: file, ...(p.TargetContent ? { old_string: p.TargetContent, new_string: p.ReplacementContent || '' } : {}) } };
    if (name === 'grep_search') return { name: 'Grep', input: { pattern: p.Query || p.Pattern || '', path: p.SearchPath || p.SearchDirectory || '' } };
    if (name === 'find_by_name') return { name: 'Glob', input: { pattern: p.Pattern || '', path: p.SearchDirectory || '' } };
    if (name === 'search_web') return { name: 'WebSearch', input: { query: p.query || p.Query || '' } };
    if (name === 'read_url_content') return { name: 'WebFetch', input: { url: p.Url || p.url || '' } };
    return { name, input: p };
  }
  const VERB = { run_command: 'Running a command', view_file: 'Reading', write_file: 'Writing', write_to_file: 'Writing', replace_file_content: 'Editing', multi_replace_file_content: 'Editing', grep_search: 'Searching', find_by_name: 'Searching', list_dir: 'Looking around', search_web: 'Searching the web', read_url_content: 'Reading a page' };

  function start(acct, sid, prompt, cwd) {
    const key = acct + '/' + sid;
    const c = conv(acct, sid);
    if (!c) { // a new Antigravity conversation for a chat that already has history (moved here): give it the chat so far, unseen
      const file = findTranscript(acct, sid), t = file && load(file);
      const before = t ? t.items.slice(0, t.items.map(i => i.k).lastIndexOf('user')) : [];
      if (before.some(i => i.k === 'asst' || i.k === 'tool')) prompt = `${seed(acct, sid)}\n\n<conversation>\n${conversationText(before)}\n</conversation>\n\nThe user's new message:\n${prompt}`;
    }
    const args = ['-p', prompt, '--output-format', 'stream-json', ...(c ? ['--conversation', c] : [])];
    if (!fs.existsSync(cwd)) cwd = HOME;
    const child = spawn(BIN, args, { cwd, env: env(acct), stdio: ['ignore', 'pipe', 'pipe'] });
    const run = { child, queue: (runs.get(key) || {}).queue || [], state: { busy: true, spinner: { verb: 'Thinking…', detail: '' }, activity: [] }, texts: {}, err: '', stopped: false };
    runs.set(key, run);
    const pidFile = path.join(sessDir(acct), `${child.pid}.json`);
    try { fs.mkdirSync(sessDir(acct), { recursive: true }); fs.writeFileSync(pidFile, JSON.stringify({ pid: child.pid, sessionId: sid, status: 'busy', entrypoint: 'agy', cwd, updatedAt: Date.now() })); } catch { }
    let buf = '';
    child.stdout.on('data', d => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) { let j; try { j = JSON.parse(l); } catch { continue; } try { onEvent(acct, sid, cwd, run, j); } catch (e) { console.error('agy event:', e.message); } }
    });
    child.stderr.on('data', d => { run.err = (run.err + d).slice(-4000); });
    child.on('error', e => { run.err += e.message; });
    child.on('close', code => {
      try { fs.unlinkSync(pidFile); } catch { }
      if (run.ctx && chats(acct)[sid]) { chats(acct)[sid].ctx = run.ctx; saveChats(acct); }
      modelAt[acct] = 0;
      if (!run.done) {
        const why = run.stopped ? 'Stopped.' : `Antigravity stopped without answering${code ? ` (exit ${code})` : ''}.${run.err.trim() ? '\n\n' + run.err.trim().split('\n').slice(-6).join('\n') : ''}`;
        write(acct, sid, cwd, asstLine([{ type: 'text', text: '⚠ ' + why }]));
      }
      runs.delete(key);
      const next = run.queue.shift();
      if (next) { const r = start(acct, sid, next, cwd); r.queue = run.queue; }
    });
    console.log(new Date().toISOString().slice(11, 19), `antigravity ${acct}/${sid} started (pid ${child.pid})`);
    return run;
  }
  function onEvent(acct, sid, cwd, run, j) {
    if (j.event === 'init' && j.conversation_id && conv(acct, sid) !== j.conversation_id) {
      chats(acct)[sid] = { ...(chats(acct)[sid] || {}), conv: j.conversation_id, cwd }; saveChats(acct);
    }
    const s = j.step_update;
    if (s) {
      if (s.usage && (s.usage.input_tokens || s.usage.cache_read_tokens)) run.ctx = (s.usage.input_tokens || 0) + (s.usage.cache_read_tokens || 0) + (s.usage.output_tokens || 0);
      if (s.step_type === 'agent_response') {
        if (s.text_delta) run.texts[s.step_index] = (run.texts[s.step_index] || '') + s.text_delta;
        if (s.state === 'DONE') {
          const t = (run.texts[s.step_index] || '').trim(); delete run.texts[s.step_index];
          if (t) write(acct, sid, cwd, asstLine([{ type: 'text', text: t }], msgOf(run)));
          run.state.spinner = { verb: 'Thinking…', detail: '' }; run.state.activity = [];
        } else {
          const t = run.texts[s.step_index] || '';
          run.state.spinner = { verb: t ? 'Writing…' : 'Thinking…', detail: '' };
          run.state.activity = t ? t.split('\n').slice(-8) : [];
        }
      } else if (s.step_type === 'tool') {
        const ti = s.tool_info || {}, name = s.tool_name || ti.name || 'tool';
        if (s.state === 'DONE' || s.state === 'ERROR' || s.state === 'CANCELED') {
          const id = 'toolu_agy' + crypto.randomBytes(9).toString('hex'), t = tool(name, ti.parameters || {});
          const au = write(acct, sid, cwd, asstLine([{ type: 'tool_use', id, name: t.name, input: t.input }], msgOf(run), 'tool_use'));
          const out = ti.output != null ? String(ti.output) : ti.error ? String(ti.error) : s.state === 'DONE' ? '(done)' : `(${s.state.toLowerCase()})`;
          write(acct, sid, cwd, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: out, is_error: s.state !== 'DONE' }] }, sourceToolAssistantUUID: au });
          run.msgId = null;
          run.state.spinner = { verb: 'Thinking…', detail: '' }; run.state.activity = [];
        } else {
          const p = ti.parameters || {};
          run.state.spinner = { verb: VERB[name] || `Using ${name}`, detail: String(p.CommandLine || p.AbsolutePath || p.Path || p.Query || p.Url || '').slice(0, 120) };
        }
      }
    }
    if (j.event === 'result') {
      run.done = true;
      const r = j.result || {};
      for (const k of Object.keys(run.texts)) { const t = run.texts[k].trim(); if (t) write(acct, sid, cwd, asstLine([{ type: 'text', text: t }], msgOf(run))); }
      run.texts = {};
      if (r.status && r.status !== 'SUCCESS') write(acct, sid, cwd, asstLine([{ type: 'text', text: `⚠ Antigravity: ${r.error || r.status}${r.response ? '\n\n' + r.response : ''}` }]));
    }
  }

  // send a message: written to the chat at once, then run (or queued while the last one is still running)
  // A Gemini chat stays under "Running now" from when it starts (or moves here) until you close it, like a Claude window.
  const isOpen = (acct, sid) => busy(acct, sid) || !!(chats(acct)[sid] || {}).open;
  const openChats = acct => Object.keys(chats(acct)).filter(sid => isOpen(acct, sid));
  function setOpen(acct, sid, open) { const m = chats(acct)[sid] || (chats(acct)[sid] = {}); if (!!m.open === open) return; m.open = open; saveChats(acct); }
  function close(acct, sid) { stop(acct, sid); setOpen(acct, sid, false); }

  function send(acct, sid, text) {
    setOpen(acct, sid, true);
    const meta = chats(acct)[sid];
    const file = findTranscript(acct, sid), c = file && load(file);
    const cwd = (meta && meta.cwd) || (c && c.meta.cwd) || HOME;
    write(acct, sid, cwd, userLine(text));
    const key = acct + '/' + sid, run = runs.get(key);
    if (run) { run.queue.push(text); return { queued: true }; }
    start(acct, sid, text, cwd);
    return { queued: false };
  }
  function stop(acct, sid) {
    const run = runs.get(acct + '/' + sid); if (!run) return false;
    run.queue.length = 0; run.stopped = true;
    try { run.child.kill('SIGINT'); } catch { }
    setTimeout(() => { try { run.child.kill('SIGTERM'); } catch { } }, 3000);
    return true;
  }
  // the line under the message box: model, weekly limit, how much of the chat Gemini is holding, account
  const modelAt = {}, modelName = {};
  function model(acct) { // the model Antigravity last told its log it was using
    if (Date.now() - (modelAt[acct] || 0) > 60000) {
      modelAt[acct] = Date.now();
      const log = path.join(accounts[acct].home || HOME, '.gemini', 'antigravity-cli', 'cli.log');
      try {
        const st = fs.statSync(log), fd = fs.openSync(log, 'r'), n = Math.min(st.size, 256 * 1024), b = Buffer.alloc(n);
        fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd);
        const all = [...b.toString('utf8').matchAll(/model override to backend: label="([^"]+)"/g)];
        if (all.length) modelName[acct] = all[all.length - 1][1];
      } catch { }
    }
    return modelName[acct] || 'Gemini';
  }
  function statusLine(acct, sid) {
    const out = [model(acct)];
    const u = usage(acct);
    if (u && u.week) {
      const left = (u.week.resets_at || 0) - Date.now() / 1000, d = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), m = Math.floor(left % 3600 / 60);
      out.push(`wk ${u.week.pct}%${left > 0 ? ` (↻ ${d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`})` : ''}`);
    } else if (u && u.signedOut) out.push('not signed in');
    const ctx = (runs.get(acct + '/' + sid) || {}).ctx || (chats(acct)[sid] || {}).ctx;
    if (ctx) out.push(`context ${ctx >= 1000 ? Math.round(ctx / 1000) + 'k' : ctx} tokens`);
    out.push(accounts[acct].label);
    return out;
  }
  const state = (acct, sid) => { const r = runs.get(acct + '/' + sid); return { ...(r ? { ...r.state, queued: r.queue.length ? r.queue.slice() : null } : { busy: false }), status: statusLine(acct, sid) }; };

  // a new chat in a folder
  function newChat(acct, cwd, prompt) {
    const sid = uuid();
    cwd = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : HOME;
    chats(acct)[sid] = { cwd, created: Date.now(), open: true }; saveChats(acct);
    write(acct, sid, cwd, userLine(prompt));
    start(acct, sid, prompt, cwd);
    return sid;
  }

  // ---------- handing a conversation to another assistant ----------
  function conversationText(items, max = 150000) {
    const short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + ' …' : s; };
    const parts = [];
    for (const it of items) {
      if (it.k === 'user' && it.text) parts.push(`### User\n${it.text}`);
      else if (it.k === 'asst' && it.text) parts.push(`### Assistant\n${it.text}`);
      else if (it.k === 'tool') parts.push(`(tool: ${it.name} ${short(JSON.stringify(it.input), 400)})`);
      else if (it.k === 'result') parts.push(`(result: ${short(it.text, 500)})`);
      else if (it.k === 'cmd') parts.push(`(command: ${it.text})`);
      else if (it.k === 'bash') parts.push(`(shell: ${it.text})`);
    }
    let s = parts.join('\n\n');
    if (s.length > max) s = s.slice(0, 20000) + '\n\n[… the middle of the conversation is left out …]\n\n' + s.slice(-(max - 20000));
    return s;
  }
  const seed = (acct, sid) => `This conversation began with another assistant (${(chats(acct)[sid] || {}).from || 'Claude Code'}) and the user has moved it to you. ` +
    `Below is everything said so far, including the tools that were used and what they returned. Carry on as the same assistant: ` +
    `answer the user's new message with all of that in mind, and don't talk about the move unless asked.`;

  // Take over a chat from another account (Claude or Antigravity): copy its file in as it is. Nothing is sent now; the
  // next message you write starts a new Antigravity conversation that is given the chat so far.
  function adopt(acct, sid, srcFile, cwd, fromName) {
    const dst = path.join(accounts[acct].dir, 'projects', path.basename(path.dirname(srcFile)), sid + '.jsonl');
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const old = findTranscript(acct, sid); if (old && old !== dst) { try { fs.unlinkSync(old); } catch { } }
    fs.copyFileSync(srcFile, dst);
    fileIndex.set(acct + '/' + sid, dst); chain.delete(dst);
    chats(acct)[sid] = { cwd, conv: null, from: fromName, adopted: Date.now(), open: true }; saveChats(acct);
  }

  // ---------- weekly limit, from `agy usage` (checked at most every 5 minutes, in the background) ----------
  const usageCache = {};
  function usage(acct) {
    const u = usageCache[acct] || (usageCache[acct] = { at: 0, data: null, running: false });
    if (!u.running && Date.now() - u.at > 300000) {
      u.running = true;
      execFile(BIN, ['usage'], { cwd: HOME, env: env(acct), timeout: 30000 }, (err, out, errOut) => {
        u.running = false; u.at = Date.now();
        const text = String(out || '') + String(errOut || '');
        if (/sign in/i.test(text)) { u.data = { signedOut: true }; return; }
        const m = text.match(/Weekly Limit Remaining\s+(\d+)%\s+(\S+)/);
        if (m) { const t = Date.parse(m[2]); u.data = { week: { pct: 100 - +m[1], resets_at: t ? Math.round(t / 1000) : null } }; }
        else if (err) console.error(`agy usage ${acct}:`, String(err.message).slice(0, 200));
      });
    }
    return u.data;
  }

  return { BIN, accounts, has, env, command, conv, send, stop, close, isOpen, openChats, setOpen, state, busy, newChat, adopt, usage };
};
