bash .tmp/build2.sh p4; export B=p4; R="node --stack-size=8000 --max-old-space-size=6000 .tmp/f2/lift.mjs"; T=test262/test/built-ins; L=$T/Temporal/PlainTime/length.js
for f in o1 o1neg; do CANON=1 $R ordlift .tmp/f2/r/$f.js; CANON=1 $R fulllift .tmp/f2/r/$f.js; done
export TV=1; CANON=1 RANK=14 $R imglift $L 3; CANON=1 $R imglift small:plain 3; unset TV
F=$T/Object/defineProperty/15.2.3.6-4-100.js
for k in 1 2 3; do $R ord $F; $R ordlift $F; CANON=1 $R ordlift $F; done
$R ord .tmp/f2/r/reallib.js; $R ordlift .tmp/f2/r/reallib.js; CANON=1 $R ordlift .tmp/f2/r/reallib.js
node --stack-size=8000 .tmp/f2/bench.mjs
echo DONE
