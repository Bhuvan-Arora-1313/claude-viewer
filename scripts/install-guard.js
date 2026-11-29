#!/usr/bin/env node
'use strict';
// Adds guard.js as a PreToolUse hook to every account's settings.json, so a guest's message can never make Claude use
// your personal tools (see guestBlockedTools in config.js). Safe to run again; it updates its own entry only.
//   node scripts/install-guard.js            install or update
//   node scripts/install-guard.js --remove   take it out again
const fs = require('fs');
const path = require('path');
const C = require('../config');

const remove = process.argv.includes('--remove');
const GUARD = path.join(C.APP, 'guard.js');
const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(GUARD)}`;
const matcher = C.guestBlockedTools.join('|');
const ours = h => h && Array.isArray(h.hooks) && h.hooks.some(x => x && typeof x.command === 'string' && x.command.includes('claude-viewer') && x.command.includes('guard.js'));

for (const [id, a] of Object.entries(C.accounts)) {
  const file = path.join(a.dir, 'settings.json');
  let s = {};
  if (fs.existsSync(file)) {
    try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.log(`${id}: skipped, ${file} is not valid JSON (${e.message})`); continue; }
    fs.copyFileSync(file, `${file}.bak-guard`);
  } else if (remove) { continue; }
  s.hooks = s.hooks || {};
  const list = (s.hooks.PreToolUse || []).filter(h => !ours(h));
  if (!remove) list.push({ matcher, hooks: [{ type: 'command', command, timeout: 10 }] });
  if (list.length) s.hooks.PreToolUse = list; else delete s.hooks.PreToolUse;
  if (!Object.keys(s.hooks).length) delete s.hooks;
  fs.mkdirSync(a.dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
  console.log(`${id}: ${remove ? 'removed from' : 'installed in'} ${file}`);
}
console.log(remove ? 'Done.' : 'Done. New Claude sessions use it straight away; restart running ones to be sure they have it.');
