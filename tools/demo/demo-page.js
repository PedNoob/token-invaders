/*
 * Injected into a copy of the game page by tools/demo/make_demo.js (never
 * shipped). Makes a recording smooth and repeatable:
 *  - a virtual clock: time only moves when the recorder calls __step(ms),
 *    one video frame at a time, however long each screenshot takes;
 *  - a seeded Math.random, so every run plays the same;
 *  - an autopilot that steers the ship;
 *  - a broken box always drops the pong ball (normally it's random);
 *  - it looks like live mode (header, card wording), and the permission card
 *    comes sooner.
 */
(function () {
  'use strict';
  // Seeded random (mulberry32).
  let seed = 7;
  Math.random = function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };

  // Virtual clock.
  let now = 0, nextId = 1;
  const frames = [], timers = [];
  performance.now = () => now;
  const epoch = Date.UTC(2026, 10, 30, 10, 0, 0);
  Date.now = () => epoch + now;
  window.requestAnimationFrame = cb => { frames.push(cb); return nextId++; };
  window.cancelAnimationFrame = () => {};
  window.setTimeout = (fn, ms, ...args) => { const id = nextId++; timers.push({ id, at: now + (ms || 0), fn: () => fn(...args) }); return id; };
  window.setInterval = (fn, ms, ...args) => { const id = nextId++; timers.push({ id, at: now + ms, every: ms, fn: () => fn(...args) }); return id; };
  window.clearTimeout = window.clearInterval = id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); };

  // The permission card comes 2.5 s after Claude goes quiet on a tool, not 6.
  const S = window.TISession;
  const Agent = S.AgentSession;
  S.AgentSession = function (cb, opts) { return new Agent(cb, { ...opts, permissionWaitMs: 2500 }); };

  let patched = false;
  function patchGame(g) {
    patched = true;
    const kill = g.kill.bind(g);
    const ball = 0.6; // Math.random() that picks 'ball', the 3rd of the 4 power-ups
    g.kill = inv => { const r = Math.random; Math.random = () => ball; try { kill(inv); } finally { Math.random = r; } };
  }

  // Autopilot: catch power-ups, keep balls in play, else go for the lowest
  // box or word.
  let aim = null, aimUntil = 0;
  function steer(g) {
    const ship = g.ship;
    // Power-ups fall slowly: keep shooting until one is close enough that
    // it's time to go and catch it.
    const caps = g.capsules.filter(c => c.y < ship.y &&
      (ship.y - c.y) / Math.max(1, c.vy) < Math.abs(c.x - ship.x) / 700 + 0.5);
    const balls = g.balls.filter(b => b.vy > 0 && b.y < ship.y);
    let x = null;
    if (balls.length) {
      // Meet the ball a little off-centre, so it bounces off at an angle
      // toward the side where most words are left.
      const b = balls.reduce((a, c) => (c.y > a.y ? c : a));
      const at = b.x + (b.vx || 0) * Math.max(0, (ship.y - b.y) / Math.max(1, b.vy));
      let sx = 0, k = 0;
      for (const r of g.rows) if (!r.dead) for (const w of r.words) if (w.alive) { sx += w.x + w.w / 2; k++; }
      const toward = k ? Math.sign(sx / k - at) || 1 : 1;
      x = at - 13 * toward;
    } else if (caps.length) {
      x = caps.reduce((a, c) => (c.y > a.y ? c : a)).x;
    } else {
      const box = g.invaders.filter(i => !i.dead && i.y >= 0).sort((a, b) => b.y - a.y)[0];
      if (box) x = box.x + box.w / 2;
      else {
        // Stay on one word for a moment, then pick the lowest one again.
        if (!aim || !aim.w.alive || now > aimUntil) {
          let best = null;
          for (const r of g.rows) {
            if (r.dead || r.y <= 0) continue;
            for (const w of r.words) if (w.alive && (!best || r.y > best.r.y)) best = { r, w };
          }
          aim = best; aimUntil = now + 450;
        }
        if (aim) x = aim.w.x + aim.w.w / 2;
      }
    }
    g.input.targetX = x == null ? null : Math.max(20, Math.min(g.W - 20, x));
  }

  // One video frame: move the clock, run due timers, steer, draw, and move
  // CSS animations (the card's drop) by the same amount.
  window.__step = function (ms) {
    now += ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > now) break;
      if (t.every) t.at += t.every; else timers.shift();
      t.fn();
    }
    const g = window.TI && window.TI.game;
    if (g) { if (!patched) patchGame(g); steer(g); }
    for (const cb of frames.splice(0)) cb(now);
    for (const a of document.getAnimations()) {
      a.pause();
      a.__t = (a.__t === undefined ? (a.currentTime || 0) : a.__t) + ms;
      a.currentTime = a.__t;
    }
    // The live card's wording (a replay's says its buttons only close it).
    const foot = document.getElementById('banner-foot');
    if (foot && foot.textContent.startsWith('Replay')) foot.textContent = 'Or answer in Claude Code.';
    const live = document.getElementById('btn-live');
    live.hidden = false; live.classList.add('on');
    document.getElementById('btn-speed').hidden = true; // hidden in live mode
    document.getElementById('hud-src').textContent = 'live · star-dash';
    const banner = document.getElementById('banner');
    return { t: now, rows: g ? g.rows.length : 0,
      card: banner.classList.contains('show') ? banner.dataset.reason || 'card' : '' };
  };
})();
