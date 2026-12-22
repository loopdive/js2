import json,sys,re,difflib
D={d["n"]:d for d in json.load(open(f".tmp/f2/d/{sys.argv[1]}.json"))}
def sp(s):
  s=re.sub(r'\{"op"',r'\n{"op"',s); s=re.sub(r'(local\.(get|set|tee)","index":)\d+',r'\1L',s); return s.split("\n")
for n in sys.argv[2:]:
  a,b=sp(D[n]["a"]),sp(D[n]["b"]); print("==",n[-50:],len(a),len(b)); k=0;i=j=1
  # greedy resync on windows
  while i<len(a) and j<len(b) and k<int(sys.argv[0] and 14):
    if a[i]==b[j]: i+=1;j+=1;continue
    if re.sub(r"\d+","#",a[i])==re.sub(r"\d+","#",b[j]) and a[i+1:i+4]==b[j+1:j+4]:
      if "i32.const" in a[i]: i+=1;j+=1;continue
      print("  const",i,a[i][:90],"->",b[j][:90]); k+=1;i+=1;j+=1;continue
    best=None
    for d in range(1,6000):
      if a[i+d:i+d+12]==b[j:j+12]: best=(d,0);break
      if a[i:i+12]==b[j+d:j+d+12]: best=(0,d);break
    k+=1
    if not best: print("  lost at",i,j,a[i][:200],"|",b[j][:200]); print("   ctx"," ".join(a[i-6:i])[-500:]); break
    print("  image only" if best[0] else "  consumer only",i,best,(" ".join(a[i:i+best[0]]) if best[0] else " ".join(b[j:j+best[1]]))[:500]); print("     before:"," ".join(a[max(0,i-5):i])[-260:]); i+=best[0]; j+=best[1]
