/*
 * Token Invaders — transcript parser.
 * Turns Claude Code session records (one JSON object per .jsonl line)
 * into a small set of game-facing events:
 *   { kind: 'reasoning', style: 'text' | 'thinking', text }
 *   { kind: 'prompt', text }                        // the human's message
 *   { kind: 'tool', id, name, family, label }        // a tool call starts
 *   { kind: 'result', id, isError, label }           // a tool call finishes
 *   { kind: 'usage', msgId, output, thinkingTokens, hasThinking }
 *                                                    // first in each assistant record;
 *                                                    // the same msgId repeats across records
 * Works in the browser (window.TIParser) and in Node (require).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TIParser = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_LABEL = 32;

  function clip(s, n = MAX_LABEL) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  function basename(p) {
    return String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
  }

  function toolLabel(name, input) {
    input = input || {};
    switch (name) {
      case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit':
        return clip(`${name} ${basename(input.file_path || input.notebook_path)}`);
      case 'Bash': return clip(`$ ${input.command || ''}`);
      case 'Grep': return clip(`Grep "${input.pattern || ''}"`);
      case 'Glob': return clip(`Glob ${input.pattern || ''}`);
      case 'LS': return clip(`LS ${basename(input.path)}`);
      case 'WebFetch': return clip(`Fetch ${String(input.url || '').replace(/^https?:\/\//, '')}`);
      case 'WebSearch': return clip(`Search "${input.query || ''}"`);
      case 'Task': case 'Agent': return clip(`Agent: ${input.description || input.subagent_type || ''}`);
      case 'TodoWrite': return 'Update todos';
      default: return clip(String(name || 'Tool').replace(/^mcp__[^_]+__/, ''));
    }
  }

  // Fuller description of a tool call, for the permission banner.
  function toolDetail(name, input) {
    input = input || {};
    if (name === 'Bash') return String(input.command || '');
    if (input.file_path || input.notebook_path) return String(input.file_path || input.notebook_path);
    if (name === 'Grep') return `${input.pattern || ''}${input.path ? '  in ' + input.path : ''}`;
    if (input.url) return String(input.url);
    if (input.query) return String(input.query);
    try { return JSON.stringify(input).slice(0, 300); } catch (_) { return ''; }
  }

  function toolFamily(name) {
    if (/^(Read|Grep|Glob|LS|WebFetch|WebSearch)$/.test(name)) return 'read';
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return 'write';
    if (name === 'Bash') return 'run';
    return 'other';
  }

  function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(b => (b && b.type === 'text' ? b.text : '')).join('\n');
    }
    return '';
  }

  // Pick the most telling line of an error output.
  function errorHeadline(text) {
    const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
    const hit = lines.find(l => /\b(error|fail(ed|ure)?|exception|cannot|not found)\b/i.test(l));
    return hit || lines[0] || 'Error';
  }

  function parseLine(line) {
    line = String(line || '').trim();
    if (!line) return null;
    try { return JSON.parse(line); } catch (_) { return null; }
  }

  // Claude Code injects some non-human "user" text (slash-command echoes, reminders).
  const SYNTHETIC_USER_TEXT = /^(<(command-|local-command|system-reminder|user-memory)|Caveat:|\[Request interrupted by user)/;

  function recordToEvents(rec) {
    if (!rec || typeof rec !== 'object') return [];
    const msg = rec.message;
    if (!msg || rec.isMeta || rec.isSidechain) return [];
    const ts = Date.parse(rec.timestamp);
    const content = typeof msg.content === 'string'
      ? [{ type: 'text', text: msg.content }]
      : (Array.isArray(msg.content) ? msg.content : []);
    const out = [];

    if (rec.type === 'assistant') {
      const u = msg.usage;
      if (u) {
        out.push({
          kind: 'usage', msgId: msg.id || rec.uuid, output: u.output_tokens || 0,
          thinkingTokens: (u.output_tokens_details && u.output_tokens_details.thinking_tokens) || 0,
          hasThinking: content.some(b => b && b.type === 'thinking'), ts,
        });
      }
      for (const b of content) {
        if (!b) continue;
        if (b.type === 'thinking' && b.thinking && b.thinking.trim()) {
          out.push({ kind: 'reasoning', style: 'thinking', text: b.thinking, ts });
        } else if (b.type === 'text' && b.text && b.text.trim()) {
          const ev = { kind: 'reasoning', style: 'text', text: b.text, ts };
          if (msg.stop_reason === 'end_turn') ev.final = true; // Claude's last words this turn
          out.push(ev);
        } else if (b.type === 'tool_use') {
          out.push({
            kind: 'tool', id: b.id, name: b.name,
            family: toolFamily(b.name), label: toolLabel(b.name, b.input),
            detail: toolDetail(b.name, b.input), description: (b.input && b.input.description) || '', ts,
            input: b.input || {}, // to match a permission prompt to its tool call
          });
        }
      }
    } else if (rec.type === 'user') {
      for (const b of content) {
        if (!b) continue;
        if (b.type === 'tool_result') {
          out.push({
            kind: 'result', id: b.tool_use_id, isError: !!b.is_error,
            label: b.is_error ? clip(errorHeadline(resultText(b.content)), 36) : '', ts,
          });
        } else if (b.type === 'text' && b.text && b.text.trim() && !SYNTHETIC_USER_TEXT.test(b.text.trim())) {
          out.push({ kind: 'prompt', text: b.text, ts });
        }
      }
    }
    return out;
  }

  function parseJsonl(text) {
    return String(text || '').split('\n').map(parseLine).filter(Boolean);
  }

  return { parseLine, parseJsonl, recordToEvents, toolLabel, toolDetail, toolFamily, errorHeadline, clip };
});
