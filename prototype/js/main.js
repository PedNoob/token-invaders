/* Token Invaders — prototype wiring: replay → session → game, plus controls. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const canvas = $('game');
  const game = new TIGame.Game(canvas);
  const touch = window.matchMedia('(pointer: coarse)').matches;

  let records = [];
  let sourceName = '';
  let session, replay;
  let speed = 1;
  let paused = false;
  let banner = null;
  let lastText = '';
  // Live mode: follow a Claude Code session file through tools/serve.js.
  // Where live sessions come from: the VS Code extension (window.TI_HOST, set
  // by its webview) or the dev server (tools/serve.js) over HTTP.
  const host = window.TI_HOST || {
    projects: () => fetch('/live/projects').then(r => r.json()),
    open(project, on) {
      const es = new EventSource('/live/stream?project=' + encodeURIComponent(project));
      for (const type of ['session', 'history', 'line', 'permission', 'permission-released']) es.addEventListener(type, e => on(type, e.data));
      return { close: () => es.close() };
    },
    alive: project => fetch('/live/alive?project=' + encodeURIComponent(project), { method: 'POST' }).catch(() => {}),
    answer: (id, answer) => fetch('/live/answer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, answer }),
    }).catch(() => {}),
  };
  const canLive = !!window.TI_HOST || location.protocol.startsWith('http');
  let live = null; // { project, label, t0, conn, records }
  let backToLive = null; // project to return to after replaying a live round
  const liveNow = () => performance.now() - live.t0;

  game.input.autofire = true; // always on; holding Space or the mouse fires faster
  if (window.TITheme) TITheme.onChange(() => game.readTheme());

  // ---------- session plumbing ----------

  let bannerTimer = null;
  let pendingDone = null; // "Claude is done", held until its last words have played out
  let asking = null;      // live permission request: { id, wait, name, input }; wait = the hook waits for our answer
  // Claude's in-between activity: thinking time and tokens.
  let thinkingSince = null; // clock (ms) when Claude started working on its next message
  let lastWaitTs = null;    // log time of the prompt / tool result Claude is answering
  let seenMsgs = new Set();
  let tokensOut = 0;
  // Filler while Claude works: Claude's last sentence (e.g. "Let me run the
  // tests:") repeats until it's done, or "waiting for Claude…".
  let lastSaid = '';
  let fillerAt = 0;   // clock of the last filler line
  let fillerGap = 0;  // random wait before the next one

  function onSessionEvent(e) {
    switch (e.type) {
      case 'spawn':
        game.enqueueInvader(e.ev);
        if (e.ev.kind === 'error') startThinking(e.ev.ts); else thinkingSince = null;
        // Bash commands also fall as a line of text, so you can read what runs.
        if (e.ev.kind === 'tool' && e.ev.name === 'Bash' && e.ev.detail) {
          const cmd = e.ev.detail.split('\n')[0].trim();
          game.addText({ kind: 'reasoning', style: 'command', text: '$ ' + (cmd.length > 140 ? cmd.slice(0, 139) + '…' : cmd) });
        }
        break;
      case 'resolved': game.resolve(e.id); startThinking(e.ts); break;
      case 'meta': onUsage(e.ev); break;
      case 'backdrop':
        if (e.ev.kind === 'prompt') { startThinking(e.ev.ts); game.sweep(); game.clearPowers(); } // new message from you: start fresh
        else thinkingSince = null;
        game.addText(e.ev);
        if (e.ev.kind === 'reasoning' && e.ev.style === 'text') { lastText = e.ev.text; lastSaid = lastSentence(e.ev.text); }
        if (e.ev.kind === 'prompt') lastSaid = '';
        break;
      case 'attention':
        // A replay knows what comes next: a slow tool isn't a permission
        // prompt, and a pause isn't the end. Only the real end gets a banner,
        // so no text is cleared away mid-round. (The sample keeps its staged
        // permission prompt so the blast can be seen.)
        if (replay && sourceName !== 'sample session' && (e.reason === 'permission' || !replay.finished)) break;
        if (e.reason === 'permission') {
          // The request card slams in and its impact sets off the blast.
          game.freeze();
          showBanner(e);
          const card = document.querySelector('#banner .card');
          let fired = false;
          const boom = () => {
            if (fired) return;
            fired = true;
            game.attention('blast');
            card.classList.add('impact');
            try { navigator.vibrate && navigator.vibrate([60, 40, 120]); } catch (_) {}
          };
          card.addEventListener('animationend', boom, { once: true });
          clearTimeout(bannerTimer);
          bannerTimer = setTimeout(boom, 300); // in case animations are off
        } else {
          pendingDone = e; // shown from frame() once all of Claude's text is off the board
        }
        break;
      case 'attention-clear':
        // Claude moved on (you answered in Claude Code): let a waiting hook go.
        if (asking && asking.wait) host.answer(asking.id, { kind: 'pass' });
        asking = null;
        pendingDone = null; game.resume(); hideBanner();
        break;
    }
  }

  function load(text, name) {
    stopLive();
    backToLive = null;
    records = TIParser.parseJsonl(text);
    sourceName = name;
    restart();
  }

  // The last round: everything from the last message you typed to now.
  function lastRound(recs) {
    let start = 0;
    recs.forEach((rec, i) => {
      if (TIParser.recordToEvents(rec).some(ev => ev.kind === 'prompt')) start = i;
    });
    return recs.slice(start);
  }

  function replayLastRound() {
    const recs = lastRound(live ? live.records : records);
    if (!recs.some(r => TIParser.recordToEvents(r).length)) return;
    if (live) { backToLive = { project: live.project, label: live.label }; stopLive(); }
    records = recs;
    sourceName = backToLive ? `last round · ${backToLive.label}` : 'last round';
    restart();
  }

  // Live sessions don't guess at permission prompts: the PermissionRequest
  // hook tells us when one is really shown (see startLive).
  function nowClock() { return live ? liveNow() : (replay ? replay.now : 0); }

  // A prompt or tool result arrived: Claude is now working on its answer.
  function startThinking(ts) {
    thinkingSince = nowClock();
    if (ts != null && !isNaN(ts)) lastWaitTs = ts;
  }

  const fmtTokens = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);

  // First record of each Claude message: count its tokens, and if it thought
  // first, drop a "✻ Thought for 4s · 1.5k tokens" line into the game.
  function onUsage(ev) {
    thinkingSince = null;
    if (seenMsgs.has(ev.msgId)) return;
    seenMsgs.add(ev.msgId);
    tokensOut += ev.output;
    if (!ev.hasThinking && !ev.thinkingTokens) return;
    const secs = lastWaitTs != null && !isNaN(ev.ts) ? Math.round((ev.ts - lastWaitTs) / 1000) : 0;
    const parts = [secs >= 1 ? `✻ Thought for ${secs}s` : '✻ Thought'];
    if (ev.output) parts.push(`${fmtTokens(ev.output)} tokens`);
    game.addText({ kind: 'reasoning', style: 'status', text: parts.join(' · ') });
  }

  function lastSentence(text) {
    const s = plain(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?:])\s+/).filter(Boolean).pop() || '';
    return s.length > 90 ? s.slice(0, 89) + '…' : s;
  }

  // While Claude is working (thinking, or a tool is running) and the board is
  // quiet, drop a filler line now and then.
  function maybeFiller(clock) {
    const toolRunning = session.pending.size > 0;
    const thinking = thinkingSince != null && clock - thinkingSince < 120000;
    if (!toolRunning && !thinking) return;
    if (banner || paused || game.textQueue.length) return;
    const since = Math.max(toolRunning ? clock - Math.min(...[...session.pending.values()].map(p => p.since)) : 0,
      thinking ? clock - thinkingSince : 0);
    if (since < 1500 || clock - fillerAt < fillerGap) return;
    const top = game.rows.length ? Math.min(...game.rows.map(r => r.y)) : Infinity;
    if (top < game.lh * 3) return;
    // Thinking: "✻ Thinking for 4s", counting up with each new line.
    let text = `✻ Thinking for ${Math.max(1, Math.round((clock - thinkingSince) / 1000))}s`;
    if (toolRunning) {
      const p = [...session.pending.values()].pop().ev;
      text = lastSaid || (p.description ? p.description + '…' : 'running ' + p.label + '…');
    }
    // One consistent look (interface font, italic), but each line lands at a
    // random spot across the width so they don't stack in a column.
    game.addText({ kind: 'reasoning', style: 'filler', text, look: { scale: 1, italic: true }, scatter: true });
    fillerAt = clock;
    fillerGap = 1000; // one line a second
  }

  function freshSession(isLive) {
    pendingDone = null;
    lastSaid = '';
    fillerAt = fillerGap = 0;
    thinkingSince = lastWaitTs = null;
    seenMsgs = new Set();
    tokensOut = 0;
    game.reset();
    hideBanner();
    lastText = '';
    session = new TISession.AgentSession(onSessionEvent, { permissionWaitMs: isLive ? Infinity : 6000, doneIdleMs: 5000 });
  }

  function startLive(project) {
    stopLive();
    freshSession(true);
    replay = null;
    backToLive = null;
    live = { project, label: '', t0: performance.now(), records: [], conn: null };
    const me = live;
    me.conn = host.open(project, (type, data) => {
      if (live !== me) return;
      if (type === 'session') me.label = JSON.parse(data).project;
      else if (type === 'history') {
        // The round so far, before we connected: kept for "Last round", not played.
        const rec = TIParser.parseLine(data);
        if (rec) me.records.push(rec);
      } else if (type === 'line') {
        const rec = TIParser.parseLine(data);
        if (rec) me.records.push(rec);
        for (const ev of TIParser.recordToEvents(rec)) session.push(ev, liveNow());
      } else if (type === 'permission') {
        const { tool_name: name, tool_input: input, id, wait, always } = JSON.parse(data);
        if (asking && asking.wait) host.answer(asking.id, { kind: 'pass' }); // superseded
        asking = { id, wait: !!(wait && id), name, input: input || {}, always: !!always, toolId: null };
        asking.toolId = findToolCall(asking);
        // The card stays until this tool call has a result (answered, here or
        // in Claude Code) or you send Claude a message. Other log lines (e.g.
        // the next of several tool calls) don't close it.
        const me = asking;
        session.attention = 'permission';
        session.clearsAttention = ev => {
          if (ev.kind === 'prompt') return true;
          if (ev.kind === 'tool' && !me.toolId && sameCall(me, ev)) me.toolId = ev.id;
          return ev.kind === 'result' && (me.toolId ? ev.id === me.toolId : true);
        };
        onSessionEvent({
          type: 'attention', reason: 'permission', name,
          label: TIParser.toolLabel(name, input), detail: TIParser.toolDetail(name, input),
          description: (input && input.description) || '',
        });
      } else if (type === 'permission-released') {
        // The hook stopped waiting (timed out, or the game was hidden):
        // Claude Code is asking you itself now.
        const { id } = JSON.parse(data);
        if (asking && asking.id === id && asking.wait) { asking.wait = false; if (banner === 'permission') answerInClaude(); }
      }
    });
    heartbeat();
    syncMode();
  }

  // Which logged tool call a permission prompt is about: same tool, same input.
  const stable = v => Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
    : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'
      : JSON.stringify(v);
  function sameCall(a, ev) {
    try { return ev.name === a.name && stable(ev.input) === stable(a.input); } catch (_) { return false; }
  }
  function findToolCall(a) {
    for (const [id, p] of session.pending) if (sameCall(a, p.ev)) return id;
    return null;
  }

  // While live, tell the hook we're watching this project, so it waits for
  // answers from the game. Stopped or closed: it leaves it to Claude Code.
  function heartbeat() {
    if (live && host.alive) host.alive(live.project);
  }
  setInterval(heartbeat, 1000);

  function stopLive() {
    if (asking && asking.wait) host.answer(asking.id, { kind: 'pass' });
    asking = null;
    if (live && live.conn) live.conn.close();
    live = null;
    syncMode();
  }

  function restart() {
    if (live) return startLive(live.project);
    freshSession();
    replay = new TISession.Replay(records);
    if (!replay.items.length) showBanner({ reason: 'empty' });
  }

  // ---------- banner ----------

  const plain = s => String(s || '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim();

  function closeAndResume() { hideBanner(); game.resume(); }

  // Your answer goes to the waiting hook, which hands it to Claude Code.
  function sendAnswer(answer) {
    if (asking && asking.wait) host.answer(asking.id, answer);
    asking = null;
    session.attention = null; // answered: carry on without waiting for the result
    session.clearsAttention = null;
    closeAndResume();
  }

  // The hook stopped waiting, so only Claude Code can take the answer now.
  // The card stays (buttonless) until Claude carries on.
  function answerInClaude() {
    if (asking) asking.wait = false;
    $('banner-actions').textContent = '';
    $('banner-foot').textContent = 'Answer in Claude Code; the game carries on once you do.';
  }

  // Claude Code's own words for a permission prompt.
  const promptTitle = name =>
    name === 'Bash' ? 'Bash command'
      : /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name || '') ? (name === 'Write' ? 'Create file' : 'Edit file')
        : name === 'WebFetch' ? 'Fetch'
          : (name || 'Tool use');
  const OR_IN_CLAUDE = 'Or answer in Claude Code.';

  // AskUserQuestion: one question at a time, its options as buttons.
  function showQuestion(questions, i, answers) {
    const q = questions[i] || {};
    const opts = Array.isArray(q.options) ? q.options : [];
    const picked = new Set();
    const next = () => {
      if (i + 1 < questions.length) showQuestion(questions, i + 1, answers);
      else sendAnswer({ kind: 'answers', answers });
    };
    const actions = opts.map(o => ({
      label: o.label,
      run: q.multiSelect
        ? ev => { picked.has(o.label) ? picked.delete(o.label) : picked.add(o.label); ev.target.classList.toggle('primary', picked.has(o.label)); }
        : () => { answers[q.question] = o.label; next(); },
    }));
    if (q.multiSelect) actions.push({ label: 'Submit', kind: 'primary', run: () => { if (!picked.size) return; answers[q.question] = [...picked].join(', '); next(); } });
    renderCard('permission', {
      title: (q.header || 'Question') + (questions.length > 1 ? ` (${i + 1}/${questions.length})` : ''),
      msg: q.question || '',
      code: opts.filter(o => o.description).map(o => `${o.label}: ${o.description}`).join('\n'),
      body: q.multiSelect ? 'Select one or more, then Submit.' : '',
      foot: OR_IN_CLAUDE,
      actions,
    });
  }

  function showBanner(e) {
    banner = e.reason;
    const s = game.stats;
    let title, msg = '', code = '', body = '', foot = '', actions;
    if (e.reason === 'permission') {
      const questions = asking && asking.name === 'AskUserQuestion' && Array.isArray(asking.input.questions) ? asking.input.questions : null;
      if (live && asking && asking.wait && questions && questions.length) return showQuestion(questions, 0, {});
      title = questions ? (questions[0].header || 'Question') : promptTitle(e.name);
      msg = questions ? questions.map(q => q.question).join('\n') : e.description || '';
      code = questions ? '' : e.detail || e.label || '';
      body = questions ? '' : 'Do you want to proceed?';
      if (live && asking && asking.wait) {
        actions = [{ label: 'Yes', kind: 'primary', run: () => sendAnswer({ kind: 'allow' }) }];
        if (asking.always) actions.push({ label: 'Yes, and don’t ask again', run: () => sendAnswer({ kind: 'always' }) });
        actions.push({ label: 'No', kind: 'danger', run: () => sendAnswer({ kind: 'deny' }) });
        foot = OR_IN_CLAUDE;
      } else if (live) {
        actions = [];
        foot = 'Answer in Claude Code; the game carries on once you do.';
      } else {
        foot = 'Replay: these buttons just close this. Live, they answer Claude.';
        actions = [
          { label: 'Yes', kind: 'primary', run: closeAndResume },
          { label: 'No', kind: 'danger', run: closeAndResume },
        ];
      }
    } else if (e.reason === 'done') {
      const finished = replay && replay.finished;
      title = finished || live ? 'Claude is done' : 'Claude stopped';
      msg = plain(lastText);
      body = `${s.wordsShot} of ${s.words} words destroyed · ${s.powerups} power-up${s.powerups === 1 ? '' : 's'} caught`;
      // No buttons: the card just waits and closes itself when Claude does something.
      actions = [];
      foot = live ? 'Watching for Claude…'
        : finished ? 'Replay finished · ⟲ Last round to watch again, ● Live to follow Claude'
          : 'Watching the replay…';
    } else {
      title = 'Nothing to play';
      body = 'There is no Claude Code activity to replay yet.';
      actions = [{ label: 'Use the sample', kind: 'primary', run: () => load(window.TI_SAMPLE_JSONL, 'sample session') }];
    }
    renderCard(e.reason, { title, msg, code, body, foot, actions });
  }

  function renderCard(reason, { title, msg = '', code = '', body = '', foot = '', actions = [] }) {
    banner = reason;
    $('banner-title').textContent = title;
    $('banner-msg').textContent = msg;
    $('banner-code').textContent = code;
    $('banner-body').textContent = body;
    $('banner-foot').textContent = foot;
    const box = $('banner-actions');
    box.textContent = '';
    const guarded = reason === 'permission';
    for (const a of actions) {
      const btn = document.createElement('button');
      btn.textContent = a.label;
      btn.className = a.kind || '';
      btn.addEventListener('click', a.run);
      // No accidental answers while you were busy firing.
      if (guarded) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 800); }
      box.appendChild(btn);
    }
    $('banner').querySelector('.card').classList.remove('impact');
    $('banner').dataset.reason = reason;
    $('banner').classList.add('show');
  }

  function hideBanner() {
    banner = null;
    clearTimeout(bannerTimer);
    $('banner').classList.remove('show');
  }

  // ---------- controls ----------

  function setPaused(p) {
    paused = p;
    $('btn-pause').textContent = paused ? '▶' : '❚❚';
    $('btn-pause').setAttribute('aria-label', paused ? 'Resume' : 'Pause');
  }
  $('btn-pause').addEventListener('click', () => setPaused(!paused));
  $('btn-speed').addEventListener('click', () => {
    speed = speed === 1 ? 2 : speed === 2 ? 4 : 1;
    $('btn-speed').textContent = speed + '×';
  });
  $('btn-restart').addEventListener('click', restart);
  $('btn-round').addEventListener('click', replayLastRound);
  $('btn-sample').addEventListener('click', () => load(window.TI_SAMPLE_JSONL || '', 'sample session'));
  $('btn-live').addEventListener('click', () => { if ($('live-project').value) startLive($('live-project').value); });
  $('live-project').addEventListener('change', e => { pickedProject = true; startLive(e.target.value); });
  function syncMode() {
    $('btn-live').classList.toggle('on', !!live);
    $('btn-sample').classList.toggle('on', !live && sourceName === 'sample session');
    $('btn-speed').hidden = !!live;
  }
  // In VS Code: a "Set up prompts" button while the hook isn't set up.
  if (window.TI_HOST && window.TI_HOST.hookStatus) {
    window.TI_HOST.onHook = status => { $('btn-hook').hidden = status === 'installed' || status === 'no-claude'; };
    $('btn-hook').addEventListener('click', () => window.TI_HOST.setupHook());
    window.TI_HOST.hookStatus();
  }

  // Live: follow the project Claude was most recently active in. Checked
  // every few seconds, so the game finds Claude's first session (e.g. on a
  // new computer) and moves to another project when Claude does, unless you
  // picked one yourself.
  let pickedProject = false, lastActive = 0;
  function listProjects(projects) {
    const sel = $('live-project'), keep = sel.value;
    sel.textContent = '';
    for (const p of projects) sel.add(new Option(p.label, p.id));
    if (keep && projects.some(p => p.id === keep)) sel.value = keep;
    sel.hidden = $('btn-live').hidden = false;
  }
  async function checkProjects() {
    let projects = [];
    try { projects = await host.projects(); } catch (_) {}
    if (!projects.length) return;
    const newest = projects[0];
    const known = [...$('live-project').options].map(o => o.value).join('|');
    if (known !== projects.map(p => p.id).join('|')) listProjects(projects);
    const following = live && !replay ? live.project : null;
    if (!lastActive) {
      // First sessions seen: start following, unless you're watching a replay.
      lastActive = newest.active;
      if (!replay || sourceName === 'no live session') { $('live-project').value = newest.id; startLive(newest.id); }
      return;
    }
    // Claude moved to another project: follow it. (Only once the one we
    // follow has gone quiet, so two sessions working at once don't make it
    // flip back and forth.)
    const cur = projects.find(p => p.id === following);
    if (!pickedProject && following && newest.id !== following && newest.active > lastActive &&
        (!cur || newest.active - cur.active > 15000)) {
      $('live-project').value = newest.id;
      startLive(newest.id);
    }
    lastActive = Math.max(lastActive, newest.active);
  }
  function initLive() {
    checkProjects();
    setInterval(checkProjects, 3000);
  }

  const keys = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'fire' };
  window.addEventListener('keydown', e => {
    if (e.target && e.target.tagName === 'BUTTON' && (e.code === 'Space' || e.code === 'Enter') && banner === 'permission') e.preventDefault();
    if (e.target && e.target.tagName === 'BUTTON' && e.code === 'Space') e.preventDefault();
    if (keys[e.code]) { game.input[keys[e.code]] = true; e.preventDefault(); }
    if (e.code === 'KeyP') setPaused(!paused);
    if (e.code === 'Enter' && banner && banner !== 'permission') { const b = document.querySelector('#banner-actions button'); if (b) b.click(); }
  });
  window.addEventListener('keyup', e => {
    if (keys[e.code]) { game.input[keys[e.code]] = false; e.preventDefault(); }
  });

  // Touch / mouse: hold and drag to steer.
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    game.input.targetX = e.offsetX;
    if (!touch) game.input.fire = true;
  });
  canvas.addEventListener('pointermove', e => {
    if (game.input.targetX != null) game.input.targetX = e.offsetX;
  });
  const release = () => { game.input.targetX = null; game.input.fire = false; };
  // Clicking away (e.g. into Claude Code) can swallow the key/mouse release:
  // let go of everything so the ship doesn't keep firing or moving.
  window.addEventListener('blur', () => {
    release();
    game.input.left = game.input.right = false;
  });
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  // Hidden (another tab or panel in front): pause, and carry on when shown again.
  let pausedByHide = false;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !paused) { pausedByHide = true; setPaused(true); }
    else if (!document.hidden && pausedByHide) { pausedByHide = false; setPaused(false); }
  });
  new ResizeObserver(() => game.resize()).observe(canvas);

  // ---------- loop ----------

  const fmt = ms => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const hud = { score: $('hud-score'), src: $('hud-src') };
  let last = performance.now();
  let shown = {};

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const clock = live ? liveNow() : replay.now;
    if (!paused) {
      if (!live) replay.advance(dt * 1000 * speed, (ev, t) => session.push(ev, t));
      session.tick(clock);
      game.update(dt);
    }
    // Claude finished: its final message stops halfway down the screen and
    // waits to be read and shot (see textFloor in game.js).
    game.textFloor = pendingDone && !banner ? 0.5 : null;
    // Claude finished: wait until every word has been shot or reached the
    // bottom, so the whole final message is seen in the game first.
    if (pendingDone && !banner && !game.textQueue.length && !game.rows.length) {
      const e = pendingDone;
      pendingDone = null;
      game.attention();
      showBanner(e);
    }
    if (!paused) maybeFiller(clock);
    const thinkingFor = thinkingSince != null ? Math.max(0, clock - thinkingSince) : null; // never "-1s"
    game.status = thinkingFor != null && thinkingFor < 120000 && !banner
      ? `✻ Thinking… ${Math.floor(thinkingFor / 1000)}s` : '';
    // Claude has finished, but its last words are still falling: say so.
    game.notice = pendingDone && !banner ? '✓ Claude is done · final message' : '';
    let overlay = '';
    if (paused) overlay = 'Paused';
    // No Claude Code session found yet (e.g. Claude Code isn't installed).
    else if (!banner && !live && sourceName === 'no live session') overlay = 'Waiting for Claude Code…\nStart a session and the game connects by itself.\nMeanwhile, try Sample.';
    else if (!banner && game.isEmpty() && session.isIdle(clock)) overlay = live ? 'Waiting for Claude…' : 'Agent idle · nothing to shoot';
    game.input.idle = !paused && !banner && game.isEmpty() && session.isIdle(clock);
    game.draw(overlay);

    const vals = {
      score: `${game.score.toLocaleString()} ${game.score === 1 ? 'word' : 'words'}` +
        (tokensOut ? ` · ${fmtTokens(tokensOut)} tokens` : ''),
      src: live ? `live · ${live.label || 'connecting…'}`
        : `${sourceName} · ${fmt(Math.min(replay.now, replay.duration))} / ${fmt(replay.duration)}`,
    };
    for (const k in vals) if (shown[k] !== vals[k]) { hud[k].textContent = vals[k]; shown[k] = vals[k]; }
    requestAnimationFrame(frame);
  }

  window.TI = { game }; // handy for debugging in the console
  // Served (node tools/serve.js): start live and play nothing until Claude
  // does something. Opened as a file: play the sample.
  if (canLive) {
    records = [];
    sourceName = 'no live session';
    freshSession(true);
    replay = new TISession.Replay([]);
    initLive();
  } else load(window.TI_SAMPLE_JSONL || '', 'sample session');
  requestAnimationFrame(frame);
})();
