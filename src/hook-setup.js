/*
 * Token Invaders — sets up the PermissionRequest hook in Claude Code's user
 * settings (~/.claude/settings.json), so prompts show in the game. Node only,
 * no VS Code API (used by src/extension.js and src/uninstall.js).
 *
 * The hook script is copied to ~/.token-invaders/permission-hook.js, a path
 * that doesn't change when the extension updates, so the setting stays valid.
 * Only our own entries in the settings file are ever added or removed.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Runs a program without blocking (the extension host must stay responsive);
// resolves its output, or null on any error.
const run = (file, args, opts) => new Promise(resolve =>
  execFile(file, args, { encoding: 'utf8', ...opts }, (err, out) => resolve(err ? null : out)));

const SOURCE = path.join(__dirname, '..', 'hooks', 'permission-hook.js');
const home = () => os.homedir();
const hookPath = () => path.join(home(), '.token-invaders', 'permission-hook.js');
const settingsPath = () => path.join(home(), '.claude', 'settings.json');

// Ours: the installed hook, or the older log-only hook from the README.
const isOurs = cmd => typeof cmd === 'string' &&
  (cmd.includes(hookPath()) || /\.token-invaders[\\/]events\.jsonl/.test(cmd));

// ~/.token-invaders holds the commands and file contents Claude asks about,
// so only you may read it (see hooks/permission-hook.js). chmod also fixes
// folders made by older versions.
function privateDir() {
  const dir = path.dirname(hookPath());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (_) {}
}

// Keep the installed copy of the hook script the same as the extension's
// (and its folder private).
function installScript() {
  try { privateDir(); } catch (_) {}
  const src = fs.readFileSync(SOURCE);
  let cur = null;
  try { cur = fs.readFileSync(hookPath()); } catch (_) {}
  if (cur && cur.equals(src)) return;
  fs.writeFileSync(hookPath(), src);
}

async function works(node, env) {
  const out = await run(node, ['-e', 'process.stdout.write(process.version)'],
    { timeout: 5000, env: { ...process.env, ...env } });
  return !!out && /^v\d+/.test(out.trim());
}

// No Node.js installed: VS Code's own runtime can run the hook instead
// (ELECTRON_RUN_AS_NODE makes it behave like node). `exe` is the extension
// host's process.execPath. Returns a runner for install(), or null.
async function electronRunner(exe) {
  if (!exe || !fs.existsSync(exe)) return null;
  return (await works(exe, { ELECTRON_RUN_AS_NODE: '1' })) ? { exe, electron: true } : null;
}

// Full path to a working node: from PATH, your login shell (VS Code started
// from the Dock may not have your shell's PATH), or common install places.
// Resolves a path, or null.
async function findNode() {
  const found = [];
  const win = process.platform === 'win32';
  const onPath = await run(win ? 'where' : 'which', ['node'], { timeout: 5000 });
  if (onPath) found.push(...onPath.split(/\r?\n/));
  if (!win) {
    const fromShell = await run(process.env.SHELL || '/bin/zsh', ['-ilc', 'command -v node'], { timeout: 8000 });
    if (fromShell) found.push(fromShell.trim().split('\n').pop());
    found.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node',
      path.join(home(), '.volta', 'bin', 'node'), path.join(home(), '.local', 'node', 'bin', 'node'),
      path.join(home(), '.local', 'bin', 'node'));
  } else {
    found.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'));
  }
  for (const n of found.map(s => s && s.trim()).filter(Boolean)) {
    if (path.isAbsolute(n) && fs.existsSync(n) && await works(n)) return n;
  }
  return null;
}

// `runner`: a node path, or { exe, electron: true } from electronRunner().
const commandFor = runner => typeof runner === 'string'
  ? `"${runner}" "${hookPath()}"`
  : `ELECTRON_RUN_AS_NODE=1 "${runner.exe}" "${hookPath()}"`;

// Settings as an object; {} if the file doesn't exist. Throws if it isn't
// valid JSON, so we never overwrite a file we couldn't read.
function readSettings() {
  let text;
  try { text = fs.readFileSync(settingsPath(), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  if (!text.trim()) return {};
  const s = JSON.parse(text);
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('settings.json is not a JSON object');
  return s;
}

function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  const tmp = settingsPath() + '.token-invaders.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, settingsPath());
}

// Removes our hooks from settings (in place); true if anything changed.
function strip(s) {
  const list = s.hooks && Array.isArray(s.hooks.PermissionRequest) ? s.hooks.PermissionRequest : null;
  if (!list) return false;
  let changed = false;
  const kept = [];
  for (const group of list) {
    if (!group || !Array.isArray(group.hooks)) { kept.push(group); continue; }
    const hooks = group.hooks.filter(h => !(h && isOurs(h.command)));
    if (hooks.length !== group.hooks.length) changed = true;
    if (hooks.length) kept.push({ ...group, hooks });
  }
  if (!changed) return false;
  if (kept.length) s.hooks.PermissionRequest = kept;
  else delete s.hooks.PermissionRequest;
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return true;
}

// 'installed', 'outdated' (ours, but its node is gone or it's the old hook),
// or 'missing'.
function status() {
  let s;
  try { s = readSettings(); } catch (_) { return 'missing'; }
  const cmds = [];
  for (const g of (s.hooks && s.hooks.PermissionRequest) || []) {
    for (const h of (g && g.hooks) || []) if (h && isOurs(h.command)) cmds.push(h.command);
  }
  if (!cmds.length) return 'missing';
  const good = cmds.some(c => {
    const m = c.match(/^(?:ELECTRON_RUN_AS_NODE=1 )?"([^"]+)" "([^"]+)"$/);
    return m && m[2] === hookPath() && fs.existsSync(m[1]);
  });
  return good && cmds.length === 1 ? 'installed' : 'outdated';
}

// Adds (or refreshes) our hook. `node`: a node path, or a runner from
// electronRunner(). Returns the command it set up.
function install(node) {
  const s = readSettings();
  installScript();
  strip(s);
  s.hooks = s.hooks && typeof s.hooks === 'object' ? s.hooks : {};
  s.hooks.PermissionRequest = Array.isArray(s.hooks.PermissionRequest) ? s.hooks.PermissionRequest : [];
  const command = commandFor(node);
  s.hooks.PermissionRequest.push({ hooks: [{ type: 'command', command, timeout: 600 }] });
  writeSettings(s);
  return command;
}

// Removes our hook from the settings. With removeAll (on uninstall), also
// deletes ~/.token-invaders: the script and the record of past prompts.
function uninstall({ removeAll = false } = {}) {
  let changed = false;
  try {
    const s = readSettings();
    if (strip(s)) { writeSettings(s); changed = true; }
  } catch (_) {}
  if (removeAll) { try { fs.rmSync(path.dirname(hookPath()), { recursive: true, force: true }); } catch (_) {} }
  return changed;
}

module.exports = { hookPath, settingsPath, installScript, findNode, electronRunner, status, install, uninstall };
