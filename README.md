# Token Invaders

[![VS Marketplace version](https://img.shields.io/visual-studio-marketplace/v/pednoob.token-invaders?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=pednoob.token-invaders) [![VS Marketplace installs](https://img.shields.io/visual-studio-marketplace/i/pednoob.token-invaders)](https://marketplace.visualstudio.com/items?itemName=pednoob.token-invaders) [![Open VSX version](https://img.shields.io/open-vsx/v/pednoob/token-invaders)](https://open-vsx.org/extension/pednoob/token-invaders) [![Open VSX downloads](https://img.shields.io/open-vsx/dt/pednoob/token-invaders)](https://open-vsx.org/extension/pednoob/token-invaders) [![itch.io](https://img.shields.io/badge/itch.io-Token%20Invaders-fa5c5c?logo=itchdotio&logoColor=white)](https://pednoob.itch.io/token-invaders)

![Token Invaders: Claude's text, tool calls and power-ups falling while a ship shoots them down](docs/demo.gif)

A VS Code extension that turns your live Claude Code session into an arcade shooter, so you keep watching what the agent does during long runs.

*An unofficial fan project: not made by, affiliated with or endorsed by Anthropic.*

<img src="docs/screenshot.png" width="560" alt="Token Invaders in VS Code, next to the Claude Code panel: the same commands fall in the game as boxes and text">

## How it plays

- Claude's **text** falls as rows of words in reading order. Longer words take more shots. **Score = words destroyed**; there's no health and no way to lose.
- **Tool calls** (`Read player.ts`, `$ npm test`, …) fall as boxes. Break one for a random **power-up**:

  | Power-up | Effect |
  | --- | --- |
  | **Twin shot** | extra angled shots for 15 s |
  | **Mirror ship** | a second ship that fires too, for 10 s |
  | **Pong ball** | smashes words and boxes with a small blast on every hit; keep it bouncing off your ship |
  | **Missiles** | explode on contact, for 5 s (your ship flashes) |

- When Claude **asks for permission** or asks a question, the screen clears and a card shows it in Claude Code's own words. Answer in the game or in Claude Code; whichever comes first wins.
- When Claude **finishes**, a green note says so right away, and its final message stops halfway down and waits for you to read and shoot it. Send Claude a new message and whatever is left of the last reply breaks apart at once.
- ← → or A/D to move. It fires on its own; hold Space to fire faster. P pauses.
- **⟲ Last round** replays your last exchange; **Sample** plays a built-in session.

## Install

You need VS Code (or a fork such as Cursor or VSCodium) and [Claude Code](https://claude.com/claude-code).

It works only with Claude Code, in the terminal or its VS Code extension. Other assistants, such as GitHub Copilot or Cursor's agent, aren't supported, even with a Claude model: the game reads Claude Code's own session logs.

1. Install the extension: open the **Extensions** view (the squares icon on the left, or ⇧⌘X / Ctrl+Shift+X), search for **Token Invaders** and click **Install**. It's on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=pednoob.token-invaders) for VS Code, and on [Open VSX](https://open-vsx.org/extension/pednoob/token-invaders) for Cursor, VSCodium, Windsurf and other forks. Each [release](https://github.com/PedNoob/token-invaders/releases/latest) also has the `.vsix` file, for **Extensions: Install from VSIX…**.
2. Click **🚀 Token Invaders** in the status bar, or run **Token Invaders: Open**. The game opens in an editor tab of its own.
3. When it offers to show Claude Code's prompts in the game, click **Set up**, then **Reload Window**. You can also use the **Set up prompts** button in the game's header.
4. Use Claude Code as usual. The game follows your most recently active session.

**Privacy:** it only reads Claude Code's logs in `~/.claude/projects/` and its own files in `~/.token-invaders/`. Nothing leaves your computer.

**Uninstalling** removes the hook from your Claude Code settings and deletes `~/.token-invaders/`.

Tested on macOS. Linux should work; Windows hasn't been tested yet.

## Permission prompts

The game learns about prompts from a Claude Code `PermissionRequest` hook, [hooks/permission-hook.js](hooks/permission-hook.js). **Set up** copies it to `~/.token-invaders/` and adds one entry to `~/.claude/settings.json`, leaving everything else there alone. **Token Invaders: Remove Claude Code Hook** takes it out. Restart Claude Code after either.

Claude Code still shows its own prompt while the game shows the card. If the game is closed or following another project, the hook steps aside.

To set it up by hand, add this to `~/.claude/settings.json`, using full paths:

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

**Tip:** the game's editor group is locked, so the diffs Claude Code opens go to another group instead of covering the game. It comes back after a window reload.

## Development

```
npm test                     # tests
npm run serve                # play in a browser: http://localhost:8000
npm run hook:setup           # set up the hook without VS Code (hook:remove to undo)
npm run package              # build dist/token-invaders-<version>.vsix
python3 tools/make_sample.py # rebuild the sample session
node tools/demo/make_demo.js # re-record docs/demo.gif (macOS + Google Chrome; --mp4 out.mp4 adds a video)
```

The game itself is in `prototype/` (plain JavaScript and a canvas); the extension is in `src/`.

## License

[MIT](LICENSE). A game by Pedram Daee (PedNoob).

Claude and Claude Code are trademarks of Anthropic, PBC, used here only to say what the extension works with.
