import json,sys
d=json.load(open(sys.argv[1])); tot=sum(c for k,m in d for t,c in m); print('calls',tot,'sites',len(d))
b={}
for k,m in d:
    n=sum(c for t,c in m); key='builtin or non-closure' if m[0][0]=='null' else {1:'1 target',2:'2',3:'3-4',4:'3-4'}.get(len(m),'5+'); b[key]=b.get(key,0)+n
for k,v in sorted(b.items(),key=lambda x:-x[1]): print('%5.1f%% %s'%(100*v/tot,k))
print('top target covers %.1f%%'%(100*sum(m[0][1] for k,m in d)/tot))
for k,m in sorted(d,key=lambda x:-sum(c for t,c in x[1]))[:int(sys.argv[2])]: print(sum(c for t,c in m),len(m),[c for t,c in m[:4]],k[:150])
