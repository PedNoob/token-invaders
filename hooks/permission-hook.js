#!/usr/bin/env node
/*
 * Token Invaders — PermissionRequest hook for Claude Code (experimental).
 *
 * Claude Code runs this when it asks you for permission (or asks you a
 * question with AskUserQuestion). Claude Code still shows its own prompt;
 * whichever answers first, Claude Code or the game, wins. It:
 *   1. appends the request to ~/.token-invaders/events.jsonl, with an id,
 *      so the game can show it;
 *   2. if the game is live on this project (it touches
 *      ~/.token-invaders/alive/<project> every second), waits for the
 *      game's answer in ~/.token-invaders/answers/<id>.json and hands it to
 *      Claude Code;
 *   3. otherwise, or when the game lets go (you answered in Claude Code),
 *      goes quiet, or MAX_WAIT_MS passes, exits without a decision, leaving
 *      the answer to Claude Code's own prompt.
 *
 * Configure it as a normal (not async) command hook with a timeout above
 * MAX_WAIT_MS; see README.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(os.homedir(), '.token-invaders');
const EVENTS = path.join(DIR, 'events.jsonl');
const ALIVE_MS = 10000;     // the game's heartbeat is older than this: it isn't watching
const POLL_MS = 150;
const MAX_WAIT_MS = 580000; // just under the 600 s hook timeout; Claude Code's own prompt stays up meanwhile

// The folder holds the commands and file contents Claude asks about, so only
// you may read it (like Claude Code's own ~/.claude/projects): on a computer
// with other user accounts, they can't. chmod also fixes older installs.
function log(ev) {
  try {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(DIR, 0o700); } catch (_) {}
    fs.appendFileSync(EVENTS, JSON.stringify(ev) + '\n', { mode: 0o600 });
  } catch (_) {}
}

function gameWatching(project) {
  try { return Date.now() - fs.statSync(path.join(DIR, 'alive', project)).mtimeMs < ALIVE_MS; } catch (_) { return false; }
}

// The game's answer → the decision Claude Code expects. Only these shapes are
// accepted; the original tool input is never replaced by the game.
function decisionFor(input, a) {
  if (!a || typeof a !== 'object') return null;
  if (input.tool_name === 'AskUserQuestion') {
    if (a.kind !== 'answers' || !a.answers || typeof a.answers !== 'object') return a.kind === 'deny' ? deny() : null;
    const ti = input.tool_input || {};
    const answers = {};
    for (const q of ti.questions || []) {
      if (q && typeof a.answers[q.question] === 'string') answers[q.question] = a.answers[q.question];
    }
    if (!Object.keys(answers).length) return null;
    return { behavior: 'allow', updatedInput: { ...ti, answers } };
  }
  if (a.kind === 'allow') return { behavior: 'allow' };
  // "Yes, and don't ask again": the rule Claude Code itself suggested.
  if (a.kind === 'always') {
    const rules = Array.isArray(input.permission_suggestions) ? input.permission_suggestions : [];
    return rules.length ? { behavior: 'allow', updatedPermissions: rules } : { behavior: 'allow' };
  }
  if (a.kind === 'deny') return deny();
  return null; // 'pass': let Claude Code ask
}

function deny() {
  return { behavior: 'deny', message: 'The user said no from Token Invaders.', interrupt: true };
}

function main(raw) {
  let input;
  try { input = JSON.parse(raw); } catch (_) { return; }
  const id = crypto.randomBytes(12).toString('hex');
  const project = input.transcript_path ? path.basename(path.dirname(input.transcript_path)) : '';
  const wait = !!project && gameWatching(project);
  log({ ...input, ti_id: id, ti_wait: wait });
  if (!wait) return;

  const answerFile = path.join(DIR, 'answers', id + '.json');
  const start = Date.now();
  const release = () => log({ hook_event_name: 'TokenInvadersReleased', ti_id: id, transcript_path: input.transcript_path });
  const timer = setInterval(() => {
    let answer = null;
    try { answer = JSON.parse(fs.readFileSync(answerFile, 'utf8')); } catch (_) {}
    if (answer) {
      clearInterval(timer);
      try { fs.unlinkSync(answerFile); } catch (_) {}
      const decision = decisionFor(input, answer);
      if (!decision) return release();
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
      return;
    }
    if (!gameWatching(project) || Date.now() - start > MAX_WAIT_MS) {
      clearInterval(timer);
      release();
    }
  }, POLL_MS);
}

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => { raw += c; });
  process.stdin.on('end', () => main(raw));
}

module.exports = { decisionFor }; // for tests
