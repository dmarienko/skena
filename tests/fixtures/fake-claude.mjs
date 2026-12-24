#!/usr/bin/env node
// - stands in for `claude --input-format stream-json` in the harness tests: a message with LONG in it
//   starts a tool call that takes 30 s; a message sent meanwhile waits behind it, as in Claude Code;
//   an interrupt control request ends the busy turn at once. Every line received goes to FAKE_LOG.
import fs from 'node:fs';
import readline from 'node:readline';
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const log = l => { if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, l + '\n'); };
const textOf = m => (typeof m.message.content === 'string' ? m.message.content : m.message.content.map(b => b.text ?? '').join(''));
let busy = false, timer = null;
const waiting = [];
const next = () => { busy = false; const m = waiting.shift(); if (m) start(m); };
const finish = (text, extra = {}) => { out({ type: 'assistant', message: { content: [{ type: 'text', text }] } }); out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 'fake', ...extra }); next(); };
function start(m) {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: 'fake' });
  if (!textOf(m).includes('LONG')) { finish('HELLO'); return; }
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__skena__canvas_run_cell', input: {} }] } });
  timer = setTimeout(() => { out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }); finish('RAN'); }, 30000);
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  log(line);
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'interrupt') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: [] } } });
    if (!busy) return;
    clearTimeout(timer);
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'interrupted' }] } });
    out({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'fake' });
    next();
    return;
  }
  if (m.type === 'user') { if (busy) waiting.push(m); else start(m); }
});
