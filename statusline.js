#!/usr/bin/env node
'use strict';
// Optional Claude Code status line. Claude Code pipes a JSON blob into this on every refresh, and that blob
// carries your plan's live limits (rate_limits.five_hour / seven_day). We save them where the viewer looks,
// so the Move window and the Home page can show every account's usage, then print a short status line.
//
// In each account's settings.json:
//   "statusLine": { "type": "command", "command": "node /path/to/claude-viewer/statusline.js" }
const fs = require('fs');
const path = require('path');
const C = require('./config');

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { }
const acct = C.accountForDir(process.env.CLAUDE_CONFIG_DIR);
const rl = input.rate_limits || {};

if (acct && (rl.five_hour || rl.seven_day)) {
  try {
    fs.mkdirSync(C.usageDir, { recursive: true });
    const f = path.join(C.usageDir, `limits-${acct}.json`);
    let prev = {}; try { prev = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { }
    const next = { ...prev, ...(rl.five_hour ? { five_hour: rl.five_hour } : {}), ...(rl.seven_day ? { seven_day: rl.seven_day } : {}), updated_at: Math.floor(Date.now() / 1000) };
    fs.writeFileSync(f + '.tmp', JSON.stringify(next)); fs.renameSync(f + '.tmp', f);
  } catch { }
}

const left = t => { const s = t - Date.now() / 1000; if (!(s > 0)) return ''; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`; };
const win = (w, name) => w && typeof w.used_percentage === 'number' ? `${name} ${Math.round(w.used_percentage)}%${w.resets_at ? ` (↻ ${left(w.resets_at)})` : ''}` : null;
const bits = [
  input.model && input.model.display_name,
  win(rl.five_hour, '5h'),
  win(rl.seven_day, 'wk'),
  input.context_window && typeof input.context_window.used_percentage === 'number' ? `ctx ${Math.round(input.context_window.used_percentage)}%` : null,
  acct ? (C.accounts[acct].label || acct) : null,
].filter(Boolean);
process.stdout.write(bits.join(' · '));
