# Local Switchboard

A local AI model on your Mac does the work it can do for free. The rest goes to Claude or Codex with a short brief, and only when you say so.

![The chat window with two panes open](docs/window.png)

The chat window, here with a made-up project. The left pane was answered from the project's notes.

You get two ways in:

- A terminal chat. Type `sb`. It's Claude Code, pointed at a model running on your own machine. It can read and edit files and run commands, behind a guard.
- A Mac app with a chat window. Talk, attach files, split into panes, and run Claude or Codex jobs in the background with a status box for each.

Nothing in the local chat leaves your Mac. The model files are yours once you download them.

This started as one person's setup and it's still rough in places. The section "What isn't proven yet" says where.

## What you need

| Thing | Notes |
|---|---|
| A Mac with Apple silicon | Built and tested on an M3 Max with 36 GB. The small model needs about 11 GB free, the big one about 20 GB. |
| llama.cpp | `brew install llama.cpp`. It provides `llama-server`. |
| Node.js 20 or newer | `brew install node` |
| Claude Code | The terminal chat uses it as the chat program. Hand-offs open a normal Claude session, so those need your own Claude plan. |
| Two model files in GGUF format | A small fast one and a bigger one. See "Models" below. |
| iTerm2 or Terminal | Hand-offs open in a new tab. |
| Optional: Codex CLI | For Codex background jobs. |
| Optional: Xcode command line tools | Only to build the Mac app (`xcode-select --install`). |
| Optional: poppler | `brew install poppler`, so the chat window can read PDFs. |

## Install

```sh
git clone <this repo> ~/local-switchboard
cd ~/local-switchboard
cp local.example.json local.json      # then edit it, see below
mkdir -p ~/bin && ln -s "$PWD/bin/sb" ~/bin/sb   # or any folder on your PATH
sb status
```

There's nothing to build and no packages to install. It's plain Node and a zsh script.

## Make it yours: local.json

Everything personal lives in `local.json`. It's ignored by git, so it never gets shared. Every part is optional.

| Setting | What it does |
|---|---|
| `owner` | Your first name. The model and the briefs use it. |
| `models.small`, `models.big` | Paths to your two GGUF files. |
| `projects` | Name, folder, and the words that mean that project. A hand-off for "the booking site" then opens in that folder. Add `"context": "CONTEXT.md"` to point edit jobs at one short context file in that project, which they read first and keep current, in place of its longer notes. Add `"steps": ["..."]` to give a project its own workflow: those steps are added to every Codex job that edits it. Add `"checks": ["npm test"]` and Switchboard runs those commands itself after the job, which costs no tokens; the AI is told not to run them. Add `"saveTo": "a-branch-name"` to a project and a finished Codex job that edited it is saved as a checkpoint and pushed to that branch. |
| `notes.board` | A one-page file listing where each project stands. Status questions are answered from it. |
| `notes.handoffs` | A folder with one subfolder per project, holding dated notes (`2026-01-05-0900.md`). The newest one is read when you name the project. |
| `notes.vault` | A folder of longer notes. |
| `reference` | Topics. Each has trigger words, a handoff subfolder and vault notes. Name the topic in the chat window and Switchboard reads those notes for the model. |
| `core` | Short vault notes that are always on hand, like a profile of you. |
| `cannot` | Extra things the local model must never claim it can reach. |
| `protect` | Extra folders the local model may read but never change. |
| `blockCommands` | Script names that must never run from a local chat, like your deploy script. |
| `privatePaths` | Extra paths the chat window refuses to read. |

Notes with "credential", "password", "secret", "api-keys" or "token" in the name are never read, whatever the list says. In the notes that are read, lines that look like a password or key are taken out before the text goes anywhere, and the chat says how many. It is a rough filter, so keep real keys out of your notes folder anyway.

## Models

Any GGUF chat model that handles tool calls should work, but only these were tested:

| Role | Model | Memory when loaded |
|---|---|---|
| Small, everyday | Qwen 3.5 9B, Q5_K_M | about 11 GB |
| Big, for code | Qwen 3.8 27B Coder, Q4_K_M | about 20 GB |

Download them from Hugging Face and put the paths in `local.json`. Keep a copy on an external drive.

## Use it

```sh
sb                 # chat in this folder
sb "question"      # one answer and out
sb --big           # use the big model
sb window          # open the chat window
sb routes          # where each kind of work goes right now
sb dial 7          # trust the local model more (up) or less (down)
sb auto            # hand off without asking; sb recommend = ask first
sb status          # what's running
sb rest            # unload the model to free memory; the next message loads it again
sb wake            # load it again by hand
sb stop            # stop everything
sb help
```

The first reply in a new chat takes 20 to 30 seconds while the model reads its instructions. After that replies take a few seconds.

### The Mac app

```sh
zsh app/make-app.sh
```

That builds `Local Switchboard.app` into `/Applications`, with its own window and Dock icon. It starts the model for you. Run the script again if you move the project folder. Without the app, `sb window` opens the same page in Chrome or Safari.

In the window:

- Start a message with `claude:` or `codex:` to run it as a background job. A box at the bottom left shows the step, time and tokens, with Pause and Cancel.
- A status strip at the bottom left shows this Mac's memory (with a warning when macOS says it is tight), which model is loaded and how much it holds, how full the open chat is, and the tokens today's background jobs used. Hover a line for more. Switchboard reads these from the Mac and the model server; the model is never asked.
- Free up memory: a button in the status strip unloads the model so the Mac gets its memory back (`sb rest` from a terminal). The next message, in the window or the terminal chat, loads it again in about ten seconds for the small model. It also rests by itself after 30 idle minutes; change or turn that off in Settings.
- Check this: under every local reply. It sends that one answer and its question to Claude or Codex as a small read-only job, and the verdict ("Looks right", "Has errors" or "Can't tell", with the corrections) lands in the chat. Pick who checks in Settings.
- Waiting for usage: a Codex job that hits your plan's usage limit doesn't fail. Codex says when usage returns, and the job waits and starts by itself then, as long as Switchboard is running. The box shows the time, with Start now and Cancel. It tries twice, then gives up.
- Background jobs are read and research only. A Codex job may edit files only when your message names one of your projects, and only inside that project's folder.
- Work orders: a Codex job that edits a project always gets the same steps from Switchboard, however loosely you worded the request: work out the one change, read the project's handoff, change only that, run the tests, don't push, and report back starting with a one-line work order. A project can add its own steps in `local.json`, so each project has its own workflow.
- Save when done: if a project in `local.json` has `saveTo` set to a working branch, a finished Codex job that changed that project is saved as one checkpoint and pushed to that branch, and the chat gets a line saying so. Switchboard does this itself, so it costs no tokens. It never saves to `main`, never when the folder is on a different branch or already had unsaved changes, and never when an added line looks like a password or key.
- Safe to clear: every finished job in the box says "Safe to clear" or "Check first", with the reason (saved and pushed, changed nothing, failed, or changes left only in the folder). "Clear safe" removes all the safe ones at once. Clearing never deletes a chat or a file.
- Switchboard asks before it starts a job. "No, and don't ask again" silences that kind of work.
- Help in the top bar lists the rest.

## How it fits together

- `bin/sb` is the launcher. It starts the model server (`llama-server`, port 8085) and the go-between (port 8086), then opens Claude Code pointed at the go-between with its own config folder (`run/cfg`).
- `src/proxy.mjs` is the go-between. It reshapes each request so the local model accepts it and stays warm. It also runs the watchdog: a step limit, a loop breaker and a context guard.
- `src/route.mjs` runs on every message. It labels the job, decides where it goes, and hands off when it should.
- `src/guard.mjs` runs before every tool call and enforces the hard rules in code.
- `src/check.mjs` runs at the end of every job and reports steps that failed or were blocked.
- `src/lib.mjs` holds the shared parts: labels, briefs, opening a session, the `sb` commands.
- `src/local.mjs` reads `local.json`.
- `src/window.mjs` and `src/window.html` are the chat window: a small server on port 8087 that answers only on your Mac, and one page that loads nothing from the internet.
- `app/` is the Mac app: a native window around that page.
- `routes.json` is the routing table: kinds of work, where each goes, how far the local model is trusted with it, and the list of what the chat can and can't do.
- `run/` is working data: logs, briefs, chats, settings. Not in git.

### How a message flows

1. You type something.
2. The router labels it: quick question, brainstorm, small edit, bug fix, document, research, build, or account work.
3. Each label has a trust score from 0 to 10. The dial moves them all up or down.
4. If the local model is trusted with it, it answers. If not, a Claude session opens with a brief that carries your request word for word.
5. The chat always says where the job went and why.

Account work (mail, calendar, drive) always goes out. The local model has no connection to any account.

## Rules that are easy to break

- Never trust the local model's own report. Check by script.
- The opening block of a request has to stay identical between turns, or the warm start is lost and every reply costs a full re-read. Anything that changes per turn goes at the end.
- The model's template refuses a system message anywhere but first. See `reshape` in the go-between.
- The local model must not be able to change this folder, your `CLAUDE.md`, Claude's settings or your notes. The guard blocks it. Keep it that way.
- Facts about the system are stated by Switchboard, never by the model. "What can you do" gets a fixed answer from `routes.json`.

`docs/what-we-learned.md` has the story behind each of these.

## Changing it

The local model can't edit Switchboard. `sb note <change>` saves a request. `sb update` opens a Claude session with the open requests and what the logs show.

`sb test` runs the checks. They use a made-up person and project in `test/fixtures`, never your own `local.json`. A version counts once the checks pass on a committed tree, and `sb rollback` goes back to the last one that did. The checks need the model running, and one or two of them depend on how the model words a reply, so an odd single failure usually passes on a rerun.

Test hand-offs with `SB_OPEN=print` so no tab opens.

## What isn't proven yet

- A Codex background job that edits a project. A read-only Codex job has been seen working end to end, with its steps and token count in the status box. The editing kind has only been dry-run.
- Waking a resting model from the terminal chat, and the idle rest firing by itself. The rest and wake they rely on are tested from the window.
- A real "Check this" run. The checks only dry-run it.
- A job that really waits out a usage limit. The checks fake the limit message; the wording Codex uses for the reset time has been seen once ("try again at 8:32 PM").
- Any Mac other than the one it was built on, and any model other than the two above.
- The big model beyond short jobs. It's slow on 36 GB.
- Pictures, voice and web search in the local chat. None of them exist yet.
- If your shell sets `ANTHROPIC_API_KEY`, Claude runs started from a terminal may bill that key and not your plan. Background jobs remove it. Hand-off tabs open a login shell, so check yours.

## Safety

The local models used here have their refusals removed, and a small model follows instructions less reliably than a large one. So the rules are code, not requests: the guard blocks sending mail or messages, writing to key and settings folders, and your named scripts. Deletes, installs and anything that posts to the internet ask you first. Read `src/guard.mjs` before you trust it with your files, and add your own folders to `protect`.

## Sharing back

MIT licence. Use it however you like.

If you find something that makes a local model more honest, faster or more useful, I'd like to hear about it. Open an issue or a pull request. Nobody's required to, it's just how this gets better for everyone.
