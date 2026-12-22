cp .tmp/bundles/p3.mjs .tmp/bundles/p3a.mjs; export B=p3a; R="node --stack-size=8000 --max-old-space-size=6000 .tmp/f2/lift.mjs"
T=test262/test/built-ins; L=$T/Temporal/PlainTime/length.js
export TV=1
RANK=16 $R ordlift $L 3
RANK=16 $R ord $L 2
RANK=16 $R imglift $L 3
echo "-- ranking of the general facts, not lifted"; STOP=prepare RANK=22 $R img $L 1
$R imglift small:plain 4
unset TV
for f in $T/Array/prototype/slice/create-species.js $T/Map/prototype/forEach/iterates-values-added-after-foreach-begins.js $T/Object/defineProperty/15.2.3.6-4-100.js; do $R ord $f 3; $R ordlift $f 3; done
echo DONE
