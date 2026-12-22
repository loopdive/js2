FAM='["wrapper","array","error","console","json","object","symbol","reflect","proxy","regexp","function","math","intl","date","bigint","arrayIterator","collection","collectionIterator","typedArray","buffer"]'
FL='["present","functions","globalObject","namesSymbol","readsDescriptors","derivedClasses","argumentsObjects","deletes","reflectLists","mathOwnProperties","createsFromPrototype","iteratorKey","mutableObjectStatics","protoNames","statics"]'
N='"Symbol","map","String","error","Object","UTC","hasOwnProperty","valueOf","toString","values","get","construct","test","set","isArray","defineProperty","getOwnPropertyDescriptor","getOwnPropertyNames","call","join","push","propertyIsEnumerable","with","toLocaleString","DateTimeFormat","round","BigInt","abs","keys","apply","bind"'
g(){ (ulimit -t $4; OUT=.tmp/f2/$1.wasm $PWD/../es-late/.tmp/lanes/heavy.sh node --max-old-space-size=3500 .tmp/f2/facts.mjs "$2" $3 2>&1 | tail -1 | sed "s/^{.*} \(small\|lib\)/\1/" | cut -c1-300; echo "   exit ${PIPESTATUS[0]} $1"); }
g uA "{\"flags\":$FL,\"families\":$FAM,\"names\":[$N]}" lib 100
g uB "{\"flags\":$FL,\"families\":$FAM,\"names\":[$N],\"realm\":true}" lib 100
g uC "{\"flags\":$FL,\"families\":$FAM,\"names\":[$N,\"from\"],\"realm\":true}" lib 200

b(){ (ulimit -t 60; node --max-old-space-size=3000 .tmp/f2/facts.mjs "{\"flags\":[\"functions\",\"present\"],\"families\":\"all\",$1}" small 2>&1 | tail -1 | cut -c50-260; echo "   exit ${PIPESTATUS[0]} $1"); }
for s in 120,135 135,144 144,150 150,156 156,161 161,170; do b "\"slice\":[$s]"; done
echo DONE
