import json
from collections import Counter
R=[json.loads(l) for l in open(".tmp/f2/v54.jsonl")]
c=Counter()
for r in R:
  same=r["source"].split(":")[0]==r["linked"].split(":")[0]; c[(r["source"].split(":")[0],r["linked"].split(":")[0][:30],r.get("ranToEnd"))]+=1
  print("  " if same else "!!",r["f"].split("PlainTime/")[-1][:46],"|",r["source"][:50],r.get("sourceBytes"),"|",r["linked"][:110],r.get("ranToEnd"),r.get("bytes"),r.get("cpu"),r.get("linkCpu"),r.get("ms"),[tuple(m) for m in r.get("marks",[])])
print(len(R)); 
for k,v in c.items(): print(v,k)
