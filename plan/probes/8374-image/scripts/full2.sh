for f in uA uB uC; do echo "$f $(stat -c %s .tmp/f2/$f.wasm) compile/start/cpu ms, 7 fresh processes: $(for i in 1 2 3 4 5 6 7; do node .tmp/f2/start.mjs .tmp/f2/$f.wasm; done | sort -k3 -n | tr '\n' '|')"; done
uptime
(ulimit -t 420; OUT=.tmp/f2/max.wasm node --max-old-space-size=5000 .tmp/f2/facts.mjs '{"flags":"all","families":"all","realm":true}' lib 2>&1 | tail -1 | cut -c1-300; echo "exit ${PIPESTATUS[0]}")
[ -f .tmp/f2/max.wasm ] && for i in 1 2 3 4 5; do node .tmp/f2/start.mjs .tmp/f2/max.wasm; done
echo DONE
