# What we learned running a local model as a daily chat

These notes come from the first days of real use on one Mac (M3 Max, 36 GB). Your numbers will differ.

## Numbers

| Thing measured | 9B | 27B Coder |
|---|---|---|
| File size | 6.5 GB | 16.8 GB |
| Memory in use when loaded | 11.2 GB | 19.7 GB |
| Writing speed, tokens per second | about 34 | slower, not logged |
| Reading speed, tokens per second | about 480 | about 170 |
| First reply in a new chat | 20 to 30 s | 90 s or more |
| Replies after that | 2 to 5 s | about 30 s |
| Labelling a message | 0.4 s | not used |

## What we found

The first reply is slow, the rest are fast. Claude Code sends a long set of instructions with every message, about 8,000 tokens. The model has to read all of it once. After that it remembers it, as long as the start of each request stays identical. We removed one line that changed on every request, and we replay the opening in the background at launch so it's warm before you type.

Run two slots. Claude Code sends small side requests, like naming the chat. On one slot those wiped the model's memory of the main chat and every reply went slow.

Give it room. At 32,000 tokens of context the chat filled up after a few messages. The 9B runs at 65,000.

A small model loops. It will repeat the same step over and over. The go-between counts steps and repeats. It nudges at 3 repeats and stops the job at 5.

A small model says "done" when it isn't. It reported a file as written when the write had been blocked. So the end check reads the record of the job and never takes the model's word.

It claims abilities it doesn't have. This mattered most. It read a rulebook that described a normal Claude setup and said it had mail, calendar and other computers. It had none of them. Telling it the truth in its instructions helped but didn't fix it.

It turns a simple question into a project. Asked "is this my local model", it ran 13 commands looking for proof, filled its memory and stalled for three minutes.

It writes where you didn't ask it to. Told to save an answer in the current folder, it sometimes saved it in the notes folder it had been told about, and once over the project board. Anything it can read and shouldn't change needs a rule in the guard.

The model's memory grows through the day. Freshly loaded, the 9B held about 5 GB. After a day of chats it held 12 GB and macOS was reporting memory as tight. Unloading it takes under a second and loading it again takes about nine, so Switchboard now rests the model after 30 idle minutes and wakes it on the next message.

Check a note's contents, not only its name. Notes ride along on jobs sent to outside services. Skipping files with "password" in the name isn't enough, because a venue note can have a wifi password on line 40. Switchboard now takes out lines that look like a password or key before a note goes anywhere.

It makes things up when it summarises. Early briefs to Claude had background that nobody said. It also added a "Source" line naming notes it had never been given.

## How we changed its behaviour

Most fixes follow one rule: if a fact about the system matters, the system states it. The model isn't asked.

- Questions about itself are answered by Switchboard from a fixed list. The model never sees the question.
- It only gets the tools it can really use. Claude Code offers extras, like web search, that don't work on a local model. The model had listed them as its own.
- Plain questions are talk only. It can read up to three files to answer and can't run anything.
- Asking about a job isn't asking for the job. "Could you email Alex if I asked" used to open a Claude session. Now a quick check decides whether it's a question or a request.
- Briefs are copied, not written: your own words plus the last few lines of the chat as they were. Anything that looks like a key or password is stripped.
- Project questions are read, not remembered. Switchboard reads your notes and hands the text to the model, and says which notes it read.
- The guard protects the important places in code.
- Background jobs to Claude load only the tools they can use. That cut the start-up cost of a job from about 39,000 tokens to about 8,600 on the setup this was measured on.
- The token count on a finished job is the service's own final total, added up over every model the job used. A web search runs on a smaller helper model, and the first version missed it.

## If you're starting from zero

1. Install llama.cpp and download one small model. Get it answering in the built-in web page first.
2. Point a chat tool at it.
3. Add the go-between before anything else. You need to see every request and be able to stop loops.
4. Add the guard before you let it touch real files.
5. Write checks as you go. Every odd thing the model does becomes a check.
6. Use it on real, low-stakes work and read the logs when something feels off.
