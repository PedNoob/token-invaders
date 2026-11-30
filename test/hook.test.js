'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const HOOK = path.join(__dirname, '../hooks/permission-hook.js');
const { decisionFor } = require(HOOK);

const ask = {
  tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] },
};

test('decisionFor: allow, deny and pass for tools', () => {
  const bash = { tool_name: 'Bash', tool_input: { command: 'ls' } };
  assert.deepStrictEqual(decisionFor(bash, { kind: 'allow' }), { behavior: 'allow' });
  assert.strictEqual(decisionFor(bash, { kind: 'deny' }).behavior, 'deny');
  assert.strictEqual(decisionFor(bash, { kind: 'pass' }), null);
  assert.strictEqual(decisionFor(bash, { kind: 'answers', answers: { x: 'y' } }), null);
  const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls:*' }], behavior: 'allow', destination: 'localSettings' };
  assert.deepStrictEqual(decisionFor({ ...bash, permission_suggestions: [rule] }, { kind: 'always' }),
    { behavior: 'allow', updatedPermissions: [rule] });
});

test('decisionFor: AskUserQuestion answers keep the original questions', () => {
  const d = decisionFor(ask, { kind: 'answers', answers: { 'Which one?': 'B', 'Not asked': 'Z' } });
  assert.deepStrictEqual(d, { behavior: 'allow', updatedInput: { ...ask.tool_input, answers: { 'Which one?': 'B' } } });
  assert.strictEqual(decisionFor(ask, { kind: 'allow' }), null); // allow alone isn't an answer
});

function runHook(home, input) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [HOOK], { env: { ...process.env, HOME: home } });
    let out = '';
    p.stdout.on('data', c => { out += c; });
    p.on('close', () => resolve(out));
    p.stdin.end(JSON.stringify(input));
  });
}

test('hook waits for the game when it is watching, then returns its answer', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-hook-'));
  const dir = path.join(home, '.token-invaders');
  fs.mkdirSync(path.join(dir, 'alive'), { recursive: true });
  const project = '-tmp-proj';
  const input = { hook_event_name: 'PermissionRequest', transcript_path: `/x/${project}/s.jsonl`, tool_name: 'Bash', tool_input: { command: 'ls' } };

  // Not watching: no decision, straight away.
  assert.strictEqual(await runHook(home, input), '');

  // What it logged is readable only by you (the folder existed already, as
  // with older versions, and was made private).
  if (process.platform !== 'win32') {
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(path.join(dir, 'events.jsonl')).mode & 0o777, 0o600);
  }

  // Watching: the hook logs an id and waits; the game answers.
  const beat = setInterval(() => fs.writeFileSync(path.join(dir, 'alive', project), ''), 200);
  fs.writeFileSync(path.join(dir, 'alive', project), '');
  const done = runHook(home, input);
  let id = null;
  for (let i = 0; i < 50 && !id; i++) {
    await new Promise(r => setTimeout(r, 100));
    const lines = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const ev = lines.find(l => l.ti_wait);
    if (ev) id = ev.ti_id;
  }
  assert.ok(id, 'hook logged a waiting request');
  fs.mkdirSync(path.join(dir, 'answers'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'answers', id + '.json'), JSON.stringify({ kind: 'allow' }));
  const out = JSON.parse(await done);
  clearInterval(beat);
  assert.deepStrictEqual(out, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  fs.rmSync(home, { recursive: true, force: true });
});
