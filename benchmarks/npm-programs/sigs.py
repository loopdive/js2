"""sigs.py CENSUS.wat SITES.json OUT.json : function types each function reaches through each shared caller"""
import sys,re,json
names=[];types=[]
for l in open(sys.argv[1]):
    m=re.match(r' \(import .*\(func (\$"[^"]*"|\$\S+)',l)
    if m: names.append(m[1]);types.append(None);continue
    m=re.match(r' \(func (\$"[^"]*"|\$\S+) (?:\(type (\$\S+)\))?',l)
    if m: names.append(m[1]);types.append(m[2])
r={}
for k,ts in json.load(open(sys.argv[2])):
    helper=k.split(' < ')[0]; idx=int(re.search(r'\[(\d+)\]',k)[1])
    d=r.setdefault(names[idx]+'|'+helper,{})
    for t,c in ts:
        if t!='null': d[types[int(t)]]=d.get(types[int(t)],0)+c
json.dump({k:sorted(d,key=lambda s:-d[s]) for k,d in r.items() if d},open(sys.argv[3],'w'),indent=1)
