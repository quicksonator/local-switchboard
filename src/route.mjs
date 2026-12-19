#!/usr/bin/env node
// Local Switchboard router. Runs on every message typed into an sb chat (UserPromptSubmit hook).
// Sizes up the job, says where it is going and why, and either lets the local model take it or hands it off with a brief.
import { OWNER } from './local.mjs';
import fs from 'node:fs';
import { canned, aboutSelf, isTalk, wantsItDone, settings, classify, decide, isFollowUp, handOff, command, whereName, currentModel, switchModel, setPending, getPending, clearPending, thread } from './lib.mjs';

const say = o => { console.log(JSON.stringify(o)); process.exit(0); };
// A reply from Switchboard itself: the message goes through tagged, and the go-between answers it without running the model.
const block = reason => say({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: canned(reason) } });
const allow = (note, context) => say({ systemMessage: note, ...(context ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } } : {}) });

let input; try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
if (process.env.SB_ROUTE === 'off') process.exit(0);
const raw = String(input.prompt || '').trim(), sid = input.session_id, cwd = input.cwd || process.cwd();
if (!raw || raw.startsWith('/')) process.exit(0);
const cfg = settings();
// Talk-only marker for this chat. Set when a turn should be answered in words; cleared by any turn that may use tools.
const talkFile = new URL(`../run/talk/${sid}`, import.meta.url);
const setTalk = on => { try { if (on) { fs.mkdirSync(new URL('../run/talk/', import.meta.url), { recursive: true }); fs.writeFileSync(talkFile, '0'); } else fs.rmSync(talkFile, { force: true }); } catch {} };

async function send(prompt, job, where, note) {
  const msg = await handOff({ prompt, job, where, cwd, transcriptPath: input.transcript_path, cfg, note });
  block(`Switchboard: ${cfg.labels[job.label]?.name || job.label}. ${msg}`);
}
function goLocal(job, where, why, context) {
  let extra = '';
  if (currentModel() !== where) {
    try { switchModel(where); extra = where === '27B' ? ' Loaded the 27B Coder for this; the first reply takes a minute or two while it reads in.' : ' Back on the 9B.'; }
    catch { extra = ` Couldn't load ${whereName(where)}, so this stays on ${whereName(currentModel())}.`; }
  }
  allow(`Switchboard: ${why}. Staying on ${whereName(where)}.${extra}`, context);
}

// ---- sb commands typed in the chat ----
const m = raw.match(/^sb\s+(.+)$/i);
if (m) {
  const words = m[1].trim().split(/\s+/), pend = getPending(sid);
  if (words[0] === 'send') {
    clearPending(sid);
    if (pend) await send(pend.prompt, pend.job, pend.where, `${OWNER} approved the recommendation.`);
    const last = thread(input.transcript_path).filter(x => x.role === 'user').pop();
    if (!last) block('Switchboard: nothing in this chat to hand off yet.');
    const where = words[1] === 'codex' ? 'codex' : 'claude';
    await send(last.text, { label: 'quick' }, where, `${OWNER} asked to send this one up.`);
  }
  if (words[0] === 'keep') {
    if (!pend) block('Switchboard: nothing is waiting on you.');
    clearPending(sid);
    setTalk(false);
    goLocal(pend.job, cfg.labels[pend.job.label].local, 'you chose to keep it here', `${OWNER}'s request, to carry out now:\n${pend.prompt}`);
  }
  const out = command(words, { cwd });
  if (out) block('Switchboard: ' + out);
  block('Switchboard commands: sb auto · sb recommend · sb dial <0-10> · sb dial <kind> <0-10> · sb routes · sb send · sb keep · sb note <change you want> · sb notes · sb update. Start a message with "local:", "big:", "claude:" or "codex:" to pick where it goes yourself.');
}

// ---- picking the destination yourself ----
const pick = raw.match(/^(local|big|claude|codex):\s*([\s\S]+)$/i);
if (pick) {
  const to = pick[1].toLowerCase(), prompt = pick[2];
  if (to === 'claude' || to === 'codex') await send(prompt, { label: 'quick' }, to, `${OWNER} sent this straight to ${whereName(to)}.`);
  setTalk(false);
  goLocal({ label: 'quick' }, to === 'big' ? '27B' : '9B', 'your pick');
}

// ---- everything else: size it up ----
if (isFollowUp(raw)) { setTalk(false); process.exit(0); }   // "go ahead", "look it up": tools are allowed again                       // "yes", "shorter", "continue": stays where the chat already is
{ const self = aboutSelf(raw, cfg); if (self) block('Switchboard: ' + self); }
const job = await classify(raw, cfg), d = decide(job, cfg);
if (d.where === '9B' || d.where === '27B') {
  // Quick follow-ups don't drag a heavy job back down to the small model mid-flow; only a clear change of work does.
  const where = (d.where === '9B' && currentModel() === '27B' && Date.now() - (fs.statSync(new URL('../run/model', import.meta.url)).mtimeMs || 0) < 10 * 60000) ? '27B' : d.where;
  const talk = job.status || isTalk(job.label, raw); setTalk(talk);
  goLocal(job, where, talk ? d.why + '. Talk only: it can read, not run or change anything (say "go ahead" to lift that)' : d.why, talk ? 'Answer this one in plain words. You may read a file if the answer is in one; do not run commands. [sb-talk]' : undefined);
}
// A question about a job that would go out is answered here in words. Only a real request is handed off.
if (!(await wantsItDone(raw))) {
  const kind = cfg.labels[job.label].name;
  block(`Switchboard: that reads as a question, so nothing was handed off. ${kind} work isn't done in this chat. Ask for it and it goes to ${whereName(d.where)} in a new tab, with a brief. To hand off what you just typed, type "sb send". To have the local model answer it anyway, start the message with "local:".`);
}
if (cfg.mode === 'recommend') {
  setPending(sid, { prompt: raw, job, where: d.where });
  block(`Switchboard recommends ${whereName(d.where)} for this (${d.why}). Type "sb send" to hand it off with a brief, or "sb keep" to run it here on the local model.`);
}
await send(raw, job, d.where, d.why);
