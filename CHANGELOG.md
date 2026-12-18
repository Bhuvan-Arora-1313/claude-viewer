# Changelog

Every update to Claude Viewer gets a version number and a short name, and this file says what it changed, newest first. The viewer reads it: when the GitHub repo you cloned from has a newer version, the page shows you what's in it and offers to update.

Version numbers are major.minor.patch:

- **patch** (1.1.1): fixes only.
- **minor** (1.2.0): new features. Nothing you set up breaks.
- **major** (2.0.0): something you set up has to change, and the notes say what to do.

## 1.22.0 — Who is in which chat (2026-12-18)

- **Every tab counts.** Each open viewer tab of someone you share with tells the Mac every 15 seconds which chat it has open (or Home), which device and browser it's on, whether the tab is in front or in the background, and whether they're typing. Someone on a laptop and a phone at once shows as both.
- **Home** lists each person's open tabs under their name: "In Adobe · typing… · tablet · Firefox · since 14:02", or "On Home · phone · Chrome · tab in background".
- **The chat list** shows a small round badge with their initials on each chat someone is in. It pulses while they type and fades when their tab is in the background. Hover it for who and on what device.
- **Inside a chat**, the line under its title says who else is there: "Sam here", "Sam typing…".
- A closed tab drops off at once; one left in the background drops off 2½ minutes after its last word. Only you see any of this.

## 1.21.0 — Download the files Claude makes (2026-12-17)

- **A Files button in every chat** lists the files the chat names (in Claude's replies, its tool calls and their output) that are on the Mac, newest first, with size and age, **Open** and **Download**. On a phone it's in the ⋯ menu.
- **File names in Claude's replies become links**, with a small download arrow after each.
- **People you share a chat with can download its files**, so a PDF Claude makes in someone's chat is theirs to keep. A guest gets only files created or changed since the chat began, and never: hidden files or folders (`.ssh`, `.env`, `.claude`…), names that look like secrets, configs, histories, backups or databases, `~/Library`, or the viewer's and LocalFlow's own folders. What people type in the chat doesn't count as naming a file; only Claude's side does.
- Files are served so they can't run as a page on the viewer (no scripts; anything but a PDF opens in a sandbox; web pages and SVGs come as text). Audio and video can be scrubbed.
- **Your Home shows each download:** who took which file from which chat.

## 1.20.3 — A resting thumb is not a hold (2026-12-15)

- **A hold needs half a second** of Space being held down (was a third of a second), so resting a thumb on Space while you think is much less likely to start dictation.
- **If it does start and nothing is said**, it closes without a message and the space you meant to type goes back in.
- On keyboards that report a held key as fresh presses (Firefox on Android), a press of about half a second no longer types two spaces.
- The Mac's log now notes which device, browser and trigger (hold, double-tap, mic, shortcut) each dictation came from, so an accidental start can be traced.

## 1.20.2 — Hold Space stays out of your typing (2026-12-15)

- **A space is typed the moment you press it**, as it always was. It used to wait until you let go, which felt laggy and could land out of order in fast typing.
- **Only a real hold starts dictation:** the keyboard has to be repeating Space (it only does while the key is physically down). A pause after a space, a slow press, or a keyboard that loses the release (Firefox on Android does) can no longer start it. When it does start, the space the press typed is taken back.
- **Double-tap needs two quick Spaces in a row:** any other key in between, or a slow first press, and it's just typing.
- If a release is lost during a hold, the next press of Space finishes the dictation.

## 1.20.1 — The mode arrows on every browser (2026-12-14)

- The two arrows before "auto mode on" (and the other modes) are now drawn instead of typed as the ⏵ character. Firefox on Android has no font with that character and showed two empty boxes.

## 1.20.0 — Hold to talk on tablets and phones (2026-12-14)

- **Hold Space works with a keyboard attached to a tablet or phone.** The page recognises a physical keyboard by its key codes (an on-screen keyboard has none and never says when Space is held), so hold, double-tap to lock and tap to finish all work as on a computer, from the very first key. With a keyboard attached, Enter sends on narrow screens too.
- **Hold the mic button to talk.** Press and hold it, let go to finish; a quick tap still starts and a second tap finishes. This is the way to hold-to-talk with only the on-screen keyboard.
- **Dictation settings are kept per kind of device**, with the rest of your look: hold-Space on or off and your shortcut are remembered separately for your computer, tablets and phones.
- For now, on tablets and phones, the owner's first few Space presses after a load are noted in the Mac's log, to fix any keyboard that reports keys differently.

## 1.19.0 — Each kind of device keeps its own look (2026-12-14)

- **Your computer, tablet and phone no longer share fonts and sizes.** Appearance used to follow your login to every device, so making the text bigger on a tablet made it bigger on your laptop too. Now it's kept per kind of device: **computer**, **tablet** and **phone**. Change the font on your tablet and only your tablets get it; devices of the same kind still share (a new phone starts with your phone look).
- **Favourite scenes and Your mix still follow you everywhere.** Everything else under **Aa** (theme, accent, background, dim, blur, glass, fonts, text size, line spacing, chat width…) is per kind of device.
- The first time each kind of device opens this version it keeps the look it has now, so nothing jumps.
- A tablet that asks for the desktop site still counts as a tablet.

## 1.18.2 — The last 5 recordings per person (2026-12-14)

- **Dictation recordings are kept like LocalFlow's own:** the Mac keeps each person's **last 5** recordings with their text, and deletes older ones as new ones come in. There's no time limit any more. The browser keeps up to 5 recordings that didn't make it into the message box. **Discard** in the bar deletes the Mac's copy too.

## 1.18.1 — An hour at most (2026-12-14)

- A dictation that didn't make it into the message box is now kept in the browser for **an hour** (was a day), the same as the Mac's copy. Recovery is meant for right away, and nothing from a dictation is stored longer than that anywhere.

## 1.18.0 — Dictations can't get lost (2026-12-14)

- **Saved while you talk.** Every recording is written to the browser's own storage half a second at a time, and stays there until its text is in the message box. Closing the tab, reloading, a crash or the connection dropping in the middle loses nothing.
- **A recovery bar above the message box** lists any dictation that didn't make it (the page closed while recording or sending, transcribing failed, or you cancelled one longer than 15 seconds): **Transcribe** (or **Get the text**), **Save audio** to download the recording, or **Discard**. It's kept on that device for an hour.
- **Transcribing runs as a job on the Mac.** The recording is uploaded and saved first, then the page checks on it every second, so a slow or dropped connection doesn't cut a long transcription short, and a retry after LocalFlow was down runs on the Mac's copy without uploading again. The Mac deletes its copy as soon as the text is in your box, and anything never collected after an hour.
- **Up to 30 minutes in one go** (was 5). Long recordings are transcribed in pieces of up to a minute, cut at a pause, and the island counts them ("Transcribing… 4 of 12"). In tests a 6-minute recording took about 8 seconds and a 27-minute one about 35.
- **Two people dictating at once** queue for the speech model, one piece at a time, so a short dictation slips in between the pieces of a long one. Live previews are skipped while it's busy, so other people can't keep the Mac working hard.
- **Other people's dictations stay out of your LocalFlow** history and word counts (this needs the matching LocalFlow change, which reads an `X-LocalFlow-Quiet` header).
- If the microphone disconnects mid-recording, what was recorded is transcribed.

## 1.17.1 — Hold Space is on by default (2026-12-14)

- **Hold Space to dictate is now on for everyone** unless they turn it off under **Aa → Dictation shortcut**. With it off, ⌥⇧D / Alt+Shift+D works instead.

## 1.17.0 — Hold Space to dictate (2026-12-14)

- **A new option under Aa → Dictation shortcut: "Hold Space to dictate instead".** With it on, in the message box:
  - **Hold Space** to talk; let go and the text goes in the box.
  - **Double-tap Space** to keep listening hands-free; **tap Space** again to finish.
  - **A quick tap still types a space.** If you're typing fast and press the next letter before letting go of Space, the space is typed at once, in the right place.
  - Esc cancels, as before. The island says "Release Space to finish" or "Space to finish".
- With it on, Space takes the place of the ⌥⇧D / Alt+Shift+D shortcut. It's saved on each device. It works with a physical keyboard; on a phone's on-screen keyboard Space types as usual.

## 1.16.0 — A keyboard shortcut for dictation (2026-12-14)

- **Dictate from the keyboard.** **⌥⇧D** (Option+Shift+D) on a Mac, **Alt+Shift+D** on Windows and Linux: press it to start talking, and again to put the text in the box. Esc cancels. It works while you're typing in the message box.
- **Hover the mic** to see "Dictate" with the shortcut, written the way your computer writes it.
- **Change it under Aa → Dictation shortcut.** Click the shortcut, then press the keys you want (with Ctrl, Alt/Option or ⌘/Win, or a function key on its own). **Default** brings back ⌥⇧D / Alt+Shift+D, and **Off** turns it off. It's saved on each device, so a Mac and a Windows PC can each have their own.

## 1.15.2 — Dictation picks a real microphone (2026-12-14)

- **No more silent recordings from a virtual microphone.** Macs often have virtual audio devices (BlackHole, Camo, Microsoft Teams, Zoom…) that record silence when their app isn't feeding them, and the browser could pick one of those. Dictation now skips them when there's a real microphone.
- **The island shows which microphone is listening.** Tap its name to switch to the next one; your choice is remembered on that device. If no sound arrives for 2 seconds, it turns amber and says so.
- **The level meter starts reliably.** Its audio is set up the moment you click, so browsers don't hold it back.
- The Mac's log notes each dictation's length and loudness, which helps tell a silent microphone from a speech-model problem.

## 1.15.1 — "All scenes" (2026-12-14)

- On devices that show pictures instead of videos (your other devices, and everyone you share with), the shuffle choice is called **All scenes** instead of "All videos".

## 1.15.0 — Scenery for everyone you share with (2026-12-14)

- **People you share with can use your scenes as their background.** Under **Aa**, anyone signed in (password logins and Tailscale people) now sees every scene and the shuffle bundles, and can pick one, shuffle them or favourite them, like on your own other devices. They get each scene's high-quality picture, which changes every 3 minutes in a shuffle. The videos themselves are still only for you; their files can't be downloaded by anyone else.
- **It doesn't slow down opening a chat.** For them the pictures start loading only after the first chat (or Home) is on screen, and their browser keeps each picture for a week.

## 1.14.0 — Voice dictation with LocalFlow (2026-12-14)

- **A mic button beside attach.** Click it and talk; your speech is turned into text by LocalFlow on the Mac, with the speech model it already has loaded (Parakeet), and lands in the message box where your cursor was. Nothing is sent until you press Send, so you can fix it first. It works from any device you open the viewer on, for you and for people you've shared a chat with (only in chats they can write in).
- **An island while you talk**, like LocalFlow's own: a live level meter, the time, and a rough live preview of your words. ✓ or Enter puts the text in the box; × or Esc throws it away. A recording stops by itself after 5 minutes.
- **How it works:** the browser records compressed audio (about 4 KB a second, so it's fine over the public link), the viewer turns it into what LocalFlow expects with ffmpeg, and hands it to LocalFlow's remote-dictation server on the Mac. LocalFlow's pairing token never leaves the Mac. Whether the text gets LocalFlow's AI cleanup follows the switch in LocalFlow's menu.
- **Needs:** LocalFlow with remote dictation turned on (`remote_enabled` and a `remote_token` in its config.json), Tailscale, and ffmpeg. The viewer looks for LocalFlow in `~/localflow`; set `"localflow": "/path/to/it"` in config.json if it lives elsewhere. Without these the mic button doesn't show.

## 1.13.1 — Enter sends once (2026-12-14)

- **Pressing Enter again no longer sends your message twice.** The message box used to empty only after the Mac had typed your message into Claude, which can take a second or two, so another Enter in that time sent it again. Now the box empties as soon as you press Enter and further presses do nothing until the send is done. If sending fails, your text, attachments and quotes come back.

## 1.13.0 — See who's using your viewer (2026-12-14)

- **People on Home.** Your Home page has a "People using your viewer" card, which only you see. It lists everyone you've shared with, each with a green dot when they're online now and the chat they have open, or when they were last seen and in which chat. Password logins also show how many devices are signed in. "Stats" opens their own Home numbers. It updates every 10 seconds.
- **Recent activity.** Under the people, a log of sign-ins (with the address they came from), failed sign-ins, sign-outs, new password logins, chats opened and messages sent. It keeps the last 500 events, from this version on, in `data/activity.json` on your Mac.

## 1.12.3 — Chats open sooner over the public link (2026-12-14)

- **The chat starts loading straight away.** Opening or reloading a chat's link used to wait for sign-in and the chat list to finish before the chat itself was asked for. Over the public link each of those can take a second or more, so they now all start together.
- **A reload doesn't download the page again.** The browser asks whether the page changed and gets a 0-byte "no" when it hasn't (it was 117 KB each time).
- **A smaller first part of a long chat.** On another computer a chat opens with its last 200 messages (120 on a phone) instead of 500 (300). "Show earlier messages" is still at the top. For a very long chat that is about 113 KB instead of 227 KB.

## 1.12.2 — Faster to open from another device (2026-12-14)

- **Pages and chats are compressed over Tailscale.** The page and the chat data are sent gzipped to other devices, so they are 3–4 times smaller: the page goes from 415 KB to 117 KB. On the Mac itself nothing changes.
- **A long chat opens with less of it.** On another computer a chat now opens with its last 500 messages (300 on a phone) instead of 1,500 (600). "Show earlier messages" and "Show the whole chat" are still at the top. For a very long chat, the first load drops from about 2.4 MB to about 0.36 MB, so on a slow connection the chat shows in a second or two instead of 10 or more.

## 1.12.1 — Easier on the battery (2026-12-12)

- **The page rests when you aren't using it.** After 30 seconds without mouse, keyboard or touch, or when another app is in front, looping animations hold still: the pulsing "working" dot, Sunny's idle moves and the like. Any input starts them again. Even one small animation made Chrome redraw the frosted glass many times a second; in a test, an idle viewer went from about 85% of a CPU core to about 5%. New messages still appear while it rests.

## 1.12.0 — Archive chats (2026-12-11)

- **Archive a chat to file it away.** Use ⋯ on a chat in the list and choose Archive, or drag it onto Archived. On a phone, ⋯ in the chat has "Archive this chat". It leaves the list and goes into a folded **Archived** section at the bottom. Tap Archived to open it, and Unarchive in the same menu brings a chat back. Pinning a chat or putting it in a group also brings it back. Search still finds archived chats. Archiving only tidies your list: the chat isn't deleted or stopped, anyone you shared it with still sees it, and a running chat shows "running" next to Archived.
- **Fix:** "Pin to top" in a chat's ⋯ menu now pins it. It was calling the code that pins a message inside a chat, so only dragging onto Pinned worked.

## 1.11.0 — Sunny screams when shaken (2026-12-10)

- **Shake Sunny and it screams its head off.** Drag it back and forth: its eyes go huge with pinprick pupils, its mouth opens wide, tears stream down its face and it shakes ("AAAAAAAAAAAAAAAH!!", "PUT ME DOWN!! AAAAAH!!"). A trail of A's pours out of its mouth and hangs in the air along the path you shake it, tumbling and fading.
- **Then it's dizzy.** After a hard shake it goes dizzy once you stop. A short shake just ends the scream.

## 1.10.2 — Shorter smoke, one blast at a time (2026-12-10)

- The mushroom cloud clears in about 3 seconds instead of 5.
- Tapping non-stop no longer causes a second explosion. Taps during the blast don't count. Watering now needs a triple tap on its own (with a pause before it), so three taps in the middle of a long burst no longer heal Sunny and line up the next explosion.

## 1.10.1 — Sunny keeps it clean (2026-12-10)

- Sunny no longer swears, not even censored: the surrounding words made the hidden ones easy to guess. When you wreck its PC it's furious in its own voice instead ("MY SCREEN!!", "That was a $2,000 monitor!!", "sudo rm -rf YOU 😡").

## 1.10.0 — Sunny fixes its PC, and a real mushroom cloud (2026-12-10)

- **Sunny repairs a damaged PC.** Once it calms down after you hit the PC (and if the PC hasn't blown up), Sunny turns back to it and fixes it a level at a time, muttering as it goes. It bangs away with a wrench, sparks fly, the smoke stops and the cracks get duct-taped, then it turns the PC off and on again until the screen comes back ("IT'S ALIVE!"). The duct tape stays on as a scar until the PC blows up or you water Sunny. Hit the PC mid-repair and Sunny loses it all over again ("I WAS FIXING IT…").
- **A realistic mushroom cloud.** Explosions now grow a proper mushroom cloud. A white-hot fireball rises and pulls up a stem that glows at its base. The cap rolls out in billowing, lit smoke, glowing orange underneath and cooling to grey-brown. A condensation ring flashes round the stem, dust rolls out along the ground, and the cloud drifts up and away. The cartoon "KA-BOOM!" and flying debris stay on top.
- **Swearing is properly censored.** Sunny's outbursts are now plain symbols (like `@#%&!`) with no first letters or giveaway lengths.

## 1.9.0 — Sunny's PC (2026-12-10)

- **A real PC.** While Claude writes code, Sunny sits at a big monitor with a code editor on it: colourful lines scroll as it types and a cursor blinks.
- **Its back to you.** Sunny turns round to face the screen while it codes. Tap Sunny and it spins back round, irritated, then returns to the screen.
- **Don't touch the PC.** The first tap on the monitor kills the screen and Sunny loses it, turning red and swearing (starred out). More taps crack the screen, throw sparks and make it smoke. The fourth blows the PC up and sets Sunny on fire; it screams and ends up burnt. Leave the PC alone for 30 seconds and it reboots instead. A triple tap (watering) brings back Sunny and a new PC.
- **Cartoon explosions.** The mushroom cloud is gone. Explosions are now a cartoon blast: a jagged burst with thick outlines that flickers, a KA-BOOM!, impact lines, outlined smoke puffs and flying debris.

## 1.8.0 — Moving scenes on the phone (2026-12-10)

- **The video wallpapers now move on a phone too.** Before, a phone only ever showed a still picture of each scene. Each scene now also has a phone copy: a 40-second portrait loop of about 10 MB that loops seamlessly. A phone shows the scene's picture straight away, downloads the loop in the background, and then fades into the moving scene. It plays from the phone's memory, so slow Wi-Fi can't make it stutter.
- No download while the scene is paused, while Data Saver is on, or on wider screens such as a tablet (those keep the pictures). Scenes without a phone copy yet stay as pictures.
- For the owner: make the phone copies with ffmpeg into `data/videos/mobile/<id>.mp4` (portrait 810×1080 H.264, about 2 Mbit/s). The Background list picks them up by itself.

## 1.7.0 — The phone looks like the laptop (2026-12-10)

- **Same design as the laptop.** With Liquid glass on, a phone now shows the list, Home and each chat as one rounded glass panel floating over the scene, with the same lit rim and shadow as the laptop's panels. Chats in the list are flat rows again (only the open one is lit), so the list stops looking like a stack of boxes.
- **Lighter type and bars.** List rows, the big title and the search box are a size closer to the laptop. The tab bar is a slimmer glass capsule. The chat's header and message box use the laptop's glass instead of heavy floating pills.
- **Smoother.** Going between the list and a chat is a short iOS-style glide. Rows no longer each blur the scene behind them, so scrolling the list does much less work.

## 1.6.0 — Sunny's box (2026-12-10)

- **A box to put Sunny in.** A small cardboard box sits in a corner: bottom right on a wide screen, bottom left just above the bars on a phone. It stays faint until you need it.
- **Packing it away:** drag Sunny onto the box, or hold Sunny down; it waves and shrinks into the box. The closed box shows a petal peeking out.
- **Bringing it back:** tap the box and Sunny springs back out to its spot. The box remembers, across reloads and devices.
- Holding Sunny down now packs it into the box instead of switching it off. Appearance → Sunny still turns Sunny and its box off altogether.

## 1.5.0 — Glass phone, kaboom (2026-12-10)

- **Liquid glass on phones.** With a background and Liquid glass on, the phone gets a floating glass tab bar, a glass message box, round glass buttons in a chat's header, chats on panes of glass, and frosted-glass sheets.
- **Several wallpapers that take turns.** At the top of Background there's now **One wallpaper** / **Several, taking turns**. In Several, tap scenes to tick them; the ticked ones take turns (on a phone or tablet a new picture every 3 minutes, on the Mac a new clip after each one). This is the same "Your mix" as before, now easy to find.
- **Sunny can blow up.** Keep tapping it past red rage (about ten quick taps) and it goes off in a mushroom cloud, then sits there burnt brown and smoking, even after a reload.
- **Water it.** A quick triple tap brings out a watering can. A burnt Sunny turns back to yellow as it drinks; a healthy one just enjoys it.

## 1.4.0 — Sunny at work (2026-12-10)

- **Flat colours.** Sunny is drawn in flat tones, with no gradients, glow or blush.
- **Props for what Claude is doing:**
  - **A PC bigger than Sunny** when Claude is editing files or running commands. Sunny peeks over the monitor with its glasses on, the screen lights its face, and code symbols float up. Poke it then and it snaps at you; poke again and it turns red.
  - **Books** when Claude is searching the web or reading pages, like a literature survey: an open book, with a stack beside the pot.
  - **A chalkboard** for about 20 seconds after Claude finishes a long, structured explanation, with a pointer in its leaf.

## 1.3.0 — Sunny grows up (2026-12-10)

- **A new look.** Brighter yellow pointed petals and big cartoon eyes with pupils that follow your pointer and catch the light. Lids slant to glare or plead, and open mouths have a tongue and teeth.
- **A personality.** Sunny is now a cheerful software nerd. It has several lines for every mood, nerd glasses and dev jokes when idle, headphones when Claude is deep in long work, and shades when a fix lands. It says hello by the time of day, and welcome back after 20 minutes away.
- **Touch it.**
  - Tap for a boop; tap twice for a twirl.
  - Keep poking and it gets annoyed, then turns red with rage (and sulks after).
  - Stroke its head gently with the mouse or a finger and it purrs, then falls asleep. A tap wakes it.
  - Shake it while dragging and it gets dizzy.
  - Hold it down and it waves goodbye and goes away; Appearance (Look on a phone) → Sunny brings it back.
- **Beside the Send button.** On a wide screen Sunny stands next to the message box and moves with it. Drag it elsewhere and it stays there; drag it back next to the box and it docks again. At Home and on phones it keeps its own spot.
- On a phone, a finger on Sunny's head strokes it, and you drag it by the stem.

## 1.2.0 — Side chats (2026-12-10)

- **Fork a chat.** A new **Fork** button (in the ⋯ menu on a phone) starts a side chat that begins with everything the chat has said so far, in its own tmux window that you name. The original chat carries on untouched. Good for splitting off a side task, such as drafting one section of a paper.
- People you share a chat with in "can chat" mode can fork it too. Their fork is shared with them automatically, with the same guest rules, up to 8 forks an hour.
- A fork shows the conversation it copied straight away, under its own title ("name · fork of …"), even before its first message.

## 1.1.1 — Long chats on phones (2026-12-10)

- **Long chats open on phones again.** A phone or another device now gets just the recent part of a chat (about 600 items on a phone, 1,500 on a laptop), starting at one of your prompts, instead of the whole history at once. A long chat had grown to 20 MB, which phone browsers gave up on, especially over mobile data. **Show earlier messages** at the top brings in the part before, and **Show the whole chat** loads all of it. Jumping to a pinned message that isn't loaded yet loads the rest first. Your own Mac still loads everything, so the browser's find searches the whole chat.
- On a phone, the text box no longer says "Enter to send", since Enter starts a new line there and the arrow sends.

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
