# Token Invaders

![Token Invaders: Claude's text, tool calls and power-ups falling while a ship shoots them down](docs/demo.gif)

A VS Code extension that turns a live Claude Code session into a calm arcade shooter, so you keep watching what the agent does instead of drifting away during long runs.

*An unofficial fan project: not made by, affiliated with or endorsed by Anthropic.*

- The agent's **text** falls from the top as rows of words in reading order, paragraph after paragraph: a new one appears right away, just above the one on screen, and the text speeds up while more is waiting. Lines use the window's width (up to 1100 px) and re-wrap when you resize it, keeping every word's damage. Bash commands also fall as a green `$ command` line.
- Claude's **in-between activity** shows too: a pulsing `✻ Thinking… 4s` in the top-left corner while it works on a reply, then a magenta `✻ Thought for 4s · 1.5k tokens` line falls in before the reply (shootable like any text). The header keeps a running total of output tokens.
- While Claude is **working** (thinking or running a tool) and the board is quiet, magenta italic filler lines (the colour of the thinking indicator) drop in every second in the interface font, each at a random spot across the width: Claude's last sentence (e.g. "Let me run the tests:") repeated until the tool finishes, or, while it thinks, "✻ Thinking for 4s" with the seconds counting up from line to line. They're obstacles like any text.
- A word takes **shots by its length**: 1–3 letters take one, 4–10 letters two, up to 20 three, up to 30 four, and so on. Each hit dims it a little and adds a crack, but it stays readable. A destroyed word bursts apart: its letters fly up, tumble down to the bottom of the screen, bounce, and fade there; and about 1 in 10 also blows up: a red blast a moment later deals one shot of damage to the words right around it, which can set off a cascade.
- **Score = words destroyed.** No health, no combo, no penalties; words that reach the bottom just crumble away.
- **Tool calls** (`Read player.ts`, `$ npm test`, …) drift down as boxed invaders. A box takes **six hits** (it cracks a little with each one; a ball hit counts as three, and a missile's direct hit breaks it). Every box you break drops a **power-up**: half the time the tool's own (below), otherwise a random one; catch it with the ship. Only the mirror ship shows a timer: a ring around it that empties as its time runs out.

  | Shot down | Power-up | Effect |
  | --- | --- | --- |
  | Edit / Write | V Twin shot | two shots, angled about ±10°, for 60 s. Each one caught adds two more shots (4, 6, …), each on its own 60 s timer |
  | Read / Grep / Glob | ⇄ Mirror ship | a lighter ship mirrors yours across the screen and fires too, for 30 s. Each one caught adds another mirror (across the quarters, then eighths), each with its own timer ring |
  | Bash | ● Pong ball | a ball launches from your ship; it breaks words and tool boxes with three shots' worth of damage per hit (most words go in one hit, a box in two), and you keep it alive by bouncing it off your ship. Where it hits the ship sets its angle. Each ball caught adds another ball, and each one lasts until it falls past you |
  | other tools | 🚀 Missiles | your shots become missiles that explode on contact: the word or box they hit is destroyed and the words right around it are cracked, for 60 s |
  | failed result (red) | a random one of the above | |

- Every new message you send to Claude starts a fresh round: all power-ups, balls and falling drops are cleared.
- New text is never skipped: if the agent writes faster than you can play, paragraphs fall faster until the queue catches up.
- When Claude **needs your permission**, the request card crashes onto the screen and everything blows up: screen shake, flash, a shockwave, and every word on screen shatters into flying letters. All text in play or still waiting is cleared, and the request card drops into the middle of the screen, and its impact sets off the blast. It uses Claude Code's own words: the command, "Do you want to proceed?" and **Yes** / **Yes, and don't ask again** / **No**. When Claude asks you a question, its options are the buttons. Your answer goes straight to Claude Code; you can also answer in Claude Code as usual, and the card closes once Claude carries on. The buttons stay disabled for 0.8 s and ignore Space and Enter, so you can't answer by accident while firing. (This needs the hook, see [Permission prompts in live mode](#permission-prompts-in-live-mode).)
- When Claude **finishes**, the game first lets the final message play out (every word shot or reaching the bottom), then shows a card with Claude's final message so you never miss it. It has no buttons: it says it's watching and closes itself as soon as Claude does something.

## Install

Token Invaders is a VS Code extension (it also works in VS Code forks such as Cursor). You need [Claude Code](https://claude.com/claude-code); nothing else.

1. **Get the extension file**, `token-invaders-0.1.0.vsix` (from a release, a friend, or build it yourself: `npm run package` → `dist/`).
2. **Install it:** in VS Code press `Cmd+Shift+P` (`Ctrl+Shift+P` on Windows/Linux), run **Extensions: Install from VSIX…** and pick the file. Or from a terminal: `code --install-extension token-invaders-0.1.0.vsix`
3. **Open the game:** a **Token Invaders** tab appears in the bottom panel (next to Terminal). Or run **Token Invaders: Open in Editor** to play it in an editor tab beside your code. That tab's editor group is locked (lock icon), so the diffs Claude Code opens for file edits go to another group instead of covering the game; run **View: Unlock Editor Group** there if you want it unlocked.
4. **Use Claude Code as usual.** The game follows your most recently active Claude Code session and plays its activity as it happens. ← → or A/D to move; it fires on its own.
5. **Recommended: permission prompts.** The first time the game opens, it offers to show Claude Code's permission prompts and questions in the game so you can answer them there. Click **Set up** (or the **Set up prompts** button in the game's header, shown until it's set up), then **Reload Window** to restart Claude Code. (Later: **Token Invaders: Set Up Claude Code Hook** / **Remove Claude Code Hook**. Uses Node.js if you have it, otherwise VS Code's own runtime.)

To remove it: Extensions view → Token Invaders → **Uninstall**. That also takes the hook out of your Claude Code settings and deletes `~/.token-invaders/` (VS Code finishes this the next time it starts).

Tested on macOS. Linux should work the same way; Windows hasn't been tested yet.

**What it reads:** only the session logs Claude Code keeps under `~/.claude/projects/` (and, with the hook, its small files in `~/.token-invaders/`). Nothing leaves your computer.

### Playing in a browser instead (development)

`node tools/serve.js`, then open http://localhost:8000 (in VS Code: **Simple Browser: Show**). The page picks up your VS Code theme and font from your settings; reload after changing them. For permission prompts in the game, run `npm run hook:setup` once (and `npm run hook:remove` to undo), then restart Claude Code. Claude Code opens a diff in the active editor group for each file edit it asks about; to keep it from covering the Simple Browser tab, click into the game and run **View: Lock Editor Group** (or put the game in its own window: right-click the tab → **Move into New Window**).

## Status: Phase 1, first extension build (0.1.0)

The game runs as a VS Code extension that follows your live Claude Code session (or replays a recorded one). The same page also runs in a browser for development.

It starts in **Live** mode, following the newest Claude Code session in your most recently active project (pick another project from the menu). Only new activity is played, so the board stays empty until Claude does something. **⟲ Last round** replays your last exchange with Claude (from your last message to now); when it ends you can replay it again or go back to live. **Sample** replays the built-in session. It uses your VS Code colour theme, light/dark mode and editor font.

- Auto-fire is always on while there's something to shoot, and pauses while the screen is empty (e.g. Claude is waiting for your next message); holding Space (or the mouse button) fires faster and always works
- Desktop: ← → or A/D to move, P to pause
- Phone: drag to steer

## Layout

```
package.json            extension manifest (panel view + commands)
src/extension.js        VS Code extension: webview + bridge to the log follower
src/claude-logs.js      follows Claude Code's session logs and the hook's events file
src/hook-setup.js       adds/removes that hook in ~/.claude/settings.json (src/uninstall.js on uninstall)
hooks/permission-hook.js  Claude Code PermissionRequest hook: shows prompts in the game, passes answers back
prototype/
  index.html            the game page (uses VS Code's --vscode-* theme variables)
  js/parser.js          Claude Code .jsonl records → game events
  js/session.js         AgentSession (spawn/attention logic) + Replay (virtual clock)
  js/game.js            canvas engine
  js/main.js            wiring and controls (talks to the extension or the dev server)
  js/theme.js           dev only: applies your VS Code theme in a browser
  sample/               made-up session in the real format (generated)
resources/ship.svg      panel icon
tools/serve.js          dev server for playing in a browser
tools/vscode_theme.js   dev only: reads your VS Code theme + font for the browser
tools/make_sample.py    regenerates the sample
test/                   node --test
```

## Roadmap

1. **Phase 0: prove it's fun.** Done: playable against real sessions.
2. **Phase 1: extension.** Done (0.1.0): bottom-panel webview in plain JavaScript, using your VS Code theme.
3. **Phase 2: live log reading.** Done: follows the newest session file as it grows (partial lines, session switches).
4. **Phase 3: attention signals.** Permission prompts and questions, answerable from the game, via a hook the extension sets up: done. Next: run-completion from a `Stop` hook.
5. **Phase 4: polish and ship.** Sound (muted by default), settings, an icon, Marketplace + Open VSX.

## Permission prompts in live mode

Live mode only interrupts the game when Claude Code really asks you something (an approval or a question); auto-approved commands never do. It learns this from a `PermissionRequest` hook, [hooks/permission-hook.js](hooks/permission-hook.js), which also lets you answer from the game.

The extension sets it up for you (**Set up** on first start, or **Token Invaders: Set Up Claude Code Hook**): it copies the script to `~/.token-invaders/permission-hook.js`, a path that survives updates, and adds one entry to `~/.claude/settings.json`, leaving everything else there alone. **Remove Claude Code Hook**, or uninstalling the extension, takes it out again. Restart Claude Code after either.

To set it up by hand instead (e.g. for the browser version), add this to `~/.claude/settings.json` or a project's `.claude/settings.local.json`, with full paths to `node` (`which node`) and the script:

```json
{
  "hooks": {
    "PermissionRequest": [
      { "hooks": [ { "type": "command", "timeout": 600,
        "command": "\"/full/path/to/node\" \"/full/path/to/token-invaders/hooks/permission-hook.js\"" } ] }
    ]
  }
}
```

Set it up in one place only; two copies would show each prompt twice.

How it works:

- Claude Code still asks you as usual. The hook writes the request to `~/.token-invaders/events.jsonl`, which the extension (and the dev server) watch, and the game shows it.
- While the game is open and on **Live** for that project, it says so every second (`~/.token-invaders/alive/`), and the hook waits for your answer from the game (`~/.token-invaders/answers/`) and hands it to Claude Code. Whichever answers first, the game or Claude Code, wins.
- The card stays up until that request is answered, in the game or in Claude Code (or you send Claude a new message); other activity in the log doesn't close it.
- If the game is closed, stopped or following another project, or nobody answers in about 10 minutes, the hook steps aside and you answer in Claude Code only.
- The events file is cleared now and then, so it stays small.

Without the hook, live mode shows no permission card at all.

## Known limits of the heuristics

- Replays of recorded sessions can't know which tool calls waited for approval, so they skip the permission card (the built-in sample keeps its staged one).
- "Done" is guessed from the agent ending on plain text and then going quiet for 5 s.

## Development

```
npm test                     # parser + session tests (node --test)
npm run package              # build dist/token-invaders-<version>.vsix
npm run serve                # play in a browser: http://localhost:8000
python3 tools/make_sample.py # rebuild the sample session
```

## License

[MIT](LICENSE): free to use, copy, modify and share, including in other projects, as long as the copyright notice stays with it.

A game by Pedram Daee (PedNoob).

Token Invaders is an independent project and is not affiliated with, sponsored by or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC, used here only to say what the extension works with.
