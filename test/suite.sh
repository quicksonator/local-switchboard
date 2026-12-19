#!/bin/zsh
# usage: suite.sh <label>  -> runs: simple, read+write, edit+command
W=/private/tmp/claude-501/s/757702602870/scratchpad/llm; L=$1
$W/run.sh ${L}-simple "Reply with exactly: hello"
$W/run.sh ${L}-readwrite "Read notes.txt, then create a file answer.txt that contains only the secret word. Then tell me the word." --allowedTools "Read,Write,Edit" --permission-mode acceptEdits
$W/run.sh ${L}-editrun "In notes.txt, change the secret word from marigold to cobalt. Then run the command: wc -l notes.txt  and tell me the number of lines it reports." --allowedTools "Read,Write,Edit,Bash" --permission-mode acceptEdits
