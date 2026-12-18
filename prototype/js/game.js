/*
 * Token Invaders — canvas game engine.
 *
 * - Text rows: the agent's text falls paragraph by paragraph as rows of
 *   words, in reading order. Longer words take more hits (see wordHp); each
 *   hit cracks the word a little, and it stays readable until it breaks.
 * - Score is simply the number of words destroyed. No health, no penalties.
 * - Invaders: tool calls (and failed results) drift down as labelled boxes.
 *   Breaking one (BOX_HP hits) always drops a power-up; catch it with the ship.
 * - attention() wipes the board in a chain reaction and freezes play.
 *
 * Colours come from CSS variables (--ti-*), which map onto VS Code's
 * --vscode-* theme variables when running inside a webview.
 */
(function (root) {
  'use strict';

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function cssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  // Light markdown cleanup so rows read like prose.
  function cleanText(s) {
    return String(s || '')
      .replace(/```[\s\S]*?```/g, m => m.replace(/```\w*/g, '').trim())
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^#+\s*/gm, '')
      .replace(/^\s*[-*]\s+/gm, '• ');
  }

  // Shots a word takes, by its number of letters: 1–3 → 1, up to 10 → 2,
  // up to 20 → 3, up to 30 → 4, and so on.
  function wordHp(text) {
    const n = String(text).replace(/[^\p{L}\p{N}]/gu, '').length;
    return n <= 3 ? 1 : 1 + Math.ceil(n / 10);
  }

  const MAX_LINES_PER_BLOCK = 6;   // a long paragraph is split into blocks this tall
  const MAX_WORDS_PER_LINE = 16;
  const MAX_TEXT_WIDTH = 1100;     // px; lines use the window's width up to this

  // The power-ups a broken tool box can drop, picked at random.
  const POWERUPS = {
    spread: { name: 'Twin shot', icon: 'V', colorKey: 'accent', dur: 15 },
    twin:   { name: 'Mirror ship', icon: '⇄', colorKey: 'accent', dur: 10 },
    ball:   { name: 'Pong ball', icon: '●', colorKey: 'accent', dur: 0 },  // lasts until you drop it
    missile: { name: 'Missiles', icon: '✸', colorKey: 'accent', dur: 5 }, // short: they clear a lot
  };
  const MISSILE_RADIUS = 42; // words this close to the impact are cracked (one more hit kills)
  const BULLET_R = 4.6; // bullet dot radius; hits count anywhere the dot touches
  // Short words are hard to hit, so they count as at least this many
  // characters wide: a one-character word reaches one character out on
  // each side, a two-character one half a character.
  const SHORT_WORD_REACH = 3;
  function shortWordPad(w) {
    const cw = w.w / Math.max(1, [...w.text].length);
    return Math.max(0, (SHORT_WORD_REACH * cw - w.w) / 2);
  }
  // Shattered letters that land rest on the floor this long, then fade out.
  const GROUND_STAY = 1.2, GROUND_FADE = 0.6;
  // Flying letters on screen at most (a blast stops adding them here, a
  // broken word at MAX_GLYPHS_WORD). Past CROWD_GLYPHS, the oldest letters
  // on the floor start fading early, so a busy board stays light.
  const MAX_GLYPHS = 500, MAX_GLYPHS_WORD = 350, CROWD_GLYPHS = 220;
  // The ship kicks resting letters out of its way as it moves through them.
  const KICK_REACH = 24; // px either side of a ship
  // Auto-fire stops once you haven't moved the ship (or held Space) for this
  // long, e.g. while you're in another window; moving starts it again.
  const AUTOFIRE_IDLE = 5;
  const CHAIN_CHANCE = 0.2; // a destroyed word sometimes blows up its neighbours too (see canChain)
  const CHAIN_RADIUS = 38;  // px from the word's edge
  const BOX_HP = 6; // hits a tool box takes (a ball hit counts as BALL_DAMAGE)
  const MIRROR_AXES = [0.5, 0.25, 0.75, 0.125, 0.875, 0.375, 0.625];

  // Bullet angles for n twin shots caught: one straight shot with none,
  // two at about ±10° with one, then 4, 6, … fanned out evenly.
  function spreadAngles(n) {
    if (!n) return [0];
    const count = 2 * Math.min(n, 5);
    const step = n === 1 ? 0.34 : 0.18;
    return Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * step);
  }
  const BALL_SPEED = 270;
  const BALL_DAMAGE = 3; // shots' worth of damage per ball hit
  const BALL_BLAST_RADIUS = 34; // each ball hit also gives everything this close one shot of damage

  class Game {
    constructor(canvas, hooks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.hooks = hooks || {};
      this.input = { left: false, right: false, fire: false, targetX: null, autofire: false, idle: false };
      this.readTheme();
      this.ship = { x: 0, y: 0 };
      this.shipVx = 0;
      this.resize();
      this.reset();
    }

    readTheme() {
      this.theme = {
        bg: cssVar('--ti-bg', '#1f1f1f'),
        fg: cssVar('--ti-fg', '#cccccc'),
        dim: cssVar('--ti-dim', '#8b8b8b'),
        accent: cssVar('--ti-accent', '#4daafc'),
        read: cssVar('--ti-cyan', '#29b8db'),
        write: cssVar('--ti-yellow', '#e5e510'),
        run: cssVar('--ti-green', '#23d18b'),
        other: cssVar('--ti-magenta', '#d670d6'),
        error: cssVar('--ti-red', '#f14c4c'),
        font: cssVar('--ti-font', 'Menlo, Monaco, monospace'),
        fontSize: parseFloat(cssVar('--ti-font-size', '12px')) || 12, // your editor font size
        uiFont: cssVar('--ti-ui-font', 'system-ui, sans-serif'),        // VS Code's interface font
      };
    }

    reset() {
      this.invaders = [];
      this.rows = [];
      this.textFloor = null; // see update(): where Claude's final message stops
      this.textQueue = [];
      this.bullets = [];
      this.particles = [];
      this.floaters = [];
      this.spawnQueue = [];
      this.wipeQueue = [];
      this.glyphs = [];
      this.shockwaves = [];
      this.shake = 0;
      this.whiteFlash = 0;
      this.score = 0;
      this.capsules = [];
      this.spreads = []; // one entry (seconds left) per twin shot caught; each adds two shots
      this.missiles = []; // one entry (seconds left) per missile drop caught; any active → missiles
      this.booms = []; // explosion rings { x, y, age, r, color, life }
      this.chains = []; // pending chain explosions { x, y, w, at }
      this.mirrors = []; // { slot, left }: one extra ship per mirror caught
      this.balls = []; // pong balls: each stays until it falls past the ships
      this.stats = { spawned: 0, killed: 0, words: 0, wordsShot: 0, wordsLost: 0, powerups: 0 };
      this.flash = 0;
      this.frozen = false;
      this.spawnTimer = 0;
      this.fireTimer = 0;
      this.time = 0;
      this.lastControl = 0; // when you last moved the ship or held Space
      this.ship.x = this.W / 2;
    }

    resize() {
      const r = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.W = Math.max(1, r.width);
      this.H = Math.max(1, r.height);
      this.canvas.width = Math.round(this.W * dpr);
      this.canvas.height = Math.round(this.H * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.fs = clamp(Math.round(this.theme.fontSize), 10, 24);
      this.lh = Math.round(this.fs * 1.7);
      this.ship.y = this.H - 26;
      this.ship.x = clamp(this.ship.x || this.W / 2, 14, this.W - 14);
      this.dangerY = this.ship.y - 24;
      // Speeds are tuned for a ~900x700 panel; scale them so a phone feels the same.
      this.sx = clamp(this.W / 900, 0.6, 1.3);
      this.sy = clamp(this.H / 700, 0.6, 1.3);
      if (this.rows && this.rows.length && this.layoutW !== this.textWidth()) this.reflow();
      this.layoutW = this.textWidth();
    }

    textWidth() { return Math.max(80, Math.min(this.W - 28, MAX_TEXT_WIDTH)); }

    // Break a paragraph's words into lines that fit the current width.
    // A word with br set always starts a new line (e.g. a bullet point).
    wrap(words, space) {
      const maxW = this.textWidth();
      const lines = [];
      let cur = [], curW = 0;
      for (const w of words) {
        if (cur.length && (w.br || curW + space + w.w > maxW || cur.length >= MAX_WORDS_PER_LINE)) {
          lines.push(cur); cur = []; curW = 0;
        }
        cur.push(w);
        curW += (cur.length > 1 ? space : 0) + w.w;
      }
      if (cur.length) lines.push(cur);
      return lines;
    }

    // The window changed width: lay out the paragraphs on screen again,
    // keeping each one's position and every word's damage.
    reflow() {
      const blocks = [];
      for (const row of this.rows) if (!blocks.includes(row.block)) blocks.push(row.block);
      const rows = [];
      for (const block of blocks) {
        const old = this.rows.filter(r => r.block === block).sort((a, b) => a.y - b.y);
        const words = old.flatMap(r => r.words);
        const born = Math.min(...old.map(r => r.born));
        this.wrap(words, block.space).forEach((line, i) => {
          if (line.some(w => w.alive)) rows.push(this.layoutRow(block, line, old[0].y + i * this.lh, born));
        });
      }
      this.rows = rows;
    }

    layoutRow(block, words, y, born) {
      // A scattered block (filler lines) sits at a random spot across the width.
      const lineW = words.reduce((n, w) => n + w.w, 0) + block.space * (words.length - 1);
      let x = 14 + block.scatter * Math.max(0, this.textWidth() - lineW);
      for (const w of words) { w.x = x; x += w.w + block.space; }
      return { block, style: block.style, font: block.font, y, born, words };
    }

    hasTargets() {
      return this.invaders.some(i => !i.dead && i.y >= 0) ||
        this.rows.some(r => !r.dead && r.y > 0 && r.words.some(w => w.alive));
    }

    isEmpty() {
      return !this.invaders.length && !this.spawnQueue.length && !this.rows.length && !this.textQueue.length;
    }

    rowFont(style) {
      const italic = style === 'thinking' || style === 'status';
      return `${italic ? 'italic ' : ''}${style === 'prompt' ? 'bold ' : ''}${this.fs}px ${this.theme.font}`;
    }

    // ---------- inputs from the agent ----------

    addText(ev) {
      const style = ev.kind === 'prompt' ? 'prompt' : (ev.style || 'text');
      const ctx = this.ctx;
      // ev.look { scale, bold, italic } draws the text in the interface font
      // instead of the editor font (used for the "waiting" filler lines).
      const L = ev.look;
      const font = L ? `${L.italic ? 'italic ' : ''}${L.bold ? 'bold ' : ''}${Math.round(this.fs * (L.scale || 1))}px ${this.theme.uiFont}`
        : this.rowFont(style);
      ctx.font = font;
      const space = ctx.measureText(' ').width;
      // One queue entry per paragraph (blank-line separated); single newlines,
      // such as bullet lists, stay as line breaks inside it. Lines are only
      // wrapped when the paragraph enters, so they fit the window at that time.
      for (const para of cleanText(ev.text).split(/\n\s*\n/)) {
        const words = [];
        for (const textLine of para.split('\n')) {
          textLine.split(/\s+/).filter(Boolean).forEach((text, i) => {
            const hp = wordHp(text);
            words.push({ text, w: ctx.measureText(text).width, br: i === 0, alive: true, hp, maxHp: hp, crack: 0, x: 0 });
          });
        }
        if (words.length) this.textQueue.push({ style, words, space, font, scatter: !!ev.scatter });
      }
    }

    enqueueInvader(ev) {
      this.spawnQueue.push(ev);
    }

    resolve(id) {
      const inv = this.invaders.find(i => i.id === id);
      if (inv) inv.resolved = true;
    }

    // mode 'blast': the user is needed now. Everything on screen and
    // everything still waiting to fall is blown away at once.
    attention(mode) {
      if (mode === 'blast') return this.blast();
      this.frozen = true;
      this.bullets = [];
      this.spawnQueue = [];
      this.input.fire = false;
      const targets = [
        ...this.invaders.map(inv => ({ inv, y: inv.y })),
        ...this.rows.map(row => ({ row, y: row.y })),
      ].sort((a, b) => b.y - a.y);
      targets.forEach((t, i) => this.wipeQueue.push({ ...t, at: this.time + 0.15 + i * 0.06 }));
    }

    // colors: the two shockwave colours (an alert by default).
    blast(colors) {
      const [c1, c2] = colors || [this.theme.write, this.theme.error];
      this.frozen = true;
      this.bullets = [];
      this.spawnQueue = [];
      this.textQueue = [];
      this.wipeQueue = [];
      this.input.fire = false;
      const cx = this.W / 2, cy = this.H / 2; // centre of the request card
      this.shake = 0.7;
      this.whiteFlash = 1;
      this.shockwaves.push({ x: cx, y: cy, r: 0, age: 0, color: c1 });
      this.shockwaves.push({ x: cx, y: cy, r: 0, age: -0.12, color: c2 });
      const ctx = this.ctx;
      const fling = (ch, x, y, color, font) => {
        if (this.glyphs.length > MAX_GLYPHS) return;
        const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
        const s = rand(380, 900) * (0.6 + 0.4 * Math.min(1, 300 / d));
        this.glyphs.push({
          ch, x, y, font, color,
          vx: dx / d * s + rand(-80, 80), vy: dy / d * s + rand(-160, 40),
          rot: 0, vr: rand(-14, 14), age: 0, life: rand(1.0, 1.7),
        });
      };
      for (const row of this.rows) {
        const font = row.font || this.rowFont(row.style);
        ctx.font = font;
        const color = this.rowColor(row.style);
        for (const w of row.words) {
          if (!w.alive) continue;
          let x = w.x;
          for (const ch of w.text) {
            const cw = ctx.measureText(ch).width;
            fling(ch, x + cw / 2, row.y, color, font);
            x += cw;
          }
        }
      }
      const boxFont = `bold ${this.fs}px ${this.theme.font}`;
      ctx.font = boxFont;
      for (const inv of this.invaders) {
        const color = this.theme[inv.family] || this.theme.fg;
        let x = inv.x + 9;
        for (const ch of inv.text) {
          const cw = ctx.measureText(ch).width;
          fling(ch, x + cw / 2, inv.y + inv.h / 2, color, boxFont);
          x += cw;
        }
        this.burst(inv.x + inv.w / 2, inv.y + inv.h / 2, color, 24, 420);
      }
      this.burst(cx, cy, c1, 60, 700);
      this.rows = [];
      this.invaders = [];
      this.capsules = [];
    }

    // You sent Claude a new message: whatever is left of the last reply (read
    // already) is blown away at once, and play carries on.
    sweep() {
      if (!this.rows.length && !this.invaders.length && !this.textQueue.length && !this.wipeQueue.length) return;
      this.blast([this.theme.accent, this.theme.fg]);
      this.resume();
    }

    // A fresh start for a new round: drop every power-up, ball and falling drop.
    clearPowers() {
      this.spreads = [];
      this.missiles = [];
      this.mirrors = [];
      this.balls = [];
      this.capsules = [];
    }

    freeze() {
      this.frozen = true;
      this.bullets = [];
      this.input.fire = false;
    }

    resume() {
      this.frozen = false;
    }

    // ---------- simulation ----------

    // Lines the next queued paragraph will take (a long one enters in parts).
    nextBlockLines() {
      const p = this.textQueue[0];
      return Math.min(MAX_LINES_PER_BLOCK, this.wrap(p.words, p.space).length);
    }

    spawnBlock(startY) {
      const p = this.textQueue[0];
      const lines = this.wrap(p.words, p.space);
      const now = lines.slice(0, MAX_LINES_PER_BLOCK);
      if (lines.length > MAX_LINES_PER_BLOCK) {
        const rest = lines.slice(MAX_LINES_PER_BLOCK).flat();
        this.textQueue[0] = { style: p.style, words: rest, space: p.space, font: p.font, scatter: p.scatter };
      } else this.textQueue.shift();
      const block = { style: p.style, space: p.space, font: p.font, scatter: p.scatter ? Math.random() : 0 };
      now.forEach((words, i) => {
        this.rows.push(this.layoutRow(block, words, startY + i * this.lh, this.time));
        this.stats.words += words.length;
      });
    }

    tryPlace(ev) {
      const ctx = this.ctx;
      ctx.font = `bold ${this.fs}px ${this.theme.font}`;
      const isError = ev.kind === 'error';
      const text = isError ? '✖ ' + ev.label : ev.label;
      const w = Math.min(ctx.measureText(text).width + 18, this.W - 12);
      const h = this.fs + 12;
      for (let attempt = 0; attempt < 10; attempt++) {
        const x = rand(6, Math.max(6, this.W - w - 6));
        const clash = this.invaders.some(o => o.y < h * 2.4 && x < o.x + o.w + 10 && x + w + 10 > o.x);
        if (clash) continue;
        const travel = isError ? 16 : 26; // seconds from top to danger line
        this.invaders.push({
          id: ev.id, kind: isError ? 'error' : 'tool', family: isError ? 'error' : (ev.family || 'other'),
          text, x, y: -h, w, h,
          vx: rand(12, 30) * (Math.random() < 0.5 ? -1 : 1),
          vy: (this.dangerY + h) / travel,
          resolved: false,
          hp: BOX_HP, flash: 0,
        });
        this.stats.spawned++;
        return true;
      }
      return false;
    }

    burst(x, y, color, n, speed) {
      for (let i = 0; i < n; i++) {
        const a = rand(0, Math.PI * 2), s = rand(speed * 0.3, speed);
        this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: rand(0.35, 0.8), age: 0, color, size: rand(1.5, 3.5) });
      }
    }

    rowColor(style) {
      if (style === 'command') return this.theme.run;
      if (style === 'status') return this.theme.other;
      if (style === 'filler') return this.theme.other; // same as the "✻ Thinking…" indicator
      return style === 'prompt' ? this.theme.accent : style === 'thinking' ? this.theme.dim : this.theme.fg;
    }

    // Each hit cracks a word a little; the last one destroys it. `chain`:
    // whether destroying it may set off a chain explosion (not for missiles,
    // which already hit everything around them).
    hitWord(row, word, chain = true) {
      word.hp--;
      const color = this.rowColor(row.style);
      if (word.hp > 0) {
        word.crack = 1;
        this.burst(word.x + word.w / 2, row.y, color, 4, 60);
        return;
      }
      word.alive = false;
      this.stats.wordsShot++;
      this.score = this.stats.wordsShot;
      this.shatterWord(row, word, color);
      if (!row.words.some(w => w.alive)) row.dead = true;
      // Now and then the blast sets off its neighbours, which can cascade.
      if (chain && this.canChain() && Math.random() < CHAIN_CHANCE) {
        this.chains.push({ x: word.x, y: row.y, w: word.w, at: this.time + 0.12 });
      }
    }

    // Chain explosions help a plain ship, but not one that's already strong:
    // off with two or more mirror ships, two or more twin shots, or both kinds.
    canChain() {
      const m = this.mirrors.length, s = this.spreads.length;
      return m < 2 && s < 2 && !(m && s);
    }

    // A destroyed word bursts: its letters fly apart, with sparks and a small ring.
    shatterWord(row, word, color) {
      const cx = word.x + word.w / 2, y = row.y;
      this.burst(cx, y, color, 12 + Math.min(16, word.text.length * 2), 230);
      this.booms.push({ x: cx, y, age: 0, r: word.w / 2 + 14, color, life: 0.3 });
      const ctx = this.ctx;
      const font = row.font || this.rowFont(row.style);
      ctx.font = font;
      let x = word.x;
      for (const ch of word.text) {
        const cw = ctx.measureText(ch).width;
        if (this.glyphs.length < MAX_GLYPHS_WORD) {
          const dx = x + cw / 2 - cx;
          this.glyphs.push({
            ch, x: x + cw / 2, y, font, color,
            vx: dx * 6 + rand(-90, 90), vy: rand(-260, -60),
            rot: 0, vr: rand(-10, 10), age: 0, life: Infinity, fall: true, landed: null,
          });
        }
        x += cw;
      }
    }

    // A chain explosion: every word within reach takes one shot of damage.
    chainBlast(c) {
      const cx = c.x + c.w / 2;
      this.booms.push({ x: cx, y: c.y, age: 0, r: CHAIN_RADIUS + c.w / 2, color: this.theme.error, life: 0.35 });
      this.burst(cx, c.y, this.theme.error, 16, 200);
      this.shake = Math.max(this.shake, 0.12);
      for (const row of this.rows) {
        if (row.dead) continue;
        for (const w of row.words) {
          if (!w.alive) continue;
          const gap = Math.max(0, w.x - (c.x + c.w), c.x - (w.x + w.w)); // horizontal gap between words
          if (Math.hypot(gap, row.y - c.y) <= CHAIN_RADIUS) this.hitWord(row, w);
        }
      }
    }

    // A box takes BOX_HP damage before it breaks; each hit cracks it a little more.
    damageBox(inv, n) {
      inv.hp -= n;
      if (inv.hp <= 0) return this.kill(inv);
      inv.flash = 1;
      this.burst(inv.x + inv.w / 2, inv.y + inv.h / 2, this.theme[inv.family] || this.theme.fg, 5, 80);
    }

    kill(inv) {
      inv.dead = true;
      const color = this.theme[inv.family] || this.theme.fg;
      this.burst(inv.x + inv.w / 2, inv.y + inv.h / 2, color, 18, 170);
      this.stats.killed++;
      // Every box drops a power-up, any of them at random.
      const keys = Object.keys(POWERUPS);
      const type = keys[Math.floor(Math.random() * keys.length)];
      this.capsules.push({ type, x: inv.x + inv.w / 2, y: inv.y + inv.h / 2, vy: 135 * this.sy, r: 16, born: this.time });
    }

    // Ship x positions: the player, plus a mirror image while 'twin' is on.
    shipXs() {
      return [this.ship.x, ...this.mirrors.map(m => this.mirrorX(m))];
    }

    // Each mirror reflects your ship across its own vertical line: the first
    // across the middle, then the quarters, then the eighths. Positions that
    // would leave the screen fold back in, so every copy moves smoothly.
    mirrorX(m) {
      const c = MIRROR_AXES[m.slot % MIRROR_AXES.length] * this.W;
      let x = 2 * c - this.ship.x;
      if (x < 20) x = 40 - x;
      if (x > this.W - 20) x = 2 * (this.W - 20) - x;
      return clamp(x, 20, this.W - 20);
    }

    // `shipX`: the ship that caught it; `cap`: the capsule, where it touched.
    catchPower(type, shipX, cap) {
      const p = POWERUPS[type];
      this.stats.powerups++;
      const color = this.theme[p.colorKey];
      this.floaters.push({ x: cap.x, y: this.ship.y - 30, text: p.name, color, age: 0 });
      this.burst(cap.x, this.ship.y, color, 16, 160);
      if (type === 'ball') {
        this.launchBall(cap.x, shipX); // every ball caught adds another
        return;
      }
      if (type === 'spread') this.spreads.push(p.dur);
      if (type === 'missile') this.missiles.push(p.dur);
      if (type === 'twin') {
        let slot = 0;
        while (this.mirrors.some(m => m.slot === slot)) slot++;
        this.mirrors.push({ slot, left: p.dur });
      }
    }

    // The caught capsule turns into the ball right where it touched the
    // ship, and bounces off like any ball: where it hit sets the angle (see
    // the paddle in updateBall), with a little nudge so a dead-centre catch
    // doesn't go straight up.
    launchBall(x, shipX) {
      const r = 6;
      const off = clamp((x - shipX) / 29, -1, 1);
      const a = clamp(off + rand(-0.2, 0.2), -1, 1);
      this.balls.push({ x, y: this.ship.y - 12 - r, vx: Math.sin(a) * BALL_SPEED * this.sy,
        vy: -Math.cos(a) * BALL_SPEED * this.sy, r, trail: [] });
    }

    // The pong ball is explosive: around what it hit, every word and box
    // within BALL_BLAST_RADIUS takes one shot of damage. Smaller than a
    // missile's blast, and like it, never sets off chain explosions.
    ballBlast(x, y, hitBox, hitWord) {
      const R = BALL_BLAST_RADIUS, color = this.theme.accent;
      this.booms.push({ x, y, age: 0, r: R, color, life: 0.3 });
      this.burst(x, y, color, 14, 200);
      for (const inv of this.invaders) {
        if (inv === hitBox || inv.dead || inv.y < 0) continue;
        const nx = clamp(x, inv.x, inv.x + inv.w), ny = clamp(y, inv.y, inv.y + inv.h);
        if (Math.hypot(nx - x, ny - y) <= R) this.damageBox(inv, 1);
      }
      for (const row of this.rows) {
        if (row.dead) continue;
        for (const w of row.words) {
          if (w === hitWord || !w.alive) continue;
          if (Math.hypot(clamp(x, w.x, w.x + w.w) - x, row.y - y) <= R) this.hitWord(row, w, false);
        }
      }
    }

    updateBall(b, dt) {
      b.trail.unshift({ x: b.x, y: b.y });
      if (b.trail.length > 8) b.trail.pop();
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx); }
      if (b.x > this.W - b.r) { b.x = this.W - b.r; b.vx = -Math.abs(b.vx); }
      if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy); }

      // Tool boxes and words: damage one thing, bounce off it.
      const bounce = (top, bottom) => { b.vy = b.y < (top + bottom) / 2 ? -Math.abs(b.vy) : Math.abs(b.vy); };
      let hit = false;
      for (const inv of this.invaders) {
        if (!inv.dead && inv.y >= 0 && b.x + b.r > inv.x && b.x - b.r < inv.x + inv.w && b.y + b.r > inv.y && b.y - b.r < inv.y + inv.h) {
          this.damageBox(inv, BALL_DAMAGE); bounce(inv.y, inv.y + inv.h); hit = true;
          this.ballBlast(b.x, b.y, inv, null); break;
        }
      }
      if (!hit) {
        const half = this.lh * 0.42;
        for (const row of this.rows) {
          if (b.y + b.r < row.y - half || b.y - b.r > row.y + half) continue;
          const word = row.words.find(w => w.alive && b.x + b.r > w.x && b.x - b.r < w.x + w.w);
          if (word) { // the ball hits hard: BALL_DAMAGE shots' worth
            for (let k = 0; k < BALL_DAMAGE && word.alive; k++) this.hitWord(row, word);
            bounce(row.y - half, row.y + half);
            this.ballBlast(b.x, row.y, null, word);
            break;
          }
        }
      }

      // Paddle: any ship. Where it hits sets the angle, like Pong.
      if (b.vy > 0 && b.y + b.r >= this.ship.y - 12 && b.y < this.ship.y + 8) {
        for (const sx of this.shipXs()) {
          const off = (b.x - sx) / 29;
          if (Math.abs(off) <= 1.1) {
            const a = clamp(off, -1, 1) * 1.0; // up to ~57° from vertical
            b.vx = Math.sin(a) * BALL_SPEED * this.sy;
            b.vy = -Math.cos(a) * BALL_SPEED * this.sy;
            b.y = this.ship.y - 12 - b.r;
            this.burst(b.x, b.y + b.r, this.theme.accent, 6, 80);
            break;
          }
        }
      }
      if (b.y > this.H + 20) {
        b.lost = true;
        this.floaters.push({ x: clamp(b.x, 40, this.W - 40), y: this.ship.y - 30, text: 'ball lost', color: this.theme.dim, age: 0 });
      }
    }

    // A missile hit: every word and tool box within reach is destroyed outright.
    explode(x, y) {
      const R = MISSILE_RADIUS, color = this.theme.accent;
      this.booms.push({ x, y, age: 0, r: MISSILE_RADIUS, color: this.theme.accent, life: 0.4 });
      this.burst(x, y, color, 28, 260);
      this.burst(x, y, this.theme.fg, 12, 180);
      for (const inv of this.invaders) {
        if (inv.dead || inv.y < 0) continue;
        const nx = clamp(x, inv.x, inv.x + inv.w), ny = clamp(y, inv.y, inv.y + inv.h);
        const d = Math.hypot(nx - x, ny - y);
        if (d < 2) this.kill(inv);            // the box it hit breaks outright
        else if (d <= R) this.damageBox(inv, 1);
      }
      for (const row of this.rows) {
        if (row.dead) continue;
        for (const w of row.words) {
          if (!w.alive) continue;
          const nx = clamp(x, w.x, w.x + w.w);
          const d = Math.hypot(nx - x, row.y - y);
          if (d > R) continue;
          if (d < 2) w.hp = 1; // the word it hit is destroyed outright
          this.hitWord(row, w, false);
        }
      }
    }

    explodeRow(row, color) {
      row.dead = true;
      for (const w of row.words) if (w.alive) {
        w.alive = false;
        this.burst(w.x + w.w / 2, row.y, color, 5, 110);
      }
    }

    update(dt) {
      this.time += dt;
      this.flash = Math.max(0, this.flash - dt * 1.8);
      this.shake = Math.max(0, this.shake - dt);
      this.whiteFlash = Math.max(0, this.whiteFlash - dt * 2.5);
      for (const b of this.booms) b.age += dt;
      this.booms = this.booms.filter(b => b.age < b.life);
      for (const w of this.shockwaves) { w.age += dt; if (w.age > 0) w.r += (1400 - w.r * 0.9) * dt; }
      this.shockwaves = this.shockwaves.filter(w => w.age < 1.1);
      // Flying letters. A shattered word's letters (fall) drop all the way to
      // the bottom, land with a little bounce, slide to a stop and fade there.
      const floor = this.H - 6;
      // Slow-downs tuned per frame at 60 fps, made per second so they're the
      // same at any frame rate (a 120 Hz screen runs two shorter frames).
      const k = dt * 60, air = Math.pow(0.985, k), floorX = Math.pow(0.85, k), floorR = Math.pow(0.8, k);
      for (const g of this.glyphs) {
        g.age += dt; g.x += g.vx * dt; g.y += g.vy * dt; g.vy += 520 * dt;
        g.vx *= air; g.rot += g.vr * dt;
        if (g.fall && (g.x < 4 || g.x > this.W - 4)) { g.x = clamp(g.x, 4, this.W - 4); g.vx = -g.vx * 0.5; }
        if (g.fall && g.y >= floor) {
          g.y = floor;
          if (g.landed == null) {
            // Each letter bounces back differently: some barely, some a hop.
            g.landed = g.age; g.fadeAt = g.age + GROUND_STAY;
            g.vy = -Math.abs(g.vy) * rand(0.08, 0.45); g.vx += rand(-25, 25); g.vr *= rand(0.1, 0.6);
          }
          else { g.vy = 0; g.vx *= floorX; g.vr *= floorR; }
        }
        // Letters falling onto a ship bounce off its slanted sides, thrown
        // away from its centre (the ship is a triangle: tip 12 px above
        // ship.y, 21 px either side at its base, 6 px below).
        if (g.fall && g.vy > 0) {
          const top = this.ship.y - 12, base = this.ship.y + 6;
          if (g.y > top && g.y < base) {
            for (const sx of this.shipXs()) {
              const dx = g.x - sx, halfW = 21 * (g.y - top) / (base - top) + 3;
              if (Math.abs(dx) > halfW) continue;
              const away = Math.sign(dx) || (Math.random() < 0.5 ? -1 : 1);
              g.x = sx + away * halfW;
              g.vx = away * rand(200, 380) + this.shipVx * 0.6;
              g.vy = -Math.abs(g.vy) * rand(0.5, 0.9) - rand(80, 180);
              g.vr = away * rand(10, 24);
              break;
            }
          }
        }
        // A falling letter that meets a shot is knocked up and aside, once:
        // after that, shots pass through it (and the shot flies on).
        if (g.fall && g.landed == null && !g.shot) {
          for (const b of this.bullets) {
            if (b.dead || Math.abs(b.x - g.x) > BULLET_R + 5 || Math.abs(b.y - g.y) > BULLET_R + 7) continue;
            const side = Math.sign(g.x - b.x) || (Math.random() < 0.5 ? -1 : 1);
            g.shot = true;
            g.vx = side * rand(150, 300) + b.vx * 0.3;
            g.vy = -Math.abs(g.vy) * rand(0.15, 0.35) - rand(20, 70); // a small pop up
            g.vr = side * rand(8, 20);
            break;
          }
        }
        // A moving ship kicks resting letters aside and up; a kicked letter
        // rests a while longer.
        if (g.fall && !this.frozen && g.landed != null && g.y >= floor - 3 && Math.abs(this.shipVx) > 40) {
          for (const sx of this.shipXs()) {
            const dx = g.x - sx;
            if (Math.abs(dx) > KICK_REACH) continue;
            const away = Math.sign(dx) || Math.sign(this.shipVx);
            g.vx = this.shipVx * 0.6 + away * rand(40, 120);
            g.vy = -rand(70, 150) * Math.min(1, Math.abs(this.shipVx) / 400 + 0.4);
            g.vr = rand(-12, 12);
            g.y = floor - 1;
            g.landed = g.age;
            g.fadeAt = g.age + GROUND_STAY;
            break;
          }
        }
      }
      // Too many on screen: the oldest resting letters start fading now.
      let active = 0;
      for (const g of this.glyphs) if (!(g.fadeAt != null && g.age >= g.fadeAt)) active++;
      for (const g of this.glyphs) {
        if (active <= CROWD_GLYPHS) break;
        if (g.fall && g.fadeAt != null && g.age < g.fadeAt) { g.fadeAt = g.age; active--; }
      }
      this.glyphs = this.glyphs.filter(g => g.fall
        ? !(g.fadeAt != null && g.age > g.fadeAt + GROUND_FADE)
        : g.age < g.life && g.y < this.H + 40);

      // Effects run even while frozen.
      const drag = Math.pow(0.97, dt * 60);
      for (const p of this.particles) {
        p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= drag; p.vy *= drag;
      }
      this.particles = this.particles.filter(p => p.age < p.life);
      for (const f of this.floaters) { f.age += dt; f.y -= 28 * dt; }
      this.floaters = this.floaters.filter(f => f.age < 1.1);

      while (this.wipeQueue.length && this.wipeQueue[0].at <= this.time) {
        const { inv, row } = this.wipeQueue.shift();
        if (inv && !inv.dead) {
          inv.dead = true;
          this.burst(inv.x + inv.w / 2, inv.y + inv.h / 2, this.theme[inv.family] || this.theme.fg, 22, 220);
        }
        if (row && !row.dead) this.explodeRow(row, this.rowColor(row.style));
      }
      this.invaders = this.invaders.filter(i => !i.dead);
      this.rows = this.rows.filter(r => !r.dead);

      if (this.frozen) return;

      // Chain reactions that are due.
      const due = this.chains.filter(c => c.at <= this.time);
      this.chains = this.chains.filter(c => c.at > this.time);
      for (const c of due) this.chainBlast(c);

      // The next paragraph appears right away, just above the one on screen
      // (no lower than a third of the way down), so messages stay together.
      // It may start a line or two above the top edge and slide in.
      if (this.textQueue.length) {
        const first = this.lh * 0.9;
        const n = this.nextBlockLines();
        if (!this.rows.length) this.spawnBlock(first);
        else {
          const top = Math.min(...this.rows.map(r => r.y));
          const startY = Math.min(top - this.lh * 0.8 - n * this.lh, this.dangerY * 0.33);
          if (startY >= first - 2 * this.lh) this.spawnBlock(startY);
        }
      }
      // Slow enough to read; faster while more text is waiting, to keep up.
      const backlog = this.textQueue.length;
      const travel = backlog > 3 ? 8 : backlog > 0 ? 12 : 20; // seconds top → danger line
      // With textFloor set (Claude is done), the final message stops once its
      // lowest line reaches that fraction of the way down, and waits for you:
      // shoot the lowest line and the rest move down, letting new lines in.
      let step = this.dangerY / travel * dt;
      if (this.textFloor != null) {
        let lowest = -Infinity;
        for (const r of this.rows) if (!r.dead) lowest = Math.max(lowest, r.y);
        step = clamp(this.dangerY * this.textFloor - lowest, 0, step);
      }
      for (const row of this.rows) {
        row.y += step;
        if (row.y + this.lh * 0.4 >= this.dangerY) {
          this.stats.wordsLost += row.words.filter(w => w.alive).length;
          this.explodeRow(row, this.theme.dim);
        }
      }

      // Tool invaders, throttled.
      this.spawnTimer -= dt;
      if (this.spawnQueue.length && this.spawnTimer <= 0 && this.invaders.length < 10) {
        if (this.tryPlace(this.spawnQueue[0])) { this.spawnQueue.shift(); this.spawnTimer = 0.55; }
        else this.spawnTimer = 0.2;
      }

      // Ship.
      const inp = this.input;
      let dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
      let speed = 600 * this.sx;
      if (inp.targetX != null) {
        const dx = inp.targetX - this.ship.x;
        dir = Math.abs(dx) < 2 ? 0 : Math.sign(dx);
        speed = Math.min(820 * this.sx, Math.abs(dx) * 14);
      }
      const prevX = this.ship.x;
      this.ship.x = clamp(this.ship.x + dir * speed * dt, 20, this.W - 20);
      this.shipVx = dt > 0 ? (this.ship.x - prevX) / dt : 0; // kicks letters on the floor

      // Power-up timers.
      for (let i = 0; i < this.spreads.length; i++) this.spreads[i] -= dt;
      this.spreads = this.spreads.filter(t => t > 0);
      for (let i = 0; i < this.missiles.length; i++) this.missiles[i] -= dt;
      this.missiles = this.missiles.filter(t => t > 0);
      for (const m of this.mirrors) m.left -= dt;
      this.mirrors = this.mirrors.filter(m => m.left > 0);

      // Fire.
      this.fireTimer -= dt;
      if (dir || Math.abs(this.shipVx) > 1 || inp.fire) this.lastControl = this.time;
      this.dozing = inp.autofire && this.time - this.lastControl >= AUTOFIRE_IDLE; // see AUTOFIRE_IDLE
      // Auto-fire only while there's something on screen to hit, so the ship
      // goes quiet while Claude is waiting for your next message.
      // While Claude is idle (input.idle, set by the page) the ship never fires.
      if (!inp.idle && (inp.fire || (inp.autofire && !this.dozing && this.hasTargets())) && this.fireTimer <= 0) {
        const angles = spreadAngles(this.spreads.length);
        for (const sx of this.shipXs()) {
          for (const a of angles) {
            const missile = this.missiles.length > 0, v = (missile ? 560 : 680) * this.sy;
            this.bullets.push({ x: sx, y: this.ship.y - 12, vx: Math.sin(a) * v, vy: -Math.cos(a) * v, hits: new Set(), missile });
          }
        }
        this.fireTimer = inp.autofire && !inp.fire ? 0.18 : 0.07;
      }
      for (const b of this.bullets) { b.x += b.vx * dt; b.y += b.vy * dt; }

      for (const inv of this.invaders) {
        inv.flash = Math.max(0, (inv.flash || 0) - dt * 6);
        inv.y += inv.vy * dt;
        inv.x += inv.vx * dt;
        if (inv.x < 4) { inv.x = 4; inv.vx = Math.abs(inv.vx); }
        if (inv.x + inv.w > this.W - 4) { inv.x = this.W - 4 - inv.w; inv.vx = -Math.abs(inv.vx); }
        if (inv.y + inv.h >= this.dangerY) {
          inv.dead = true;
          this.burst(inv.x + inv.w / 2, this.dangerY, this.theme.dim, 10, 90);
        }
      }

      // Power-up capsules fall to the ship.
      for (const c of this.capsules) {
        c.y += c.vy * dt;
        const by = this.shipXs().find(sx => Math.abs(c.x - sx) < c.r + 22 && Math.abs(c.y - this.ship.y) < c.r + 12);
        if (by != null) {
          c.dead = true;
          this.catchPower(c.type, by, c);
        } else if (c.y > this.H + 20) c.dead = true;
      }
      this.capsules = this.capsules.filter(c => !c.dead);

      for (const b of this.balls) this.updateBall(b, dt);
      this.balls = this.balls.filter(b => !b.lost);

      // Collisions: tool boxes first (drawn on top), then words.
      const half = this.lh * 0.42;
      for (const b of this.bullets) {
        for (const inv of this.invaders) {
          if (!inv.dead && inv.y >= 0 && !b.hits.has(inv) && b.x + BULLET_R >= inv.x && b.x - BULLET_R <= inv.x + inv.w && b.y - BULLET_R <= inv.y + inv.h && b.y + BULLET_R >= inv.y) {
            b.dead = true;
            if (b.missile) this.explode(b.x, b.y); else this.damageBox(inv, 1);
            break;
          }
        }
        if (b.dead) continue;
        for (const row of this.rows) {
          if (row.dead || b.y - BULLET_R > row.y + half || b.y + BULLET_R < row.y - half) continue;
          // A shot that touches a word hits it; one that just misses a
          // short word (like ✻ or a) still does (see SHORT_WORD_REACH).
          const reach = (w, pad) => w.alive && !b.hits.has(w) && b.x + BULLET_R + 1 + pad >= w.x && b.x - BULLET_R - 1 - pad <= w.x + w.w;
          const word = row.words.find(w => reach(w, 0)) || row.words.find(w => reach(w, shortWordPad(w)));
          if (word) {
            b.dead = true;
            if (b.missile) this.explode(b.x, row.y); else this.hitWord(row, word);
            break;
          }
        }
      }
      // Bullets stop at the edge of the screen: nothing off-screen can be hit.
      this.bullets = this.bullets.filter(b => !b.dead && b.y > 0 && b.x > 0 && b.x < this.W);
      this.invaders = this.invaders.filter(i => !i.dead);
      this.rows = this.rows.filter(r => !r.dead);
    }

    // ---------- rendering ----------

    // The missile drop: a small upright rocket with fins, a window and a flame.
    drawRocketIcon(x, y, k) {
      const { ctx, theme: t } = this;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(k, k);
      ctx.fillStyle = t.accent; // flame
      ctx.globalAlpha = 0.35 + 0.3 * Math.random();
      ctx.beginPath(); ctx.moveTo(-4, 9); ctx.lineTo(0, 15 + Math.random() * 4); ctx.lineTo(4, 9); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = t.accent;
      ctx.beginPath(); // body with a pointed nose
      ctx.moveTo(0, -14);
      ctx.quadraticCurveTo(6, -8, 5, 0);
      ctx.lineTo(5, 9); ctx.lineTo(-5, 9); ctx.lineTo(-5, 0);
      ctx.quadraticCurveTo(-6, -8, 0, -14);
      ctx.fill();
      ctx.beginPath(); ctx.moveTo(5, 2); ctx.lineTo(10, 10); ctx.lineTo(5, 9); ctx.fill();    // right fin
      ctx.beginPath(); ctx.moveTo(-5, 2); ctx.lineTo(-10, 10); ctx.lineTo(-5, 9); ctx.fill(); // left fin
      ctx.fillStyle = t.bg; // window
      ctx.beginPath(); ctx.arc(0, -4, 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // A glowing bullet, drawn once (per colour and pixel density) and reused.
    bulletSprite() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const key = this.theme.fg + '|' + dpr;
      if (this._dot && this._dot.key === key) return this._dot;
      const half = BULLET_R + 10; // room for the glow
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil(half * 2 * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      g.fillStyle = this.theme.fg;
      g.shadowColor = this.theme.fg;
      g.shadowBlur = 8;
      g.beginPath(); g.arc(half, half, BULLET_R, 0, Math.PI * 2); g.fill();
      this._dot = { key, img: c, half };
      return this._dot;
    }

    drawMissile(b) {
      const { ctx, theme: t } = this;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(Math.atan2(b.vx, -b.vy));
      ctx.fillStyle = t.accent; // soft halo (cheaper than a blur)
      ctx.globalAlpha = 0.18;
      ctx.beginPath(); ctx.arc(0, 4, 10, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = t.accent; // flame
      ctx.globalAlpha = 0.35 + 0.3 * Math.random();
      ctx.beginPath(); ctx.moveTo(-2.5, 12); ctx.lineTo(0, 18 + Math.random() * 6); ctx.lineTo(2.5, 12); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = t.accent; // body with a pointed nose
      ctx.beginPath(); ctx.moveTo(0, -4); ctx.lineTo(3, 1); ctx.lineTo(3, 12); ctx.lineTo(-3, 12); ctx.lineTo(-3, 1); ctx.closePath(); ctx.fill();
      ctx.restore();
    }

    // A ring around the mirror ship that empties clockwise as its time runs out,
    // and blinks for the last 2 seconds.
    drawMirrorTimer(x, left) {
      const { ctx, theme: t } = this;
      const frac = clamp(left / POWERUPS.twin.dur, 0, 1);
      const cy = this.ship.y - 2, r = 19;
      if (left < 2 && Math.sin(this.time * 18) < 0) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineWidth = 1;
      ctx.strokeStyle = t.fg;
      ctx.globalAlpha = 0.07;
      ctx.beginPath(); ctx.arc(x, cy, r, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(x, cy, r, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    draw(overlayText) {
      const { ctx, theme: t, W, H, fs } = this;
      ctx.globalAlpha = 1;
      ctx.fillStyle = t.bg;
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      if (this.shake > 0) {
        const m = 16 * this.shake * this.shake;
        ctx.translate(rand(-m, m), rand(-m, m));
      }
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      // Text rows.
      for (const row of this.rows) {
        if (row.y < -this.lh) continue;
        ctx.font = row.font || this.rowFont(row.style);
        ctx.fillStyle = this.rowColor(row.style);
        ctx.globalAlpha = (row.style === 'thinking' ? 0.8 : row.style === 'filler' ? 0.7 : 0.95) * clamp((this.time - row.born) / 0.4, 0, 1);
        const base = ctx.globalAlpha;
        for (const w of row.words) {
          if (!w.alive) continue;
          const damage = (w.maxHp || 2) - w.hp;
          if (damage <= 0) { ctx.fillText(w.text, w.x, row.y); continue; }
          // Cracked: dimmer with each hit and one jagged crack per hit. Still readable.
          ctx.globalAlpha = base * Math.max(0.5, 1 - 0.4 * damage / (w.maxHp - 1 || 1));
          ctx.fillText(w.text, w.x, row.y);
          const y = row.y, h = this.fs * 0.55;
          ctx.save();
          ctx.globalAlpha = 1;
          ctx.strokeStyle = this.theme.bg;
          ctx.lineWidth = 1.6;
          for (let c = 0; c < damage; c++) {
            const cx = w.x + w.w * (c + 1) / (damage + 1), half = Math.min(w.w / (damage + 1), 16) * 0.45;
            ctx.beginPath();
            ctx.moveTo(cx - half, y - h);
            ctx.lineTo(cx - half * 0.2, y + 1);
            ctx.lineTo(cx + half * 0.2, y - 2);
            ctx.lineTo(cx + half, y + h);
            ctx.stroke();
          }
          ctx.restore();
          ctx.globalAlpha = base;
        }
      }
      ctx.globalAlpha = 1;

      // Tool invaders.
      ctx.font = `bold ${fs}px ${t.font}`;
      for (const inv of this.invaders) {
        const color = t[inv.family] || t.fg;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(inv.x, inv.y, inv.w, inv.h, 4);
        else ctx.rect(inv.x, inv.y, inv.w, inv.h);
        ctx.fillStyle = t.bg;
        ctx.globalAlpha = 0.92;
        ctx.fill();
        ctx.fillStyle = color;
        ctx.globalAlpha = (inv.kind === 'error' ? 0.3 : 0.16) + 0.5 * inv.flash;
        ctx.fill();
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = color;
        ctx.lineWidth = inv.kind === 'error' ? 2 : 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = inv.kind === 'error' ? t.fg : color;
        ctx.save();
        ctx.beginPath();
        ctx.rect(inv.x + 6, inv.y, inv.w - 12, inv.h);
        ctx.clip();
        ctx.fillText(inv.text, inv.x + 9, inv.y + inv.h / 2 + 1);
        // Cracks: one per hit taken, drawn across the box.
        const cracks = BOX_HP - inv.hp;
        if (cracks > 0) {
          ctx.strokeStyle = t.bg;
          ctx.lineWidth = 1.6;
          for (let k = 0; k < cracks; k++) {
            const cx = inv.x + inv.w * (k + 1) / (cracks + 1);
            ctx.beginPath();
            ctx.moveTo(cx - 3, inv.y);
            ctx.lineTo(cx + 3, inv.y + inv.h * 0.4);
            ctx.lineTo(cx - 2, inv.y + inv.h * 0.6);
            ctx.lineTo(cx + 4, inv.y + inv.h);
            ctx.stroke();
          }
        }
        ctx.restore();
        if (inv.kind === 'tool' && !inv.resolved) { // pulsing dot while the tool runs
          ctx.globalAlpha = 0.5 + 0.5 * Math.sin(this.time * 6);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(inv.x + inv.w - 1, inv.y + 1, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // Power-up drops: just the icon.
      ctx.font = `bold ${Math.round(fs * 2.3)}px ${t.font}`;
      ctx.textAlign = 'center';
      for (const c of this.capsules) {
        const p = POWERUPS[c.type];
        if (c.type === 'missile') { this.drawRocketIcon(c.x, c.y, fs / 10); continue; }
        ctx.fillStyle = t[p.colorKey];
        ctx.fillText(p.icon, c.x, c.y + 1);
      }
      ctx.textAlign = 'left';

      // Bullets: glowing dots, stamped from one pre-rendered image (a canvas
      // blur per bullet gets slow with mirrors and twin shots). Missiles: a
      // bigger body with a flame.
      const dot = this.bulletSprite();
      for (const b of this.bullets) {
        if (b.missile) continue;
        ctx.drawImage(dot.img, b.x - dot.half, b.y - dot.half, dot.half * 2, dot.half * 2);
      }
      for (const b of this.bullets) if (b.missile) this.drawMissile(b);

      // Explosion rings (missiles, destroyed words, chain reactions).
      for (const b of this.booms) {
        const k = b.age / b.life;
        ctx.save();
        ctx.globalAlpha = (1 - k) * 0.9;
        ctx.strokeStyle = b.color;
        ctx.lineWidth = 1.5 + 5 * (1 - k);
        ctx.beginPath(); ctx.arc(b.x, b.y, b.r * Math.sqrt(k), 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = (1 - k) * 0.15;
        ctx.fillStyle = b.color;
        ctx.fill();
        ctx.restore();
      }

      // Balls.
      for (const b of this.balls) {
        b.trail.forEach((p, i) => {
          ctx.globalAlpha = 0.25 * (1 - i / b.trail.length);
          ctx.fillStyle = t.accent;
          ctx.beginPath(); ctx.arc(p.x, p.y, b.r * (1 - i / 12), 0, Math.PI * 2); ctx.fill();
        });
        ctx.globalAlpha = 1;
        ctx.fillStyle = t.accent;
        ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill();
      }

      // Ships: yours shines; mirrors are lighter, each with its own timer ring.
      // While missiles are on, the ships flash in the missile colour, faster
      // in the last 1.5 s.
      const s = this.ship;
      const missileLeft = this.missiles.length ? Math.max(...this.missiles) : 0;
      const flash = missileLeft > 0 && !this.frozen && Math.sin(this.time * (missileLeft < 1.5 ? 30 : 14)) > 0;
      this.shipXs().forEach((x, i) => {
        const mirror = i > 0;
        if (mirror) this.drawMirrorTimer(x, this.mirrors[i - 1].left);
        ctx.save();
        ctx.globalAlpha = mirror ? 0.5 : 1;
        const color = this.frozen ? t.dim : flash ? t.accent : t.fg;
        ctx.fillStyle = color;
        if (!mirror && !this.frozen) { ctx.shadowColor = color; ctx.shadowBlur = 14; }
        ctx.beginPath();
        ctx.moveTo(x, s.y - 12);
        ctx.lineTo(x + 21, s.y + 6);
        ctx.lineTo(x, s.y + 2);
        ctx.lineTo(x - 21, s.y + 6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      });

      // Particles and floating scores.
      for (const p of this.particles) {
        ctx.globalAlpha = 1 - p.age / p.life;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x, p.y, p.size, p.size);
      }
      ctx.font = `bold ${fs}px ${t.font}`;
      ctx.textAlign = 'center';
      for (const f of this.floaters) {
        ctx.globalAlpha = 1 - f.age / 1.1;
        ctx.fillStyle = f.color;
        ctx.fillText(f.text, f.x, f.y);
      }
      ctx.globalAlpha = 1;

      // Blast: shockwaves and flying letters.
      for (const w of this.shockwaves) {
        if (w.age <= 0) continue;
        const a = 1 - w.age / 1.1;
        ctx.globalAlpha = a * 0.9;
        ctx.strokeStyle = w.color;
        ctx.lineWidth = 2 + 14 * a;
        ctx.beginPath();
        ctx.arc(w.x, w.y, w.r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.textAlign = 'center';
      let lastFont = null;
      for (const g of this.glyphs) {
        // Shattered letters are drawn dimmer than the word was; once landed
        // they rest a while (GROUND_STAY), then fade from fadeAt.
        ctx.globalAlpha = g.fall ? 0.5 * (g.fadeAt != null ? clamp(1 - (g.age - g.fadeAt) / GROUND_FADE, 0, 1) : 1) : 1 - g.age / g.life;
        ctx.fillStyle = g.color;
        if (g.font !== lastFont) { ctx.font = g.font; lastFont = g.font; }
        ctx.translate(g.x, g.y);
        ctx.rotate(g.rot);
        ctx.fillText(g.ch, 0, 0);
        ctx.rotate(-g.rot);
        ctx.translate(-g.x, -g.y);
      }
      ctx.globalAlpha = 1;
      ctx.restore(); // end shake

      // What Claude is doing right now (e.g. "✻ Thinking… 4s"), top left.
      if (this.status) {
        ctx.font = `italic ${fs}px ${t.font}`;
        ctx.textAlign = 'left';
        ctx.fillStyle = t.other;
        ctx.globalAlpha = 0.55 + 0.35 * Math.sin(this.time * 4);
        ctx.fillText(this.status, 12, 12);
        ctx.globalAlpha = 1;
        ctx.textAlign = 'center';
      }

      // Auto-fire stopped because you're away: a quiet hint by the ship.
      if (this.dozing && !this.frozen && this.hasTargets()) {
        ctx.font = `${fs - 1}px ${t.font}`;
        ctx.textAlign = 'center'; // set here: earlier drawing may leave it 'left'
        ctx.fillStyle = t.dim;
        ctx.globalAlpha = 0.5 + 0.3 * Math.sin(this.time * 3);
        ctx.fillText('move to fire', this.ship.x, this.ship.y - 30);
        ctx.globalAlpha = 1;
      }

      // A steady note, top right (e.g. "✓ Claude is done · final message").
      if (this.notice) {
        ctx.font = `${fs}px ${t.font}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = t.run;
        ctx.globalAlpha = 0.9;
        ctx.fillText(this.notice, W - 12, 12);
        ctx.globalAlpha = 1;
        ctx.textAlign = 'center';
      }

      if (overlayText) {
        ctx.font = `${fs - 1}px ${t.font}`;
        ctx.fillStyle = t.dim;
        ctx.globalAlpha = 0.85;
        ctx.textAlign = 'center';
        const lines = overlayText.split('\n'); // several lines, centred as a block
        lines.forEach((l, i) => ctx.fillText(l, W / 2, H * 0.5 + (i - (lines.length - 1) / 2) * this.lh));
        ctx.globalAlpha = 1;
      }

      if (this.whiteFlash > 0) {
        ctx.globalAlpha = this.whiteFlash * 0.55;
        ctx.fillStyle = t.fg;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
      }
      if (this.flash > 0) {
        ctx.globalAlpha = this.flash * 0.16;
        ctx.fillStyle = t.error;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
      }
      ctx.textAlign = 'left';
    }
  }

  root.TIGame = { Game };
})(typeof self !== 'undefined' ? self : this);
