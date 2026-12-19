#!/bin/zsh
# usage: run.sh <label> <prompt> [extra claude args...]
W=/private/tmp/claude-501/s/757702602870/scratchpad/llm; L=$1; PR=$2; shift 2
cd $W/proj; rm -f answer.txt; printf "alpha line\nthe secret word is marigold\nlast line\n" > notes.txt
export CLAUDE_CONFIG_DIR=$W/cfg ANTHROPIC_BASE_URL=http://127.0.0.1:8086 ANTHROPIC_AUTH_TOKEN=local ANTHROPIC_MODEL=local ANTHROPIC_SMALL_FAST_MODEL=local CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1
n0=$(grep -c "prompt eval time" $W/cc.log); s=$(date +%s)
claude -p "$PR" "$@" --output-format json 2>$W/$L.err > $W/$L.json
echo "== $L: $(( $(date +%s)-s ))s | $(python3 -c "import json;j=json.load(open('$W/$L.json'));print(str(j.get('result'))[:120].replace(chr(10),' '),'| turns',j.get('num_turns'))" 2>&1) | answer.txt=[$(cat answer.txt 2>/dev/null)] notes2=[$(sed -n 2p notes.txt)]"
grep -o "prompt eval time.*\|       eval time.*" $W/cc.log | tail -n +$((n0*2+1)) | sed -E 's/prompt eval time = +([0-9]+)[0-9.]* ms \/ +([0-9]+) tokens.*/   read \2 tokens in \1 ms/; s/ +eval time = +([0-9]+)[0-9.]* ms \/ +([0-9]+) tokens.*, +([0-9.]+) tokens per second\)/   wrote \2 tokens in \1 ms (\3 per s)/'
