// Your own settings: your name, your projects, where your notes live, and extra things to protect.
// They live in local.json, which is never checked in. Copy local.example.json to local.json and edit it.
// With no local.json everything still runs: no projects, no notes, and the owner is called "the user".
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.env.SB_LOCAL || path.join(ROOT, 'local.json');
let raw = {}, found = false; try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); found = true; } catch {}
// A path may start with ~ or be written relative to the folder local.json is in.
const at = p => p ? path.resolve(path.dirname(file), String(p).replace(/^~(?=\/|$)/, os.homedir())) : '';
const list = v => Array.isArray(v) ? v : [];

export const LOCAL = {
  file, found,
  owner: String(raw.owner || 'the user'),
  board: at(raw.notes?.board), handoffs: at(raw.notes?.handoffs), vault: at(raw.notes?.vault),
  projects: list(raw.projects).filter(p => p && p.name && p.folder && Array.isArray(p.words)).map(p => ({ ...p, folder: at(p.folder) })),
  reference: list(raw.reference).filter(r => r && r.name && Array.isArray(r.words)),
  core: list(raw.core),
  cannot: list(raw.cannot),
  protect: list(raw.protect).filter(x => Array.isArray(x) && x[0]).map(([p, what]) => [at(p), what || 'a protected folder']),
  blockCommands: list(raw.blockCommands),
  privatePaths: list(raw.privatePaths),
  show: at(raw.show),
  small: at(raw.models?.small), big: at(raw.models?.big),
};
export const OWNER = LOCAL.owner;
