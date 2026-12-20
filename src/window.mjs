#!/usr/bin/env node
// Local Switchboard chat window. A small web page served from this Mac only (127.0.0.1), talking to the local model.
// Talk only: the model here gets no tools, so it can't read files, run commands or reach anything. Switchboard does the rest:
// it answers questions about the chat itself, reads the board for "where are we" questions, and hands work that should go out to Claude.
// Start it with: sb window
import { LOCAL, OWNER } from './local.mjs';
import { execFileSync, execFile, spawn } from 'node:child_process';
import { brief, projectFolder, scrub, saveFile, saveWork, unsaved, workOrder, runChecks, noteJob } from './lib.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto';
import { switchModel, modelUp, resting, restModel, wakeModel, lastModelUse } from './lib.mjs';
import { ROOT, RUN, settings, save, classify, decide, isTalk, isFollowUp, wantsItDone, handOff, whereName, currentModel, version } from './lib.mjs';

const PORT = Number(process.env.SB_WINDOW_PORT || 8087);
const MODEL_URL = `http://127.0.0.1:${process.env.SB_MODEL_PORT || 8085}`;
const CHATS = path.join(RUN, 'window'); fs.mkdirSync(CHATS, { recursive: true });
const BOARD = LOCAL.board;   // your one-page project board, if you keep one (local.json)
const PAGE = path.join(ROOT, 'src', 'window.html');

const file = id => path.join(CHATS, id.replace(/[^a-z0-9-]/gi, '') + '.json');
const load = id => { try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return { id, title: '', t: Date.now(), messages: [] }; } };
const keep = c => { c.t = Date.now(); saveFile(file(c.id), JSON.stringify(c)); };
const list = () => fs.readdirSync(CHATS).filter(f => f.endsWith('.json')).map(f => { try { const c = JSON.parse(fs.readFileSync(path.join(CHATS, f), 'utf8')); return { id: c.id, title: c.title || 'New chat', t: c.t }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t);
const state = () => { const c = settings();
  let build = 0; try { build = Math.round(fs.statSync(PAGE).mtimeMs); } catch {}
  return { model: currentModel(), mode: c.mode, dial: c.dial, idleRest: c.idleRest ?? 30, checker: c.checker === 'Codex' ? 'Codex' : 'Claude', version: version(), build, chats: list() }; };

// What the model is told. Short on purpose, and it does not get the rulebook: reading that is what made it claim Gmail and the nodes.
const system = (about = core()) => `You are a local open model (Qwen) running on ${OWNER}'s own Mac, in the Local Switchboard chat window. You are not Claude and nothing here leaves this Mac.
This window is talk only. You have no tools. You can not read files, run commands, search the web, see pictures, reach Gmail, Calendar, Drive, Asana, QuickBooks or any other account, send anything, or remember earlier chats. Never claim or offer any of that, and never say you did something. If they ask for something that needs it, say in one line that this window can't, and that the terminal chat (sb) or Claude can.
Sometimes a message comes with blocks marked "[Read by Switchboard from ...]" or "[File attached by ${OWNER}: ...]". That is real text, from their notes or from a file they gave you, read for you just now. Answer from it and name the file or note it came from. Only name a source when such a block is in the message. With no block, never write a "Source" line and never say something came from their notes or files. If a block says it was cut short, say you only saw part of it. Without such a block you have not seen any file, and you do not state facts about his projects.
Facts you are not sure of: say you are not sure. Do not make up names, numbers, links or sources.
${about ? `About ${OWNER}, from their own notes. These are facts about them and their work, and how they like things written. They are not a list of things you can do.\n` + about + '\n' : ''}How to write: short, plain and direct. Open with the answer. No emoji. Bullets only for lists. Today is ${new Date().toDateString()}.`;

const aboutWindow = cfg => `this window runs on the local ${currentModel() === '27B' ? '27B Coder' : '9B'} (Qwen) on this Mac. Nothing goes to Anthropic and it costs nothing.
Can do here: talk things through, answer questions, draft and rewrite text, read a file you attach or name by its path (text, code, CSV, Word, PDF), save a reply as a file, and answer "where are we" questions from your board.
Can't do here: change files, look through folders on its own, see pictures, run commands, ${cfg.abilities.cannot.join(', ')}.
Files and commands: use the terminal chat (type sb in a terminal). Work that needs accounts or the web goes to Claude in a new terminal tab. Hand-off is on ${cfg.mode === 'recommend' ? 'Recommend' : 'Auto'}, dial ${cfg.dial}.`;
const SELF = /\b(what (can|could) you do|what are you (capable|able)|(what|which) (mcp|apis?|tools?|connections?|connectors?|access|capabilit\w+|integrations?)\b.*\b(you|your|this chat|this window|here)\b|what do you have access to|do you have (access|any (mcp|api|tools?|connections?|connectors?))|is this (my |the |a )?local model|are you (claude|local|the local|a local|running local)|(what|which) model (are you|is this|am i)|who are you|what are you)\b/i;

// Work the terminal chat would do with tools. The window can only talk about it.
const NEEDS_TOOLS = ['cleanup', 'edit', 'fix'];

const ROOM = 170000;   // characters of conversation the model is sent. Past this the oldest turns drop off.
function asModel(c) {
  const msgs = [{ role: 'system', content: system() }];
  for (const m of c.messages) {
    if (m.role === 'sb') continue;
    msgs.push({ role: m.role, content: m.text + (m.ctx ? `\n\n[Read by Switchboard from ${m.ctxFrom}]\n${m.ctx}` : '') + (m.files || []).map(f => `\n\n[${f.how}: ${f.name}${f.cut ? ', cut short: only the first part is here' : ''}]\n${f.text}`).join('') });
  }
  return msgs;
}
let lastSpeed = null;   // tokens a second on the newest reply, as the model server measured it
async function reply(c, out) {
  // The conversation as the model sees it. Switchboard's own lines are left out; anything it read for the model stays attached to that turn.
  const msgs = asModel(c);
  while (msgs.length > 3 && JSON.stringify(msgs).length > ROOM) msgs.splice(1, 2);   // very long chats: the oldest turns drop off
  const ac = new AbortController(); out.on('close', () => ac.abort());
  let text = '';
  try {
    const r = await fetch(MODEL_URL + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: ac.signal,
      body: JSON.stringify({ messages: msgs, stream: true, max_tokens: 3000 }) });
    if (!r.ok) throw new Error('the local model answered ' + r.status);
    let buf = ''; const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!l.startsWith('data:') || l.includes('[DONE]')) continue;
        try { const o = JSON.parse(l.slice(5)), d = o.choices?.[0]?.delta?.content; if (d) { text += d; send(out, { type: 'delta', text: d }); } if (o.timings?.predicted_per_second && o.timings.predicted_n > 20) lastSpeed = { tps: o.timings.predicted_per_second, model: currentModel(), t: Date.now() }; } catch {}
      }
    }
  } catch (e) {
    if (!ac.signal.aborted) send(out, { type: 'sb', text: `Switchboard: couldn't reach the local model (${String(e.message).slice(0, 80)}). Type sb window in a terminal to start it again.` });
  }
  if (text.trim()) { c.messages.push({ role: 'assistant', text, t: Date.now(), model: currentModel() }); keep(c); }
}

const send = (out, o) => { try { out.write(JSON.stringify(o) + '\n'); } catch {} };
function sb(c, out, text, extra = {}) { c.messages.push({ role: 'sb', text, t: Date.now(), ...extra }); keep(c); send(out, { type: 'sb', text, ...extra }); }
const history = c => c.messages.filter(m => m.role !== 'sb').slice(0, -1).map(m => ({ role: m.role, text: m.text }));

// ---- reference notes ----
// When a message names a project, Switchboard reads that project's newest handoff note and its main project note and hands the text
// to the model. The list is `reference` in routes.json: add a project there and it is covered. Nothing is read unless a word matches.
const HANDOFFS = LOCAL.handoffs;   // a folder with one subfolder of dated notes per project
const VAULT = LOCAL.vault;         // a folder of longer notes
const NEVER = /credential|password|secret|api-keys|token|\.env/i;   // notes that hold keys are never read, whatever the list says
const vaultFile = v => { if (!VAULT) return null; const f = path.resolve(VAULT, v); return f.startsWith(VAULT + path.sep) && !NEVER.test(f.slice(VAULT.length)) ? f : null; };
// Always on hand: who you are, your work, and how you write. Short notes from your notes folder, listed as `core` in local.json.
function core() { return LOCAL.core.map(v => { try { const f = vaultFile(v); return f ? `[From the note ${v}]\n${scrub(fs.readFileSync(f, 'utf8')).text.trim().slice(0, 3500)}` : ''; } catch { return ''; } }).filter(Boolean).join('\n\n').slice(0, 11000); }
function refs(text) {
  const list = LOCAL.reference;
  const p = ' ' + text.toLowerCase(), hits = list.filter(r => r.words.some(w => p.includes(w))).slice(0, 2), out = [];
  for (const hit of hits) { const from = out.length;
  const take = (file, name, max) => { try { if (!file) return; const s = scrub(fs.readFileSync(file, 'utf8')), t = s.text.trim(); if (t && !NEVER.test(path.basename(file))) out.push({ how: 'Read by Switchboard from your notes', name, text: t.slice(0, max), cut: t.length > max, hidden: s.hits }); } catch {} };
  if (hit.handoffs && HANDOFFS) { try { const dir = path.join(HANDOFFS, hit.handoffs), n = fs.readdirSync(dir).filter(f => /^\d{4}-.*\.md$/.test(f)).sort().pop(); if (n) take(path.join(dir, n), `${hit.name}: newest handoff note (${n})`, 9000); } catch {} }
  for (const v of hit.vault || []) take(vaultFile(v), `${hit.name}: note (${path.basename(v)})`, 9000);
  for (let i = from; i < out.length; i++) out[i].project = hit.name; }
  return out;
}

// ---- files ----
const PER_FILE = 60000, PER_TURN = 110000;   // characters. About 15,000 and 28,000 tokens, so a long file leaves the model room to answer.
const TEXT = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|toml|ini|conf|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|sh|zsh|bash|swift|kt|java|c|h|cpp|go|rs|sql|srt|vtt|tex|plist|env\.example)$/i;
const DOC = /\.(docx?|rtf|rtfd|odt|webarchive)$/i, PIC = /\.(png|jpe?g|gif|heic|webp|tiff?|bmp|mp4|mov|m4v|mp3|wav|m4a)$/i;
// Places Switchboard won't read from for the model, whoever asks: keys, passwords, and its own rules.
const PRIVATE = /(^|\/)(\.ssh|\.gnupg|\.aws|\.config|\.claude|Keychains|\.env(\.[^/]*)?|id_[a-z0-9]+|[^/]*\.(pem|key|p12|keychain(-db)?))(\/|$)/i;
const isPrivate = p => PRIVATE.test(p) || LOCAL.privatePaths.some(x => p.includes(x));   // plus your own, from local.json
// Turns a file into text. Returns { text, cut } or { why } when it can't.
function toText(p, name = p) {
  try {
    if (PIC.test(name)) return { why: "the local model can't see pictures or hear audio yet" };
    let text;
    if (/\.pdf$/i.test(name)) text = execFileSync('/opt/homebrew/bin/pdftotext', ['-layout', '-l', '60', p, '-'], { encoding: 'utf8', maxBuffer: 3e7, timeout: 30000 });
    else if (DOC.test(name)) text = execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', p], { encoding: 'utf8', maxBuffer: 3e7, timeout: 30000 });
    else { const b = fs.readFileSync(p); if (b.subarray(0, 4000).includes(0)) return { why: "it isn't a text file" }; if (!TEXT.test(name) && !/^[^.]+$/.test(path.basename(name)) && b.length > 2e6) return { why: 'it is too big to read as text' }; text = b.toString('utf8'); }
    text = text.replace(/\r/g, '').replace(/\n{4,}/g, '\n\n\n').trim();
    if (!text) return { why: /\.pdf$/i.test(name) ? 'no text came out of it (a scanned PDF has pictures of pages, not text)' : 'it is empty' };
    return { text: text.slice(0, PER_FILE), cut: text.length > PER_FILE, chars: text.length };
  } catch (e) { return { why: "couldn't read it (" + String(e.message).split('\n')[0].slice(0, 80) + ')' }; }
}
// Paths typed in a message: ~/..., /Users/..., in quotes or not. Only real files, only by a path the user typed.
function byPath(text) {
  const found = [...text.matchAll(/["'“]((?:~|\/(?:Users|Volumes|private|tmp|var|opt|Applications))\/[^"'”\n]+)["'”]|((?:~|\/(?:Users|Volumes|private|tmp|var|opt|Applications))\/(?:\\ |[^\s,;:!?)"'])+)/g)].map(m => (m[1] || m[2]).replace(/\\ /g, ' ').replace(/[.]+$/, '')), out = [], seen = new Set();
  for (const raw of found.slice(0, 4)) {
    const p = path.resolve(raw.replace(/^~/, os.homedir())), shown = p.replace(os.homedir(), '~'); if (seen.has(p)) continue; seen.add(p);
    if (isPrivate(p)) { out.push({ shown, why: 'that place holds keys or settings, and those stay out of the chat' }); continue; }   // refused whether or not it exists
    let st; try { st = fs.statSync(p); } catch { continue; }       // not a real path: leave the message alone
    if (st.isDirectory()) { let names = []; try { names = fs.readdirSync(p).filter(n => !n.startsWith('.')).slice(0, 200); } catch {} out.push({ shown: shown + ' (a folder: the names in it, not the contents)', text: names.join('\n') || '(empty)', cut: false }); continue; }
    if (st.size > 3e7) { out.push({ shown, why: 'it is over 30 MB' }); continue; }
    const r = toText(p, p); out.push(r.why ? { shown, why: r.why } : { shown, text: r.text, cut: r.cut });
  }
  return out;
}

// ---- background jobs: a Claude run with no chat tab, watched from a status box in the window ----
// Switchboard starts these, never the local model, and only after the user says yes. They can read and research; they can't change
// files, send anything or touch accounts. They run on your normal Claude login: an API key set in your shell is left out, because with
// it a windowless run is billed to the key (seen 12/18).
const BG_MODEL = process.env.SB_BG_MODEL || 'sonnet', JOBS = path.join(RUN, 'jobs.json'), procs = new Map();
let jobs = []; try { jobs = JSON.parse(fs.readFileSync(JOBS, 'utf8')).map(j => ['running', 'paused'].includes(j.status) ? { ...j, status: 'failed', step: 'Switchboard was restarted while this was running', ended: Date.now() } : j); } catch {}
const keepJobs = () => { try { saveFile(JOBS, JSON.stringify(jobs.slice(-80))); } catch {} };
// Is a finished job safe to clear from the box? Clearing never deletes the chat or any file: this says whether anything still needs a look.
function verdict(j) {
  if (!j.ended) return null;
  if (j.status === 'failed') return { safe: false, why: 'it failed, so read why before clearing' + (j.write ? `, and look at ${j.where} for half-done changes` : '') };
  if (j.status === 'cancelled') return j.write ? { safe: false, why: `it was cancelled part way and could edit ${j.where}, so look there for half-done changes` } : { safe: true, why: 'it was cancelled and could not change anything' };
  if (!j.write) return { safe: true, why: 'the answer is kept in its chat, and it could not change anything' };
  if (/^Dry run/.test(j.step || '')) return { safe: true, why: 'a dry run, nothing was sent' };
  if (/^saved as checkpoint \w+ and pushed/.test(j.saved || '')) return { safe: true, why: j.saved.replace(/\.$/, '') + ', and the answer is kept in its chat' };
  if (/^nothing to save/.test(j.saved || '')) return { safe: true, why: 'it changed no files, and the answer is kept in its chat' };
  if (j.saved) return { safe: false, why: j.saved.replace(/\.$/, '') };
  return { safe: false, why: `it could edit ${j.where} and nothing saved the result, so the changes are only in that folder` };
}
const pub = j => ({ verdict: verdict(j), id: j.id, chat: j.chat, write: !!j.write, service: j.service, model: j.model, ask: j.ask, where: j.where, step: j.step, status: j.status, at: j.at, started: j.started, ended: j.ended, tokIn: j.tokIn, tokOut: j.tokOut, tokNew: j.tokNew, tokCached: j.tokCached, final: !!j.final, cost: j.cost, models: j.models, turns: j.turns, warn: j.warn, canOpen: !!j.session });
const doing = (name, i = {}) => name === 'Read' ? `Reading ${path.basename(String(i.file_path || 'a file'))}` : name === 'Glob' || name === 'Grep' ? `Searching files for ${String(i.pattern || '').slice(0, 40)}` : name === 'WebSearch' ? `Searching the web: ${String(i.query || '').slice(0, 60)}` : name === 'WebFetch' ? `Reading ${(() => { try { return new URL(i.url).host; } catch { return 'a web page'; } })()}` : `Using ${name}`;
function jobLine(j, o) {
  if (o.type === 'system' && o.subtype === 'init') { j.session = o.session_id; j.step = 'Reading the brief'; }
  else if (o.type === 'assistant') {
    // Running count while it works. One reply can arrive in several pieces that repeat the same usage figures, so each reply
    // is counted once, by its id. Claude's own final totals replace this when the job ends.
    const u = o.message?.usage || {}, id = o.message?.id || 'm' + j.turns; j.seen = j.seen || {};
    if (!j.seen[id]) j.turns++;
    j.seen[id] = { n: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), c: u.cache_read_input_tokens || 0, o: Math.max(u.output_tokens || 0, j.seen[id]?.o || 0) };
    const all = Object.values(j.seen); j.tokNew = all.reduce((a, x) => a + x.n, 0); j.tokCached = all.reduce((a, x) => a + x.c, 0); j.tokOut = all.reduce((a, x) => a + x.o, 0); j.tokIn = j.tokNew + j.tokCached;
    for (const b of o.message?.content || []) j.step = b.type === 'tool_use' ? doing(b.name, b.input) : b.type === 'text' ? 'Writing the answer' : j.step;
  }
  else if (o.type === 'rate_limit_event') { const r = o.rate_limit_info || {}, kind = String(r.rateLimitType || '').replace('five_hour', 'five-hour').replace(/_/g, ' '); if (r.status && r.status !== 'allowed') j.warn = r.status === 'allowed_warning' ? `Claude usage is at ${Math.round((r.utilization || 0) * 100)}% of your ${kind} limit` : `Claude ${kind} limit reached`; }
  else if (o.type === 'result') { j.result = String(o.result || ''); j.isError = !!o.is_error; if (o.num_turns) j.turns = o.num_turns;
    // The receipt: Claude's own totals for the whole job. "New" is text it had to read fresh, "reused" is text it had already read (much cheaper).
    const u = o.usage; if (u) { j.tokNew = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0); j.tokCached = u.cache_read_input_tokens || 0; j.tokOut = u.output_tokens || 0; j.tokIn = j.tokNew + j.tokCached; j.final = true; }
    // A job can use more than one model: web searches run on a small helper model, and its tokens are not in the totals above.
    // The per-model list covers everything, so when it is there the receipt is the sum of it.
    const mu = Object.entries(o.modelUsage || {}).map(([name, x]) => ({ name: name.replace(/^claude-/, ''), fresh: (x.inputTokens || 0) + (x.cacheCreationInputTokens || 0), cached: x.cacheReadInputTokens || 0, out: x.outputTokens || 0 }));
    if (mu.length) { j.tokNew = mu.reduce((a, m) => a + m.fresh, 0); j.tokCached = mu.reduce((a, m) => a + m.cached, 0); j.tokOut = mu.reduce((a, m) => a + m.out, 0); j.tokIn = j.tokNew + j.tokCached; j.models = mu.map(m => ({ name: m.name, read: m.fresh + m.cached, out: m.out })); j.final = true; }
    if (typeof o.total_cost_usd === 'number') j.cost = o.total_cost_usd; delete j.seen; }
}
// The same job box, fed by Codex (ChatGPT's coding agent). Its record uses different words for the same things.
function codexLine(j, o) {
  if (o.type === 'thread.started') { j.session = o.thread_id; j.step = 'Reading the brief'; }
  else if (o.type === 'turn.started') j.step = 'Thinking';
  else if (o.type === 'item.started' || o.type === 'item.updated' || o.type === 'item.completed') {
    const it = o.item || {}, kind = it.type || it.item_type || '';
    if (o.type === 'item.completed') j.turns++;
    if (kind === 'command_execution') j.step = `Running: ${String(it.command || '').replace(/^\/bin\/(ba|z)?sh -l?c /, '').slice(0, 70)}`;
    else if (kind === 'file_change') { const n = (it.changes || []).length; j.edits = (j.edits || 0) + (o.type === 'item.completed' ? n : 0); j.step = `Changing ${n || 'some'} file${n === 1 ? '' : 's'}`; }
    else if (kind === 'web_search') j.step = `Searching the web: ${String(it.query || '').slice(0, 60)}`;
    else if (kind === 'reasoning') j.step = 'Thinking';
    else if (kind === 'agent_message' || kind === 'assistant_message') { if (it.text) j.result = String(it.text); j.step = 'Writing the answer'; }
  }
  else if (o.type === 'turn.completed') { const u = o.usage || {}; j.tokCached = u.cached_input_tokens || 0; j.tokNew = Math.max(0, (u.input_tokens || 0) - j.tokCached); j.tokOut = u.output_tokens || 0; j.tokIn = j.tokNew + j.tokCached; j.final = true; }
  else if (o.type === 'error' || o.type === 'turn.failed') { const m = String(o.message || o.error?.message || 'Codex stopped with an error'); j.isError = true; j.result = m; if (/usage limit|rate limit/i.test(m)) j.warn = 'Codex usage limit reached'; }
}
function endJob(j) {   // the result goes into the chat it came from, marked as Claude's
  j.ended = Date.now(); keepJobs();
  const c = load(j.chat);
  if (j.status === 'done') c.messages.push({ role: 'assistant', by: `${j.service}${j.model ? ' (' + j.model + ')' : ''}, background job`, text: j.result || '(it finished without an answer)', t: Date.now() });
  else c.messages.push({ role: 'sb', text: `Switchboard: the background job ${j.status === 'cancelled' ? 'was cancelled' : 'failed'}. ${j.status === 'cancelled' ? '' : j.result || j.step}`.trim(), t: Date.now() });
  if (j.status === 'done' && j.write && j.checks && !/^Dry run/.test(j.step) && j.checked === undefined) { j.checked = runChecks(j.dir, j.checks) || ''; keepJobs(); c.messages.push({ role: 'sb', text: j.checked ? `Switchboard: I ran this project's checks and one failed, so nothing was saved or pushed. ${j.checked}` : `Switchboard: I ran this project's checks (${j.checks.join(', ')}) and they passed.`, t: Date.now() + 1 }); if (j.checked) j.saved = 'not saved: a check failed after the job. The changes are still in the folder'; }
  if (j.status === 'done' && j.write && j.saveTo && !j.saved && !/^Dry run/.test(j.step)) { j.saved = j.wasUnsaved ? 'not saved: the folder already had unsaved changes before this job started, so Switchboard left it all alone.' : (() => { const label = (String(j.result || '').match(/^\W*Work order:\s*(.+)$/im) || [])[1] || j.ask; if (j.context && unsaved(j.dir)) noteJob(j.dir, j.context, label); return saveWork(j.dir, j.saveTo, label, j.ask); })(); keepJobs(); c.messages.push({ role: 'sb', text: `Switchboard: ${j.saved}`, t: Date.now() + 1 }); }
  keep(c);
}
async function startJob(c, text, label, cfg, { service = 'Claude', write = false } = {}) {
  const { dir, name } = projectFolder(text, os.homedir(), cfg);
  // Changing files is only ever allowed inside a named project folder, never from the home folder, and only with Codex, whose own
  // sandbox keeps its writes inside that one folder.
  write = write && service === 'Codex' && !!name;
  let b = await brief({ prompt: text, label, cfg, dir, history: history(c), note: 'Background job started from the Switchboard chat window. Nobody is watching to answer questions, so do not ask any. ' + (write ? `You may change files inside this project folder (${dir}) and nowhere else. Do not push, deploy, publish, send anything, or use accounts. Run the project's own checks if it has them. ` : 'Read and research only: do not change files, send anything, or use accounts. If the job needs any of that, stop and say exactly what is needed. ') + 'Finish with a short answer in plain language, the answer first' + (write ? ', then the list of files you changed.' : '.') });
  const proj = cfg.projects.find(p => p.name === name); if (write) b += '\n\n' + workOrder(proj?.steps, proj?.checks, typeof proj?.context === 'string' ? proj.context : '');
  for (const f of refs(text)) if (b.length < 60000) b += `\n\n[${f.name}${f.cut ? ', first part' : ''}]\n${f.text}`;   // your notes on the project ride along
  const j = { id: crypto.randomUUID().slice(0, 8), chat: c.id, service, write, model: service === 'Codex' ? (process.env.SB_CODEX_MODEL || '') : BG_MODEL, ask: text.replace(/\s+/g, ' ').slice(0, 160), where: name || dir.replace(os.homedir(), '~'), dir, step: 'Starting', status: 'running', started: Date.now(), tokIn: 0, tokOut: 0, turns: 0 };
  if (write) { const to = proj?.saveTo; if (to) { j.saveTo = String(to); j.wasUnsaved = unsaved(dir); } if (Array.isArray(proj?.checks) && proj.checks.length) j.checks = proj.checks; if (typeof proj?.context === 'string' && proj.context) j.context = proj.context; }   // save and push when it is done, if the project asks for that
  jobs.push(j); keepJobs();
  if (process.env.SB_TEST || process.env.SB_OPEN === 'print') { j.status = 'done'; j.step = 'Dry run, nothing was sent'; j.result = `Dry run: this job would have gone to ${service} in the background${write ? ', allowed to change files in ' + j.where : ''}.`; endJob(j); if (process.env.SB_TEST && /\[test:limit\]/.test(text)) { j.ended = undefined; j.result = "You've hit your usage limit. Try again at " + new Date(Date.now() + 3600e3).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '.'; requeue(j, b); } return j; }
  launch(j, b); return j;
}
// Codex says when its usage comes back ("try again at 8:32 PM"). A job that hits the limit waits for that time and starts by itself.
function backAt(msg) {
  const t = String(msg).match(/(\d{1,2}):(\d{2})\s*([AP]M)/i); if (!t) return null;
  const d = new Date(), day = String(msg).match(/([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
  if (day) { const x = new Date(`${day[1]} ${day[2]}, ${day[3]}`); if (!isNaN(x)) d.setFullYear(x.getFullYear(), x.getMonth(), x.getDate()); }
  d.setHours((+t[1] % 12) + (/p/i.test(t[3]) ? 12 : 0), +t[2] + 2, 0, 0);   // two minutes of margin
  if (!day && d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime() > Date.now() && d.getTime() - Date.now() < 8 * 864e5 ? d.getTime() : null;
}
const waits = new Map(), clock = t => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
function arm(j) { clearTimeout(waits.get(j.id)); waits.set(j.id, setTimeout(() => { waits.delete(j.id); if (j.status !== 'waiting') return; j.status = 'running'; j.step = 'Starting'; j.at = undefined; keepJobs(); launch(j, j.brief); }, Math.max(0, j.at - Date.now()))); }
function requeue(j, b) {
  const at = backAt(j.result); if (!at || (j.tries || 0) >= 2) return false;
  j.tries = (j.tries || 0) + 1; j.status = 'waiting'; j.at = at; j.brief = b; j.step = `Codex is at its usage limit. Starts by itself ${clock(at)}`; j.warn = undefined; j.result = undefined; j.isError = false; keepJobs(); arm(j);
  const c = load(j.chat); c.messages.push({ role: 'sb', text: `Switchboard: Codex is at its usage limit, so this job is waiting. It starts by itself ${clock(at)}, as long as Switchboard is running then. Cancel it in the box at the bottom left if you'd rather not.`, t: Date.now() }); keep(c);
  return true;
}
function launch(j, b) {
  const { service, write, dir } = j;
  const env = { ...process.env }; for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY']) delete env[k];
  const p = service === 'Codex'
    ? spawn('codex', ['exec', '--json', '--skip-git-repo-check', '-s', write ? 'workspace-write' : 'read-only', ...(j.model ? ['-m', j.model] : []), '-C', dir, b], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn('claude', ['-p', b, '--output-format', 'stream-json', '--verbose', '--model', BG_MODEL, '--tools', 'Read,Glob,Grep,WebSearch,WebFetch', '--strict-mcp-config', '--allowedTools', 'Read,Glob,Grep,WebSearch,WebFetch'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.set(j.id, p); let buf = '', err = '';
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { (service === 'Codex' ? codexLine : jobLine)(j, JSON.parse(l)); } catch {} } });
  p.stderr.on('data', d => { err = (err + d).slice(-600); });
  p.on('error', e => { procs.delete(j.id); if (j.ended) return; j.status = 'failed'; j.step = `Couldn't start ${service} (` + e.message + ')'; endJob(j); });
  p.on('close', () => { procs.delete(j.id); if (j.ended) return; if (service === 'Codex' && !j.cancelled && j.isError && /usage limit|rate limit|try again at/i.test(j.result || '') && requeue(j, b)) return; j.status = j.cancelled ? 'cancelled' : j.result !== undefined && !j.isError ? 'done' : 'failed'; if (j.status === 'failed' && !j.result) j.step = err.trim().split('\n').pop()?.slice(0, 160) || `${service} stopped without an answer`; if (j.status === 'done') j.step = 'Done'; endJob(j); });
}
for (const j of jobs) if (j.status === 'waiting' && j.brief && j.at) arm(j);   // waiting jobs survive a restart
function cancelJob(j) { if (j.status === 'waiting') { clearTimeout(waits.get(j.id)); waits.delete(j.id); j.status = 'cancelled'; j.cancelled = true; return endJob(j); } const p = procs.get(j.id); if (!p) return; j.cancelled = true; try { p.kill('SIGCONT'); p.kill('SIGTERM'); } catch {} }
function pauseJob(j) { const p = procs.get(j.id); if (!p) return; try { if (j.status === 'paused') { p.kill('SIGCONT'); j.status = 'running'; } else if (j.status === 'running') { p.kill('SIGSTOP'); j.status = 'paused'; } } catch {} keepJobs(); }
function openJob(j) {   // the full session, in a terminal tab, picked up where the background run left off
  if (!j.session || process.env.SB_TEST) return false;
  const line = JSON.stringify(`cd ${JSON.stringify(j.dir)} && ` + (j.service === 'Codex' ? `codex resume ${j.session}` : `claude --resume ${j.session}`));
  try { execFileSync('osascript', ['-e', process.env.TERM_PROGRAM === 'Apple_Terminal' ? `tell application "Terminal"\n activate\n do script ${line}\nend tell` : `tell application "iTerm"\n activate\n if (count of windows) = 0 then\n  create window with default profile\n else\n  tell current window to create tab with default profile\n end if\n tell current session of current window to write text ${line}\nend tell`], { timeout: 15000, stdio: 'pipe' }); return true; } catch { return false; }
}
const SAY_SEND = /^(please )?(send (it|this|that)?\s*(up )?(to )?claude|use claude|open (a )?claude( tab)?|run (it|this|that)?\s*in (the )?background|background (it|this|that)?)[.!]?$/i;

// One message from the page. how: 'auto' (size it up), 'here' (answer in the window whatever it is), 'send' (hand it to Claude).
// The model may be resting (unloaded to free memory). Any message wakes it first.
async function awake(out) {
  if (await modelUp()) return;
  if (!resting()) return;   // down for some other reason: the usual "couldn't reach the local model" line covers it
  send(out, { type: 'stage', text: `Waking the ${currentModel()} model, this takes ${currentModel() === '27B' ? 'a minute or so' : '10 to 30 seconds'}` });
  const err = await wakeModel(); if (err) send(out, { type: 'sb', text: `Switchboard: couldn't wake the local model. ${err.slice(0, 140)}` });
}
// Idle rest: after a quiet spell the model is unloaded on its own. Minutes are `idleRest` in settings, 0 for never.
if (!process.env.SB_TEST) setInterval(async () => {
  const mins = settings().idleRest ?? 30; if (!mins || resting() || Date.now() - lastModelUse() < mins * 60000 || Date.now() - startedAt < mins * 60000) return;
  try { const sl = await (await fetch(MODEL_URL + '/slots', { signal: AbortSignal.timeout(1500) })).json(); if (sl.some(x => x.is_processing)) return; } catch { return; }
  await restModel();
}, 60000).unref();
const startedAt = Date.now();
async function turn({ id, text, how: how0 = 'auto', files = [] }, out) {
  await awake(out);
  let how = how0;
  const cfg = settings(), c = load(id);
  // "send to claude" or "run it in the background", typed: acts on the message before it, and lifts a "don't ask again" for that kind.
  if (how === 'auto' && SAY_SEND.test(text) && c.messages.some(m => m.role === 'user')) { how = /background/i.test(text) ? 'bg' : 'send'; const l = [...c.messages].reverse().find(m => m.role === 'user').label; if (l && (cfg.quiet || []).includes(l)) save({ quiet: cfg.quiet.filter(x => x !== l) }); }
  if (how === 'bg' || how === 'cx' || how === 'cxw') {
    const last = [...c.messages].reverse().find(m => m.role === 'user'); if (!last) return send(out, { type: 'done' });
    send(out, { type: 'stage', text: 'Starting a background job' });
    const j = await startJob(c, last.text.replace(/^(codex|gpt|astra|claude):\s*/i, ''), last.label || 'research', cfg, { service: how === 'bg' ? 'Claude' : 'Codex', write: how === 'cxw' });
    send(out, { type: 'sb', text: `Switchboard: background job started with ${j.service}${j.model ? ' (' + j.model + ')' : ''} in ${j.where}. ${j.write ? 'It may change files inside that project folder and nowhere else.' : 'It can read and research, nothing else.'} Watch it in the box at the bottom left; the answer lands in this chat.` }); return send(out, { type: 'done' });
  }
  if (how === 'never') {
    const last = [...c.messages].reverse().find(m => m.role === 'user'), l = last?.label; if (l) save({ quiet: [...new Set([...(cfg.quiet || []), l])] });
    sb(c, out, `Switchboard: okay. I won't offer Claude for ${(cfg.labels[l]?.name || 'this kind of work').toLowerCase()} again. If you want it for one message, type "send to claude" or "run it in the background" after it.`, { offer: ['here'] }); return send(out, { type: 'done' });
  }
  if (how === 'send') {
    const last = [...c.messages].reverse().find(m => m.role === 'user'); if (!last) return send(out, { type: 'done' });
    const msg = await handOff({ prompt: last.text, job: { label: last.label || 'quick' }, where: 'claude', cwd: os.homedir(), cfg, note: `${OWNER} sent this up from the chat window.`, history: history(c) });
    sb(c, out, 'Switchboard: ' + msg); return send(out, { type: 'done' });
  }
  if (how === 'here') {   // answer the last message here after all
    const last = [...c.messages].reverse().find(m => m.role === 'user'); if (!last) return send(out, { type: 'done' });
    send(out, { type: 'start', model: currentModel() }); await reply(c, out); return send(out, { type: 'done' });
  }
  // "codex: ..." (or gpt:, astra:) and "claude: ..." typed in the window start a background job with that service straight away.
  const pre = how === 'auto' && text.match(/^(codex|gpt|astra|claude):\s*\S/i);
  const user = { role: 'user', text, t: Date.now() };
  // Files attached, then any file named by its path. Switchboard reads them; the model has no way to.
  const got = files.filter(f => f && typeof f.text === 'string').slice(0, 6).map(f => ({ how: `File attached by ${OWNER}`, name: String(f.name).slice(0, 200), text: f.text.slice(0, PER_FILE), cut: !!f.cut || f.text.length > PER_FILE }));
  const named = byPath(text), notes = [];
  for (const n of named) { if (n.text !== undefined) { got.push({ how: 'Read by Switchboard from the file', name: n.shown, text: n.text, cut: n.cut }); notes.push(`Switchboard read ${n.shown}${n.cut ? ' (the first part; it is long)' : ''}.`); } else notes.push(`Switchboard did not read ${n.shown}: ${n.why}.`); }
  let room = PER_TURN; for (const f of got) { if (f.text.length > room) { f.text = f.text.slice(0, room); f.cut = true; } room -= f.text.length; }
  if (got.length) user.files = got.filter(f => f.text.length);
  c.messages.push(user); if (!c.title) c.title = text.replace(/\s+/g, ' ').slice(0, 52); keep(c);
  send(out, { type: 'saved', title: c.title });
  if (pre) { const svc = /claude/i.test(pre[1]) ? 'bg' : projectFolder(text, os.homedir(), cfg).name ? 'cxw' : 'cx'; user.label = svc === 'bg' ? 'research' : 'build'; keep(c); return turn({ id, text: '', how: svc }, out); }
  send(out, { type: 'stage', text: user.files?.length ? 'Reading the file' : 'Sizing up the request' });
  if (notes.length && !user.files?.length) { sb(c, out, notes.join(' ')); return send(out, { type: 'done' }); }   // nothing could be read: say why and stop
  for (const n of notes) send(out, { type: 'note', text: n });
  if (user.files?.length) { send(out, { type: 'start', model: currentModel() }); await reply(c, out); return send(out, { type: 'done' }); }   // it is about the file: answered here

  if (text.length <= 160 && SELF.test(text)) { sb(c, out, 'Switchboard: ' + aboutWindow(cfg)); return send(out, { type: 'done' }); }
  if (!isFollowUp(text)) {
    const job = await classify(text, cfg), d = decide(job, cfg); user.label = job.label; keep(c); let passed = false;
    const kind = cfg.labels[job.label]?.name || job.label;
    if (d.where !== '9B' && d.where !== '27B') {
      send(out, { type: 'stage', text: 'Checking whether this should go to Claude' });
      if (!(await wantsItDone(text))) { sb(c, out, `Switchboard: that reads as a question, so nothing was handed off. ${kind} work isn't done in this window. Ask for it and it goes to ${whereName(d.where)} in a new terminal tab, with a brief.`, { offer: job.label === 'accounts' ? ['here', 'send'] : ['here', 'bg', 'send'] }); return send(out, { type: 'done' }); }
      // Nothing is started without a yes. "No, and don't ask again" silences the offer for this kind of work.
      if (!(cfg.quiet || []).includes(job.label)) { sb(c, out, `Switchboard: ${kind}. This one is better done by ${whereName(d.where)} (${d.why}). Want me to start it?`, { offer: job.label === 'accounts' ? ['send', 'here', 'never'] : ['build', 'fix', 'gear', 'edit'].includes(job.label) && projectFolder(text, os.homedir(), cfg).name ? ['cxw', 'bg', 'send', 'here', 'never'] : ['bg', 'cx', 'send', 'here', 'never'] }); return send(out, { type: 'done' }); }
      send(out, { type: 'note', text: `Not offering Claude for ${kind.toLowerCase()} (you said no). Type "send to claude" after this if you want it.` }); passed = true;
    }
    if (passed) {} else if (job.status) { send(out, { type: 'stage', text: 'Reading your project board' }); try { user.ctx = scrub(fs.readFileSync(BOARD, 'utf8')).text.slice(0, 24000); user.ctxFrom = 'the project board'; keep(c); send(out, { type: 'note', text: 'Switchboard read your project board for this one.' }); } catch {} }
    else if (job.label === 'quick' && refs(text).length) {}   // a question that names a project you keep notes on is answered from those notes
    else if (NEEDS_TOOLS.includes(job.label) || !isTalk(job.label, text)) {
      sb(c, out, `Switchboard: ${kind}. This looks like work on files or commands, which this window can't do yet. The terminal chat can: type sb in a terminal. I can still talk it through here, or send it to Claude.`, { offer: ['here', 'send'] }); return send(out, { type: 'done' });
    }
  }
  // A project was named: its notes ride along with this message, once per chat for each note.
  const had = new Set(c.messages.flatMap(m => (m.files || []).map(f => f.name))), found = refs(text).filter(f => !had.has(f.name));
  if (found.length) { user.files = [...(user.files || []), ...found.map(({ project, ...f }) => f)]; keep(c); const names = [...new Set(found.map(f => f.project))].join(' and '); send(out, { type: 'stage', text: `Reading your ${names} notes` }); send(out, { type: 'note', text: `Switchboard read your notes on ${names}: ${found.map(f => f.name.split(': ')[1]).join(', ')}.${found.some(f => f.hidden) ? ' It left out ' + found.reduce((n, f) => n + (f.hidden || 0), 0) + ' line(s) that look like a password or key.' : ''}` }); }
  send(out, { type: 'start', model: currentModel() });
  await reply(c, out);
  send(out, { type: 'done' });
}

// ---- the status strip: this Mac's memory, the model, how full the open chat is, and what today's jobs used ----
// Facts read from the Mac and the model server by Switchboard. The model is never asked.
const run = (cmd, args) => new Promise(res => execFile(cmd, args, { timeout: 4000 }, (e, out) => res(e ? '' : String(out))));
let memAt = 0, memLast = null;
async function memory() {
  if (Date.now() - memAt < 4000 && memLast) return memLast;
  const total = os.totalmem(); let used = total - os.freemem(), level = 'ok', model = null;
  if (process.platform === 'darwin') {
    const [vm, lvl, pid] = await Promise.all([run('vm_stat', []), run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']), run('pgrep', ['-x', 'llama-server'])]);
    const page = +(vm.match(/page size of (\d+)/)?.[1] || 16384), n = k => +(vm.match(new RegExp('Pages ' + k + ':\\s+(\\d+)'))?.[1] || 0);
    if (vm) used = total - (n('free') + n('inactive') + n('speculative') + n('purgeable')) * page;   // what is left once caches that can be dropped are counted as free
    level = { 2: 'tight', 4: 'critical' }[+lvl] || 'ok';
    const id = pid.trim().split('\n')[0];
    if (id) { const fp = await run('footprint', ['-p', id]), m = fp.match(/phys_footprint:\s+([\d.]+)\s*(KB|MB|GB)/); if (m) model = +m[1] * { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[m[2]]; else { const r = await run('ps', ['-o', 'rss=', '-p', id]); if (+r) model = +r * 1024; } }
  }
  memAt = Date.now(); return memLast = { total, used: Math.max(0, used), level, model };
}
async function vitals(chatId) {
  const mem = await memory(); let busy = null, up = false;
  try { const sl = await (await fetch(MODEL_URL + '/slots', { signal: AbortSignal.timeout(1500) })).json(); up = true; busy = sl.some(x => x.is_processing); } catch {}
  const day = new Date().toDateString(), today = {};
  for (const j of jobs) if (new Date(j.started).toDateString() === day) { const t = today[j.service] = today[j.service] || { jobs: 0, read: 0, written: 0 }; t.jobs++; t.read += j.tokIn || 0; t.written += j.tokOut || 0; }
  let fill = null; if (chatId && /^[\w-]+$/.test(chatId) && fs.existsSync(file(chatId))) fill = Math.min(1, JSON.stringify(asModel(load(chatId))).length / ROOM);
  return { mem, model: { name: currentModel(), up, busy, resting: !up && resting(), idleRest: settings().idleRest ?? 30, speed: lastSpeed && lastSpeed.model === currentModel() ? lastSpeed.tps : null }, fill, today };
}

const body = (req, max = 2e6) => new Promise(res => { let b = ''; req.on('data', d => { b += d; if (b.length > max) req.destroy(); }); req.on('end', () => { try { res(JSON.parse(b || '{}')); } catch { res({}); } }); });
const json = (res, o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };

http.createServer(async (req, res) => {
  // This Mac only: the page is not reachable from the network, and another web page can't call it either.
  const host = req.headers.host || '', origin = req.headers.origin;
  const mine = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  if (!mine.includes(host) || (origin && !mine.some(h => origin === 'http://' + h)) || (req.method === 'POST' && req.headers['content-type'] !== 'application/json')) return json(res, { error: 'not allowed' }, 403);
  const u = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(PAGE)); }
    if (req.method === 'GET' && u.pathname === '/api/state') return json(res, state());
    if (req.method === 'GET' && u.pathname === '/api/chat') return json(res, load(u.searchParams.get('id') || ''));
    if (req.method === 'POST' && u.pathname === '/api/settings') {
      const b = await body(req), patch = {};
      if (b.mode === 'auto' || b.mode === 'recommend') patch.mode = b.mode;
      if (Number.isInteger(b.dial) && b.dial >= 0 && b.dial <= 10) patch.dial = b.dial;
      if ([0, 15, 30, 60, 120].includes(b.idleRest)) patch.idleRest = b.idleRest;
      if (b.checker === 'Claude' || b.checker === 'Codex') patch.checker = b.checker;
      save(patch); return json(res, state());
    }
    if (req.method === 'POST' && u.pathname === '/api/file') {   // a file dropped on the page comes in, is turned into text, and is not kept
      const b = await body(req, 45e6), name = path.basename(String(b.name || 'file')), tmp = path.join(os.tmpdir(), 'sb-up-' + crypto.randomUUID() + path.extname(name));
      if (typeof b.data !== 'string') return json(res, { error: 'that file is too big for the window (30 MB at most)' }, 400);
      try { fs.writeFileSync(tmp, Buffer.from(b.data, 'base64')); const r = toText(tmp, name); return r.why ? json(res, { error: `${name}: ${r.why}.` }, 400) : json(res, { name, text: r.text, cut: r.cut, chars: r.chars }); }
      finally { try { fs.unlinkSync(tmp); } catch {} }
    }
    if (req.method === 'POST' && u.pathname === '/api/save') {   // a reply saved as a file, in one fixed folder
      const b = await body(req), text = String(b.text || ''); if (!text.trim()) return json(res, { error: 'nothing to save' }, 400);
      const dir = process.env.SB_SAVE_DIR || path.join(os.homedir(), 'Documents', 'Switchboard'); fs.mkdirSync(dir, { recursive: true });
      const slug = (String(b.title || 'reply').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'reply');
      const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
      const p = path.join(dir, `${stamp}-${slug}.md`); fs.writeFileSync(p, text.trim() + '\n', { flag: 'wx' });
      if (!process.env.SB_TEST) { try { execFileSync('/usr/bin/open', ['-R', p]); } catch {} }
      return json(res, { path: p.replace(os.homedir(), '~') });
    }
    if (req.method === 'POST' && u.pathname === '/api/model') {   // 9B or 27B. One model is loaded at a time, shared with the terminal chat.
      const b = await body(req), want = b.model === '27B' ? '27B' : '9B';
      if (want === currentModel()) return json(res, state());
      if (want === '27B') {   // the 27B takes about 20 GB. If the Mac is short of spare memory it stays on the 9B and says why.
        let free = 100; try { free = Number(execFileSync('/usr/bin/memory_pressure', { encoding: 'utf8', timeout: 8000 }).match(/free percentage: (\d+)%/)?.[1] ?? 100); } catch {}
        const need = Number(process.env.SB_BIG_FREE || 30);
        if (free < need) return json(res, { ...state(), error: `Staying on the 9B. The 27B needs about 9 GB more than the 9B, and only ${free}% of memory is spare right now (it wants ${need}%). Close something big and try again.` });
      }
      try { switchModel(want); } catch (e) { return json(res, { ...state(), error: `Couldn't load the ${want}. ` + String(e.stderr || e.message).trim().split('\n').pop().slice(0, 120) }); }
      return json(res, state());
    }
    if (req.method === 'POST' && u.pathname === '/api/rest') { const err = await restModel(); return json(res, { ok: !err, error: err || undefined }); }
    if (req.method === 'POST' && u.pathname === '/api/wake') { const err = await wakeModel(); return json(res, { ok: !err, error: err || undefined }); }
    if (req.method === 'POST' && u.pathname === '/api/check') {   // a second opinion on one local answer, from Claude or Codex, as a small background job
      const b = await body(req), c = load(String(b.id || '')), i = c.messages.findIndex(m => m.role === 'assistant' && m.t === b.t);
      if (i < 0) return json(res, { error: 'That reply is no longer in the chat.' }, 400);
      const q = [...c.messages.slice(0, i)].reverse().find(m => m.role === 'user')?.text || '', cfg = settings(), service = cfg.checker === 'Codex' ? 'Codex' : 'Claude';
      const ask = `Fact-check an answer that a small local model gave. Check its factual claims, searching the web where that helps. Do not redo the task or rewrite the answer. Reply in exactly this shape: the first line is one of "Looks right", "Has errors" or "Can't tell"; then at most five short bullets, each naming one error and the correct fact, or what could not be checked. Nothing else.\n\nThe question was:\n${q.slice(0, 4000)}\n\nThe answer to check:\n${c.messages[i].text.slice(0, 12000)}`;
      const j = await startJob(c, ask, 'research', cfg, { service }); j.ask = 'Check: ' + (q || c.messages[i].text).replace(/\s+/g, ' ').slice(0, 150); keepJobs();
      return json(res, { ok: true, service, job: j.id });
    }
    if (req.method === 'GET' && u.pathname === '/api/vitals') return json(res, await vitals(u.searchParams.get('chat')));
    if (req.method === 'GET' && u.pathname === '/api/jobs') { const day = new Date().toDateString(); return json(res, { jobs: jobs.filter(j => !j.ended || Date.now() - j.ended < 12 * 3600e3).slice(-12).map(pub), today: jobs.filter(j => new Date(j.started).toDateString() === day).length }); }
    if (req.method === 'POST' && u.pathname.startsWith('/api/job/')) {
      const b = await body(req), act = u.pathname.slice(9), j = jobs.find(x => x.id === b.job);
      if (act === 'clearsafe') { const n = jobs.length; jobs = jobs.filter(x => !verdict(x)?.safe); keepJobs(); return json(res, { ok: true, cleared: n - jobs.length }); }
      if (act === 'stopall') { jobs.filter(x => procs.has(x.id) || x.status === 'waiting').forEach(cancelJob); return json(res, { ok: true }); }
      if (!j) return json(res, { error: 'no such job' }, 404);
      if (act === 'cancel') cancelJob(j); else if (act === 'pause') pauseJob(j); else if (act === 'open') return json(res, { ok: openJob(j) }); else if (act === 'now') { if (j.status === 'waiting') { j.at = Date.now(); arm(j); } } else if (act === 'clear') { if (j.status === 'waiting') cancelJob(j); if (!procs.has(j.id)) { jobs = jobs.filter(x => x !== j); keepJobs(); } }
      return json(res, { ok: true, job: pub(j) });
    }
    if (req.method === 'POST' && u.pathname === '/api/delete') { const b = await body(req); try { fs.unlinkSync(file(String(b.id || ''))); } catch {} return json(res, state()); }
    if (req.method === 'POST' && u.pathname === '/api/send') {
      const b = await body(req, 3e6); if (!b.id || (b.how === undefined || b.how === 'auto') && !String(b.text || '').trim()) return json(res, { error: 'nothing to send' }, 400);
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      try { await turn({ id: String(b.id), text: String(b.text || '').trim(), how: b.how, files: Array.isArray(b.files) ? b.files : [] }, res); } catch (e) { send(res, { type: 'sb', text: 'Switchboard: something went wrong on that one (' + String(e.message).slice(0, 120) + ').' }); send(res, { type: 'done' }); }
      return res.end();
    }
    json(res, { error: 'not found' }, 404);
  } catch (e) { json(res, { error: String(e.message) }, 500); }
}).listen(PORT, '127.0.0.1', () => console.log(`Switchboard chat window: http://127.0.0.1:${PORT}`));
export const newId = () => crypto.randomUUID();
