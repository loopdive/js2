export B=pt3; J="node --stack-size=8000 --max-old-space-size=7000 .tmp/f2/proof.mjs"; T=$(cat .tmp/twelve.txt)
echo "--- image"; $J build .tmp/f2/r/reallib.js .tmp/f2/m/image12.bin plain $T prelude:temporalHelpers.js,compareArray.js || { echo TWELVE; echo DONE12; exit 1; }
echo "--- fresh processes"
for f in plain prelude:temporalHelpers.js $T .tmp/f2/n/test262/test/neg.js; do OUT=.tmp/f2/m/w $J run .tmp/f2/m/image12.bin $f | grep -v "load and\|^    at"; done
echo TWELVE
for f in $(ls .tmp/f2/m/w/*.parts.wasm | head -4); do timeout 60 node --stack-size=8000 .tmp/f2/parts.mjs $f; done
echo DONE12
