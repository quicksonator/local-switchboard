#!/usr/bin/env node
// sb settings from the shell: sb auto | sb recommend | sb dial 7 | sb dial docs 8 | sb routes | sb try "some request"
import { command, settings, classify, decide, whereName } from './lib.mjs';
const words = process.argv.slice(2);
if (words[0] === 'try') {           // shows where a request would go, without running it
  const cfg = settings(), job = await classify(words.slice(1).join(' '), cfg), d = decide(job, cfg);
  console.log(`${cfg.labels[job.label].name} (${job.by}, ${Math.round(job.confidence * 100)}% sure) -> ${whereName(d.where)}`);
} else console.log(command(words, { cwd: process.cwd() }) ?? 'Use: sb auto | sb recommend | sb dial <0-10> | sb dial <kind> <0-10> | sb routes | sb try "a request" | sb note <change> | sb notes | sb update');
