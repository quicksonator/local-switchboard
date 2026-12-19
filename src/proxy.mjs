#!/usr/bin/env node
// Local Switchboard go-between: Claude Code -> this -> llama-server.
// 1. Reshapes each request so the local model accepts it and keeps its memory of the opening block (warm start).
// 2. Watchdog: step limit, loop breaker, context guard. These are enforced here, never left to the model.
// 3. Warm-up: replays the last opening block for a folder so the first real message is fast.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url'; import { execFile } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN = process.env.SB_RUN || path.join(ROOT, 'run');
const UP = { host: '127.0.0.1', port: +(process.env.SB_MODEL_PORT || 8085) };
const PORT = +(process.env.SB_PORT || 8086);
const LOG = path.join(RUN, 'proxy.log'), WARM = path.join(RUN, 'warm'), SETTINGS = path.join(RUN, 'settings.json');
fs.mkdirSync(WARM, { recursive: true });

const DEFAULTS = {
  stepLimit: 30,        // model steps allowed per message you send
  loopNudge: 3,         // identical tool calls before the model is told to change course
  loopStop: 5,          // identical tool calls before the job is stopped
  nearNudge: 5,         // same, for nearly identical calls
  nearStop: 8,
  maxOut: 4096,         // longest single reply, in tokens
  dropTools: ['Workflow', 'Agent', 'ScheduleWakeup', 'ReportFindings', 'ListAgents', 'DeferredToolPlaceholder',
    'AskUserQuestion'],   // the 9B opens a question box on plain questions; it can ask in words instead
};
const settings = () => { try { const f = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); return { ...DEFAULTS, ...(f.dial != null ? { stepLimit: 10 + 4 * f.dial } : {}), ...f }; } catch { return DEFAULTS; } };
const log = o => fs.appendFile(LOG, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n', () => {});

const state = { ctx: 32768, tokPerChar: 0.27, last: null, stops: 0, nudges: 0, warm: null, started: Date.now() };

const text = c => typeof c === 'string' ? c : (c || []).map(b => b.text || '').join('\n');
const blocks = m => typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []);

// The context size is read from the running model, so it stays right when the model is switched.
function readCtx() {
  http.get({ ...UP, path: '/props', timeout: 3000 }, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { const n = JSON.parse(d).default_generation_settings.n_ctx; if (n > 0) state.ctx = n; } catch {} }); }).on('error', () => {});
}
readCtx(); setInterval(readCtx, 20000).unref();

// ---- request reshaping (the fixes the 12/18 tests found) ----
function reshape(j, cfg) {
  // The model's template refuses a system message anywhere but first. The ones that open the conversation are folded into
  // the one system block. Later ones (hook notes, reminders) are tucked into the nearest message from the user instead:
  // folding those into the system block too would change it every turn and make the model re-read the whole chat.
  const sys = [text(j.system)], msgs = []; let started = false;
  for (const m of j.messages || []) {
    const prev = msgs[msgs.length - 1];
    if (m.role === 'system') {
      if (!started) { sys.push(text(m.content)); continue; }
      const note = { type: 'text', text: `<system-reminder>\n${text(m.content)}\n</system-reminder>` };
      if (prev?.role === 'user') prev.content = [...blocks(prev), note]; else msgs.push({ role: 'user', content: [note] });
    } else {
      started = true;
      if (m.role === 'user' && prev?.role === 'user') prev.content = [...blocks(prev), ...blocks(m)]; else msgs.push({ ...m });
    }
  }
  j.system = sys.filter(Boolean).join('\n\n');
  // Claude Code's first line changes every session. Dropping it keeps the opening block identical so the model's memory of it holds.
  j.system = j.system.replace(/^x-anthropic-billing-header:[^\n]*\n/, '');
  j.messages = msgs;
  delete j.thinking;
  if (j.tools) { const drop = new Set(cfg.dropTools); j.tools = j.tools.filter(t => !drop.has(t.name)); }
  return j;
}

// ---- watchdog ----
function turn(messages) {
  // The current job starts at the last message the person typed (a user message with no tool results in it).
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && !blocks(m).some(b => b.type === 'tool_result')) { start = i; break; }
  }
  const calls = []; let steps = 0;
  for (let i = start + 1; i < messages.length; i++) {
    if (messages[i].role !== 'assistant') continue;
    steps++;
    for (const b of blocks(messages[i])) if (b.type === 'tool_use') calls.push(b.name + ' ' + JSON.stringify(b.input));
  }
  return { steps, calls };
}
function near(a, b) {
  const n = Math.max(a.length, b.length); if (n < 16) return false;
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return (p + s) / n >= 0.9;
}
function repeats(calls) {
  if (!calls.length) return { same: 0, near: 0 };
  const last = calls[calls.length - 1], recent = calls.slice(-12);
  return { same: recent.filter(c => c === last).length, near: recent.filter(c => c === last || near(c, last)).length };
}

// ---- answering on the model's behalf (used when the watchdog stops a job) ----
function answer(res, j, msg) {
  const id = 'msg_sb_' + crypto.randomBytes(8).toString('hex'), model = j.model || 'local';
  const usage = { input_tokens: 0, output_tokens: Math.ceil(msg.length / 4) };
  if (!j.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: msg }], stop_reason: 'end_turn', stop_sequence: null, usage }));
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev('message_start', { message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: msg } });
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
  ev('message_stop', {});
  res.end();
}

const cwdOf = sys => (sys.match(/(?:Primary )?[Ww]orking directory: ([^\n]+)/) || [])[1]?.trim() || '';
const key = cwd => crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 16);
const size = j => j.system.length + JSON.stringify(j.tools || []).length + JSON.stringify(j.messages).length;

function forward(req, res, body, onDone, woke) {
  const h = { ...req.headers, host: `${UP.host}:${UP.port}`, 'content-length': body.length };
  const up = http.request({ ...UP, method: req.method, path: req.url, headers: h }, r => {
    res.writeHead(r.statusCode, r.headers);
    let tail = '';
    r.on('data', c => { if (onDone) tail = (tail + c.toString()).slice(-200000); res.write(c); });
    r.on('end', () => { res.end(); onDone?.(r.statusCode, tail); });
  });
  up.on('error', e => {
    // The model was put to rest to free memory: load it again and send this message on, once.
    if (!woke && e.code === 'ECONNREFUSED' && fs.existsSync(path.join(RUN, 'resting'))) { log({ ev: 'wake' }); return execFile(path.join(ROOT, 'bin', 'sb'), ['wake'], { timeout: 200000 }, () => forward(req, res, body, onDone, true)); }
    res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Local model server is not answering: ' + e.message } })); });
  up.end(body);
}

function handleMessages(req, res, raw) {
  const cfg = settings(), CTX = state.ctx; let j;
  try { j = reshape(JSON.parse(raw.toString()), cfg); } catch (e) { log({ ev: 'parse-fail', err: e.message }); return forward(req, res, raw); }
  const main = (j.tools || []).length > 0;          // side requests (titles and the like) carry no tools
  const cwd = cwdOf(j.system), chars = size(j);
  const est = Math.round(chars * state.tokPerChar);
  const entry = { ev: 'req', main, cwd, msgs: j.messages.length, sysChars: j.system.length, tools: (j.tools || []).length, chars, est, stream: !!j.stream };

  if (req.headers['x-sb-test']) entry.test = true;     // scripted checks from `sb test`: kept out of the update brief
  if (main) {
    // A message the router already dealt with (hand-off, sb command): give the router's reply; the model is not run.
    const lastA = j.messages.map(m => m.role).lastIndexOf('assistant');
    const tag = JSON.stringify(j.messages.slice(lastA + 1)).match(/\[sb-reply:([a-z0-9]+)\]/);
    if (tag) { try { const reply = fs.readFileSync(path.join(RUN, 'canned', tag[1] + '.txt'), 'utf8'); log({ ...entry, canned: true }); return answer(res, j, reply); } catch {} }
    if (JSON.stringify(j.messages.slice(lastA + 1)).includes('[sb-talk]')) entry.talk = true;   // talk-only job (the model server ignores a no-tools switch, so this is a nudge in words only)
    const { steps, calls } = turn(j.messages), rep = repeats(calls);
    Object.assign(entry, { steps, same: rep.same, near: rep.near });
    state.last = { at: Date.now(), cwd, steps, est, same: rep.same, near: rep.near };
    let stop = null;
    if (rep.same >= cfg.loopStop || rep.near >= cfg.nearStop)
      stop = `Stopped by Switchboard: the local model was going in circles (the same step ${Math.max(rep.same, rep.near)} times). The job is not finished. Nothing more was run. Say "continue" to let it try again, or type "sb send" to hand it to Claude.`;
    else if (steps >= cfg.stepLimit)
      stop = `Stopped by Switchboard: this job hit the step limit (${cfg.stepLimit} steps) without finishing. Nothing more was run. Check what it did so far, then say "continue" to give it another ${cfg.stepLimit} steps, or type "sb send" to hand it to Claude.`;
    else if (est > CTX - 1024)
      stop = `Stopped by Switchboard: this conversation has outgrown the local model's memory (about ${est.toLocaleString()} of ${CTX.toLocaleString()} tokens). Type /compact to shrink it, /clear to start fresh, or "sb send" to hand it to Claude.`;
    if (stop) { state.stops++; log({ ...entry, stop }); return answer(res, j, stop); }

    if (rep.same >= cfg.loopNudge || rep.near >= cfg.nearNudge) {
      state.nudges++; entry.nudge = true;
      const lastMsg = j.messages[j.messages.length - 1];
      if (lastMsg?.role === 'user') {
        lastMsg.content = [...blocks(lastMsg), { type: 'text', text: `Switchboard notice: you have now made the same tool call ${Math.max(rep.same, rep.near)} times. Repeating it will not change the result. Do something different, or stop and say plainly what is blocking you.` }];
      }
    }
    if (j.messages.length === 1) {
      // Opening request of a session: keep it, so the next start in this folder can warm the model with it.
      const save = JSON.stringify(j);
      fs.writeFile(path.join(WARM, key(cwd) + '.json'), save, () => {}); fs.writeFile(path.join(WARM, 'last.json'), save, () => {});
    }
  }
  j.max_tokens = Math.max(256, Math.min(j.max_tokens || cfg.maxOut, cfg.maxOut, CTX - est - 256));
  if (process.env.SB_DUMP) fs.writeFileSync(path.join(RUN, `dump-${Date.now()}.json`), JSON.stringify(j, null, 1));
  const t0 = Date.now();
  forward(req, res, Buffer.from(JSON.stringify(j)), (status, tail) => {
    const num = k => Math.max(0, ...[...tail.matchAll(new RegExp(`"${k}":\\s*(\\d+)`, 'g'))].map(m => +m[1]));
    const inTok = num('input_tokens') + num('cache_read_input_tokens') + num('cache_creation_input_tokens');
    if (main && status === 200 && inTok > 500) state.tokPerChar = +(0.5 * state.tokPerChar + 0.5 * inTok / chars).toFixed(4);
    log({ ...entry, status, ms: Date.now() - t0, inTok, outTok: num('output_tokens'), ratio: state.tokPerChar });
  });
}

function warm(cwd, res) {
  const mine = path.join(WARM, key(cwd) + '.json'), f = fs.existsSync(mine) ? mine : path.join(WARM, 'last.json');
  if (!fs.existsSync(f)) { res.writeHead(200); return res.end(JSON.stringify({ warm: 'nothing saved yet; the first message does the warm-up' })); }
  const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.max_tokens = 1; j.stream = false;
  const body = Buffer.from(JSON.stringify(j)), t0 = Date.now();
  state.warm = { cwd, started: t0, done: false };
  const up = http.request({ ...UP, method: 'POST', path: '/v1/messages', headers: { 'content-type': 'application/json', 'content-length': body.length, 'anthropic-version': '2023-06-01' } }, r => {
    r.resume(); r.on('end', () => { state.warm = { cwd, started: t0, done: true, ms: Date.now() - t0, status: r.statusCode, exact: f === mine }; log({ ev: 'warm', ...state.warm }); });
  });
  up.on('error', e => { state.warm = { cwd, started: t0, done: true, error: e.message }; log({ ev: 'warm-fail', err: e.message }); });
  up.end(body);
  res.writeHead(202); res.end(JSON.stringify({ warm: 'started', exact: f === mine }));
}

http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const raw = Buffer.concat(chunks), url = new URL(req.url, 'http://x');
    if (url.pathname === '/sb/status') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, port: PORT, model: UP.port, settings: settings(), ...state })); }
    if (url.pathname === '/sb/warm') return warm(url.searchParams.get('cwd') || '', res);
    if (req.method === 'POST' && url.pathname === '/v1/messages') return handleMessages(req, res, raw);
    forward(req, res, raw);
  });
}).listen(PORT, '127.0.0.1', () => log({ ev: 'start', port: PORT, up: UP.port }));
