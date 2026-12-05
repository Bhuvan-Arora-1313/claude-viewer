#!/usr/bin/env node
'use strict';
// Command line side of the viewer's account handling, for use in a terminal (or tmux):
//
//   cli.js move <from> <to> [-l] [-n]   move this folder's latest chat to another account and open it there
//   cli.js agy <id> [agy args…]        start Antigravity on one of your Gemini accounts
//
// `claude-move` (~/claude-move.py) hands every move that involves a Gemini account to `cli.js move`, and the shell
// functions agy-g, agy-h… call `cli.js agy`. Accounts come from config.json, the same as the dashboard.
//   Gemini -> Claude   the chat is written as a Claude chat file and opened with `claude --resume` (full history)
//   any    -> Gemini   Antigravity can't open another app's (or account's) chat, so the conversation goes in a file
//                      and agy starts with one short message asking it to read that file (same as the dashboard)
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync, execFileSync } = require('child_process');
const C = require('./config');
const AGY = require('./agy')({ C });
const H = require('./handoff');

const die = m => { console.error(m); process.exit(1); };
const isClaude = a => !!C.accounts[a], isGemini = a => AGY.has(a);
const name = a => isGemini(a) ? `${C.agy[a].label} (${a.toUpperCase()})` : `account ${a.toUpperCase()}`;
const projKey = dir => path.resolve(dir).replace(/[^a-zA-Z0-9]/g, '-');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Run a program on this terminal and exit with its code. Ctrl+C belongs to the program, not to us.
function run(cmd, args, env) {
  process.on('SIGINT', () => { });
  const r = spawnSync(cmd, args, { stdio: 'inherit', env });
  if (r.error) die(`Could not start ${cmd}: ${r.error.message}`);
  process.exit(r.status == null ? 1 : r.status);
}
function claudeEnv(acct) {
  const e = { ...process.env }; delete e.CLAUDE_CONFIG_DIR; delete e.CLAUDECODE; delete e.CLAUDE_CODE_ENTRYPOINT;
  const dir = C.accounts[acct].dir;
  if (path.resolve(dir) !== path.join(C.HOME, '.claude')) e.CLAUDE_CONFIG_DIR = dir;
  return e;
}
const claudeCmd = acct => `claude-${acct}`; // the shell functions in ~/.zshrc
const agyCmd = acct => `agy-${acct}`;

// ---------- chats of one account in this folder, newest first ----------
function titleClaude(file) {
  let first = '';
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e.type === 'custom-title' || e.type === 'summary') { const t = e.customTitle || e.summary; if (t) return t; }
    if (!first && e.type === 'user' && !e.isMeta) {
      let c = (e.message || {}).content;
      if (Array.isArray(c)) c = c.filter(p => p && p.type === 'text').map(p => p.text).join(' ');
      if (typeof c === 'string' && c.trim() && !c.trimStart().startsWith('<')) first = c;
    }
  }
  return first || '(no text)';
}
function titleGemini(acct, id, file) {
  const t = AGY.meta(acct, id).title; if (t) return t;
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.type === 'USER_INPUT') { const m = String(j.content || '').match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/); return (m ? m[1] : String(j.content || '')).trim() || '(no text)'; }
  }
  return '(no text)';
}
function chatsHere(acct, cwd) {
  if (isClaude(acct)) {
    const dir = path.join(C.accounts[acct].dir, 'projects', projKey(cwd));
    let fs_ = []; try { fs_ = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')); } catch { }
    return fs_.map(f => { const file = path.join(dir, f); return { id: f.slice(0, -6), file, mtime: fs.statSync(file).mtimeMs }; })
      .sort((a, b) => b.mtime - a.mtime).map(c => ({ ...c, title: () => titleClaude(c.file) }));
  }
  const here = path.resolve(cwd);
  return AGY.list(acct).filter(c => { const d = AGY.meta(acct, c.id).cwd; return d && path.resolve(d) === here; })
    .sort((a, b) => b.mtime - a.mtime).map(c => ({ ...c, title: () => titleGemini(acct, c.id, c.file) }));
}
const oneLine = t => String(t).replace(/\s+/g, ' ').trim().slice(0, 70);

// ---------- is the chat open right now? (moving it then would split it in two) ----------
function openNow(acct, id) {
  if (isClaude(acct)) {
    const dir = path.join(C.accounts[acct].dir, 'sessions');
    let fs_ = []; try { fs_ = fs.readdirSync(dir).filter(f => /^\d+\.json$/.test(f)); } catch { }
    return fs_.some(f => { const s = C.readJSON(path.join(dir, f)); return s && s.sessionId === id && alive(s.pid); });
  }
  const lock = path.join(AGY.root(acct), 'presence', `${id}.lock`);
  if (!fs.existsSync(lock)) return false;
  try { return !!execFileSync('/usr/sbin/lsof', ['-t', lock], { encoding: 'utf8', timeout: 3000 }).trim(); } catch { return false; }
}

async function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(q, a => { rl.close(); res(a.trim()); }));
}

async function move(args) {
  const pos = args.filter(a => !a.startsWith('-')).map(a => a.toLowerCase());
  const pick = args.includes('-l'), noOpen = args.includes('-n');
  const all = [...Object.keys(C.accounts), ...Object.keys(C.agy)];
  if (pos.length !== 2 || pos[0] === pos[1] || !pos.every(a => all.includes(a)))
    die(`Usage: claude-move <from> <to> [-l to pick a chat] [-n to copy only]\nAccounts: ${all.join(', ')} (Gemini: ${Object.keys(C.agy).join(', ') || 'none'})`);
  const [from, to] = pos, cwd = process.cwd();

  const chats = chatsHere(from, cwd);
  if (!chats.length) die(`No ${name(from)} chats found for ${cwd}`);
  let chat = chats[0];
  if (pick) {
    const shown = chats.slice(0, 15);
    shown.forEach((c, i) => console.log(`${String(i + 1).padStart(2)}. ${oneLine(c.title())}`));
    const a = (await ask(`Which chat to move to ${name(to)}? [1] `)) || '1';
    if (!/^\d+$/.test(a) || +a < 1 || +a > shown.length) die('Cancelled.');
    chat = shown[+a - 1];
  }
  const title = oneLine(chat.title());
  if (openNow(from, chat.id)) die(`"${title}" is open right now on ${name(from)}. Close it there first (/exit), then move it.`);

  if (isClaude(from) && isClaude(to)) die('Claude to Claude is handled by ~/claude-move.py.');

  if (isClaude(to)) { // Gemini -> Claude: a real Claude chat with the whole history, same id
    const dir = path.join(C.accounts[to].dir, 'projects', projKey(cwd));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, chat.id + '.jsonl'), AGY.toClaude(chat.file, chat.id, cwd));
    console.log(`Moved "${title}" from ${name(from)} to ${name(to)}. The original stays on ${name(from)}.`);
    if (noOpen) return console.log(`Open it later with: ${claudeCmd(to)} --resume ${chat.id}`);
    return run('claude', ['--resume', chat.id], claudeEnv(to));
  }

  // anything -> Gemini: the conversation in a file, and one short message asking agy to read it
  const text = isGemini(from) ? H.itemsText(H.agyItems(AGY, chat.file).items) : H.claudeText(chat.file);
  const fromName = isGemini(from) ? `Antigravity (${C.agy[from].label})` : `Claude Code (account ${from.toUpperCase()})`;
  const dir = path.join(C.DATA, 'handoff');
  const { file, note } = H.writeHandoff(dir, chat.id, { title, fromName, cwd, text });
  console.log(`Moving "${title}" from ${name(from)} to ${name(to)}: the conversation is in ${file}. The original stays on ${name(from)}.`);
  if (!AGY.trusted(to, cwd)) console.log('Antigravity will first ask whether you trust this folder: pick "Yes, I trust this folder".');
  const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  if (noOpen) return console.log(`Start it later with: ${agyCmd(to)} --add-dir ${q(dir)} -i ${q(note)}`);
  return run(AGY.BIN, ['--add-dir', dir, '-i', note], AGY.env(to));
}

function agy(args) {
  const acct = (args[0] || '').toLowerCase();
  if (!isGemini(acct)) die(`Usage: agy-<account> [agy options]\nGemini accounts: ${Object.keys(C.agy).join(', ') || 'none (add them to config.json)'}`);
  run(AGY.BIN, args.slice(1), AGY.env(acct));
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'move') move(rest).catch(e => die(e.message));
else if (cmd === 'agy') agy(rest);
else die('Usage: cli.js move <from> <to> [-l] [-n]  |  cli.js agy <gemini account> [agy options]');
