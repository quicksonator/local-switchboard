#!/usr/bin/env node
// Local Switchboard end-of-job check (Stop hook). The local model sometimes says "done" when a step failed or was blocked.
// This reads what actually happened in the job and tells the user, whatever the model claimed. It never trusts the model's own report.
import fs from 'node:fs';
import { settings, handOff, thread, addNote } from './lib.mjs';
let input; try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
let lines = []; try { lines = fs.readFileSync(input.transcript_path, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { process.exit(0); }

const blocks = m => typeof m?.content === 'string' ? [{ type: 'text', text: m.content }] : (m?.content || []);
const msgs = lines.filter(l => (l.type === 'user' || l.type === 'assistant') && l.message && !l.isSidechain);
let start = 0;   // the job starts at the last message the person typed
for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].type === 'user' && !msgs[i].isMeta && !blocks(msgs[i].message).some(b => b.type === 'tool_result')) { start = i; break; }

const names = {}, failed = [];
let steps = 0;
for (const l of msgs.slice(start + 1)) for (const b of blocks(l.message)) {
  if (b.type === 'tool_use') { names[b.id] = b.name; steps++; }
  if (b.type === 'tool_result' && b.is_error) {
    // Being held to words on a talk-only turn is the plan working, not a failed step: no warning for those.
    if (/talk-only question|looked at three things/.test(JSON.stringify(b.content || ''))) continue;
    const why = (typeof b.content === 'string' ? b.content : (b.content || []).map(c => c.text || '').join(' ')).replace(/\s+/g, ' ').trim();
    failed.push({ tool: names[b.tool_use_id] || 'a step', blocked: /Switchboard guard|permission|denied|not allowed|blocked/i.test(why), why: why.slice(0, 140) });
  }
}
const notes = [];
// The watchdog stopped this job. On Auto that means hand it off; on Recommend it waits for "sb send".
// The chat's record can lag a moment behind the end of the job, so take the last reply from the hook itself when it's given, and re-read once if not.
let said = thread(input.transcript_path);
const stoppedText = () => { const t = input.last_assistant_message || (said[said.length - 1]?.role === 'assistant' ? said[said.length - 1].text : ''); return String(t).startsWith('Stopped by Switchboard') ? String(t) : ''; };
if (!stoppedText()) { await new Promise(r => setTimeout(r, 800)); said = thread(input.transcript_path); }
const stopped = stoppedText(), asked = said.filter(m => m.role === 'user').pop();
try { fs.appendFileSync(new URL('../run/check.log', import.meta.url), JSON.stringify({ t: new Date().toISOString(), keys: Object.keys(input), stopped: !!stopped, failed: failed.length }) + '\n'); } catch {}
const marker = input.transcript_path + '.sb-handed';
if (stopped && asked && process.env.SB_ROUTE !== 'off') {
  if (!process.env.SB_TEST) addNote(`Watchdog stopped a job (${stopped.split('. ')[0].replace('Stopped by Switchboard: ', '')}). It was asked: ${asked.text.slice(0, 120)}`, { cwd: input.cwd, auto: true });
  const cfg = settings(), stamp = String(said.length);
  if (cfg.mode === 'auto' && (() => { try { return fs.readFileSync(marker, 'utf8') !== stamp; } catch { return true; } })()) {
    fs.writeFileSync(marker, stamp);
    notes.push(await handOff({ prompt: asked.text, job: { label: 'quick' }, where: 'claude', cwd: input.cwd || process.cwd(), transcriptPath: input.transcript_path, cfg, note: stopped.split('. ')[0].replace('Stopped by Switchboard: ', 'the local model stalled: ') + '.' }));
  }
}
if (!failed.length && !notes.length) process.exit(0);
if (!failed.length) { console.log(JSON.stringify({ systemMessage: 'Switchboard: ' + notes.join(' ') })); process.exit(0); }
const blocked = failed.filter(f => f.blocked).length, errors = failed.length - blocked, last = failed[failed.length - 1];
const parts = []; if (blocked) parts.push(`${blocked} blocked`); if (errors) parts.push(`${errors} failed`);
console.log(JSON.stringify({ systemMessage: `Switchboard check: ${parts.join(' and ')} out of ${steps} step${steps === 1 ? '' : 's'} in this job. Don't take "done" at face value. Last problem (${last.tool}): ${last.why}${notes.length ? ' ' + notes.join(' ') : ''}` }));
