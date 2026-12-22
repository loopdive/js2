export B=p JS2WASM_VALIDATE_PREPARED=0
cat .tmp/posrun.txt .tmp/negtrap.txt | xargs -P 3 -n 1 sh -c 'printf "%s :: %s\n" "$0" "$(node --stack-size=8000 --max-old-space-size=3500 .tmp/f2/front.mjs "$0" 2>&1 | tail -1 || true)"' > .tmp/fromsrc.log
