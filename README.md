# Claude Viewer

A browser front end for the Claude Code sessions you already run in tmux. You can read them, reply to them, answer Claude's permission prompts with a click, hand a single chat to a friend, and see how much of your plan you've burned this week.

![A chat in Claude Viewer on the glass theme, with Claude mid-task, a /btw side question and a queued message](docs/chat.jpg)

## Why I made this

I spend most of my day in Claude Code. On a normal day that means eight or nine tmux windows, three Claude accounts, and a phone that can't do any of it. The terminal UI is fine for one chat. It gets painful when you want to scroll back through a long session, copy a table out of it, check which account is close to its limit, or let a teammate watch what Claude is doing without giving them SSH into your laptop.

So I put a web page on top of it. Claude Code still runs in tmux like before. The page reads the chat files Claude already writes, and when you type something, it types it into the right tmux pane for you. Close the browser and nothing changes. Attach to the tmux session and you're back in the terminal mid-conversation.

## What it does

**Every chat, every account, one list.** Sessions from all your Claude accounts show up together, sorted into what's running now and what's finished. Pin the ones you care about, drop the rest into groups, rename them, search them.

**Real two-way chat.** Type in the browser, and the message lands in the tmux pane as if you'd typed it there. Multi-line messages arrive as one message. Paste or drag in screenshots and files and Claude gets them the same way it would from the terminal. If Claude is busy, your message queues, and a **Send now** button pushes it in at the next step. If something you send can't get through, it stays on screen with a **Resend** button instead of quietly vanishing.

**You see what Claude is doing right now.** The spinner line, the tool it's running, how long it's been thinking, how many tokens it's written. Markdown renders, code gets highlighted, and tool calls fold into a tidy list you can open when you want the details.

**Questions become buttons.** When Claude asks "Do you want to make this edit?", you get the diff and one button per option. Pick an option and add a note ("no, call it b.txt") the way Tab does in the terminal. Multiple choice questions work too, including multi-select and "type your own answer".

![Claude asking for permission to edit a file, shown as a card with buttons](docs/question.jpg)

**Slash commands, like in the terminal.** Type `/` and you get the commands you used lately, Claude Code's own commands and your skills, filtered as you type. Arrows to move, Tab to pick. Once the message starts with a real command it gets a pill around it, so you know it will run as a command. Pickers and panels that commands open, like `/model`, `/usage` or `/resume`, show up as cards with the keys they need, and `/btw` side questions show their answer in the chat. The viewer won't type into a menu that's open on Claude's screen, so a message can't get swallowed by one.

![Typing / in the message box lists recent commands, built-in commands and skills](docs/slash.jpg)

![A real command gets a pill around it in the message box](docs/slash-pill.jpg)

**Move a chat to another account.** Hit your 5-hour limit on one account? Click Move, pick another account, and the viewer closes Claude in that window, copies the chat over, and resumes it on the new account in the same tmux window. The window shows each account's 5-hour and weekly usage, so you can pick one with room left.

![The Move window showing each account's 5-hour and weekly usage](docs/move.jpg)

**Share one chat, not your whole laptop.** With Tailscale Serve, the viewer gets an HTTPS address on your tailnet. You decide, chat by chat, who can see it and who can type in it. Guests see the chats you shared and nothing else. With **Can chat** they get that chat the way you have it: they can answer Claude's questions and permission prompts, switch the permission mode, run slash commands and rename it. Every message they send is labelled with their name.

**A Home page you can leave open.** It has no text box, so nothing you bump into ends up in a chat. Instead it shows your streak, screen time, hours Claude spent working, prompts, words you typed, lines of code Claude wrote, tokens in and out, and which projects, accounts, tools and models you lean on. If you leave a chat open and walk away, the page goes back to Home after 15 minutes.

![The Home page with streak, totals and daily screen time](docs/home.jpg)

![More of the Home page: a year of activity, hours of the day, projects and accounts](docs/home-charts.jpg)

**Make it yours.** The **Aa** button sets the theme, accent colour, fonts, text size and background. It's saved in your browser, so everyone you share with sets up their own. The default background is a slow gradient that follows Claude: blue while it waits, orange while it works, amber when it needs an answer, and a short green wash when it finishes. It speeds up a little while you type, and Enter sends a ring across the screen. Pick a different palette, slow it down, or turn it off if that's not your thing. The screenshots here use the Live background with the glass panels turned all the way up.

![The Appearance window: themes, accent colours, backgrounds, glass and Live colours](docs/appearance.jpg)

It works on a phone too. The chat list slides in from the left.

## Setup

You need Node 18 or newer, tmux, and Claude Code. I've only run it on macOS; Linux should work but hasn't been tested. Tailscale is optional and only matters for using it from other devices.

```sh
git clone https://github.com/Bhuvan-Arora-1313/claude-viewer.git
cd claude-viewer
node server.js
```

Open http://localhost:4545. There's nothing to install from npm.

The viewer finds `~/.claude` on its own, plus any folder named `~/.claude-account-<name>`, which is a common way to run more than one Claude account side by side (set `CLAUDE_CONFIG_DIR` to that folder when you start `claude`). If your layout is different, copy `config.example.json` to `config.json` and list your accounts:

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

Use Serve. Funnel would put the page on the public internet, and Funnel requests don't carry the visitor's identity, so the viewer refuses them.

## How it works

Claude Code writes every conversation to a JSONL file under `<config dir>/projects/`. The server tails those files and turns them into chat bubbles, tool steps and titles. For each running session it finds the tmux pane that owns the Claude process, sends your messages with `tmux paste-buffer`, and reads the pane with `capture-pane` to pick up the spinner, queued messages, status line and any question Claude is asking. Stats come from the same files, crunched in a worker thread and cached, so my 3.8 GB of history took 14 seconds the first time and well under a second after that.

The whole thing is a small Node server, a worker for the stats, and a single HTML page. No dependencies, no build step.

## Security

Out of the box the server listens on 127.0.0.1 only. It checks the Host header so a random website can't reach it through DNS rebinding, and it requires a custom header on every write, so other sites in your browser can't send it requests either.

Remote access goes through a second port that only Tailscale Serve talks to. Tailscale stamps each request with the visitor's login and strips any copy the visitor tries to send, and the viewer uses that login to decide what they can see. Your own login gets full access. Anyone else gets only what you shared with them.

Keep one thing in mind: giving someone **Can chat** on a session means they can ask Claude to do anything that session is allowed to do on your machine, and approve its permission prompts too.

Two things keep your personal stuff out of their reach. Every guest message, including slash commands like `/btw`, carries their name and a line telling Claude that your personal accounts and data are off limits. And `guard.js` is a Claude Code hook that refuses tools like WhatsApp, email, calendar, Drive and your browser whenever the latest message in that chat came from a guest, whatever the message says. Install it with `node scripts/install-guard.js`, and change the list with `guestBlockedTools` in `config.json`. Share chats that run in a project folder you're happy for them to touch, or give **Can view**.

## Caveats

The live parts read Claude Code's terminal screen, and the history reads its chat files. Anthropic can change either one in any release, and when that happens some piece of this will break until someone updates the parser. The chat history is the sturdier half.

This is a personal project. Anthropic didn't make it and doesn't support it.

## License

MIT
