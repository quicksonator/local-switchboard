# Switchboard changes

## 0.12.2, 12/19/2026
- Short context file. Give a project `"context": "CONTEXT.md"` in `local.json` and every Codex edit job is told to read that one short file first, open only the code it points to, and update it before finishing. This replaces reading the project's longer notes, and keeps a job from reading large files to find its way around.
- Switchboard keeps that context file current itself: after each job it adds one dated line under "Recent jobs" (newest first, last eight kept), so the next job knows what the last one did without the AI spending tokens to write it.
- Fix: a request that named two projects could start its job in the wrong folder, because Switchboard took the first match from its settings list. It now uses the project named first in the message. Found when a job for one project mentioned Switchboard in passing and landed in Switchboard's own folder. The AI refused and changed nothing.

## 0.12.1, 12/19/2026
- Checks run by Switchboard. Give a project `"checks": ["npm test", "npm run build"]` in `local.json` and Switchboard runs them after a Codex job that edited it, instead of the AI running them and paying tokens for every step. If one fails nothing is saved or pushed, and the chat says which and why.
- Every finished job in the box now says "Safe to clear" or "Check first", with the reason. A "Clear safe" button removes all the safe ones. Clearing never deletes a chat or a file.

## 0.12.0, 12/19/2026
- Work orders. Every Codex job that edits a project now carries fixed steps from Switchboard, so a rambling request still gets handled the same way: work out the one change, read the handoff, change only that, run the tests, report back with a one-line work order first. A project can add its own steps with `"steps"` in `local.json`, which gives each project its own workflow.
- Save when done. Give a project `"saveTo": "branch-name"` in `local.json`, and a finished Codex job that edited that project is saved as a checkpoint and pushed to that branch. The chat gets one line with the result. Switchboard does the saving, not the AI, so it costs no tokens. It refuses `main`, a folder on another branch, a folder that already had unsaved changes, and any change that adds something that looks like a password or key. Off unless you set it.

## 0.11.1, 12/19/2026
Fixes from the first install on someone else's Mac.
- The made-up settings the checks run on (`test/fixtures/local.json`) were missing from GitHub, because the ignore rule hid every file of that name. The rule now covers only your own `local.json`.
- The checks and `sb` no longer fall back to one person's model file names. Set your two model files in `local.json`; the checks use those.
- A path that holds keys or settings is refused whether or not it exists on your Mac.

## 0.11.0, 12/19/2026
- A Codex job that hits the usage limit waits for the time Codex gives and starts by itself, instead of failing. The jobs box shows when, with Start now and Cancel, and the chat gets a line saying so. A waiting job survives a restart of Switchboard. It tries twice.
- Fixed: a model started by the checks or the terminal chat could leave the "resting" flag behind.

## 0.10.0, 12/19/2026
- Free up memory. A button in the status strip, and `sb rest` in a terminal, unload the model and hand its memory back to the Mac. The next message loads it again, from the window or the terminal chat (measured: under a second to rest, about nine seconds to wake the small model). On the test Mac this took memory in use from 24 GB to 16 GB.
- Idle rest. After 30 minutes with no replies the model rests by itself. Settings has 15 minutes to 2 hours, or never.
- Check this. A button under every local reply sends that answer and its question to Claude or Codex for a fact check, as a read-only background job. The verdict lands in the chat. Settings picks who checks.

## 0.9.0, 12/19/2026
- Status strip at the bottom left of the chat window, refreshed every five seconds: memory used on this Mac and a warning when macOS reports it tight, the loaded model with the memory it holds and whether it is working, how full the open chat is (past 100% the oldest turns drop off), and the tokens Claude and Codex background jobs used today. Hovering shows free memory and the speed of the last reply.
- It counts only jobs started from the window, not sessions you run elsewhere.

## 0.8.2, 12/18/2026
- Passwords and keys in your notes stay put. Before a note goes to the local model, or rides along on a job sent to Claude or Codex, lines that look like a password, a key or a private key block are taken out, and the chat tells you how many. Until now only the note's name was checked.
- Chats, the jobs list and settings are saved by writing a new file and swapping it in, so a crash mid-save can't leave half a file.
- Both ideas came from reading a small open source file server someone shared.

## 0.8.1, 12/18/2026
- Your notes are read-only for the local model. The board, the handoff notes and the vault named in `local.json` can be read, never written, moved or deleted. Found the hard way: during the checks, the model wrote its test answer over the real project board and left stray files in the notes folder.
- The checks now hold their file-writing job to its own scratch folder, so a stray write can't land in real files.

## 0.8.0, 12/18/2026
First public version.
- Everything personal moved into `local.json`, which is never checked in: your name, model paths, projects, notes folders, reference topics, and extra folders and scripts to protect. `local.example.json` shows the shape.
- The checks run on a made-up person and project in `test/fixtures`.
- A question that names a project you keep notes on is answered from those notes in the chat window. It used to be turned away as file work when it used the word "project".
- MIT licence.

## Before 0.8.0
Built over a few days of daily use: the terminal chat with its go-between, watchdog, router and guard (0.1 to 0.2), the chat window with file attach, panes, themes and a model picker (0.3 to 0.4), background jobs with a status box (0.5), the native Mac app (0.6), reference notes and an accurate token count (0.6.1, 0.6.2), and Codex as a second background service (0.7).
