// Run with: node --test
// The game engine (prototype/js/game.js) on a stub canvas: every character
// is 10 px wide, so word positions are easy to reason about.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const CHAR = 10;

function loadGame() {
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === 'measureText'
      ? (s => ({ width: [...String(s)].length * CHAR }))
      : () => ({ addColorStop() {} })),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const canvas = { getContext: () => ctx, getBoundingClientRect: () => ({ width: 900, height: 700 }) };
  global.self = global;
  global.window = global;
  global.document = { documentElement: {}, createElement: () => canvas };
  global.getComputedStyle = () => ({ getPropertyValue: () => '' });
  delete require.cache[require.resolve('../prototype/js/game.js')];
  require('../prototype/js/game.js');
  return new global.TIGame.Game(canvas);
}

// One row of words laid out from x = 100, one character's space apart; then a
// single shot at x, at the row's height, for one short frame.
function shootRow(texts, x) {
  const game = loadGame();
  const words = texts.map(text => ({ text, w: [...text].length * CHAR, alive: true, hp: 1, maxHp: 1, crack: 0, x: 0 }));
  let wx = 100;
  for (const w of words) { w.x = wx; wx += w.w + CHAR; }
  game.rows = [{ block: { space: CHAR, style: 'text' }, style: 'text', y: 300, born: 0, words }];
  game.bullets = [{ x, y: 300, vx: 0, vy: 0, hits: new Set(), missile: false }];
  const random = Math.random;
  Math.random = () => 0.99; // no chain explosions
  try { game.update(0.001); } finally { Math.random = random; }
  return Object.fromEntries(words.map(w => [w.text, w.alive ? 'alive' : 'hit']));
}

const R = 4.6; // BULLET_R in game.js: a shot touches a word when within R + 1 px of it

test('a shot that just misses a one-character word still hits it', () => {
  // "✻" spans 100–110. Without the extra reach, the shot needs to be within
  // R + 1 of its edge; with it, one character (10 px) further.
  assert.strictEqual(shootRow(['✻'], 100 - R - 1 - 8)['✻'], 'hit');
  assert.strictEqual(shootRow(['✻'], 110 + R + 1 + 8)['✻'], 'hit');
  assert.strictEqual(shootRow(['✻'], 100 - R - 1 - 12)['✻'], 'alive');
});

test('a two-character word reaches half a character out', () => {
  // "to" spans 100–120 and reaches 5 px further on each side.
  assert.strictEqual(shootRow(['to'], 100 - R - 1 - 4).to, 'hit');
  assert.strictEqual(shootRow(['to'], 100 - R - 1 - 7).to, 'alive');
});

test('longer words get no extra reach', () => {
  assert.strictEqual(shootRow(['word'], 100 - R - 1 - 2).word, 'alive');
  assert.strictEqual(shootRow(['word'], 100 - R - 1 + 1).word, 'hit');
});

test('a direct hit on a word beats a near miss on a short one', () => {
  // "long" spans 100–140, "a" spans 150–160. At x = 143 the shot touches
  // "long" and only comes near "a".
  const r = shootRow(['long', 'a'], 143);
  assert.deepStrictEqual(r, { long: 'hit', a: 'alive' });
  // In the gap but nearer "a", out of reach of "long": "a" is hit.
  assert.deepStrictEqual(shootRow(['long', 'a'], 146.5), { long: 'alive', a: 'hit' });
});

test('auto-fire stops after 5 s without moving, and starts again on a move', () => {
  const game = loadGame();
  const word = { text: 'target', w: 60, alive: true, hp: 99, maxHp: 99, crack: 0, x: 100 };
  game.input.autofire = true;
  const shots = seconds => {
    let n = 0;
    for (let t = 0; t < seconds; t += 0.05) {
      // Keep one word on screen, high up, so there's always something to hit.
      game.rows = [{ block: { space: CHAR, style: 'text' }, style: 'text', y: 100, born: 0, words: [word] }];
      game.textQueue = [];
      const before = game.bullets.length;
      game.update(0.05);
      n += Math.max(0, game.bullets.length - before);
      game.bullets = [];
    }
    return n;
  };
  assert.ok(shots(4) > 0, 'fires at first');
  shots(2); // past 5 s without moving
  assert.strictEqual(shots(3), 0, 'quiet after 5 s idle');
  game.input.right = true;
  assert.ok(shots(0.5) > 0, 'fires again once the ship moves');
});
