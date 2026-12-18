# Claude Viewer

A browser front end for the Claude Code sessions you already run in tmux. You can read them, reply to them, answer Claude's permission prompts with a click, hand a single chat to a friend, and see how much of your plan you've burned this week.

![A chat in Claude Viewer on the glass theme, with Claude mid-task, a /btw side question and a queued message](docs/chat.jpg)

## Why I made this

I spend most of my day in Claude Code. On a normal day that means eight or nine tmux windows, three Claude accounts, and a phone that can't do any of it. The terminal UI is fine for one chat. It gets painful when you want to scroll back through a long session, copy a table out of it, check which account is close to its limit, or let a teammate watch what Claude is doing without giving them SSH into your laptop.

So I put a web page on top of it. Claude Code still runs in tmux like before. The page reads the chat files Claude already writes, and when you type something, it types it into the right tmux pane for you. Close the browser and nothing changes. Attach to the tmux session and you're back in the terminal mid-conversation.

## What it does

**Every chat, every account, one list.** Sessions from all your Claude accounts show up together, sorted into what's running now and what's finished. Pin the ones you care about, drop the rest into groups, rename them, search them, and archive the ones you're done with so they wait in a folded Archived section at the bottom.

**Real two-way chat.** Type in the browser, and the message lands in the tmux pane as if you'd typed it there. Multi-line messages arrive as one message. Paste or drag in screenshots and files and Claude gets them the same way it would from the terminal. If Claude is busy, your message queues, and a **Send now** button pushes it in at the next step. If something you send can't get through, it stays on screen with a **Resend** button instead of quietly vanishing.

**You see what Claude is doing right now.** The spinner line, the tool it's running, how long it's been thinking, how many tokens it's written. Markdown renders, code gets highlighted, and tool calls fold into a tidy list you can open when you want the details.

**Questions and menus become buttons.** When Claude asks "Do you want to make this edit?", you get the diff and one button per option. Pick an option and add a note ("no, call it b.txt") the way Tab does in the terminal. Multiple choice questions work too, including multi-select and "type your own answer". Pickers like `/model` work the same way: choose a model, decide whether it's saved as your default or used for this session only, change the effort with ← →, or open **More models**. The keyboard works on these cards like it does in the terminal: ↑ ↓ to move, Enter or a number to pick, ← → to adjust, Tab to add a note, letter shortcuts like `s`, and Esc to cancel.

![Claude asking for permission to edit a file, shown as a card with buttons](docs/question.jpg)

**Pin the answers you keep going back to.** Hover any prompt or reply and click the pin. Pinned messages get an outline and show up in a **Pinned** panel on the right of the chat, in the order they appear, a bit like the outline in Notion. Click one to jump straight to it, rename it with ✎, or open **All your messages** for a list of every prompt you sent in that chat. The panel marks where you are as you scroll. 📌 in the top bar, or the P key, shows and hides it. Pins are saved with your login, so they're on your phone too, and the people you share with keep their own.

**Slash commands, like in the terminal.** Type `/` and you get the commands you used lately, Claude Code's own commands and your skills, filtered as you type. Arrows to move, Tab to pick. Once the message starts with a real command it gets a pill around it, so you know it will run as a command. Pickers and panels that commands open, like `/model`, `/usage` or `/resume`, show up as cards with the keys they need, and `/btw` side questions show their answer in the chat. The viewer won't type into a menu that's open on Claude's screen, so a message can't get swallowed by one.

![Typing / in the message box lists recent commands, built-in commands and skills](docs/slash.jpg)

![A real command gets a pill around it in the message box](docs/slash-pill.jpg)

**See what subagents are doing.** When Claude hands work to a subagent, the step shows up as its own card, marked working or done. Open it to see the task it was given, every tool it runs, what it writes and its final report, updated live while it works. Agents started by agents open the same way.

**Anything the terminal can do.** Panels like `/config`, `/resume`, `/permissions` or `/agents` show up as cards with the keys they need and a box to type into their search or fields. For anything else, **Terminal** shows Claude's screen with a full row of keys: arrows, Enter, Esc, Tab, Shift+Tab, Space, Page up and down, Ctrl+O, Ctrl+T, Ctrl+B, and a box to type into whatever is on screen.

**Move a chat to another account.** Hit your 5-hour limit on one account? Click Move, pick another account, and the viewer closes Claude in that window, copies the chat over, and resumes it on the new account in the same tmux window. The window shows each account's 5-hour and weekly usage, so you can pick one with room left.

![The Move window showing each account's 5-hour and weekly usage](docs/move.jpg)

**Share one chat, not your whole laptop.** You decide, chat by chat, who can see it and who can type in it. People on your tailnet sign in with their Tailscale login. Everyone else gets a username and password for a public link, so they don't need to install anything. Guests see the chats you shared and nothing else. With **Can chat** they get that chat the way you have it: they can answer Claude's questions and permission prompts, switch the model and the permission mode, use `/config` and the other panels, run slash commands, open subagents and rename it. If they run `/clear`, they keep the same access to the new chat in that window. Every message they send is labelled with their name, and while Claude's message box is showing they can't press letter or arrow keys into it, so nothing gets in without their name and they can't scroll through your old prompts.

**Everyone gets a Home.** People you share with get a Home of their own: their streak, time, prompts, words, and the tokens and lines of code Claude spent on their messages. It counts each message they sent and everything Claude did in reply, until someone else wrote next. Tick **Can also see your own Home stats** in **People** and they can flip to yours too. You can open anyone's from **People**.

**Files Claude makes.** When Claude makes a PDF, a spreadsheet or any other file in a chat, it lives on this Mac. The **Files** button in the chat lists the files the chat names, with **Open** (in the browser) and **Download**, and their names in Claude's replies become links, so people you share a chat with can take them home. They get only files created or changed during that chat; never hidden files or folders (`.ssh`, `.env`, `.claude`…), names that look like secrets, configs or backups, `~/Library`, or the viewer's and LocalFlow's own folders. Files are served so they can't run as a page, and each download shows on your Home.

**Talk instead of typing.** If LocalFlow runs on the Mac with remote dictation on, a mic button sits beside attach: speak, and LocalFlow's speech model (Parakeet) types it into the box, from any device, with a LocalFlow-style island showing the level and a live preview while you talk. Hold Space in the message box to talk (double-tap to keep listening), or turn that off under **Aa** and use ⌥⇧D on a Mac or Alt+Shift+D on Windows. On a tablet or phone, hold the mic button to talk, or hold Space on an attached keyboard. These choices are remembered per kind of device. Recordings are saved as you talk, so a closed tab or a failed transcription can be recovered from the bar above the message box; up to 30 minutes at a time.

**See who's using it.** Your Home shows the people you've shared with: who is online now and, for each of their open tabs, which chat it shows, on what device, whether it's in front and whether they're typing (the chat list and the chat itself show who's in it too), when the others were last seen, and a log of sign-ins (with the address they came from), failed sign-ins, chats opened and messages sent. Only you see it.

**A Home page you can leave open.** It has no text box, so nothing you bump into ends up in a chat. Instead it shows your streak, screen time, hours Claude spent working, prompts, words you typed, lines of code Claude wrote, tokens in and out, and which projects, accounts, tools and models you lean on. If you leave a chat open and walk away, the page goes back to Home after 15 minutes.

![The Home page with streak, totals and daily screen time](docs/home.jpg)

![More of the Home page: a year of activity, hours of the day, projects and accounts](docs/home-charts.jpg)

**Make it yours.** The **Aa** button sets the theme, accent colour, fonts, text size and background. It's saved with your login, so it follows you to your phone, and everyone you share with sets up their own. The default background is a slow gradient that follows Claude: blue while it waits, orange while it works, amber when it needs an answer, and a short green wash when it finishes. It speeds up a little while you type, and Enter sends a ring across the screen. Pick a different palette, slow it down, or turn it off if that's not your thing. The screenshots here use the Live background with the glass panels turned all the way up.

**Video backgrounds.** Add any video as a moving background, like the Mac's aerial screensavers: `sh scripts/add-video.sh <file or https URL> "Name"` turns it into a looping 4K, 60 fps clip in `data/videos/` (needs ffmpeg), and it appears under Background with your other choices. With two or more, **Shuffle** plays each scene once and fades into a random next one (beside **Aa**: pause holds the scene still and saves battery, skip moves on, the heart favourites the scene). Shuffle all videos, one bundle (Sky & clouds, Forests, Beaches & coast, Mountains, Lakes & rivers, Deserts & canyons, India, Earth from space, Cities, by day and at night), **♥ Favourites**, or **Your mix** of the scenes you tick. A video joins bundles through tags: a third argument to add-video.sh (`sky,mountains`) or `data/videos/tags.json` (`{ "<id>": ["sky"] }`). **Sunny**, Claude's companion, is a little sunflower that floats in a corner and acts out one of 26 feelings. Its face, head, petals and leaves all move with what is going on: listening while you type; thinking, then focused, tired, frustrated or angry as the work drags on or keeps failing; waiting when Claude has asked you something; and when a turn ends, a feeling read from the reply (happy, excited, proud, relieved, surprised, confused, curious, nervous, sorry, sad, with drooping, wilting or spinning petals to match). It reacts to your message too (thanks, praise, a laugh, a complaint, rudeness), leans towards your pointer like it's following the sun, and idles with winks, whistling, yawns and sleep. Drag it anywhere; click it for a word on what it's doing; turn it off under Aa. After 15 minutes untouched, the page fades away and leaves just the background, like a screensaver; move the mouse and Home comes back. ⛰ beside **Aa** does the same straight away (and you come back to where you were). Videos stay on your Mac and only you see them; they pause while the tab is hidden and when your system asks for reduced motion. Your other devices (a tablet, a phone) never stream the videos: they show one high-quality picture of each scene instead (2560 wide, made by add-video.sh in `data/videos/still/`), and a shuffle moves to another picture every 3 minutes.

![The Appearance window: themes, accent colours, backgrounds, glass and Live colours](docs/appearance.jpg)

**Report a bug from the page.** The 🐞 button at the top opens a box where anyone signed in, you or a guest, writes what went wrong. Tick **Attach logs** and the report also carries the browser's recent errors and failed requests, the browser and screen size, the page they were on, the viewer's recent server log, and the terminal screen of the chat they had open, if they can see that chat. Leave it unticked and only the note goes. **See exactly what your browser sends** shows the browser's part before they send it. Each report is saved as a file in `data/bugs/` on your machine, so you can hand the folder to Claude and ask it to fix what it finds. You see the list in the same box and can mark reports fixed or delete them. Guests can't see anyone's reports, and each person can send 10 an hour.

**Sunny**, a sunflower, keeps you company. It reacts to what Claude is doing and to what you write. It sits at a PC bigger than itself when Claude is editing files or running commands (and snaps at you if you poke it then), reads a book with a stack beside it when Claude is searching the web, and stands at a chalkboard after a long explanation. It wears headphones in long work, and shades when a fix lands. Its eyes follow your pointer. Tap it for a boop, tap twice for a twirl, and keep poking and it turns red with rage. Stroke its head gently and it purrs, then falls asleep. Shake it while dragging and it gets dizzy. Keep tapping past that and it explodes in a mushroom cloud and stays burnt until you water it with a quick triple tap. When it's in the way, drag it onto its little box in the corner (or hold it down) and it packs itself away; tap the box to let it out. Appearance → Sunny turns it off altogether. On a wide screen it stands beside the Send button.

**On a phone it works like a phone app.** The chat list and a chat are separate screens, so the back button, or the back swipe in Safari and Samsung Internet, takes you from a chat to the list. A tab bar at the bottom holds **Chats**, **Home**, **Look** (appearance) and **More** (new chat, people, sharing, the scene controls, bug reports, sign out), and hides while you're in a chat. In a chat, the top bar keeps **Terminal** and puts everything else under **⋯**: pinned messages, rename, pin to top and groups, archive, move, share, and the resume command. Menus and dialogs open as sheets from the bottom; pull one down or tap outside it to close it. Long-press a chat in the list for its menu. Enter starts a new line and the round arrow sends. The text box stays just above the keyboard, and the tab bar, status line and Sunny step aside while you type. Sunny keeps its own spot on a phone. Add the page to your home screen (Share → Add to Home Screen in Safari, menu → Add page to → Home screen in Samsung Internet) and it opens full screen with its own icon.

## Setup

You need Node 18 or newer, tmux, and Claude Code. I've only run it on macOS; Linux should work but hasn't been tested. Tailscale is optional and only matters for using it from other devices.

```sh
git clone https://github.com/Bhuvan-Arora-1313/claude-viewer.git
cd claude-viewer
node server.js
```

Open http://localhost:4545. There's nothing to install from npm.

The viewer finds `~/.claude` on its own, plus any folder named `~/.claude-account-<name>`, which is a common way to run more than one Claude account side by side (set `CLAUDE_CONFIG_DIR` to that folder when you start `claude`). The first time you open it, **Settings** comes up with the accounts it found: give them names, add any it missed (it suggests other `~/.claude…` folders it sees), fix the command that starts Claude on each, remove the ones you don't use, and press **Save and restart**. Settings is ⚙ beside **Aa** (on a phone, More → Settings) whenever you need it again. It writes `config.json` for you and keeps the previous one as `config.json.bak`. You can also write it by hand: copy `config.example.json` to `config.json` and list your accounts:

```json
{
  "accounts": {
    "a": { "dir": "~/.claude", "command": "claude", "label": "Personal" },
    "b": { "dir": "~/.claude-account-b", "command": "CLAUDE_CONFIG_DIR=~/.claude-account-b claude", "label": "Work" }
  }
}
```

`command` is what the viewer types into a shell to start Claude on that account. If you have shell aliases like `claude-work`, put those in.

Chats you want to type into need to be running inside tmux. Chats in VS Code or a plain terminal still show up, read only.

### Updates

Every update to the viewer has a version number and release notes in [CHANGELOG.md](CHANGELOG.md). If you cloned it with git, the viewer checks the repo you cloned from every few hours. When a newer version is out, a card shows what changed, and **Update now** pulls it in (`git pull --ff-only`) and restarts the viewer; the page reloads by itself. It never merges or overwrites anything: if you've edited the viewer's files or made commits of your own, it says so and leaves the update to you. Settings → Updates shows your version and has **Check now**. To turn the checks off, put `"updates": false` in `config.json`.

The restart works whether the viewer runs as the Mac background service (below) or from a terminal with `node server.js`; in a terminal, the new copy carries on in the background and writes to `logs/server.log`. Copies older than 1.1.0 don't have the updater yet: run `git pull` once and restart.

### Usage meters

Claude Code hands your live plan limits to whatever status line script you configure. `statusline.js` saves them where the viewer can read them and prints a short status line. Add it to each account's `settings.json`:

```json
"statusLine": { "type": "command", "command": "node /path/to/claude-viewer/statusline.js" }
```

### Keep it running

On a Mac, `sh scripts/install-macos.sh` adds a LaunchAgent so the viewer starts at login and restarts if it crashes. `sh scripts/install-macos.sh --remove` undoes it.

### Use it from your phone, or share it

```sh
tailscale serve --bg --https=4545 http://127.0.0.1:4546
```

Now `https://<your-machine>.<your-tailnet>.ts.net:4545` works from any device on your tailnet. When you open it while signed in as yourself, you get everything. To let a friend in, share the machine with them in the Tailscale admin console, then open a chat, click **Share**, and type their Tailscale login. The **Share** button on Home does the same for the stats page, read only.

Don't point Funnel at that port. Funnel requests don't carry the visitor's identity, so the viewer refuses them there. For people outside your tailnet, use the public link below.

### Public link with a username and password

Not everyone will set up Tailscale. The viewer has a third port, 4547, that only knows usernames and passwords. Put it on the internet with Tailscale Funnel under a path of its own:

```sh
tailscale funnel --bg --https=443 --set-path /viewer http://127.0.0.1:4547
```

That adds `https://<your-machine>.<your-tailnet>.ts.net/viewer/` and leaves anything else you serve on 443 alone. The viewer spots it on its own and shows the link in the **Share** window. To use another port or tunnel, set `publicPath` and `publicUrl` in `config.json`.

To let someone in, click **People** in the top bar. Type a username (say `sam`) and a password, or leave the password empty to get a strong one made for you, and press **Create**. You get the link, username and password ready to copy into a message. Then open their row and pick, chat by chat, **Can view** or **Can chat**, or give them all of a tmux session. The same row lets you set a new password, sign them out everywhere, look at their Home, or delete them along with everything shared with them. You can also type a username straight into a chat's **Share** box.

### New chat

**＋ New chat** in the sidebar starts Claude or Gemini for you, the way you would in a terminal. Pick the agent, the account, the folder and a name for the tmux session, and optionally a first message. The dialog shows the exact commands it will run: a normal `tmux new-session -d -s <name> -c <folder>` (it shows in `tmux ls`, and you can attach to it), then that account's command inside it. Nothing runs anywhere you can't see.

### Fork a chat into a side chat

**Fork** (in a chat's header, or ⋯ on a phone) starts a side chat that already knows everything the chat has said so far. It runs in its own tmux window that you name, and the original chat carries on untouched. Use it to split off a side task, such as drafting one section of a paper, without filling the main chat. It uses Claude Code's `--resume <id> --fork-session`. Anyone you shared a chat with in "can chat" mode can fork it too; the fork is shared with them the same way, and the usual guest rules apply in it. Guests can start up to 8 forks an hour. Gemini chats can't be forked.

### Gemini (Antigravity)

If you also pay for Gemini, the viewer shows Google's [Antigravity CLI](https://antigravity.google/product/antigravity-cli) (`agy`, which replaced Gemini CLI for personal accounts) the same way it shows Claude Code: run `agy` in tmux, yourself or with New chat, and the chat appears, live, with its tools, questions and status line, and you can write to it. Install it with `curl -fsSL https://antigravity.google/cli/install.sh | bash`, sign in once by running `agy`, and list your accounts in `config.json`:

```json
"antigravity": {
  "g": { "label": "Antigravity" },
  "h": { "label": "Antigravity 2", "home": "~/.agy-homes/h" }
}
```

The first account uses your normal sign-in. Each extra account needs a `home`: the viewer makes that folder, links everything in your real home into it except `.gemini`, and that account keeps its sign-in in a file there, so accounts never overwrite each other's login in the Keychain. Start an extra account with `HOME=~/.agy-homes/h AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy` (New chat does this for you).

How it reads Antigravity: every conversation has a readable log at `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`, and a running `agy` holds `presence/<id>.lock`, which is how the viewer knows which tmux window is on which chat. Nothing in Antigravity's settings is changed.

**Move** works across both sides:

- **Gemini → Claude** is the same as a move between Claude accounts. Antigravity closes (`/exit`), the chat is written as a Claude chat file with Gemini's turns and tools in it, and `claude --resume` opens it in the same window.
- **Claude → Gemini** (or between Gemini accounts): Antigravity can't open another app's chat, so the conversation as Claude has it now is saved to a file. That's the summary from Claude's last compaction plus everything since, with tool output. `agy` then starts in tmux with one short message asking it to read that file.

**From a terminal**, `node cli.js move <from> <to> [-l] [-n]` does the same moves for the current folder's latest chat (`-l` to pick one, `-n` to copy without opening), and `node cli.js agy <account> [agy options]` starts Antigravity on an account. Wrap them in shell functions, for example `agy-h() { node ~/claude-viewer/cli.js agy h "$@"; }`. The dashboard and `cli.js` share the conversion code (`agy.js`, `handoff.js`).

Only you can write in Gemini chats. If you share one, the guest gets view only, because `guard.js` can't watch Antigravity.

## Releasing a version

For whoever maintains the repo: every push to GitHub should be a numbered version, so everyone running a copy knows what changed. Add a section at the top of `CHANGELOG.md`, like `## 1.2.0 — Short name (2026-12-24)`, with a line for each change in plain words. Then run

```sh
sh scripts/release.sh 1.2.0
```

It sets the version in `package.json`, commits, tags `v1.2.0`, pushes, and publishes a GitHub release with the same notes (if the `gh` CLI is installed). Use a patch number (1.2.1) for fixes, minor (1.3.0) for new features, and major (2.0.0) when people have to change something they set up.

## How it works

Claude Code writes every conversation to a JSONL file under `<config dir>/projects/`. The server tails those files and turns them into chat bubbles, tool steps and titles. For each running session it finds the tmux pane that owns the Claude process, sends your messages with `tmux paste-buffer`, and reads the pane with `capture-pane` to pick up the spinner, queued messages, status line and any question Claude is asking. Stats come from the same files, crunched in a worker thread and cached, so my 3.8 GB of history took 14 seconds the first time and well under a second after that.

The whole thing is a small Node server, a worker for the stats, and a single HTML page. No dependencies, no build step.

## Security

Out of the box the server listens on 127.0.0.1 only. It checks the Host header so a random website can't reach it through DNS rebinding, and it requires a custom header on every write, so other sites in your browser can't send it requests either.

Remote access goes through a second port that only Tailscale Serve talks to. Tailscale stamps each request with the visitor's login and strips any copy the visitor tries to send, and the viewer uses that login to decide what they can see. Your own login gets full access. Anyone else gets only what you shared with them.

The public port is stricter. It never gives owner rights, ignores Tailscale headers, and lets people in only with a username and password you made, and then only to what you shared with that username. Passwords are random, stored as scrypt hashes, and the sign-in cookie is HttpOnly, Secure and SameSite=Strict, scoped to the viewer's path. After 6 wrong passwords for one username, or 20 from one address, sign-ins stop for 15 minutes. Making a new password ends every sign-in for that username. To turn the public link off, run `tailscale funnel --https=443 --set-path /viewer off`.

Settings and updates are owner-only: guests and the public link can't see your accounts, change them, or start an update. Checking for updates runs `git fetch` against the repo you cloned from, and an update only fast-forwards to what that repo has, so only pull from a repo you trust.

Keep one thing in mind: giving someone **Can chat** on a session means they can ask Claude to do anything that session is allowed to do on your machine, and approve its permission prompts too.

Two things keep your personal stuff out of their reach. Every guest message, including slash commands like `/btw`, carries their name and a line telling Claude that your personal accounts and data are off limits. And `guard.js` is a Claude Code hook that refuses tools like WhatsApp, email, calendar, Drive and your browser whenever the latest message in that chat came from a guest, whatever the message says. Install it with `node scripts/install-guard.js`, and change the list with `guestBlockedTools` in `config.json`. Share chats that run in a project folder you're happy for them to touch, or give **Can view**.

## Caveats

The live parts read Claude Code's terminal screen, and the history reads its chat files. Anthropic can change either one in any release, and when that happens some piece of this will break until someone updates the parser. The chat history is the sturdier half.

This is a personal project. Anthropic didn't make it and doesn't support it.

## License

MIT
