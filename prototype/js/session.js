/*
 * Token Invaders — agent session tracking and replay.
 *
 * AgentSession takes parsed events (see parser.js) plus a clock value and
 * decides what the game should do: spawn an invader, add backdrop text, or
 * raise an "attention" banner. It is driven by live events (from the VS Code
 * extension or the dev server) or by Replay.
 *
 * Attention heuristics:
 *  - permission: a tool call has had no result for `permissionWaitMs`
 *    (replays only; live mode uses the PermissionRequest hook instead)
 *  - done: the agent's last output was plain text, nothing is pending,
 *          and nothing new has arrived for `doneIdleMs`
 */
(function (root, factory) {
  const parser = (typeof module === 'object' && module.exports) ? require('./parser.js') : root.TIParser;
  const api = factory(parser);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TISession = api;
})(typeof self !== 'undefined' ? self : this, function (TIParser) {
  'use strict';

  class AgentSession {
    constructor(emit, opts) {
      opts = opts || {};
      this.emit = emit;
      this.permissionWaitMs = opts.permissionWaitMs != null ? opts.permissionWaitMs : 6000;
      this.doneIdleMs = opts.doneIdleMs != null ? opts.doneIdleMs : 3000;
      this.pending = new Map();
      this.lastActivity = null;
      this.awaitingDone = false;
      this.attention = null;
      this.clearsAttention = null;
    }

    push(ev, now) {
      this.lastActivity = now;
      // clearsAttention(ev), if set, decides which events end the attention
      // (live permission prompts stay until that tool call is answered).
      if (this.attention && (!this.clearsAttention || this.clearsAttention(ev))) {
        this.clearsAttention = null;
        this.attention = null;
        this.emit({ type: 'attention-clear' });
      }
      switch (ev.kind) {
        case 'tool':
          this.pending.set(ev.id, { ev, since: now, flagged: false });
          this.awaitingDone = false;
          this.emit({ type: 'spawn', ev });
          break;
        case 'result':
          this.pending.delete(ev.id);
          if (ev.isError) {
            this.emit({ type: 'spawn', ev: { kind: 'error', id: ev.id, family: 'error', label: ev.label || 'Error', ts: ev.ts } });
          } else {
            this.emit({ type: 'resolved', id: ev.id, ts: ev.ts });
          }
          break;
        case 'reasoning':
          this.awaitingDone = ev.style === 'text';
          this.emit({ type: 'backdrop', ev });
          // Claude's log marks its final message (end_turn): done right away,
          // no need to wait for it to go quiet.
          if (ev.final && this.pending.size === 0) {
            this.awaitingDone = false;
            this.attention = 'done';
            this.emit({ type: 'attention', reason: 'done' });
          }
          break;
        case 'prompt':
          this.awaitingDone = false;
          this.emit({ type: 'backdrop', ev });
          break;
        case 'usage':
          this.emit({ type: 'meta', ev });
          break;
      }
    }

    tick(now) {
      if (this.attention) return;
      for (const p of this.pending.values()) {
        if (!p.flagged && now - p.since > this.permissionWaitMs) {
          p.flagged = true;
          this.attention = 'permission';
          this.emit({ type: 'attention', reason: 'permission', label: p.ev.label, name: p.ev.name, detail: p.ev.detail, description: p.ev.description });
          return;
        }
      }
      if (this.awaitingDone && this.pending.size === 0 &&
          this.lastActivity != null && now - this.lastActivity > this.doneIdleMs) {
        this.awaitingDone = false;
        this.attention = 'done';
        this.emit({ type: 'attention', reason: 'done' });
      }
    }

    isIdle(now, ms) {
      ms = ms != null ? ms : 5000;
      return this.lastActivity == null || (this.pending.size === 0 && now - this.lastActivity > ms);
    }
  }

  // Plays a recorded transcript back on a virtual clock, keeping the real
  // gaps between records (capped, so a 10-minute coffee break takes 12 s).
  class Replay {
    constructor(records, opts) {
      opts = opts || {};
      const maxGapMs = opts.maxGapMs != null ? opts.maxGapMs : 12000;
      const stepMs = opts.defaultStepMs != null ? opts.defaultStepMs : 400;
      this.items = [];
      let t = 0, prevTs = null;
      for (const rec of records) {
        const evs = TIParser.recordToEvents(rec);
        if (!evs.length) continue;
        const ts = Date.parse(rec.timestamp);
        if (this.items.length) {
          t += (prevTs != null && !isNaN(ts)) ? Math.min(Math.max(ts - prevTs, 0), maxGapMs) : stepMs;
        }
        if (!isNaN(ts)) prevTs = ts;
        this.items.push({ t, evs });
      }
      this.i = 0;
      this.now = -1000; // short lead-in before the first record
    }

    advance(dms, onEvent) {
      this.now += dms;
      while (this.i < this.items.length && this.items[this.i].t <= this.now) {
        const item = this.items[this.i++];
        for (const ev of item.evs) onEvent(ev, item.t);
      }
    }

    get finished() { return this.i >= this.items.length; }
    get duration() { return this.items.length ? this.items[this.items.length - 1].t : 0; }
  }

  return { AgentSession, Replay };
});
