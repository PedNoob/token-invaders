/*
 * Token Invaders — VS Code extension.
 *
 * Shows the game (prototype/) in a webview in an editor tab of its own, locked
 * group ("Token Invaders: Open", or the status bar button). The extension host
 * follows Claude Code's session logs (src/claude-logs.js) and forwards them to
 * the webview, which plays them. VS Code supplies the theme colours and fonts
 * to the webview as --vscode-* CSS variables, which the game already uses.
 */
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logs = require('./claude-logs');
const hooks = require('./hook-setup');

const PANEL_TYPE = 'tokenInvaders.editor';
// Game scripts, in load order. (The dev-only theme scripts aren't needed here.)
const SCRIPTS = ['sample/sample-session.js', 'js/parser.js', 'js/session.js', 'js/game.js', 'js/main.js'];

function activate(context) {
  logs.trimEventsFile();
  checkHook(context);
  const media = vscode.Uri.joinPath(context.extensionUri, 'prototype');
  const panelOptions = { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] };

  // Wires the game tab's webview to the game and the log follower.
  function attach(webview, onDispose) {
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    webview.html = buildHtml(webview, media);
    let stop = null, streamId = null;
    const closeStream = () => { if (stop) stop(); stop = null; streamId = null; };
    const sub = webview.onDidReceiveMessage(msg => {
      if (msg.type === 'projects') {
        webview.postMessage({ type: 'projects', projects: logs.listProjects() });
      } else if (msg.type === 'open') {
        closeStream();
        streamId = msg.id;
        const id = msg.id;
        stop = logs.follow(msg.project, (type, data) => webview.postMessage({ type: 'stream', stream: id, event: type, data }));
      } else if (msg.type === 'close' && msg.id === streamId) {
        closeStream();
      } else if (msg.type === 'hookStatus') {
        webview.postMessage({ type: 'hook', status: hookStatus() });
      } else if (msg.type === 'setupHook') {
        setupHook();
      } else if (msg.type === 'alive') {
        logs.heartbeat(msg.project);
      } else if (msg.type === 'answer') {
        logs.answer(msg.id, msg.answer);
      }
    });
    views.add(webview);
    onDispose(() => { closeStream(); sub.dispose(); views.delete(webview); });
  }

  // The one game tab (null while closed).
  let game = null;
  function adopt(panel) {
    game = panel;
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'resources', 'ship.svg');
    attach(panel.webview, fn => panel.onDidDispose(() => { if (game === panel) game = null; fn(); }));
  }

  // A status bar button, so the game is one click away.
  const button = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  button.text = '$(rocket) Token Invaders';
  button.tooltip = 'Open Token Invaders';
  button.command = 'tokenInvaders.open';
  button.show();

  context.subscriptions.push(
    button,

    // Opens the game in an editor tab of its own group, locked; if it's
    // already open, shows it.
    vscode.commands.registerCommand('tokenInvaders.open', async () => {
      if (game) return game.reveal(game.viewColumn);
      const prev = vscode.window.activeTextEditor;
      const groups = vscode.window.tabGroups.all;
      // A column past the last one makes a new group (column 1 if nothing is open).
      const column = groups.some(g => g.tabs.length) ? Math.max(...groups.map(g => g.viewColumn)) + 1 : vscode.ViewColumn.One;
      const panel = vscode.window.createWebviewPanel(PANEL_TYPE, 'Token Invaders',
        { viewColumn: column, preserveFocus: false }, panelOptions);
      adopt(panel);
      await lockGameGroup(panel, prev);
    }),

    // After a reload, VS Code brings the game tab back (in its locked group).
    vscode.window.registerWebviewPanelSerializer(PANEL_TYPE, {
      async deserializeWebviewPanel(panel) {
        if (game) return panel.dispose();
        adopt(panel);
      },
    }),

    vscode.commands.registerCommand('tokenInvaders.setupHook', () => setupHook()),
    vscode.commands.registerCommand('tokenInvaders.removeHook', () => {
      const changed = hooks.uninstall();
      broadcastHook();
      vscode.window.showInformationMessage(changed
        ? 'Token Invaders: removed the hook from Claude Code’s settings. Restart Claude Code to finish.'
        : 'Token Invaders: the hook wasn’t set up.');
    }),
  );
}

// Lock the game's editor group, so other editors (like the diffs Claude Code
// opens for file edits) open elsewhere instead of covering the game. Only when
// the game is alone in its group, so your own tabs are never locked (it opens
// in a new group, so it normally is). Then hand focus back to the editor you
// were in.
async function lockGameGroup(panel, prev) {
  try {
    const group = vscode.window.tabGroups.all.find(g => g.viewColumn === panel.viewColumn);
    if (group && group.tabs.length === 1 && group.isActive) {
      await vscode.commands.executeCommand('workbench.action.lockEditorGroup');
    }
  } catch (_) {}
  if (prev) {
    try { await vscode.window.showTextDocument(prev.document, { viewColumn: prev.viewColumn, preserveFocus: false }); } catch (_) {}
  }
}

// ---------- Claude Code hook (see src/hook-setup.js) ----------

const ASKED = 'tokenInvaders.hookOffered';
const views = new Set(); // open game webviews, told when the hook is set up or removed

// Claude Code keeps its settings in ~/.claude: no folder, no Claude Code yet.
const claudeInstalled = () => fs.existsSync(path.dirname(hooks.settingsPath()));

// 'installed', 'outdated', 'missing', or 'no-claude' (Claude Code isn't
// installed, so there's nothing to set up yet).
function hookStatus() {
  if (!claudeInstalled()) return 'no-claude';
  try { return hooks.status(); } catch (_) { return 'missing'; }
}

// The game shows a "Set up prompts" button while the hook isn't set up.
function broadcastHook() {
  const status = hookStatus();
  for (const w of views) w.postMessage({ type: 'hook', status });
}

// On start: keep an installed hook current; otherwise offer it once. Without
// Claude Code there's nothing to offer yet: wait until it's installed.
function checkHook(context) {
  if (!claudeInstalled()) {
    const timer = setInterval(() => {
      if (!claudeInstalled()) return;
      clearInterval(timer);
      broadcastHook();
      checkHook(context);
    }, 5000);
    context.subscriptions.push({ dispose: () => clearInterval(timer) });
    return;
  }
  try {
    const st = hooks.status();
    if (st === 'installed') return hooks.installScript();
    if (st === 'outdated') return setupHook({ quiet: true });
    if (context.globalState.get(ASKED)) return;
    vscode.window.showInformationMessage(
      'Token Invaders: show Claude Code’s permission prompts and questions in the game, and answer them there? ' +
      'This adds a hook to your Claude Code settings (~/.claude/settings.json). Claude Code still asks you as usual.',
      'Set up', 'Not now',
    ).then(choice => {
      // Remembered only once you pick one; if it was missed (closed, or the
      // window reloaded), it's offered again next time.
      if (choice) context.globalState.update(ASKED, true);
      if (choice === 'Set up') setupHook();
    });
  } catch (_) {}
}

async function setupHook({ quiet = false } = {}) {
  // Node.js if you have it, else VS Code's own runtime.
  const node = (await hooks.findNode()) || (await hooks.electronRunner(process.execPath));
  if (!node) {
    vscode.window.showWarningMessage('Token Invaders: couldn’t find a way to run the hook. ' +
      'Install Node.js (nodejs.org), then run “Token Invaders: Set Up Claude Code Hook”.');
    return;
  }
  try {
    hooks.install(node);
  } catch (e) {
    vscode.window.showErrorMessage(`Token Invaders: couldn’t update ${hooks.settingsPath()} (${e.message}). Nothing was changed.`);
    return;
  }
  broadcastHook();
  if (!quiet) {
    // Claude Code reads its hooks when it starts; reloading the window restarts it.
    vscode.window.showInformationMessage(
      'Token Invaders: prompts are set up. Claude Code picks them up after a restart: reload the window now?',
      'Reload Window', 'Later',
    ).then(choice => { if (choice === 'Reload Window') vscode.commands.executeCommand('workbench.action.reloadWindow'); });
  }
}

// prototype/index.html, with webview-safe script URLs, a content security
// policy, and the bridge (window.TI_HOST) the game uses to reach the extension.
function buildHtml(webview, media) {
  const nonce = crypto.randomBytes(16).toString('base64');
  let html = fs.readFileSync(path.join(media.fsPath, 'index.html'), 'utf8');
  html = html.replace(/\s*<script src="[^"]*"><\/script>/g, ''); // re-added below
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  const scripts = SCRIPTS.map(s =>
    `<script nonce="${nonce}" src="${webview.asWebviewUri(vscode.Uri.joinPath(media, ...s.split('/')))}"></script>`).join('\n  ');
  html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  html = html.replace('</body>', `  <script nonce="${nonce}">${BRIDGE}</script>\n  ${scripts}\n</body>`);
  return html;
}

// Runs in the webview before the game: lets main.js list projects and open a
// live stream through the extension, and re-reads theme colours when the
// VS Code theme changes.
const BRIDGE = `
(function () {
  const vscode = acquireVsCodeApi();
  let waiting = [], current = null, handler = null, next = 0;
  window.addEventListener('message', e => {
    const m = e.data;
    if (m.type === 'projects') { const r = waiting.shift(); if (r) r(m.projects); }
    else if (m.type === 'stream' && m.stream === current && handler) handler(m.event, m.data);
    else if (m.type === 'hook' && window.TI_HOST.onHook) window.TI_HOST.onHook(m.status);
  });
  window.TI_HOST = {
    projects() { return new Promise(r => { waiting.push(r); vscode.postMessage({ type: 'projects' }); }); },
    open(project, on) {
      const id = ++next;
      current = id; handler = on;
      vscode.postMessage({ type: 'open', project, id });
      return { close() { if (current === id) { current = null; handler = null; vscode.postMessage({ type: 'close', id }); } } };
    },
    alive(project) { vscode.postMessage({ type: 'alive', project }); },
    answer(id, answer) { vscode.postMessage({ type: 'answer', id, answer }); },
    // Hook status: the game sets onHook(status), then asks.
    onHook: null,
    hookStatus() { vscode.postMessage({ type: 'hookStatus' }); },
    setupHook() { vscode.postMessage({ type: 'setupHook' }); },
  };
  // VS Code updates the --vscode-* variables and body class on a theme change.
  new MutationObserver(() => { if (window.TI && window.TI.game) window.TI.game.readTheme(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  new MutationObserver(() => { if (window.TI && window.TI.game) window.TI.game.readTheme(); })
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
})();`;

function deactivate() {}

module.exports = { activate, deactivate, buildHtml }; // buildHtml: exported for tests
