#!/usr/bin/env node
/*
 * Records docs/demo.gif: plays a short made-up session in headless Chrome
 * on a virtual clock (tools/demo/demo-page.js), saves every frame, and
 * encodes them with tools/demo/gif.swift. macOS with Google Chrome; nothing
 * to install.
 *
 *   node tools/demo/make_demo.js [out.gif] [--mp4 out.mp4]
 *
 * --mp4 also writes a full-resolution video (tools/demo/mp4.swift), for
 * sites that play video better than GIFs, like LinkedIn.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const args = process.argv.slice(2);
const mp4At = args.indexOf('--mp4');
const MP4 = mp4At >= 0 ? path.resolve(args.splice(mp4At, 2)[1]) : null;
const OUT = path.resolve(args[0] || path.join(ROOT, 'docs', 'demo.gif'));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FPS = 25, WIDTH = 640, HEIGHT = 420, SCALE = 2;
const AFTER_CARD_MS = 2600; // keep going this long after the permission card lands

// ---------- the session (Claude Code's .jsonl format) ----------

function session() {
  const start = Date.UTC(2026, 10, 30, 10, 0, 0);
  const recs = [];
  let n = 0, parent = null;
  const base = (type, t) => {
    const uuid = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const r = { parentUuid: parent, isSidechain: false, userType: 'external', cwd: '/Users/dev/projects/star-dash',
      sessionId: '00000000-0000-4000-8000-000000000000', version: '2.0.0', type, uuid,
      timestamp: new Date(start + t * 1000).toISOString() };
    parent = uuid;
    return r;
  };
  const prompt = (t, text) => recs.push({ ...base('user', t), message: { role: 'user', content: text } });
  const assistant = (t, block) => recs.push({ ...base('assistant', t), message: {
    id: `msg_${n}`, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [block], stop_reason: null } });
  const think = (t, text) => assistant(t, { type: 'thinking', thinking: text, signature: '' });
  const say = (t, text) => assistant(t, { type: 'text', text });
  const tool = (t, name, input, resultAt, result) => {
    const id = `toolu_demo${n}`;
    assistant(t, { type: 'tool_use', id, name, input });
    if (resultAt != null) recs.push({ ...base('user', resultAt), message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: id, content: result, is_error: false }] } });
  };

  prompt(0, 'Dashing lets the player clip through walls. Can you fix it?');
  think(0.6, 'A dash moves 30 px in one frame and walls are 16 px thick, so the collision check never sees an overlap.');
  // The test runs first, so its box (and the pong ball it drops) comes early.
  tool(1.0, 'Bash', { command: 'npm test -- dash', description: 'Run the dash tests' }, 1.6,
    'FAIL  test/dash.test.ts\n  ✕ dash stops at walls (player ended inside the wall)');
  say(2.0, 'The dash moves the player 30 px in a single frame, but walls are only 16 px thick, ' +
    'so the collision check never sees an overlap. I’ll split the dash into small steps and test each one.');
  say(4.2, 'The test fails the way I expected. Here is the fix: dash in 4 px steps and stop at the first wall.');
  say(6.2, 'Fixed. The player now stops right at the wall, even at full dash speed. Let me run the tests again and commit.');
  tool(9.4, 'Bash', { command: 'npm test -- dash && git commit -am "Stop dashing through walls"',
    description: 'Run the tests and commit' }, null); // waits for permission
  return recs.map(r => JSON.stringify(r)).join('\n') + '\n';
}

// ---------- the page: a copy of the game with the demo session ----------

function preparePage(dir) {
  fs.cpSync(path.join(ROOT, 'prototype'), dir, { recursive: true });
  fs.rmSync(path.join(dir, 'vscode-theme.js'), { force: true }); // VS Code's default colours, not yours
  fs.writeFileSync(path.join(dir, 'sample', 'sample-session.js'), `window.TI_SAMPLE_JSONL = ${JSON.stringify(session())};\n`);
  fs.copyFileSync(path.join(__dirname, 'demo-page.js'), path.join(dir, 'demo-page.js'));
  let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  html = html.replace(/\s*<script src="(vscode-theme|js\/theme)\.js"><\/script>/g, '');
  html = html.replace('<script src="js/game.js">', '<script src="demo-page.js"></script>\n  <script src="js/game.js">');
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  return path.join(dir, 'index.html');
}

// ---------- Chrome over the DevTools protocol ----------

async function launch(profile) {
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = '';
    chrome.stderr.on('data', d => { err += d; const m = err.match(/ws:\/\/[^\s]+/); if (m) resolve(m[0]); });
    chrome.on('exit', () => reject(new Error('Chrome exited:\n' + err)));
  });
  const port = new URL(wsUrl).port;
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map(), listeners = [];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id); pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    } else if (m.method) listeners.forEach(l => l(m));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const once = method => new Promise(r => { const l = m => { if (m.method === method) { listeners.splice(listeners.indexOf(l), 1); r(m); } }; listeners.push(l); });
  return { send, once, close: () => { ws.close(); chrome.kill(); } };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-demo-'));
  const framesDir = path.join(tmp, 'frames');
  fs.mkdirSync(framesDir);
  const page = preparePage(path.join(tmp, 'page'));
  const cdp = await launch(path.join(tmp, 'profile'));
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE, mobile: false });
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: 'file://' + page });
    await loaded;

    const step = 1000 / FPS;
    let cardAt = null, saved = 0;
    for (let t = 0; t < 60000; t += step) {
      const r = await cdp.send('Runtime.evaluate', { expression: `__step(${step})`, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page error');
      const state = r.result.value;
      if (state.card === 'permission' && cardAt == null) cardAt = t;
      if (!saved && !state.rows) continue; // start once the first words are on screen
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(framesDir, `${String(saved++).padStart(4, '0')}.png`), Buffer.from(shot.data, 'base64'));
      if (cardAt != null && t - cardAt >= AFTER_CARD_MS) break;
    }
    console.log(`${saved} frames (${(saved / FPS).toFixed(1)} s)${cardAt == null ? ' — the permission card never came!' : ''}`);
  } finally { cdp.close(); }

  const bin = path.join(tmp, 'gif');
  execFileSync('swiftc', ['-O', '-suppress-warnings', path.join(__dirname, 'gif.swift'), '-o', bin], { stdio: 'inherit' });
  execFileSync(bin, [framesDir, OUT, String(FPS), String(WIDTH)], { stdio: 'inherit' });
  console.log(`${path.relative(process.cwd(), OUT)}: ${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB  (frames in ${framesDir})`);
  if (MP4) {
    const mp4Bin = path.join(tmp, 'mp4');
    execFileSync('swiftc', ['-O', '-suppress-warnings', path.join(__dirname, 'mp4.swift'), '-o', mp4Bin], { stdio: 'inherit' });
    execFileSync(mp4Bin, [framesDir, MP4, String(FPS)], { stdio: 'inherit' });
    console.log(`${path.relative(process.cwd(), MP4)}: ${(fs.statSync(MP4).size / 1e6).toFixed(1)} MB`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
