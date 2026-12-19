#!/usr/bin/env node
// The line at the bottom of an sb chat: which model is answering, that it is local and free, and how hand-off is set.
import { settings, currentModel, version, openNotes } from './lib.mjs';
const cfg = settings(), m = currentModel() === '27B' ? '27B Coder' : '9B', n = openNotes().length;
console.log(`LOCAL MODEL: ${m}, on this Mac, no cost  ·  hand-off ${cfg.mode === 'auto' ? 'Auto' : 'Recommend'}  ·  dial ${cfg.dial}  ·  Switchboard ${version()}${n ? `  ·  ${n} change request${n === 1 ? '' : 's'} waiting` : ''}`);
