import json,sys,difflib,re
D={d["n"]:d for d in json.load(open(f".tmp/f2/d/{sys.argv[1]}.json"))}
sp=lambda s:re.sub(r'\{"op"',r'\n{"op"',s).split("\n")
for pat in sys.argv[2:]:
  for n,d in D.items():
    if pat in n:
      a,b=sp(d["a"]),sp(d["b"]); print("==",n[-60:],len(a),len(b)); k=0
      for t,i,j,x,y in difflib.SequenceMatcher(None,a,b,autojunk=False).get_opcodes() if len(a)*len(b)<4e8 else []:
        if t!="equal":
          print(t,i,"-"," ".join(a[i:j])[:420]); print("    +"," ".join(b[x:y])[:420]); k+=1
          if k>4: break
