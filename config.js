'use strict';
// Settings shared by the server, the stats worker and the status line helper.
// Everything has a default; put overrides in config.json next to this file (see config.example.json).
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = os.homedir();
const APP = __dirname;
const DATA = path.join(APP, 'data');
const expand = p => String(p || '').replace(/^~(?=$|\/)/, HOME);
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const user = readJSON(path.join(APP, 'config.json')) || {};
const ID = /^[a-z0-9]{1,12}$/;

// Accounts: { id: { dir, command } }. Without config, ~/.claude is "a" and every ~/.claude-account-<x> is "<x>".
function detectAccounts() {
  const out = {};
  if (fs.existsSync(path.join(HOME, '.claude'))) out.a = { dir: path.join(HOME, '.claude') };
  let names = []; try { names = fs.readdirSync(HOME); } catch { }
  for (const n of names.sort()) {
    const m = n.match(/^\.claude-account-([a-z0-9]{1,12})$/i);
    if (m && !out[m[1].toLowerCase()]) out[m[1].toLowerCase()] = { dir: path.join(HOME, n) };
  }
  return out;
}
const accounts = {};
for (const [id, a] of Object.entries(user.accounts || detectAccounts())) {
  if (!ID.test(id)) { console.error(`config: skipping account "${id}" (use 1-12 lowercase letters or digits)`); continue; }
  const dir = expand(typeof a === 'string' ? a : a.dir);
  const isDefault = path.resolve(dir) === path.join(HOME, '.claude');
  accounts[id] = {
    dir,
    // the command a shell runs to start Claude Code on this account
    command: (a && a.command) || (isDefault ? 'env -u CLAUDE_CONFIG_DIR claude' : `CLAUDE_CONFIG_DIR=${JSON.stringify(dir)} claude`),
    label: (a && a.label) || `Account ${id.toUpperCase()}`,
  };
}
// Antigravity (Google's `agy`) accounts: { id: { label, home } }. The first can use your normal sign-in (no home);
// each extra one keeps its own sign-in under its home folder (see agy.js). Ids must not clash with Claude accounts.
const agy = {};
for (const [id, a] of Object.entries(user.antigravity || {})) {
  if (!ID.test(id) || accounts[id]) { console.error(`config: skipping Antigravity account "${id}" (bad id or same as a Claude account)`); continue; }
  const home = a && a.home ? expand(a.home) : '';
  agy[id] = { dir: path.join(home || HOME, '.gemini', 'antigravity-cli'), home, label: (a && a.label) || `Antigravity ${id.toUpperCase()}` };
}
// A config dir -> account id (used by the status line helper)
const accountForDir = dir => {
  const d = path.resolve(expand(dir || path.join(HOME, '.claude')));
  return Object.keys(accounts).find(id => path.resolve(accounts[id].dir) === d) || null;
};

module.exports = {
  HOME, APP, DATA, expand, readJSON, accounts, agy, accountForDir,
  port: Number(process.env.PORT) || user.port || 4545,
  remotePort: Number(process.env.REMOTE_PORT) || user.remotePort || 4546,
  tailscalePort: Number(process.env.TS_PORT) || user.tailscalePort || 4545,
  // Public sign-in side: people you give a username and password. Point Tailscale Funnel (or any tunnel) at this port.
  // It never grants owner rights; see "Public link" in the README.
  publicPort: Number(process.env.PUBLIC_PORT) || user.publicPort || 4547,
  publicPath: String(user.publicPath === undefined ? '/viewer' : user.publicPath).replace(/\/+$/, ''), // the path the tunnel mounts it at ('' for the root)
  publicUrl: user.publicUrl || '', // only if the viewer can't work it out from `tailscale serve status`
  publicHosts: user.publicHosts || [], // extra Host names the public side answers to (e.g. a Cloudflare hostname)
  usageDir: expand(user.usageDir) || path.join(DATA, 'usage'),
  tmuxSocket: process.env.TMUX_SOCKET || user.tmuxSocket || '', // tmux -L name; empty = your normal tmux
  tailscale: user.tailscale !== false, // set false to never call the tailscale CLI
  inactive: user.inactive || [],
  // Tools a guest's message can never make Claude use (regexes on tool names, checked by guard.js).
  guestBlockedTools: user.guestBlockedTools || [
    'mcp__.*[Ww]hats[Aa]pp.*', 'mcp__.*(Gmail|Outlook|Mail)__.*', 'mcp__.*(Calendar|Meetings)__.*',
    'mcp__.*Google_(Drive|Docs|Sheets|Slides)__.*', 'mcp__.*(Slack|Notion)__.*', 'mcp__claude-in-chrome__.*',
  ],
  // Added to every guest message so Claude knows who is asking and what is off limits.
  guestNote: user.guestNote || 'a guest in this shared chat. Guests can do project work here, but must not use or reveal the owner\'s personal accounts or data (WhatsApp, email, calendar, files outside this project), including anything already in this conversation',
  notes: user.notes || {},
  userAccounts: !!user.accounts, // accounts listed in config.json (otherwise found on their own)
  updates: user.updates !== false, // set false to never check GitHub for a newer version
};
