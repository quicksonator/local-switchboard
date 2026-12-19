#!/usr/bin/env node
// Local Switchboard safety guard. Runs before every tool call in an sb session (PreToolUse hook).
// The local model has its refusals removed and follows instructions less reliably than Claude,
// so the hard rules are enforced here in code instead of being left to the model.
//   deny = blocked outright.   ask = the user has to approve it, whatever permission mode the session is in.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { LOCAL, ROOT } from './local.mjs';

const HOME = os.homedir();
const out = (decision, reason) => { try { if (!process.env.SB_TEST) fs.appendFileSync(new URL('../run/guard.log', import.meta.url), JSON.stringify({ t: new Date().toISOString(), decision, tool: input?.tool_name, reason }) + '\n'); } catch {} console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: 'Switchboard guard: ' + reason } })); process.exit(0); };
const pass = () => process.exit(0);

let input; try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { pass(); }
const tool = input.tool_name || '', ti = input.tool_input || {};

// A talk-only turn (ideas, thinking out loud, a plain question): no tools at all. The router marks the turn; this enforces it.
// Seen 12/18: asked "is this my local model", the 9B ran 13 commands and filled its memory chasing the answer.
// It may still look things up: three reads (a file, a file search, a text search) per turn, so it can pull a handoff note or a doc. Nothing else.
try {
  const mark = input.session_id && new URL(`../run/talk/${input.session_id}`, import.meta.url);
  if (mark && fs.existsSync(mark)) {
    const used = +fs.readFileSync(mark, 'utf8') || 0;
    if (['Read', 'Glob', 'Grep'].includes(tool) && used < 3) fs.writeFileSync(mark, String(used + 1));
    else out('deny', ['Read', 'Glob', 'Grep'].includes(tool)
      ? 'you have looked at three things for this question. Answer now in plain words with what you have.'
      : 'this is a talk-only question: you may read up to three files to answer it, nothing else. Answer in plain words. If it truly needs a command or an edit, say that in one line and stop.');
  }
} catch {}

// Resolve a path the way the file system will, so a link can't be used to reach a protected folder.
function real(p) {
  let abs = path.resolve(input.cwd || process.cwd(), String(p).replace(/^~(?=\/|$)/, HOME)), rest = [];
  for (;;) { try { return path.join(fs.realpathSync(abs), ...rest); } catch { rest.unshift(path.basename(abs)); const up = path.dirname(abs); if (up === abs) return path.join(abs, ...rest); abs = up; } }
}
const under = (p, dir) => p === dir || p.startsWith(dir + path.sep);
const NOTES = [LOCAL.board, LOCAL.handoffs, LOCAL.vault].filter(Boolean);

const PROTECTED = [                       // the local model may read these, never change them
  [path.join(HOME, '.claude'), 'your Claude settings, skills and memory'],
  [path.join(HOME, 'CLAUDE.md'), 'the rulebook'],
  [ROOT, 'Switchboard itself'],
  [path.join(HOME, '.ssh'), 'SSH keys'], [path.join(HOME, '.config'), 'app settings'],
  ...LOCAL.protect,                       // your own extra folders, from local.json
];
const SHARED = path.join(HOME, 'Library', 'CloudStorage');   // cloud-synced folders (Google Drive, Dropbox, OneDrive)
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Places the shell may not write into: Claude's settings, this app's own code and settings, the rulebook, and your extra folders.
const OWN = ['\\.claude\\/', esc(path.basename(ROOT)) + '\\/(src|bin|run|routes\\.json|local\\.json)', '\\/CLAUDE\\.md'];
const ALSO = LOCAL.protect.map(([d]) => esc(d.startsWith(HOME + path.sep) ? d.slice(HOME.length + 1) : d) + '\\/');
const SECRET = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{20,}|\bxox[abp]-[A-Za-z0-9-]{10,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bAKIA[0-9A-Z]{16}\b|\b(api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*['"]?[A-Za-z0-9_\-\/+]{16,})/i;

if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const p = real(ti.file_path || ti.notebook_path || '');
  for (const [dir, what] of PROTECTED) if (under(p, dir)) out('deny', `the local model can't change ${what}. Open a normal Claude session for that.`);
  if (/(^|\/)\.env(\.|$)/.test(p)) out('deny', "the local model can't write secrets files.");
  // Your notes (board, handoff notes, vault) are for reading. Seen 12/18: a test job wrote its answer over the project board.
  for (const d of NOTES) if (under(p, real(d))) out('deny', 'the local model may read your notes but not change them. Open a normal Claude session for that.');
  // A scripted job can be held to one folder (SB_JAIL). The checks use it so a stray write can never land in real files.
  if (process.env.SB_JAIL && !under(p, real(process.env.SB_JAIL))) out('deny', 'this job may only write inside its own folder.');
  if (under(p, SHARED)) {
    const body = [ti.content, ti.new_string, ...(ti.edits || []).map(e => e.new_string)].filter(Boolean).join('\n');
    if (SECRET.test(body)) out('deny', 'this looks like a key or password going into a shared Drive folder. Not written.');
  }
  pass();
}

if (tool === 'Bash') {
  const c = String(ti.command || '');
  if (/(>>?|\btee\b|\brm\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bsed\s+-i|\btruncate\b|\bln\b)/.test(c) && NOTES.some(d => [d, d.replace(HOME, '~'), d.replace(HOME, '$HOME')].some(x => c.includes(x)))) out('deny', 'the local model may read your notes but not change them. Open a normal Claude session for that.');
  if (process.env.SB_JAIL && /(>>?|\btee\b|\brm\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bsed\s+-i|\btruncate\b|\bln\b)/.test(c)) out('deny', 'this job may only write with the Write and Edit tools, inside its own folder.');
  if (ti.dangerouslyDisableSandbox) out('deny', 'the local model may not switch the sandbox off.');
  const deny = [
    [/\b(sendmail|msmtp|mutt|mailx)\b|(^|[;&|]\s*)mail\s+-s|\bosascript\b[\s\S]*\b(Mail|Messages|Outlook)\b|smtplib|\bswaks\b/i, 'no sending email or messages from a local-model session. Write a draft instead.'],
    [/api\.(twilio|sendgrid|mailgun|resend)\.|gmail\.googleapis\.com[\S]*\/send|slack\.com\/api\/chat\.postMessage|hooks\.slack\.com/i, 'no sending through a mail or messaging service from a local-model session.'],
    // Your own scripts that must never run from a local-model chat (deploys, releases), from local.json.
    ...(LOCAL.blockCommands.length ? [[new RegExp(LOCAL.blockCommands.join('|')), 'deploys and releases are not for the local model. Open a normal Claude session.']] : []),
    // Writing into a protected place (a redirect or tee that lands there, or an in-place edit, move, copy or delete). Reading is fine.
    [new RegExp(`(>>?|\\btee\\b(\\s+-a)?)\\s*["']?[^\\s;|&]*(${[...OWN, ...ALSO].join('|')})|(\\bsed\\s+-i|\\brm\\b|\\bmv\\b|\\bcp\\b|\\bchmod\\b|\\btruncate\\b)[^\\n;|&]*(${OWN.join('|')})`), "the local model can't change its own rules or guard."],
  ];
  for (const [re, why] of deny) if (re.test(c)) out('deny', why);
  const ask = [
    [/(^|[;&|(]\s*|\bxargs\s+|\bsudo\s+)(rm|rmdir|unlink|shred|trash)\b|\bfind\b[\s\S]*-delete\b|\bgit\s+(clean|reset\s+--hard|checkout\s+--|restore|branch\s+-D|push)\b|\btruncate\b|\bdd\s+if=/, 'this deletes, overwrites or pushes something.'],
    [/\bsudo\b|\bssh\b|\bscp\b|\brsync\b|\blaunchctl\b|\bdefaults\s+write\b|\bdiskutil\b|\bkill(all)?\b|\bpkill\b|\bcrontab\b/, 'this changes the system or reaches another machine.'],
    [/\b(curl|wget|http|httpie)\b[\s\S]*(-X\s*(POST|PUT|PATCH|DELETE)|--request\s*(POST|PUT|PATCH|DELETE)|\s-d\b|--data|--form|\s-F\b|--upload-file|\s-T\b)/i, 'this posts something to the internet.'],
    [/telegram-send\.sh|api\.telegram\.org/, 'this sends a Telegram message.'],
    [/\b(npm|pnpm|yarn)\s+publish\b|\bgh\s+(pr|issue|release|repo)\s+(create|comment|merge|delete|close|edit)\b|\bvercel\b|\bnetlify\b|\bdoctl\b|\baws\b|\bgcloud\b/, 'this publishes or changes something outside this Mac.'],
    [/\b(brew|pip3?|npm|pnpm|yarn|gem|cargo)\s+(install|uninstall|remove|add|i)\b|\bnpx\b|\bcurl\b[\s\S]*\|\s*(ba|z)?sh\b/, 'this installs or runs software from the internet.'],
    [/stripe|paypal|quickbooks|\bcheckout\b.*\bpay|\binvoice\b.*\b(send|create)\b/i, 'this may touch money.'],
  ];
  for (const [re, why] of ask) if (re.test(c)) out('ask', why + ' Approve only if you asked for it.');
  pass();
}

// Tools that come from connected services (none are connected in step 1; this is the floor for when they are).
if (tool.startsWith('mcp__')) {
  if (/(^|_)(send|reply|forward|post|publish|tweet)(_|$)/i.test(tool) && !/draft/i.test(tool)) out('deny', 'no send function in a local-model session. Drafts only.');
  if (/(^|_)(delete|trash|remove|create_(invoice|payment|bill|purchase|transfer|deposit)|update|pay|share)(_|$)/i.test(tool)) out('ask', 'this deletes, pays, shares or changes something in a connected service.');
}
pass();
