// Local Switchboard hand-off: settings, job labels, routing, briefs, opening a session, and the sb commands.
// Used by route.mjs (runs on every message), check.mjs (runs at the end of every job) and ctl.mjs (the sb command line).
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { execFileSync, execFile, spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { LOCAL, OWNER } from './local.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RUN = process.env.SB_RUN || path.join(ROOT, 'run');
const MODEL_URL = `http://127.0.0.1:${process.env.SB_MODEL_PORT || 8085}`;
const SETTINGS = path.join(RUN, 'settings.json'), PENDING = path.join(RUN, 'pending'), BRIEFS = path.join(RUN, 'briefs');
const home = p => p.replace(/^~(?=\/|$)/, os.homedir());
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// ---- settings ----
export function settings() {
  const routes = readJson(path.join(ROOT, 'routes.json'), { labels: {} });
  const s = { mode: 'auto', dial: 5, trust: {}, ...readJson(SETTINGS, {}) };
  for (const [k, v] of Object.entries(s.trust)) if (routes.labels[k]) routes.labels[k].trust = v;
  return { ...s, labels: routes.labels, projects: LOCAL.projects, abilities: { can: routes.abilities?.can || [], cannot: [...(routes.abilities?.cannot || []), ...LOCAL.cannot] } };
}
// Save by writing a new file beside the old one and swapping it in, so a crash mid-save can't leave half a file.
export function saveFile(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
export function save(patch) {
  const cur = readJson(SETTINGS, {}); fs.mkdirSync(RUN, { recursive: true });
  saveFile(SETTINGS, JSON.stringify({ ...cur, ...patch }, null, 1));
}

// ---- keys and passwords in notes ----
// Notes get passed to the model, and to outside services when a job is handed off. Anything in them that looks like
// a key or a password is taken out first. A rough filter, not a guarantee: keep real keys out of your notes folder.
const KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const KEY_WORD = /\b(?:github_pat_|gh[pousr]_|sk-(?:proj-|ant-)?|xox[abprs]-)[A-Za-z0-9_-]{15,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g;
const KEY_LINE = /^[\s>*-]*(?:export\s+)?(?:[\w.-]+ ){0,3}[*_`"']*[\w.-]*(?:password|passwd|passcode|secret|token|api[ _-]?key)[*_`"']*\s*[:=][*_`"']*\s*\S{4,}\s*$/gim;
export function scrub(text) {
  let hits = 0; const out = String(text)
    .replace(KEY_BLOCK, () => { hits++; return '[left out by Switchboard: looks like a private key]'; })
    .replace(KEY_LINE, () => { hits++; return '[line left out by Switchboard: looks like a password or key]'; })
    .replace(KEY_WORD, () => { hits++; return '[key left out by Switchboard]'; });
  return { text: out, hits };
}
export const stepLimit = dial => 10 + 4 * dial;       // dial up = let the local model push further before the watchdog steps in
const WHERE = { '9B': 'the local 9B', '27B': 'the local 27B Coder', claude: 'Claude', codex: 'Codex' };

// ---- sizing up a job ----
const ACCOUNTS = /\b(gmail|e-?mails?|inbox|google drive|my drive|drive folder|google (doc|sheet)s?|calendar|asana|quickbooks|invoices?|telegram)\b/i;
const VIEW = /^\s*(show|display|put up|pull up|view|open)\b[\s\S]{0,80}(\b(picture|photo|image|still|frame|video|clip|camera|cam|webcam)\b|\.(jpe?g|png|gif|heic|webp|tiff?|bmp|mp4|mov|m4v|mkv|webm|avi)\b)/i;
// "Where are we on X" is a look at your own notes, not research: it stays local and reads the board or a handoff note.
const STATUS = /\b(latest|status|rundown|recap|catch me up|where (are|were|did) we|where things stand|what'?s (new|up|going on|happening|next|left)|update on|progress on|what did we|bring me up to speed)\b/i;
const OURS = /\b(we|our|my (projects?|work|stuff)|things|everything|going on|this project|here|today|this week)\b/i;
const FOLLOW_UP = /^(yes|yep|yeah|no|nope|ok|okay|sure|go|go ahead|look it up|check it|use tools|continue|keep going|do it|shorter|longer|again|thanks|thank you|why|how so|what did that mean|make it a list|try again|stop)\b[\s.!?]*$/i;
const PROMPT = `You sort a request into exactly one kind of work. Answer in JSON only.

Kinds:
- brainstorm: wants ideas, names, options, angles. Nothing has to be correct yet.
- direction: unsure what to do next, thinking out loud, weighing priorities, wants help deciding how to move forward.
- quick: a short question, an explanation, a rewrite, a summary of pasted text, a quick calculation.
- cleanup: tidying this computer. Finding big or duplicate files, sorting folders, emptying downloads, renaming.
- edit: one small, exact change in one existing file, or running one command and reporting the result.
- fix: finding and fixing a bug, using a named skill, or file work that takes several steps in one folder.
- docs: writing or laying out a document for someone to read. A plan, quote, proposal, report, PDF, Word doc, slides, one-pager.
- research: needs current or outside information. Prices, product specs, versions, news, comparing vendors or tools, "look up".
- gear: live event equipment. Barco E2 or Event Master, presets, Companion or Stream Deck buttons, PTZ cameras, Dante, video walls, show networks.
- build: making or changing an app or site, multi-file code, tests, releases, deploys, servers.
- accounts: anything in Gmail, Google Drive, Calendar, Asana or QuickBooks.

Examples:
"give me ten names for the new play view" -> brainstorm
"I have three projects open and no idea which to push this week" -> direction
"tighten this paragraph: ..." -> quick
"what does a 403 mean" -> quick
"what's the latest on the website redesign" -> quick
"give me a rundown of where we are" -> quick
"my downloads folder is a mess, sort it out" -> cleanup
"fix the typo in notes.txt" -> edit
"the test in test_calc.py fails, find out why and fix it" -> fix
"use the pdf skill to merge these three files" -> fix
"write the shoot plan as a two page Word doc for the client" -> docs
"what's the best 2.6mm LED panel to rent right now and what does it cost" -> research
"audit the E2 show backup for unused presets" -> gear
"add a talk limit switch to the admin console and stage it" -> build
"update the March invoice and draft a reply to Jordan" -> accounts

confidence is 0 to 1: how sure you are of the kind.`;

export async function classify(prompt, cfg) {
  if (ACCOUNTS.test(prompt)) return { label: 'accounts', confidence: 1, by: 'rule' };
  if (VIEW.test(prompt)) return { label: 'quick', confidence: 1, by: 'rule' };
  const p = prompt.toLowerCase();
  if (prompt.length < 200 && STATUS.test(prompt) && (OURS.test(prompt) || cfg.projects.some(pr => pr.words.some(w => p.includes(w)))))
    return { label: 'quick', confidence: 1, by: 'rule', status: true };          // putting a picture in the viewer pane is a one-command local job
  const labels = Object.keys(cfg.labels);
  try {
    const r = await fetch(MODEL_URL + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: prompt.slice(0, 2500) }], max_tokens: 60, temperature: 0,
        response_format: { type: 'json_schema', json_schema: { name: 'kind', schema: { type: 'object', properties: { label: { type: 'string', enum: labels }, confidence: { type: 'number' } }, required: ['label', 'confidence'] } } } }),
    });
    const out = JSON.parse((await r.json()).choices[0].message.content);
    if (labels.includes(out.label)) return { label: out.label, confidence: Math.max(0, Math.min(1, +out.confidence || 0)), by: 'model' };
  } catch {}
  return { label: 'quick', confidence: 0, by: 'fallback' };     // can't tell: keep it local, where it costs nothing
}
// Talk-only jobs (ideas, thinking out loud, plain questions) are told to answer in words. A nudge, not a lock: the model server
// ignores a no-tools switch while tools are listed, and dropping the tools would throw away the warm start.
export const isTalk = (label, prompt) => ['brainstorm', 'direction'].includes(label) || (label === 'quick' && !VIEW.test(prompt) && !/\.[a-z0-9]{2,5}\b|[~\/]|\b(file|folder|directory|repo|project|command|run|open|read|check|look at|find)\b/i.test(prompt));
// Questions about the chat itself ("what can you do", "what do you have access to", "is this my local model") are answered by
// Switchboard from fixed facts, not by the model. The 9B answered these from the rulebook and its tool menu and got them wrong (12/18).
const SELF = /\b(what (can|could) you do|what are you (capable|able)|(what|which) (mcp|apis?|tools?|connections?|connectors?|access|capabilit\w+|integrations?)\b.*\b(you|your|this chat|here)\b|what do you have access to|do you have (access|any (mcp|api|tools?|connections?|connectors?))|is this (my |the |a )?local model|are you (claude|local|the local|a local|running local)|(what|which) model (are you|is this|am i)|who are you|what are you)\b/i;
export function aboutSelf(prompt, cfg) {
  if (prompt.length > 160 || !SELF.test(prompt)) return null;
  const m = currentModel() === '27B' ? 'the local 27B Coder' : 'the local 9B';
  return `this chat runs on ${m} (Qwen) on this Mac. Nothing goes to Anthropic and it costs nothing.
Can do here: ${cfg.abilities.can.join(', ')}.
Can't do here: ${cfg.abilities.cannot.join(', ')}.
Work that needs those goes to Claude in a new tab. Hand-off is on ${cfg.mode === 'recommend' ? 'Recommend' : 'Auto'}, dial ${cfg.dial}.`;
}

// Before anything is handed off: is the user asking for this to be done, or asking a question about it?
// Seen 12/18: "so if i asked you to draft an email you could do that" opened a Claude tab. A question gets an answer, not a hand-off.
// If the model can't tell, it counts as a question: a tab that opens unasked is worse than typing "sb send".
export async function wantsItDone(prompt) {
  try {
    const r = await fetch(MODEL_URL + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ max_tokens: 30, temperature: 0, messages: [
        { role: 'system', content: `Decide what the message is. Answer in JSON only.
- "do": the user wants the work carried out now. A request, an instruction, or a polite "can you ..." that means "please do it".
- "ask": the user is asking a question about what is possible, how something works, or what just happened. Hypotheticals ("if I asked you to ..."), checks ("so you can ... right?"), and "do you have access to ..." are all "ask".

"check my inbox for anything from Alex" -> do
"can you draft a reply to Jordan saying Thursday works" -> do
"what's on my calendar tomorrow" -> do
"add a mute-all button to the admin console" -> do
"find the current rental price for a 2.6mm LED wall" -> do
"so if i asked you to draft an email to myself saying hi you could do that" -> ask
"so in order to do that you opened a second window with a claude agent to connect to my gmail right" -> ask
"do you have access to my calendar" -> ask
"could you build an app if I needed one" -> ask
"how does the hand-off to Claude work" -> ask` },
        { role: 'user', content: prompt.slice(0, 1500) }],
        response_format: { type: 'json_schema', json_schema: { name: 'intent', schema: { type: 'object', properties: { intent: { type: 'string', enum: ['do', 'ask'] } }, required: ['intent'] } } } }),
    });
    return JSON.parse((await r.json()).choices[0].message.content).intent === 'do';
  } catch { return false; }
}
export const isFollowUp = p => FOLLOW_UP.test(p.trim()) || p.trim().split(/\s+/).length < 3;

// The model's own confidence is weak evidence, so it only nudges the score. The kind of job and its trust number decide.
export function decide(job, cfg) {
  const L = cfg.labels[job.label]; if (!L) return { where: '9B', why: 'unknown kind of job' };
  if (L.fixed) return { where: L.fixed, why: `${L.name} always goes to ${WHERE[L.fixed]}` };
  const score = L.trust + (cfg.dial - 5) - (job.by === 'model' && job.confidence < 0.5 ? 1 : 0);
  return score >= 6 ? { where: L.local, why: `${L.name}: trust ${L.trust}, dial ${cfg.dial}` } : { where: L.cloud, why: `${L.name}: trust ${L.trust}, dial ${cfg.dial}` };
}
export const whereName = w => WHERE[w] || w;

// The steps every job that edits a project follows, however loosely the request was worded. They are stated by Switchboard, so
// nobody has to type them. A project can add its own steps in local.json ("steps"), which is how each project gets its own workflow.
export function workOrder(steps = [], checks = [], context = '') {
  const all = [
    'The request above may be loose or rambling. Work out the one change being asked for. If it could mean two different things, do the smaller one and say so in your report.',
    context ? `Read ${context} in the project root first. It is the short context for this project: where things live and where the work stands. Do not read the project's other notes or handoff files. Open only the code files it points you to, and find a function by searching for its name instead of reading a large file through.` : 'Read HANDOFF.md and README.md in the project root first, if they exist.',
    'Make only that change. No unrelated cleanup, no new features that were not asked for.',
    checks.length ? 'Do not run the tests or the build. Switchboard runs them after you finish, and you will hear about it if they fail. Read only the files you need, and never open build output.' : "Run the project's own tests if it has them. If they fail because of your change, fix it or undo it.",
    ...steps.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()),
    ...(context ? [`Before you finish, update ${context}: the lines under "Where we are" for what this job changed, and the file table if you added or moved something. Keep it short.`] : []),
    'Do not commit, push, deploy or publish. Switchboard saves the work after you finish.',
    'Start your reply with one line: "Work order: " and the change in under 12 words. Then, in under 100 words: what you changed, which files, whether the tests passed, and anything left undone.',
  ];
  const split = `Who does what. Your part is the code change and a short report, nothing more. Switchboard does the rest on the owner's machine after you finish: ${checks.length ? 'running the tests and the build, ' : ''}saving the work and pushing it. Publishing is the owner's call. Doing any of that yourself only spends the owner's usage twice.`;
  return split + '\n\nHow to do this job. These steps come from Switchboard and apply every time, whatever the wording of the request:\n' + all.map((x, n) => `${n + 1}. ${x}`).join('\n');
}

// A project's own checks ("checks" in local.json, for example its tests and its build), run by Switchboard after a job instead of
// by the AI, which would pay tokens for every step. Returns null when all pass, or one plain line about the first that failed.
export function runChecks(dir, checks = []) {
  for (const cmd of checks.filter(c => typeof c === 'string' && c.trim())) {
    try { execFileSync('/bin/zsh', ['-lc', cmd], { cwd: dir, encoding: 'utf8', timeout: 15 * 60000, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { const out = (String(e.stdout || '') + '\n' + String(e.stderr || '')).trim().split('\n').filter(l => l.trim()).slice(-4).join(' / ').slice(-400); return `"${cmd}" failed${e.killed ? ' (it ran out of time)' : ''}${out ? ': ' + out : ''}`; }
  }
  return null;
}

// After a job that changed a project: one checkpoint, pushed to the working branch named for that project in local.json ("saveTo").
// No AI is involved, so it costs nothing. It never saves to main, never from a folder that is on another branch, and never when an
// added line looks like a password or key. Returns one plain line for the chat.
export function saveWork(dir, branch, label, ask = label) {
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', timeout: 60000, maxBuffer: 256e6, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    if (/^(main|master)$/i.test(branch)) return `not saved: Switchboard never saves straight to "${branch}". Name a working branch in local.json.`;
    let top; try { top = fs.realpathSync(git('rev-parse', '--show-toplevel')); } catch { return 'not saved: that folder has no git history.'; }
    if (top !== fs.realpathSync(dir)) return 'not saved: the project folder sits inside another git project.';
    const on = git('rev-parse', '--abbrev-ref', 'HEAD'); if (on !== branch) return `not saved: the folder is on "${on}", and saving is set for "${branch}". The changes are still in the folder.`;
    if (!git('status', '--porcelain')) return 'nothing to save: no files changed.';
    git('add', '-A');
    const hits = scrub(git('diff', '--cached', '--no-color', '-U0').split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++')).join('\n')).hits;
    if (hits) { git('reset', '-q'); return `not saved: ${hits} added line${hits === 1 ? '' : 's'} look like a password or key. The changes are still in the folder.`; }
    const flat = t => String(t || 'a background job').replace(/\s+/g, ' ').trim();
    git('commit', '-q', '-m', `Codex job: ${flat(label).slice(0, 60)}`, '-m', `Request, sent through Switchboard:\n${flat(ask)}`);
    const id = git('rev-parse', '--short', 'HEAD');
    try { git('push', '-q', 'origin', `HEAD:refs/heads/${branch}`); return `saved as checkpoint ${id} and pushed to "${branch}".`; }
    catch (e) { return `saved as checkpoint ${id} on this Mac, but the push did not go through (${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 100)}).`; }
  } catch (e) { return 'not saved: ' + String(e.stderr || e.message).trim().split('\n').pop().slice(0, 140); }
}
// Keep a project's short context file current without spending the AI's tokens on it: after a job, Switchboard adds one dated line
// under "## Recent jobs" (newest first, last eight kept). Does nothing if the file is missing or the path leaves the folder.
export function noteJob(dir, context, label, when = new Date()) {
  try {
    const f = path.resolve(dir, context); if (!f.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(f)) return false;
    const text = fs.readFileSync(f, 'utf8'), head = '## Recent jobs';
    const day = `${when.getMonth() + 1}/${when.getDate()}`, entry = `- ${day}: ${String(label || '').replace(/\s+/g, ' ').trim().slice(0, 140)}`;
    const i = text.indexOf(head);
    if (i < 0) { fs.writeFileSync(f, text.replace(/\s*$/, '') + `\n\n${head}\n\n${entry}\n`); return true; }
    const rest = text.slice(i + head.length), end = rest.search(/\n## /), block = end < 0 ? rest : rest.slice(0, end), after = end < 0 ? '' : rest.slice(end);
    const lines = [entry, ...block.split('\n').filter(l => l.startsWith('- '))].slice(0, 8);
    fs.writeFileSync(f, text.slice(0, i) + head + '\n\n' + lines.join('\n') + '\n' + after); return true;
  } catch { return false; }
}
export const unsaved = dir => { try { return !!execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return false; } };

export function projectFolder(prompt, cwd, cfg) {
  const p = prompt.toLowerCase();
  // When a message names two projects, the one named first is the one meant ("the booking site ... switchboard runs the tests").
  let best = null;
  for (const pr of cfg.projects) {
    const at = Math.min(...pr.words.map(w => p.indexOf(w)).filter(i => i >= 0));
    if (!Number.isFinite(at)) continue;
    const dir = home(pr.folder);
    if (fs.existsSync(dir) && (!best || at < best.at)) best = { at, dir, name: pr.name };
  }
  return best ? { dir: best.dir, name: best.name } : { dir: cwd, name: null };
}

// ---- the thread so far (read from the session's own record, never from the model's memory of it) ----
export function thread(transcriptPath) {
  let lines = []; try { lines = fs.readFileSync(transcriptPath, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  const out = [];
  for (const l of lines) {
    if (!(l.type === 'user' || l.type === 'assistant') || !l.message || l.isSidechain || l.isMeta) continue;
    const blocks = typeof l.message.content === 'string' ? [{ type: 'text', text: l.message.content }] : (l.message.content || []);
    if (blocks.some(b => b.type === 'tool_result')) continue;
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (text) out.push({ role: l.type, text });
  }
  return out;
}

// ---- the brief ----
// The brief carries the user's request word for word, plus the last few lines of the chat copied as they were.
// The local model does not write any of it: when it summarised, it made up background that was never said (seen 12/18).
export async function brief({ prompt, label, cfg, dir, history = [], note = '' }) {
  const clip = (t, n) => t.length > n ? t.slice(0, n).trimEnd() + ' [cut]' : t;
  const recent = history.filter(m => !m.text.startsWith('Switchboard:') && !m.text.startsWith('Stopped by Switchboard')).slice(-6)
    .map(m => `${m.role === 'user' ? OWNER : 'Local model'}: ${clip(m.text.replace(/\[sb-[a-z]+:?[a-z0-9]*\]/g, '').trim(), 600)}`).join('\n\n');
  const SECRET = /(-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{20,}|\bxox[abp]-[A-Za-z0-9-]{10,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bAKIA[0-9A-Z]{16}\b|((api[_-]?key|secret|token|password|passwd)\w*\s*[:=]\s*['"]?)[A-Za-z0-9_\-\/+]{16,})/gi;
  const safe = t => t.replace(SECRET, (m, _a, lead) => (lead || '') + '[removed: looked like a key or password]');
  return [
    `Handed off from a Local Switchboard session (local model). Kind of work: ${cfg.labels[label]?.name || label}. Folder: ${dir}.`,
    note && `Why it was handed off: ${note}`,
    `Request, in ${OWNER}'s own words:\n${prompt.trim()}`,
    recent && `The last of the local chat, copied as it was. Anything the local model said there is unchecked:\n\n${recent}`,
  ].filter(Boolean).map(safe).join('\n\n');
}

// ---- opening a session with the brief ----
export function openSession({ where, dir, text, note = '' }) {
  fs.mkdirSync(BRIEFS, { recursive: true });
  const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14), briefFile = path.join(BRIEFS, `${id}-${where}.md`), script = path.join(BRIEFS, `${id}-${where}.sh`);
  fs.writeFileSync(briefFile, text + '\n');
  const tool = where === 'codex' ? 'codex' : 'claude';
  // A fresh login shell, so the new session is a normal one: your own account, connectors on, nothing pointed at the local model.
  fs.writeFileSync(script, `#!/bin/zsh -l\nunset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_MODEL ANTHROPIC_SMALL_FAST_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CONFIG_DIR CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_MAX_OUTPUT_TOKENS CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC DISABLE_TELEMETRY\ncd ${JSON.stringify(dir)} || exit 1\nexec ${tool} "$(cat ${JSON.stringify(briefFile)})"\n`, { mode: 0o755 });
  const how = process.env.SB_OPEN || (process.env.TERM_PROGRAM === 'Apple_Terminal' ? 'terminal' : 'iterm');
  // The tab opens a few seconds after this returns, from a process of its own, so the reply naming where the job went
  // is on screen before the window changes. Opening it first left the user looking at a new tab with no word why (12/18).
  const line = JSON.stringify('zsh -l ' + JSON.stringify(script));
  const apple = how === 'iterm' ? `tell application "iTerm"\n if (count of windows) = 0 then\n  create window with default profile\n else\n  tell current window to create tab with default profile\n end if\n tell current session of current window to write text ${line}\nend tell`
              : how === 'terminal' ? `tell application "Terminal"\n activate\n do script ${line}\nend tell` : '';
  const wait = Math.max(0, Number(process.env.SB_OPEN_WAIT ?? 4)) || 0;
  let opened = false, err = '';
  try {
    if (apple) {
      // If the tab can't be opened there is no chat left to say so in, so a Mac notification gives the command to run by hand.
      const failed = `display notification ${JSON.stringify('Run: zsh ' + script.replace(os.homedir(), '~'))} with title "Switchboard could not open the new tab"`;
      spawn('/bin/sh', ['-c', 'sleep "$1"; osascript -e "$2" >/dev/null 2>>"$4" || osascript -e "$3"', 'sb-open', String(wait), apple, failed, path.join(RUN, 'open.err')], { detached: true, stdio: 'ignore' }).unref();
      opened = true;
    }
  } catch (e) { err = String(e.message).trim().split('\n').pop(); }
  fs.appendFileSync(path.join(RUN, 'handoffs.jsonl'), JSON.stringify({ t: new Date().toISOString(), where, dir, brief: briefFile, opened, note, ask: text.match(/own words:\n([^\n]*)/)?.[1]?.slice(0, 140), err: err || undefined }) + '\n');
  return { opened, briefFile, script, err };
}

export async function handOff({ prompt, job, where, cwd, transcriptPath, cfg, note, history: given }) {
  const { dir, name } = projectFolder(prompt, cwd, cfg);
  const history = given ? given : transcriptPath ? thread(transcriptPath).filter(m => m.text.trim() !== prompt.trim()) : [];
  const text = await brief({ prompt, label: job.label, cfg, dir, history, note });
  const r = openSession({ where, dir, text, note });
  const place = name ? `${name} (${dir.replace(os.homedir(), '~')})` : dir.replace(os.homedir(), '~');
  if (process.env.SB_OPEN === 'print') return `Dry run, no tab opened. This would go to ${WHERE[where]} in ${place}. Brief: ${r.briefFile.replace(os.homedir(), '~')}`;
  return r.opened ? `This one goes to ${WHERE[where]}. A new tab opens in a few seconds, in ${place}. The brief is saved at ${r.briefFile.replace(os.homedir(), '~')}.`
                  : `Couldn't open a new tab${r.err ? ' (' + r.err + ')' : ''}. To hand this to ${WHERE[where]} yourself, run: zsh ${r.script.replace(os.homedir(), '~')}`;
}

// ---- answering in the chat without the model ----
// The router leaves a short reply here and tags the message; the go-between sees the tag and gives that reply itself.
// The chat then keeps a line saying where the job went, and the local model never runs on a job that was handed off.
export function canned(text) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8), dir = path.join(RUN, 'canned');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, id + '.txt'), text);
  return `[sb-reply:${id}]`;
}

// ---- which local model is loaded; swapping it ----
export const currentModel = () => { try { return fs.readFileSync(path.join(RUN, 'model'), 'utf8').trim(); } catch { return '9B'; } };
export function switchModel(want) {
  execFileSync(path.join(ROOT, 'bin', 'sb'), ['switch', want === '27B' ? 'big' : 'small'], { timeout: 170000, stdio: 'pipe' });
}

// Resting: the model is unloaded to give its memory back to the Mac, and loaded again by the next message.
const sbCmd = args => new Promise(res => execFile(path.join(ROOT, 'bin', 'sb'), args, { timeout: 200000 }, (e, o, err) => res(e ? String(err || e.message).trim().split('\n').pop() : '')));
export const modelUp = async () => { try { return (await fetch(MODEL_URL + '/health', { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };
export const resting = () => fs.existsSync(path.join(RUN, 'resting'));
export const restModel = () => sbCmd(['rest']);
let waking = null;
export const wakeModel = () => waking || (waking = sbCmd(['wake']).finally(() => { waking = null; }));
// When the model last did real work, for the window or the terminal chat: its server writes its log on every reply.
export const lastModelUse = () => { try { return fs.statSync(path.join(RUN, 'server.log')).mtimeMs; } catch { return Date.now(); } };

// ---- a job waiting on your call (Recommend mode) ----
const pendFile = s => path.join(PENDING, `${s || 'default'}.json`);
export const setPending = (s, o) => { fs.mkdirSync(PENDING, { recursive: true }); saveFile(pendFile(s), JSON.stringify(o)); };
export const getPending = s => readJson(pendFile(s), null);
export const clearPending = s => { try { fs.unlinkSync(pendFile(s)); } catch {} };

// ---- change requests and update sessions (the local model can't change this app; this is how it gets changed) ----
const REQ = path.join(ROOT, 'changes', 'requests.md');
export const version = () => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { return '?'; } };
export const openNotes = () => { try { return fs.readFileSync(REQ, 'utf8').split('\n').filter(l => l.startsWith('- [ ] ')); } catch { return []; } };
export function addNote(text, { cwd = '', auto = false } = {}) {
  const clean = text.replace(/\s+/g, ' ').trim(); if (!clean) return openNotes().length;
  fs.mkdirSync(path.dirname(REQ), { recursive: true });
  if (!fs.existsSync(REQ)) fs.writeFileSync(REQ, '# Change requests for Switchboard\n\nOpen ones start with `- [ ]`. Done ones are ticked `- [x]`. Add one from any chat with: sb note <what you want changed>\n\n');
  if (auto && openNotes().some(l => l.includes(clean))) return openNotes().length;       // don't pile up the same automatic note
  const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  fs.appendFileSync(REQ, `- [ ] ${stamp} ${auto ? '(auto) ' : ''}${clean}${cwd ? ` (from ${cwd.replace(os.homedir(), '~')})` : ''}\n`);
  return openNotes().length;
}
const waiting = n => n === 0 ? 'No change requests waiting.' : `${n} change request${n === 1 ? '' : 's'} waiting.${n >= 5 ? ' Worth an update session: sb update' : ''}`;
const recentLines = (file, days = 14) => { try { const cut = Date.now() - days * 864e5; return fs.readFileSync(path.join(RUN, file), 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(j => j && Date.parse(j.t) > cut); } catch { return []; } };
export function updateBrief() {
  const notes = openNotes(), stops = recentLines('proxy.log').filter(j => j.stop && !j.test), sent = recentLines('handoffs.jsonl').filter(j => /asked to send|straight to/.test(j.note || '')), guard = recentLines('guard.log');
  const tally = (list, key) => Object.entries(list.reduce((a, j) => { const k = key(j); a[k] = (a[k] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `- ${n}x ${k}`).join('\n');
  return [
    `Update session for Local Switchboard, version ${version()}. You are in its folder. README.md says how it fits together; read it first.`,
    `The local model can't change this app, so you are doing it. How an update goes:\n1. Build the requests below. If one is unclear or risky, ask ${OWNER} before building it.\n2. Run: sb test. Every line has to pass. Fix and rerun until it does.\n3. Bump VERSION, add a plain-language entry to CHANGELOG.md, and tick the finished requests in changes/requests.md (- [x]).\n4. Commit once with a plain message. Do not push. Then run sb test once more so this version is marked as passed.`,
    `Open change requests (${notes.length}):\n${notes.join('\n') || '- none'}`,
    `What the log shows for the last 14 days. Use it to judge whether a rule or a route needs changing; these are not requests by themselves.`,
    `Jobs the watchdog stopped (${stops.length}):\n${tally(stops, j => j.stop.split('. ')[0].replace('Stopped by Switchboard: ', '')) || '- none'}`,
    `Jobs ${OWNER} sent up by hand, meaning the router guessed wrong (${sent.length}):\n${sent.slice(-6).map(j => `- ${j.ask || '(no text)'}`).join('\n') || '- none'}`,
    `Steps the guard blocked or asked about (${guard.length}):\n${tally(guard, j => `${j.decision}: ${j.reason}`) || '- none'}`,
  ].join('\n\n');
}

// ---- the sb commands (same words work typed in the chat or at the shell) ----
export function routesTable(cfg) {
  const rows = Object.entries(cfg.labels).map(([k, L]) => { const d = decide({ label: k, confidence: 1, by: 'rule' }, cfg); return `  ${k.padEnd(11)} ${L.name.padEnd(44)} ${L.fixed ? 'always' : 'trust ' + L.trust}`.padEnd(68) + ` now goes to ${WHERE[d.where]}`; });
  return `Switchboard ${version()}. ${waiting(openNotes().length)}\nHand-off is on ${cfg.mode === 'auto' ? 'Auto' : 'Recommend'}. Dial is ${cfg.dial} of 10 (up = trust the local model more). Step limit ${stepLimit(cfg.dial)}.\n${rows.join('\n')}`;
}
export function command(words, ctx = {}) {
  const cfg = settings(), [a, b, c] = words;
  if (a === 'note') { const text = words.slice(1).join(' '); if (!text) return 'Use: sb note <what you want changed in Switchboard>'; return `Saved. ${waiting(addNote(text, { cwd: ctx.cwd }))}`; }
  if (a === 'notes') { const n = openNotes(); return `${waiting(n.length)}${n.length ? '\n' + n.join('\n') : ''}`; }
  if (a === 'update') {
    const r = openSession({ where: 'claude', dir: ROOT, text: updateBrief(), note: 'update session' });
    return process.env.SB_OPEN === 'print' ? `Dry run, no tab opened. Update brief: ${r.briefFile.replace(os.homedir(), '~')}` : r.opened ? `Update session opens in a new tab in a few seconds, with ${openNotes().length} request${openNotes().length === 1 ? '' : 's'}.` : `Couldn't open a new tab${r.err ? ' (' + r.err + ')' : ''}. Run it yourself: zsh ${r.script.replace(os.homedir(), '~')}`;
  }
  if (a === 'auto' || a === 'recommend') { save({ mode: a }); return `Hand-off is now on ${a === 'auto' ? 'Auto: jobs that should go out are sent without asking' : 'Recommend: I will say where a job should go and wait for you'}.`; }
  if (a === 'dial') {
    if (b === undefined) return `Dial is ${cfg.dial} of 10. Up means trust the local model more.`;
    if (c !== undefined) { const n = +c; if (!cfg.labels[b] || !(n >= 0 && n <= 10)) return `Use: sb dial <kind> <0 to 10>. Kinds: ${Object.keys(cfg.labels).join(', ')}`; save({ trust: { ...cfg.trust, [b]: n } }); return `${cfg.labels[b].name}: trust set to ${n}.\n` + routesTable(settings()); }
    const n = +b; if (!(n >= 0 && n <= 10)) return 'Use: sb dial <0 to 10>, or sb dial <kind> <0 to 10>.';
    save({ dial: n }); return routesTable(settings());
  }
  if (a === 'routes' || a === undefined) return routesTable(cfg);
  return null;
}
