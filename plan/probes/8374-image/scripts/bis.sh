# bis.sh: cost by method names held, all families held, one-line program, 60 s CPU cap per run
g(){ (ulimit -t 60; node --max-old-space-size=3000 .tmp/f2/facts.mjs "{\"flags\":[\"functions\",\"present\"],\"families\":\"all\",$1}" small 2>&1 | tail -1 | cut -c1-240; echo "   exit ${PIPESTATUS[0]} $1"); }
for n in with from of BigInt Symbol reduce set sort; do g "\"names\":[\"$n\"]"; done
g '"names":["from","of"]'; g '"names":["with","BigInt","Symbol"]'
g '"slice":[80,120]'; g '"slice":[120,170]'; g '"slice":[170,191]'
g '"names":{"but":["from","of"]}'
echo DONE
