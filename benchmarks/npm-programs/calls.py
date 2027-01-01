"""calls.py IN.wat OUT.wat census | clone | front SITES.json | strip
Experiments on the shared callers __call_fn_method_N of a wasm-dis text (measuring only, not sound in every case)."""
import sys,re,json
src,out,mode=sys.argv[1:4]
L=open(src).read().split('\n')
def parse(t):
    tok=re.findall(r'"(?:[^"\\]|\\.)*"|\(@metadata[^\n]*|[()]|[^\s()"]+',t); st=[[]]
    for x in tok:
        if x=='(': st.append([])
        elif x==')': y=st.pop(); st[-1].append(y)
        else: st[-1].append(x)
    return st[0]
def text(x): return x if isinstance(x,str) and not x.startswith('(@') else '\n'+x+'\n' if isinstance(x,str) else '('+' '.join(map(text,x))+')'
heads=[i for i,l in enumerate(L) if l.startswith(' (')]; nexts=dict(zip(heads,heads[1:]+[len(L)]))
helpers={}
for i in heads:
    m=re.match(r' \(func \$(__call_fn_method_\d+) ',L[i])
    if m: helpers[m[1]]=(i,parse('\n'.join(L[i:nexts[i]]))[0])
def walk(x):
    if isinstance(x,list):
        yield x
        for y in x: yield from walk(y)
def setup(f):
    """the statement that reads the closure's funcref, its list, its place, the local"""
    for l in walk(f):
        for k,s in enumerate(l):
            if isinstance(s,list) and s[:1]==['if'] and isinstance(s[1],list) and s[1][0]=='ref.test' and s[2][0]=='then' and len(s)==3 and s[2][1][0]=='local.set' and s[2][1][2][0]=='struct.get': return l,k,s[2][1][1]
def arms(f):
    _,_,loc=setup(f); r={}
    for s in walk(f):
        if s[:1]==['if'] and isinstance(s[1],list) and s[1][:1]==['result'] and s[2][0]=='ref.test' and s[2][2]==['local.get',loc]: r[s[2][1][1]]=s[3][1:]
    return r
site=re.compile(r'^(\s*)\(call \$(__call_fn_method_\d+)$')
extra=[]
if mode=='census':
    for n,(i,f) in helpers.items():
        l,k,loc=setup(f); l.insert(k+1,['call','$cens',['local.get',loc]]); L[i]=' '+text(f)
        for j in range(i+1,nexts[i]): L[j]=''
    first=next(i for i in heads if L[i].startswith(' (import')); L[first]=' (import "c" "c" (func $cens (param funcref)))\n'+L[first]
else:
    want=json.load(open(sys.argv[4])) if mode=='front' else None
    fn=None; k=0; done=0
    for i,l in enumerate(L):
        m=re.match(r' \(func (\$"[^"]*"|\$\S+) ',l)
        if m: fn=m[1]; k=0
        m=site.match(l)
        if not m: continue
        key=fn+'|'+m[2]
        if fn.startswith('$__call_fn_method'): continue
        h=m[2]; f=helpers[h][1]; name='$__site_%d'%i
        if mode=='clone':
            if want is None and 'closure_' not in fn: continue
            g=list(f); g[1]=name; extra.append(text(g))
        else:
            sigs=want.get(key)
            if not sigs: continue
            a=arms(f); sigs=[s for s in sigs if s in a]
            if not sigs: continue
            _,_,loc=setup(f); l0,k0,_=setup(f)
            par=[x for x in f if isinstance(x,list) and x[0]=='param']; loco=[x for x in f if isinstance(x,list) and x[0]=='local']
            alt=['call','$'+h]+[['local.get',p[1]] for p in par]
            body=alt
            for s in reversed(sigs): body=['if',['result','anyref'],['ref.test',['ref',s],['local.get',loc]],['then']+a[s],['else',body]]
            # locals the arms take from the helper's prologue
            pro=[s for s in walk(f) if s[:1]==['local.set'] and isinstance(s[2],list) and s[2][0]=='global.get' and s[1]!=loc]
            extra.append(text(['func',name]+[['type',next(x for x in f if isinstance(x,list) and x[0]=='type')[1]]]+par+[['result','anyref']]+loco+[['local','$answer','anyref']]+pro+[q for q in l0[:k0] if isinstance(q,list) and q[:1]==['global.set'] and q[2][0]=='i32.const']+[l0[k0],['local.set','$answer',body]]+[['global.set',q[2][1],['local.get',q[1]]] for q in pro if re.search(r'\(global\.set '+re.escape(q[2][1])+r'[ )]',text(f))]+[['local.get','$answer']]))
        L[i]=m[1]+'(call '+name; done+=1
    print('sites changed',done)
open(out,'w').write('\n'.join(L).rstrip()[:-1]+'\n'.join(extra)+')\n' if extra else '\n'.join(L))
