export B=p JS2WASM_VALIDATE_PREPARED=0 HARNESS=assert.js,sta.js,temporalHelpers.js
time node --stack-size=8000 --max-old-space-size=7000 .tmp/f2/proof.mjs build .tmp/f2/r/reallib.js .tmp/f2/m/imageh.bin plain $(cat .tmp/mini/twelve.txt)
echo EXIT $?
