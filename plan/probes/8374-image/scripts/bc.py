import json,sys,re
D={d["n"]:d for d in json.load(open(f".tmp/f2/d/{sys.argv[1]}.json"))}
from collections import Counter
sp=lambda s:Counter(re.sub(r'\{"op"',r'\n{"op"',s).split("\n"))
for n in sys.argv[2:]:
  a,b=sp(D[n]["a"]),sp(D[n]["b"]); print(n,"only image",[(k[:150],v) for k,v in (a-b).most_common(8)]); print("  only consumer",[(k[:150],v) for k,v in (b-a).most_common(12)])
