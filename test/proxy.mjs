// Small go-between for the test: Claude Code -> this -> llama-server. Folds every system block into one opening system message
// (this model's template refuses a system message anywhere but first) and logs the size of each request.
import http from 'node:http'; import fs from 'node:fs';
const UP = { host: '127.0.0.1', port: 8085 }, LOG = process.env.PLOG;
const text = c => typeof c === 'string' ? c : (c || []).map(b => b.text || '').join('\n');
http.createServer((req, res) => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
  let body = Buffer.concat(chunks);
  if (req.method === 'POST' && req.url.startsWith('/v1/messages')) { try { const j = JSON.parse(body.toString());
    const sys = [text(j.system)]; const msgs = [];
    for (const m of j.messages || []) { if (m.role === 'system') sys.push(text(m.content)); else msgs.push(m); }
    j.system = sys.filter(Boolean).join('\n\n'); j.messages = msgs;
    // Claude Code's first line carries a code that changes every session. Dropping it keeps the opening block identical, so the model's memory of it holds.
    j.system = j.system.replace(/^x-anthropic-billing-header:[^\n]*\n/, '');
    if (process.env.NO_THINK) delete j.thinking;
    // Glossary, step one: tools the local model has no use for are left out, so their descriptions are never sent.
    if (process.env.TOOL_DROP && j.tools) { const drop = new Set(process.env.TOOL_DROP.split(',')); j.tools = j.tools.filter(t => !drop.has(t.name)); }
    if (process.env.PDUMP) fs.writeFileSync(`${process.env.PDUMP}/req-${Date.now()}.json`, JSON.stringify(j, null, 1));
    fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), url: req.url, sysChars: j.system.length, tools: (j.tools || []).length, toolChars: JSON.stringify(j.tools || []).length, msgs: msgs.length, max: j.max_tokens, stream: !!j.stream }) + '\n');
    body = Buffer.from(JSON.stringify(j)); } catch (e) { fs.appendFileSync(LOG, 'parse fail ' + e.message + '\n'); } }
  const h = { ...req.headers, host: '127.0.0.1:8085', 'content-length': body.length };
  const up = http.request({ ...UP, method: req.method, path: req.url, headers: h }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', e => { res.writeHead(502); res.end(String(e)); }); up.end(body); }); }).listen(8086, '127.0.0.1');
