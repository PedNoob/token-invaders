/*
 * Token Invaders — follows Claude Code's session logs (Node only).
 * Shared by the VS Code extension (src/extension.js) and the dev server
 * (tools/serve.js).
 *
 *  - listProjects(): your Claude Code projects, most recently active first.
 *  - follow(projectId, emit): follows the newest session file in a project as
 *    it grows and calls emit(type, data):
 *      'session'    JSON { file, project } when a session file is (re)opened
 *      'history'    a record from the current round before we connected
 *                   (kept for "Last round", not played)
 *      'line'       a new record, to play
 *      'permission' JSON { tool_name, tool_input, id, wait, always }: Claude
 *                   Code is asking you (from the hook, see below); `wait`
 *                   means the hook is waiting for the game's answer, and
 *                   `always` that Claude Code offers "don't ask again"
 *      'permission-released' JSON { id }: the hook stopped waiting, so
 *                   Claude Code asks you itself
 *    Returns a stop() function.
 *  - heartbeat(projectId) / answer(id, answer): the game's side of the hook.
 *
 * Permission prompts come from hooks/permission-hook.js, which appends each
 * request as one line to EVENTS_FILE and reads answers from ANSWERS_DIR (see
 * README). Plain files mean the hook works without a server or port.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const TIParser = require('../prototype/js/parser.js');

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const EVENTS_FILE = path.join(os.homedir(), '.token-invaders', 'events.jsonl');
const ALIVE_DIR = path.join(os.homedir(), '.token-invaders', 'alive');
const ANSWERS_DIR = path.join(os.homedir(), '.token-invaders', 'answers');
const POLL_MS = 300;

function newestSession(dir) {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return null; }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (!best || st.mtimeMs > best.mtimeMs) best = { file: path.join(dir, name), mtimeMs: st.mtimeMs, size: st.size };
    } catch (_) {}
  }
  return best;
}

// The folder name the session ran in, read from the "cwd" in its first records.
function projectLabel(file, fallback) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const m = buf.toString('utf8', 0, n).match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (m) return path.basename(JSON.parse(`"${m[1]}"`));
  } catch (_) {}
  return fallback;
}

function listProjects() {
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch (_) {}
  return dirs
    .map(name => ({ name, newest: newestSession(path.join(PROJECTS, name)) }))
    .filter(p => p.newest)
    .sort((a, b) => b.newest.mtimeMs - a.newest.mtimeMs)
    .map(p => ({ id: p.name, label: projectLabel(p.newest.file, p.name), active: p.newest.mtimeMs }));
}

// Byte offset of the last real prompt you typed: where the current round starts.
function startOffset(file) {
  const text = fs.readFileSync(file, 'utf8');
  let offset = 0, start = 0;
  for (const line of text.split('\n')) {
    const evs = TIParser.recordToEvents(TIParser.parseLine(line));
    if (evs.some(e => e.kind === 'prompt')) start = offset;
    offset += Buffer.byteLength(line, 'utf8') + 1;
  }
  return start;
}

function readRange(file, from, to) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.max(0, to - from));
    fs.readSync(fd, buf, 0, buf.length, from);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (_) { return 0; }
}

function follow(projectId, emit) {
  const dir = path.join(PROJECTS, path.basename(projectId || ''));
  let cur = null, pos = 0, partial = '';
  let evPos = fileSize(EVENTS_FILE), evPartial = ''; // only prompts from now on

  function open(found, fromStart) {
    cur = found.file;
    partial = '';
    emit('session', JSON.stringify({ file: path.basename(cur), project: projectLabel(cur, path.basename(dir)) }));
    if (fromStart) { pos = 0; return; }
    // Connecting: hand over the current round as history, then play only what's new.
    const start = startOffset(cur);
    const size = fileSize(cur);
    const lines = readRange(cur, start, size).split('\n');
    partial = lines.pop();
    for (const line of lines) if (line.trim()) emit('history', line);
    pos = size;
  }

  function pollSession() {
    const newest = newestSession(dir);
    if (!newest) return;
    // A newer session file started (e.g. /clear or a new chat): follow it from its start.
    if (newest.file !== cur) open(newest, cur !== null);
    const size = fileSize(cur);
    if (size < pos) { pos = 0; partial = ''; } // file was rewritten
    if (size === pos) return;
    const lines = (partial + readRange(cur, pos, size)).split('\n');
    pos = size;
    partial = lines.pop(); // keep an unfinished line for next time
    for (const line of lines) if (line.trim()) emit('line', line);
  }

  function pollEvents() {
    const size = fileSize(EVENTS_FILE);
    if (size < evPos) { evPos = 0; evPartial = ''; }
    if (size === evPos) return;
    const lines = (evPartial + readRange(EVENTS_FILE, evPos, size)).split('\n');
    evPos = size;
    evPartial = lines.pop();
    for (const line of lines) {
      let ev;
      try { ev = JSON.parse(line); } catch (_) { continue; }
      if (ev.transcript_path && path.dirname(ev.transcript_path) !== dir) continue;
      if (ev.hook_event_name === 'PermissionRequest') {
        emit('permission', JSON.stringify({
          tool_name: ev.tool_name, tool_input: ev.tool_input || {}, id: ev.ti_id || null, wait: !!ev.ti_wait,
          always: Array.isArray(ev.permission_suggestions) && ev.permission_suggestions.length > 0,
        }));
      } else if (ev.hook_event_name === 'TokenInvadersReleased') {
        emit('permission-released', JSON.stringify({ id: ev.ti_id }));
      }
    }
  }

  function poll() {
    try { pollSession(); } catch (_) {}
    try { pollEvents(); } catch (_) {}
  }
  poll();
  const timer = setInterval(poll, POLL_MS);
  return () => clearInterval(timer);
}

// Keep the hook's events file small: it only needs to hold recent prompts.
// Answers nobody picked up (the hook was gone) are cleared too.
function trimEventsFile() {
  try { if (fileSize(EVENTS_FILE) > 256 * 1024) fs.writeFileSync(EVENTS_FILE, ''); } catch (_) {}
  try { for (const f of fs.readdirSync(ANSWERS_DIR)) fs.unlinkSync(path.join(ANSWERS_DIR, f)); } catch (_) {}
}

// The game is open, visible and following this project: the hook may wait
// for its answer (see hooks/permission-hook.js).
function heartbeat(projectId) {
  const name = path.basename(String(projectId || ''));
  if (!name || name.startsWith('.')) return;
  try {
    fs.mkdirSync(ALIVE_DIR, { recursive: true, mode: 0o700 }); // private, see permission-hook.js
    const file = path.join(ALIVE_DIR, name);
    const now = new Date();
    try { fs.utimesSync(file, now, now); } catch (_) { fs.writeFileSync(file, ''); }
  } catch (_) {}
}

// Your answer from the game, for the waiting hook. Written whole (temp file +
// rename) so the hook never reads half of it.
function answer(id, a) {
  if (!/^[0-9a-f]{24}$/.test(String(id)) || !a || typeof a !== 'object') return;
  const clean = { kind: String(a.kind || '') };
  if (a.answers && typeof a.answers === 'object') {
    clean.answers = {};
    for (const [q, v] of Object.entries(a.answers)) if (typeof v === 'string') clean.answers[q] = v;
  }
  try {
    fs.mkdirSync(ANSWERS_DIR, { recursive: true, mode: 0o700 });
    const file = path.join(ANSWERS_DIR, id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(clean));
    fs.renameSync(file + '.tmp', file);
  } catch (_) {}
}

module.exports = { PROJECTS, EVENTS_FILE, listProjects, follow, trimEventsFile, heartbeat, answer };
