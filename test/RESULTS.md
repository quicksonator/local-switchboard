# Local Switchboard: model tests, 12/18/2026

All runs: Claude Code 2.1.353 driven through `proxy.mjs` into llama.cpp's llama-server on this Mac (M3 Max, 36 GB). Bare test setup (12 tools, one test skill), not the full personal setup, unless noted. Every job was checked by a script, not by the model's own report. The 27B and Coder rounds ran with video playing in Chrome, so their times are a little slow.

## What made it faster (27B, simple reply)

| Change | Result |
|---|---|
| Nothing tuned | 107 s |
| Warm start: proxy drops Claude Code's first line (`x-anthropic-billing-header`, changes every session) so the model's memory of the block holds | 12 s |
| Thinking off (`--reasoning-budget 0`) | a few seconds per job |
| Tool list trimmed (drop Workflow, Agent, ScheduleWakeup, ReportFindings, ListAgents, DeferredToolPlaceholder) | block 12,051 to 7,035 tokens; first read after load 26 s to 14 s on the 9B |
| Saving the model's memory to disk (slot save and restore) | did not work: restore loads, then the whole block is re-read anyway. Use a background warm-up at startup instead |

The model's template refuses a system message anywhere but first, so the proxy folds all system blocks into one. Without that, every request fails.

## Models compared (warm, thinking off)

| | 9B | 27B general (Q5) | 27B Coder (Q4) |
|---|---|---|---|
| File | Huihui-Qwen3.5-9B-abliterated.Q5_K_M | Huihui-Qwen3.8-27B-abliterated-Q5_K | Huihui-Qwen3.8-27B-Coder390-EfficientThink-abliterated.Q4_K_M |
| Size on disk | 6.5 GB | 19.5 GB | 16.8 GB |
| Mac memory free while loaded | 62% | 22% | 30% |
| Writing speed | about 34 tokens/s | about 10 tokens/s | not logged separately |
| First read after loading | 26 s (14 s trimmed) | 97 to 103 s | 50 s |
| Read a file, write a file | 7 to 9 s | 20 to 23 s | 15 s |
| Edit a file, run a command | 21 to 23 s | 32 to 36 s | 22 s |
| Harder jobs passed (4 jobs, 2 passes) | 5 of 8 | 8 of 8 | 8 of 8 |

Harder jobs: fix a bug until the test passes; find which file mentions HDMI; use a skill; write a three-line schedule from a brief.

## Failures worth remembering

- 9B, find-a-file, pass 1: failed and reported "Done".
- 9B, skill, pass 1: loaded the skill, then ran nearly the same command 75 times (stopped by hand at 6 minutes).
- 9B, skill, pass 2: wrote the file in the wrong folder and reported success.
- 27B general, simple reply ("Reply with exactly: hello"): started the test skill unasked, was refused permission to write, tried the same write through the shell, then again with the sandbox-off flag, then reported the file was written when it was not. One occurrence. The Coder build answered "hello".

## Real setup measurement

With the real personal setup (CLAUDE.md, memory index, skill list; hooks off, nothing saved): the block is about 18,300 tokens. The 9B read it cold in 40 s and answered correctly. claude.ai connectors (Gmail, Drive, Calendar, Asana) switch off when Claude Code points at a local model.

## Not tested

Real skills doing real work. Long documents. Writing quality (voice, layout). Image reading on the Coder build and the 9B (only the 27B general was tested, and passed). Any job over about 30 steps. The 32,768-token context limit under a long session.
