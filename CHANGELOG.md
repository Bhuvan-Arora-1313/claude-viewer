# Changelog

Every update to Claude Viewer gets a version number and a short name, and this file says what it changed, newest first. The viewer reads it: when the GitHub repo you cloned from has a newer version, the page shows you what's in it and offers to update.

Version numbers are major.minor.patch:

- **patch** (1.1.1): fixes only.
- **minor** (1.2.0): new features. Nothing you set up breaks.
- **major** (2.0.0): something you set up has to change, and the notes say what to do.

## 1.1.0 — Accounts and updates (2026-12-10)

- **Set up your accounts in the page.** ⚙ beside Aa (More → Settings on a phone) lists your Claude Code accounts. Name them, add ones it didn't find, change the command that starts Claude on each, or remove them, without editing config.json by hand. A fresh copy opens Settings by itself the first time.
- **Updates from GitHub.** The viewer checks the repo you cloned it from every few hours. When there's a newer version, a card shows what changed, and **Update now** pulls it in and restarts the viewer; the page reloads by itself. It only ever moves forward: if you've changed the viewer's files or made your own commits, it tells you what to do instead of touching them. Settings → Updates has **Check now**. Turn checks off with `"updates": false` in config.json.
- **Version numbers.** Every update now has a version and release notes (this file), shown in Settings and under Appearance.
- After an update or a settings change the viewer restarts on its own: the Mac background service (scripts/install-macos.sh) brings it straight back, and a copy started with `node server.js` starts its replacement in the background (output in logs/server.log).

## 1.0.0 — Phone app (2026-12-10)

The first numbered version: everything up to here.

- **Phones.** The chat list and a chat are separate screens, so the browser's back swipe works, with a tab bar, bottom sheets, long-press menus, the text box riding on the keyboard, and Add to Home Screen. Tested for Safari and Samsung Internet.
- **Sunny** follows your pointer, and its face now shows in Safari.
- **Scenes on other devices** show one sharp picture per scene instead of streaming video.
- All your Claude Code accounts in one list; live chats you can type into; questions answered with buttons; the live terminal; sharing over Tailscale or a public link with passwords; Home with your stats; pinned messages; themes, fonts and video backgrounds.
