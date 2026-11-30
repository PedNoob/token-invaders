// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../prototype/js/parser.js');
const { AgentSession, Replay } = require('../prototype/js/session.js');

const sample = fs.readFileSync(path.join(__dirname, '../prototype/sample/sample-session.jsonl'), 'utf8');

test('tool labels are short and readable', () => {
  assert.strictEqual(P.toolLabel('Read', { file_path: '/a/b/src/player.ts' }), 'Read player.ts');
  assert.strictEqual(P.toolLabel('Bash', { command: 'npm test' }), '$ npm test');
  assert.strictEqual(P.toolLabel('mcp__github__create_issue', {}), 'create_issue');
  assert.ok(P.toolLabel('Bash', { command: 'x'.repeat(200) }).length <= 32);
});

test('parser handles bad lines and skips synthetic user text', () => {
  assert.strictEqual(P.parseLine('{not json'), null);
  assert.deepStrictEqual(P.recordToEvents({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }), []);
  assert.deepStrictEqual(P.recordToEvents({ type: 'summary', summary: 'x' }), []);
  // An interruption marker isn't something you typed, so it doesn't start a new round.
  assert.deepStrictEqual(P.recordToEvents({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }), []);
});

test('error results pick the telling line', () => {
  assert.strictEqual(P.errorHeadline('src/a.ts\n  42:7  error  unused var'), '42:7  error  unused var');
  assert.match(P.errorHeadline('FAIL test/x\n details'), /^FAIL/);
});

test('sample session replays into the expected game events', () => {
  const out = [];
  const s = new AgentSession(e => out.push(e), { permissionWaitMs: 6000, doneIdleMs: 3000 });
  const r = new Replay(P.parseJsonl(sample));
  while (!r.finished || r.now < r.duration + 5000) {
    r.advance(100, (ev, t) => s.push(ev, t));
    s.tick(r.now);
  }
  const count = t => out.filter(e => e.type === t).length;
  const errors = out.filter(e => e.type === 'spawn' && e.ev.kind === 'error');
  assert.strictEqual(errors.length, 2, 'test failure + lint error');
  assert.strictEqual(count('spawn'), 10, '8 tool calls + 2 errors');
  const attn = out.filter(e => e.type === 'attention').map(e => e.reason);
  assert.deepStrictEqual(attn, ['permission', 'done']);
  assert.strictEqual(out.filter(e => e.type === 'attention' && e.reason === 'permission')[0].label, '$ npm test -- dash');
});

test('done does not fire while a tool is pending', () => {
  const out = [];
  const s = new AgentSession(e => out.push(e), { permissionWaitMs: 60000, doneIdleMs: 1000 });
  s.push({ kind: 'reasoning', style: 'text', text: 'hi' }, 0);
  s.push({ kind: 'tool', id: 't1', label: 'x' }, 100);
  s.tick(5000);
  assert.strictEqual(out.filter(e => e.type === 'attention').length, 0);
});

test('a held permission prompt survives other log lines until its tool call has a result', () => {
  const S = require('../prototype/js/session.js');
  const seen = [];
  const s = new S.AgentSession(e => seen.push(e.type), { permissionWaitMs: Infinity });
  s.push({ kind: 'tool', id: 'a', name: 'Edit', input: { n: 1 } }, 0);
  s.attention = 'permission';
  s.clearsAttention = ev => ev.kind === 'result' && ev.id === 'a';
  s.push({ kind: 'tool', id: 'b', name: 'Edit', input: { n: 2 } }, 1);
  s.push({ kind: 'reasoning', style: 'text', text: 'hi' }, 2);
  assert.strictEqual(s.attention, 'permission');
  s.push({ kind: 'result', id: 'a' }, 3);
  assert.strictEqual(s.attention, null);
  assert.ok(seen.includes('attention-clear'));
});

test('a final (end_turn) message means done right away', () => {
  const P = require('../prototype/js/parser.js');
  const S = require('../prototype/js/session.js');
  const evs = P.recordToEvents({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z',
    message: { id: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'All done.' }] } });
  assert.strictEqual(evs[0].final, true);
  const attn = [];
  const s = new S.AgentSession(e => { if (e.type === 'attention') attn.push(e.reason); });
  for (const ev of evs) s.push(ev, 0);
  assert.deepStrictEqual(attn, ['done']);
});
