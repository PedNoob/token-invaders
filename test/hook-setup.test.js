'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const hooks = require('../src/hook-setup');

// Each test gets its own fake home, so the real ~/.claude is never touched.
function withHome(fn) {
  const real = process.env.HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-setup-'));
  process.env.HOME = home;
  try { return fn(home); } finally {
    process.env.HOME = real;
    fs.rmSync(home, { recursive: true, force: true });
  }
}
const read = () => JSON.parse(fs.readFileSync(hooks.settingsPath(), 'utf8'));

test('install adds the hook, keeps other settings, and is idempotent', () => withHome(home => {
  fs.mkdirSync(path.join(home, '.claude'));
  const other = { hooks: [{ type: 'command', command: 'echo other' }] };
  fs.writeFileSync(hooks.settingsPath(), JSON.stringify({
    model: 'opus', hooks: { PermissionRequest: [other], Stop: [other] },
  }));
  assert.strictEqual(hooks.status(), 'missing');
  hooks.install(process.execPath);
  hooks.install(process.execPath);
  const s = read();
  assert.strictEqual(s.model, 'opus');
  assert.deepStrictEqual(s.hooks.Stop, [other]);
  assert.strictEqual(s.hooks.PermissionRequest.length, 2);
  assert.deepStrictEqual(s.hooks.PermissionRequest[0], other);
  assert.ok(s.hooks.PermissionRequest[1].hooks[0].command.includes(hooks.hookPath()));
  assert.ok(fs.existsSync(hooks.hookPath()));
  assert.strictEqual(hooks.status(), 'installed');
}));

test('install replaces the old log-only hook', () => withHome(home => {
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(hooks.settingsPath(), JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [
    { type: 'command', async: true, command: "mkdir -p ~/.token-invaders && { tr -d '\\n'; echo; } >> ~/.token-invaders/events.jsonl" },
  ] }] } }));
  assert.strictEqual(hooks.status(), 'outdated');
  hooks.install(process.execPath);
  const list = read().hooks.PermissionRequest;
  assert.strictEqual(list.length, 1);
  assert.ok(!list[0].hooks[0].async);
}));

test('uninstall removes only our hook and leaves no empty sections', () => withHome(() => {
  hooks.install(process.execPath);
  assert.ok(hooks.uninstall({ removeAll: true }));
  assert.deepStrictEqual(read(), {});
  assert.ok(!fs.existsSync(hooks.hookPath()));
  assert.ok(!hooks.uninstall());
}));

test('a settings file that is not valid JSON is never overwritten', () => withHome(home => {
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(hooks.settingsPath(), '{ "model": "opus", // comment\n}');
  assert.throws(() => hooks.install(process.execPath));
  assert.strictEqual(fs.readFileSync(hooks.settingsPath(), 'utf8'), '{ "model": "opus", // comment\n}');
}));

test('without Node.js, the hook can run on VS Code’s own runtime', () => withHome(() => {
  const cmd = hooks.install({ exe: process.execPath, electron: true });
  assert.ok(cmd.startsWith('ELECTRON_RUN_AS_NODE=1 "'));
  assert.strictEqual(hooks.status(), 'installed');
}));
