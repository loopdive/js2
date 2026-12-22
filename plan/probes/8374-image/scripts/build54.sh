export B=p JS2WASM_VALIDATE_PREPARED=0; R=.tmp/f2/r; L=$(sed 's#^#test262/#' .tmp/mini/list.txt)
time node --stack-size=8000 --max-old-space-size=7000 .tmp/f2/proof.mjs build $R/reallib.js .tmp/f2/m/image54.bin $L $R/proxy.js $R/bigint.js
echo EXIT $?
