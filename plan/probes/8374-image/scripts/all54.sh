export JS2WASM_VALIDATE_PREPARED=0
node --max-old-space-size=5000 .tmp/f2/dump.mjs image2 alone-plain
node --max-old-space-size=5000 .tmp/f2/dump.mjs $(node -e 'console.log(require("fs").readFileSync(".tmp/mini/list.txt","utf8").trim().split("\n").map(f=>"t-"+(f.split("PlainTime/")[1]??f).replace(/\W/g,"_")).join(" "))')
echo DONE
