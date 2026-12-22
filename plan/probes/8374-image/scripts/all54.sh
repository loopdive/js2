export B=p8; J="node --stack-size=8000 --max-old-space-size=6000 .tmp/f2/proof.mjs"; L=$(sed 's#^#test262/#' .tmp/mini/list.txt); R=.tmp/f2/r; X="$R/proxy.js $R/bigint.js $R/proxyneg.js $R/bigintneg.js"
$J build $R/reallib.js .tmp/f2/m/image54.bin $L $R/proxy.js $R/bigint.js
echo "--- linked"
echo $L $X | xargs -n 15 $J run .tmp/f2/m/image54.bin > .tmp/f2/all54.run; cat .tmp/f2/all54.run
echo ALL54
