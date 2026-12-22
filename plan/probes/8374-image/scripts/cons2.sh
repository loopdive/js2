bash .tmp/build2.sh p2; export B=p2 NOPROF=1
T=test262/test/built-ins/Temporal/PlainTime/length.js
echo "== image consumer plain"; IMAGE=1 node --stack-size=8000 .tmp/f2/prof.mjs plain
echo "== image consumer length.js"; IMAGE=1 node --stack-size=8000 .tmp/f2/prof.mjs x $T
unset NOPROF; IMAGE=1 node --stack-size=8000 .tmp/f2/prof.mjs plain; cp .tmp/f2/p.cpuprofile .tmp/f2/p3.cpuprofile
IMAGE=1 node --stack-size=8000 .tmp/f2/prof.mjs x $T; cp .tmp/f2/p.cpuprofile .tmp/f2/p4.cpuprofile
echo DONE
