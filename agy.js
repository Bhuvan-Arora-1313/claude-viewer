'use strict';
// Antigravity (Google's Gemini agent, the `agy` command) in the viewer, the same way as Claude Code:
// you run `agy` in tmux (yourself, or with New chat), and the viewer shows that chat and types into that window.
//  - Chats: Antigravity writes a readable log of every conversation to
//    <gemini dir>/antigravity-cli/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl
//  - Which tmux window is on which chat: a running agy holds <gemini dir>/antigravity-cli/presence/<conversation id>.lock
//  - Live state (working, questions, model) is read from the agy screen, like Claude's.
// Extra accounts each get their own home folder (~/.agy-homes/<id>) whose entries link back to your real home, except
// .gemini, and keep their sign-in in a file there instead of the Keychain, so they never touch each other's login.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');

module.exports = function makeAgy({ C }) {
  const HOME = C.HOME;
  const BIN = [path.join(HOME, '.local/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'].find(p => fs.existsSync(p)) || 'agy';
  const accounts = C.agy; // id -> { home, label }
  const has = acct => !!accounts[acct];
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  // ---------- accounts ----------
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
  // the command that starts this account's Antigravity in a terminal
  function command(acct) {
    const a = accounts[acct];
    if (!a.home) return 'agy';
    syncHome(a.home);
    return `HOME=${JSON.stringify(a.home)} AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy`;
  }
  const root = acct => path.join(accounts[acct].home || HOME, '.gemini', 'antigravity-cli');
  // has this account already said yes to "Do you trust the contents of this project?" for the folder (or a parent)?
  const trusted = (acct, dir) => {
    let t = []; try { t = JSON.parse(fs.readFileSync(path.join(root(acct), 'settings.json'), 'utf8')).trustedWorkspaces || []; } catch {}
    const d = path.resolve(dir);
    return t.some(w => { const r = path.resolve(String(w).replace(/^file:\/\//, '')); return d === r || d.startsWith(r + path.sep); });
  };

  // ---------- chats on disk ----------
  function transcript(acct, id) {
    if (!UUID.test(id || '')) return null;
    const dir = path.join(root(acct), 'brain', id, '.system_generated', 'logs');
    for (const f of ['transcript_full.jsonl', 'transcript.jsonl']) { const p = path.join(dir, f); if (fs.existsSync(p)) return p; }
    return null;
  }
  function list(acct) {
    const out = [];
    let ids = []; try { ids = fs.readdirSync(path.join(root(acct), 'brain')); } catch { return out; }
    for (const id of ids) { const f = transcript(acct, id); if (f) { try { out.push({ acct, id, file: f, mtime: fs.statSync(f).mtimeMs }); } catch { } } }
    return out;
  }
  const isAgyFile = f => String(f).includes(`${path.sep}antigravity-cli${path.sep}brain${path.sep}`);
  // folder and title Antigravity keeps for each conversation
  const metaCache = {};
  function meta(acct, id) {
    const f = path.join(root(acct), 'cache', 'conversation_metadata.json');
    let m = metaCache[acct]; let mt = 0; try { mt = fs.statSync(f).mtimeMs; } catch { }
    if (!m || m.mt !== mt) { const j = C.readJSON(f) || {}; m = metaCache[acct] = { mt, c: j.conversations || {} }; }
    const s = (m.c[id] || {}).summary || {};
    // the folder agy runs in: seen running, or its "last chat in this folder" list. WorkspaceURIs is a fallback only,
    // since with --add-dir it lists the added folder (a moved chat's handoff folder) and not the one agy started in
    let cwd = cwdOf[acct + '/' + id] || '';
    if (!cwd) { const last = C.readJSON(path.join(root(acct), 'cache', 'last_conversations.json')) || {}; cwd = Object.keys(last).find(k => last[k] === id) || ''; }
    const handoff = path.join(C.DATA, 'handoff');
    for (const uri of cwd ? [] : s.WorkspaceURIs || []) {
      let d = ''; try { d = uri.startsWith('file://') ? decodeURIComponent(new URL(uri).pathname) : ''; } catch { }
      if (d && path.resolve(d) !== handoff) { cwd = d; break; }
    }
    return { cwd, title: s.Title || '' };
  }
  const cwdOf = {}; // folders of chats seen running

  // ---------- reading a chat (called by the server's transcript reader, one line at a time) ----------
  function tool(name, p = {}) {
    if (name === 'run_command') return { name: 'Bash', input: { command: p.CommandLine || p.command || '', ...(p.toolSummary ? { description: p.toolSummary } : {}) } };
    const file = p.AbsolutePath || p.Path || p.TargetFile || p.FilePath || p.File;
    if (/^(view_file|read_file)$/.test(name) && file) return { name: 'Read', input: { file_path: file } };
    if (/^(write_file|write_to_file)$/.test(name) && file) return { name: 'Write', input: { file_path: file, content: p.CodeContent || p.Content || '' } };
    if (/edit_file|replace_file_content|sed_file/.test(name) && file) return { name: 'Edit', input: { file_path: file, ...(p.TargetContent ? { old_string: p.TargetContent, new_string: p.ReplacementContent || '' } : {}) } };
    if (name === 'grep_search') return { name: 'Grep', input: { pattern: p.Query || p.Pattern || '', path: p.SearchPath || p.SearchDirectory || '' } };
    if (name === 'find_by_name') return { name: 'Glob', input: { pattern: p.Pattern || '', path: p.SearchDirectory || '' } };
    if (name === 'search_web') return { name: 'WebSearch', input: { query: p.query || p.Query || '' } };
    if (name === 'read_url_content') return { name: 'WebFetch', input: { url: p.Url || p.url || '' } };
    const { toolSummary, ...rest } = p;
    return { name, input: rest };
  }
  const userText = s => { const m = String(s || '').match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/); return (m ? m[1] : String(s || '')).trim(); };
  const resultText = s => String(s || '').replace(/^Created At: .*\n(Completed At: .*\n)?/, '');
  function ingest(c, j, push, cut) {
    if (j.step_index == null || (j.status && !['DONE', 'ERROR', 'CANCELED'].includes(j.status))) return;
    const key = 'step' + j.step_index; if (c.seen.has(key)) return; c.seen.add(key);
    const m = c.meta, ts = j.created_at;
    { const t = Date.parse(ts || ''); if (t && !(t <= (m.lastTs || 0))) m.lastTs = t; }
    c.pendingTools = c.pendingTools || [];
    if (j.type === 'USER_INPUT') {
      const text = userText(j.content); if (!text) return;
      m.prompts++; if (!m.first) m.first = text.slice(0, 200); m.last = text.slice(0, 200);
      return push(c, { k: 'user', text: cut(text), ts });
    }
    if (j.type === 'PLANNER_RESPONSE') {
      if (j.model) m.model = j.model;
      if (j.input_tokens != null) m.ctx = (j.input_tokens || 0) + (j.cache_read_tokens || 0) + (j.output_tokens || 0);
      if (j.content && String(j.content).trim()) push(c, { k: 'asst', text: cut(j.content), ts });
      (j.tool_calls || []).forEach((tc, i) => {
        const id = `agy-${j.step_index}-${i}`, t = tool(tc.name, tc.args || {});
        c.pendingTools.push(id);
        push(c, { k: 'tool', id, name: t.name, input: t.input, ts });
      });
      return;
    }
    if (j.type === 'SYSTEM_MESSAGE' || j.type === 'CHECKPOINT') return;
    // anything else the model step produced is the output of the tool it just called
    const id = c.pendingTools.shift();
    if (id) push(c, { k: 'result', id, text: cut(resultText(j.content)), err: j.status === 'ERROR', ts });
  }

  // ---------- which tmux windows run agy, and on which chat ----------
  let liveCache = { at: 0, list: [] };
  function live(tmuxMap) {
    if (Date.now() - liveCache.at < 2500) return liveCache.list;
    const out = [], cwds = {};
    try {
      const ps = execFileSync('/bin/ps', ['-A', '-o', 'pid=,comm='], { encoding: 'utf8', timeout: 2000 });
      const pids = ps.split('\n').map(l => l.trim().match(/^(\d+)\s+(.*)$/)).filter(m => m && path.basename(m[2]) === 'agy').map(m => m[1]);
      const tm = tmuxMap();
      const inTmux = pids.filter(p => tm[p]);
      if (inTmux.length) {
        let lsof = ''; try { lsof = execFileSync('/usr/sbin/lsof', ['-a', '-p', inTmux.join(','), '-Fpfn'], { encoding: 'utf8', timeout: 3000 }); } catch (e) { lsof = String(e.stdout || ''); }
        let pid = null, fd = ''; const seen = new Set();
        for (const l of lsof.split('\n')) {
          if (l[0] === 'p') pid = l.slice(1);
          else if (l[0] === 'f') fd = l.slice(1);
          else if (l[0] === 'n' && pid && fd === 'cwd') cwds[pid] = l.slice(1);
          else if (l[0] === 'n' && pid && !seen.has(pid)) {
            const m = l.slice(1).match(/^(.*)\/presence\/([0-9a-f-]{36})\.lock$/); if (!m) continue;
            const acct = Object.keys(accounts).find(a => root(a) === m[1]); if (!acct) continue;
            seen.add(pid);
            out.push({ acct, id: m[2], pid: +pid, pane: tm[pid].pane, name: tm[pid].name });
          }
        }
        // agy windows with no chat yet (just started, or at the trust question)
        for (const p of inTmux) if (!seen.has(p)) out.push({ acct: null, id: null, pid: +p, pane: tm[p].pane, name: tm[p].name });
      }
      for (const x of out) { x.cwd = cwds[x.pid] || ''; if (x.acct && x.cwd) cwdOf[x.acct + '/' + x.id] = x.cwd; }
    } catch (e) { console.error('agy live:', String(e.message).slice(0, 200)); }
    liveCache = { at: Date.now(), list: out };
    return out;
  }
  const forget = () => { liveCache.at = 0; };

  // ---------- the agy screen ----------
  // ─── line, "> message", ─── line, then a footer like "? for shortcuts …  auto · Gemini 4 Hydrogen · high".
  // While working: a "⣾  Generating..." line above the box and "esc to cancel" in the footer.
  const RULE = /^─{10,}/;
  const SPIN = /^[⠀-⣿]\s+\S/;
  function parseScreen(screen) {
    const L = String(screen || '').replace(/\s+$/, '').split('\n').map(l => l.replace(/\s+$/, ''));
    const st = { busy: false, prompt: false, dialog: null, status: [], mode: '', model: '', activity: [], spinner: null };
    let last = L.length - 1; while (last >= 0 && !L[last].trim()) last--;
    const foot = L[last] || '';
    const right = foot.match(/(?:^|\s{2,})(\S+ · .+)$/);
    if (right) { const parts = right[1].split(' · ').map(x => x.trim()); st.mode = parts[0] || ''; st.model = parts.slice(1).join(' · '); }
    const rules = []; L.forEach((l, i) => { if (RULE.test(l)) rules.push(i); });
    const boxAtBottom = rules.length >= 2 && rules[rules.length - 1] >= last - 3;
    if (!boxAtBottom) { st.busy = null; return st; } // a question or menu covers the box: the page shows the terminal and its keys
    st.prompt = true;
    st.box = L.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]).map(l => l.replace(/^> ?/, '')).join('\n').trim();
    const above = L.slice(0, rules[rules.length - 2]);
    const spin = [...above].reverse().slice(0, 4).find(l => SPIN.test(l.trim()));
    st.busy = /esc to cancel/i.test(foot) || !!spin;
    if (st.busy) st.spinner = { verb: spin ? spin.trim().replace(/^[⠀-⣿]\s+/, '') : 'Working…', detail: '' };
    return st;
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
  // the line under the message box: model, weekly limit, context, account
  function statusLine(acct, st, c) {
    const out = [st.model || (c && c.meta.model) || 'Gemini'];
    const u = usage(acct);
    if (u && u.week) {
      const left = (u.week.resets_at || 0) - Date.now() / 1000, d = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), m = Math.floor(left % 3600 / 60);
      out.push(`wk ${u.week.pct}%${left > 0 ? ` (↻ ${d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`})` : ''}`);
    } else if (u && u.signedOut) out.push('not signed in');
    const ctx = c && c.meta.ctx;
    if (ctx) out.push(`context ${ctx >= 1000 ? Math.round(ctx / 1000) + 'k' : ctx} tokens`);
    out.push(accounts[acct].label);
    return out;
  }

  // ---------- moving a chat to Claude ----------
  // The chat, written the way Claude Code writes its own chats, so `claude --resume` opens it as it is.
  function toClaude(file, sid, cwd) {
    const lines = []; let parent = null, msgId = null; const pending = [];
    const add = rec => { const u = crypto.randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, ...rec, uuid: u, userType: 'external', entrypoint: 'cli', cwd, sessionId: sid, version: '2.1.0' })); parent = u; return u; };
    const asst = (content, ts, stop) => add({ type: 'assistant', timestamp: ts, message: { model: 'gemini (antigravity)', id: msgId || (msgId = 'msg_agy' + crypto.randomBytes(9).toString('hex')), type: 'message', role: 'assistant', content, stop_reason: stop || 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
    const KNOWN = new Set(['Bash', 'Read', 'Write', 'Edit', 'Grep', 'Glob', 'WebSearch', 'WebFetch']);
    for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
      let j; try { j = JSON.parse(l); } catch { continue; }
      const ts = j.created_at || new Date().toISOString();
      if (j.type === 'USER_INPUT') { const t = userText(j.content); if (t) { add({ type: 'user', timestamp: ts, message: { role: 'user', content: t } }); msgId = null; } }
      else if (j.type === 'PLANNER_RESPONSE') {
        if (j.content && String(j.content).trim()) asst([{ type: 'text', text: j.content }], ts);
        for (const tc of j.tool_calls || []) {
          const t = tool(tc.name, tc.args || {});
          if (KNOWN.has(t.name)) { const id = 'toolu_agy' + crypto.randomBytes(9).toString('hex'); const au = asst([{ type: 'tool_use', id, name: t.name, input: t.input }], ts, 'tool_use'); pending.push({ id, au }); }
          else { asst([{ type: 'text', text: `[used ${tc.name}: ${JSON.stringify(t.input).slice(0, 2000)}]` }], ts); pending.push(null); }
        }
      } else if (j.type !== 'SYSTEM_MESSAGE' && j.type !== 'CHECKPOINT' && pending.length) {
        const p = pending.shift(), out = resultText(j.content);
        if (p) { add({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: p.id, content: out, is_error: j.status === 'ERROR' }] }, sourceToolAssistantUUID: p.au }); msgId = null; }
        else asst([{ type: 'text', text: `[result: ${out.slice(0, 4000)}]` }], ts);
      }
    }
    return lines.join('\n') + '\n';
  }

  return { BIN, accounts, has, env, command, root, trusted, transcript, list, isAgyFile, meta, ingest, live, forget, parseScreen, usage, statusLine, toClaude };
};
