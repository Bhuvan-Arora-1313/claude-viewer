'use strict';
// Setup and updates (owner only; see server.js):
//  - the version (package.json) and what each version changed (CHANGELOG.md)
//  - whether the GitHub repo this copy was cloned from has a newer version, and pulling it in
//  - restarting the viewer afterwards, whether it runs from a terminal or as a background service
//  - the accounts list in config.json, edited from the page
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

module.exports = function ({ C }) {
  const APP = C.APP, CONFIG = path.join(APP, 'config.json');
  const pkg = () => C.readJSON(path.join(APP, 'package.json')) || {};
  const VERSION = pkg().version || '0.0.0';
  const tilde = p => String(p || '').startsWith(C.HOME) ? '~' + String(p).slice(C.HOME.length) : String(p || '');
  const run = (cmd, args, timeout = 30000) => new Promise((ok, no) => execFile(cmd, args, { cwd: APP, timeout, maxBuffer: 4e6, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (e, out, err) => e ? no(new Error(String(err || e.message).trim().split('\n').pop() || 'failed')) : ok(String(out).trim())));
  const git = (args, timeout) => run('git', args, timeout);

  // ---------- versions and release notes ----------
  const cmpVer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  // CHANGELOG.md sections look like "## 1.2.0 — Name (2026-12-10)" followed by "- what changed" lines
  function releases(md) {
    const out = []; let cur = null;
    for (const line of String(md || '').split('\n')) {
      const h = line.match(/^##\s+v?(\d+\.\d+\.\d+)\s*(?:[—–-]\s*(.*?))?\s*(?:\((\d{4}-\d{2}-\d{2})\))?\s*$/);
      if (h) { cur = { version: h[1], name: (h[2] || '').trim(), date: h[3] || '', items: [] }; out.push(cur); continue; }
      if (/^#{1,2}\s/.test(line)) { cur = null; continue; }
      const b = cur && line.match(/^[-*]\s+(.*)/);
      if (b) cur.items.push(b[1].trim());
      else if (cur && cur.items.length && /^\s+\S/.test(line)) cur.items[cur.items.length - 1] += ' ' + line.trim();
    }
    return out;
  }
  const localChangelog = () => { try { return fs.readFileSync(path.join(APP, 'CHANGELOG.md'), 'utf8'); } catch { return ''; } };
  const current = () => releases(localChangelog()).find(r => r.version === VERSION) || { version: VERSION, name: '', date: '', items: [] };

  // ---------- is there an update? ----------
  const REASONS = {
    nogit: 'This copy was not cloned with git, so it can\'t update itself. Download the new version from GitHub.',
    noupstream: 'This copy isn\'t following a branch on GitHub, so there is nothing to compare with.',
    changes: 'Some of the viewer\'s own files were changed on this machine, so it won\'t overwrite them. Commit or undo those changes (git status shows them), or run git pull yourself.',
    diverged: 'This copy has commits that aren\'t on GitHub, so it can\'t simply move forward. Run git pull yourself to merge them.',
    off: 'Update checks are turned off ("updates": false in config.json).',
  };
  let state = { version: VERSION, latest: VERSION, behind: 0, notes: [], checkedAt: 0, canUpdate: false, reason: '', error: '', source: '' };
  let checking = null;
  function check() {
    if (checking) return checking;
    checking = (async () => {
      const s = { version: VERSION, latest: VERSION, behind: 0, ahead: 0, notes: [], checkedAt: Date.now(), canUpdate: false, reason: '', error: '', source: '' };
      try {
        if (C.updates === false) { s.reason = 'off'; return s; }
        if (!fs.existsSync(path.join(APP, '.git'))) { s.reason = 'nogit'; return s; }
        const up = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '');
        if (!up) { s.reason = 'noupstream'; return s; }
        const remote = up.split('/')[0];
        s.source = (await git(['remote', 'get-url', remote]).catch(() => '')).replace(/^(https?:\/\/)[^@/]*@/, '$1').replace(/\.git$/, ''); // never show a token
        await git(['fetch', '--quiet', remote], 60000);
        s.behind = Number(await git(['rev-list', '--count', 'HEAD..@{u}'])) || 0;
        s.ahead = Number(await git(['rev-list', '--count', '@{u}..HEAD'])) || 0;
        if (s.behind) {
          let rp = {}; try { rp = JSON.parse(await git(['show', '@{u}:package.json'])); } catch { }
          s.latest = rp.version || VERSION;
          s.notes = releases(await git(['show', '@{u}:CHANGELOG.md']).catch(() => '')).filter(r => cmpVer(r.version, VERSION) > 0);
          if (!s.notes.length) { // changes without release notes: list the commits instead
            const log = await git(['log', '--format=%s', '-n', '30', 'HEAD..@{u}']).catch(() => '');
            s.notes = [{ version: s.latest, name: '', date: '', items: log ? log.split('\n') : [] }];
          }
          const dirty = await git(['status', '--porcelain', '--untracked-files=no']);
          if (s.ahead) s.reason = 'diverged'; else if (dirty) s.reason = 'changes'; else s.canUpdate = true;
        }
      } catch (e) { s.error = e.message; }
      return s;
    })().then(s => { state = s; checking = null; return s; }, e => { checking = null; throw e; });
    return checking;
  }
  const view = s => ({ ...s, current: current(), reasonText: REASONS[s.reason] || '', auto: C.updates !== false });
  if (C.updates !== false) {
    setTimeout(() => check().catch(() => { }), 20000).unref();
    setInterval(() => check().catch(() => { }), 6 * 3600e3).unref();
  }

  // Pull the new version in (fast-forward only: never merges, never touches your own changes)
  async function apply() {
    const s = await check();
    if (!s.behind) throw new Error('Already up to date.');
    if (!s.canUpdate) throw new Error(REASONS[s.reason] || s.error || 'Can\'t update automatically.');
    const deps = p => JSON.stringify((p && p.dependencies) || {});
    const before = deps(pkg());
    await git(['pull', '--ff-only', '--quiet'], 120000);
    const after = pkg();
    if (deps(after) !== before && Object.keys(after.dependencies || {}).length) await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], 300000);
    console.log(new Date().toISOString().slice(11, 19), `updated ${VERSION} -> ${after.version || '?'}`);
    return after.version || s.latest;
  }

  // Start again on the new code. Under launchd (scripts/install-macos.sh) or systemd the service manager restarts it;
  // run by hand, it starts its own replacement in the background (output goes to logs/server.log)
  function restart() {
    setTimeout(() => {
      const managed = process.env.CV_SUPERVISED === '1' || /claude-viewer/.test(process.env.XPC_SERVICE_NAME || '') || !!process.env.INVOCATION_ID;
      if (!managed) {
        fs.mkdirSync(path.join(APP, 'logs'), { recursive: true });
        const log = fs.openSync(path.join(APP, 'logs', 'server.log'), 'a');
        spawn(process.execPath, process.argv.slice(1), { cwd: APP, env: process.env, detached: true, stdio: ['ignore', log, log] }).unref();
        console.log('Restarting in the background; output now goes to logs/server.log');
      }
      process.exit(managed ? 75 : 0); // non-zero, so "restart on failure" services bring it back too
    }, 300);
  }

  // ---------- accounts (config.json) ----------
  const looksLikeClaude = d => ['projects', '.claude.json', 'settings.json'].some(f => fs.existsSync(path.join(d, f)));
  function candidates() { // folders in your home that look like a Claude Code config folder
    let names = []; try { names = fs.readdirSync(C.HOME); } catch { }
    return names.filter(n => /^\.claude([-_.].+)?$/i.test(n)).map(n => path.join(C.HOME, n))
      .filter(d => { try { return fs.statSync(d).isDirectory() && looksLikeClaude(d); } catch { return false; } }).sort();
  }
  function accounts() {
    const used = new Set(Object.values(C.accounts).map(a => path.resolve(a.dir)));
    return {
      hasConfig: fs.existsSync(CONFIG), fromConfig: !!C.userAccounts,
      accounts: Object.entries(C.accounts).map(([id, a]) => ({ id, label: a.label, dir: tilde(a.dir), command: a.command, found: fs.existsSync(a.dir) })),
      antigravity: Object.entries(C.agy).map(([id, a]) => ({ id, label: a.label, home: tilde(a.home) })),
      candidates: candidates().filter(d => !used.has(path.resolve(d))).map(tilde),
      home: '~',
    };
  }
  const ID = /^[a-z0-9]{1,12}$/, clean = (v, n) => String(v == null ? '' : v).replace(/[\r\n\t]/g, ' ').trim().slice(0, n);
  function saveAccounts(body) {
    const acc = Array.isArray(body.accounts) ? body.accounts : null, ag = Array.isArray(body.antigravity) ? body.antigravity : [];
    if (!acc || !acc.length) throw new Error('Keep at least one Claude account.');
    const ids = new Set(), out = {}, outAg = {};
    for (const a of acc) {
      const id = clean(a.id, 12).toLowerCase(), dir = clean(a.dir, 300), label = clean(a.label, 40), command = clean(a.command, 400);
      if (!ID.test(id)) throw new Error(`"${id}" can't be an account id: use 1-12 lowercase letters or digits.`);
      if (ids.has(id)) throw new Error(`Two accounts use the id "${id}".`);
      if (!dir) throw new Error(`Account ${id.toUpperCase()} needs its folder (like ~/.claude).`);
      ids.add(id); out[id] = { dir, ...(command ? { command } : {}), ...(label ? { label } : {}) };
    }
    for (const a of ag) {
      const id = clean(a.id, 12).toLowerCase(), label = clean(a.label, 40), home = clean(a.home, 300);
      if (!ID.test(id)) throw new Error(`"${id}" can't be an account id: use 1-12 lowercase letters or digits.`);
      if (ids.has(id)) throw new Error(`Two accounts use the id "${id}".`);
      ids.add(id); outAg[id] = { ...(label ? { label } : {}), ...(home ? { home } : {}) };
    }
    let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch (e) { if (fs.existsSync(CONFIG)) throw new Error('config.json is not valid JSON; fix it by hand first.'); }
    if (fs.existsSync(CONFIG)) fs.copyFileSync(CONFIG, CONFIG + '.bak'); // the previous version, just in case
    cfg.accounts = out;
    if (Object.keys(outAg).length) cfg.antigravity = outAg; else delete cfg.antigravity;
    const t = CONFIG + '.tmp'; fs.writeFileSync(t, JSON.stringify(cfg, null, 2) + '\n'); fs.renameSync(t, CONFIG);
    console.log(new Date().toISOString().slice(11, 19), `accounts saved: ${[...ids].join(', ')}`);
  }

  return { VERSION, state: () => view(state), check: () => check().then(view), apply, restart, accounts, saveAccounts, hasConfig: () => fs.existsSync(CONFIG) };
};
