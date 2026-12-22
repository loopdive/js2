import json,collections,sys
R=[json.loads(l) for l in open(".tmp/f2/all.jsonl")]
print("files",len(R),"no facts",sum("refused" in r for r in R), collections.Counter(r.get("refused","")[:80] for r in R if "refused" in r))
R=[r for r in R if "refused" not in r]
for k in ["flags","families","wrappers","primitives","protoNames","methodValues","statics","regexpUnbuilt","globals","spelled"]:
  c=collections.Counter(x for r in R for x in r[k]); print("\n",k,len(c)); print(" ".join(f"{a}:{n}" for a,n in c.most_common()))
key=lambda r:tuple(tuple(sorted(r[k])) for k in ["flags","families","wrappers","primitives","protoNames","methodValues","statics","regexpUnbuilt"])
s=collections.Counter(map(key,R)); print("\ndistinct sets",len(s),"largest",[n for _,n in s.most_common(12)]); 
t=0
for i,(k,n) in enumerate(s.most_common(),1):
  t+=n
  if i in(1,5,10,20,50,100): print("top",i,"cover",t)
