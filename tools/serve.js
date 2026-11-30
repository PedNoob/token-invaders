#!/usr/bin/env node
/*
 * Dev server: plays the game in a normal browser (or VS Code's Simple Browser)
 * on http://localhost:8000. The VS Code extension doesn't need it.
 *
 *  - /vscode-theme.js is rebuilt from your VS Code settings on every load,
 *    so switching your VS Code theme only needs a reload.
 *  - /live/projects lists your Claude Code projects and /live/stream?project=<dir>
 *    streams one as server-sent events (see src/claude-logs.js for the events).
 *  - POST /live/alive?project=<dir> and POST /live/answer {id, answer} are the
 *    game's side of the permission hook (hooks/permission-hook.js).
 *
 *   node tools/serve.js [port]
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { themeScript } = require('./vscode_theme');
const logs = require('../src/claude-logs');
const hooks = require('../src/hook-setup');

const ROOT = path.join(__dirname, '../prototype');
const PORT = Number(process.argv[2]) || 8000;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.jsonl': 'text/plain', '.css': 'text/css' };

function streamProject(req, res, project) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  const stop = logs.follow(project, (event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`));
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { stop(); clearInterval(ping); });
}

logs.trimEventsFile();

// Only pages served by this server may talk to it. Checking the Host header
// stops a website from reaching it through DNS rebinding (its own domain
// pointed at 127.0.0.1), and checking Origin stops other sites' pages from
// sending it requests. Without this, a website could read your Claude Code
// sessions or answer Claude's prompts.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
function allowed(req) {
  if (!HOSTS.has(req.headers.host)) return false;
  const origin = req.headers.origin;
  return !origin || HOSTS.has(origin.replace(/^http:\/\//, ''));
}

http.createServer((req, res) => {
  if (!allowed(req)) { res.writeHead(403); return res.end(); }
  const u = new URL(req.url, 'http://localhost');
  let url;
  try { url = decodeURIComponent(u.pathname); } catch (_) { res.writeHead(400); return res.end(); }
  if (url === '/vscode-theme.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    return res.end(themeScript());
  }
  if (url === '/live/projects') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(logs.listProjects()));
  }
  if (url === '/live/stream') return streamProject(req, res, u.searchParams.get('project'));
  if (req.method === 'POST' && url === '/live/alive') {
    logs.heartbeat(u.searchParams.get('project'));
    res.writeHead(204);
    return res.end();
  }
  if (req.method === 'POST' && url === '/live/answer') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      try { const m = JSON.parse(body); logs.answer(m.id, m.answer); } catch (_) {}
      res.writeHead(204);
      res.end();
    });
    return;
  }

  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Token Invaders: http://localhost:${PORT}  (Ctrl+C to stop)`);
  if (hooks.status() !== 'installed') {
    console.log('Tip: to see (and answer) Claude Code’s prompts in the game, run: npm run hook:setup');
  } else {
    hooks.installScript(); // keep the installed hook script current
  }
});
