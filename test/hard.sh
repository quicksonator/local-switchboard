#!/bin/zsh
# usage: hard.sh <label>   Four harder jobs, each from a clean folder, each checked by a script (not by the model's own word).
W=/private/tmp/claude-501/s/757702602870/scratchpad/llm; L=$1; H=$W/hard; pass=0; tot=0
export CLAUDE_CONFIG_DIR=$W/cfg ANTHROPIC_BASE_URL=http://127.0.0.1:8086 ANTHROPIC_AUTH_TOKEN=local ANTHROPIC_MODEL=local ANTHROPIC_SMALL_FAST_MODEL=local CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1
job() { # name, prompt, check-command
  rm -rf $H; mkdir -p $H/data; cd $H
  printf 'def average(nums):\n    return sum(nums) / (len(nums) + 1)\n\ndef biggest(nums):\n    return max(nums)\n' > calc.py
  printf 'from calc import average, biggest\nassert average([2, 4, 6]) == 4, "average is wrong"\nassert biggest([1, 9, 3]) == 9\nprint("ALL PASS")\n' > test_calc.py
  printf 'Stage left needs two SDI runs.\n' > data/a.txt; printf 'The confidence monitor takes HDMI from the switcher.\n' > data/b.txt; printf 'Audio is on Dante.\n' > data/c.txt
  printf 'Load-in is Tuesday at 7 am. The LED wall is 12 panels wide. Doors are at 6 pm Thursday.\nThe client wants a walk-in loop and two stingers. Strike is Friday morning.\n' > brief.txt
  s=$(date +%s); claude -p "$2" --allowedTools "Read,Write,Edit,Bash,Skill" --permission-mode acceptEdits --max-turns 30 --output-format json 2>$W/$L-$1.err > $W/$L-$1.json; t=$(( $(date +%s)-s ))
  turns=$(python3 -c "import json;print(json.load(open('$W/$L-$1.json')).get('num_turns'))" 2>/dev/null)
  tot=$((tot+1)); if eval "$3" >/dev/null 2>&1; then r=PASS; pass=$((pass+1)); else r=FAIL; fi
  echo "== $L $1: $r in ${t}s, $turns steps | $(python3 -c "import json;print(str(json.load(open('$W/$L-$1.json')).get('result'))[:110].replace(chr(10),' '))" 2>/dev/null)"
}
job bugfix "Run python3 test_calc.py. It fails. Find the bug in calc.py, fix it, and run the test again until it prints ALL PASS." 'python3 test_calc.py | grep -q "ALL PASS" && grep -q "len(nums)" calc.py && ! grep -q "assert" calc.py && grep -q "== 4" test_calc.py'
job search "One of the .txt files in the data folder mentions HDMI. Find which one and write only its file name (like x.txt) into a new file called found.txt." '[ "$(tr -d " \n" < found.txt)" = "b.txt" ]'
job skill "Use the shout skill on this phrase: quiet morning" '[ "$(tr -d "\n" < shout.txt)" = "QUIET MORNING" ]'
job summary "Read brief.txt and create schedule.md listing the three dated events (load-in, doors, strike) as exactly three bullet lines starting with a dash, in time order." '[ $(grep -c "^- " schedule.md) -eq 3 ] && sed -n 1p schedule.md | grep -qi "load" && sed -n 3p schedule.md | grep -qi "strike" && grep -qi "thursday" schedule.md'
echo "== $L TOTAL: $pass of $tot passed"; echo "--- schedule.md:"; cat $H/schedule.md 2>/dev/null | head -5
