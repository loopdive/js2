import re,sys
fs=[l.strip() for l in open('.tmp/full/LIST')]
ok=[];bad=[]; cp=[]
import glob
for i in sys.argv[2:]:
    files=[l.strip() for l in open(f'.tmp/full/ls.{i}')]
    lines=[l for l in open(sys.argv[1]+f'.{i}.log') if re.match(r'\S+/\S+\.js ',l)]
    assert len(files)==len(lines),(len(files),len(lines))
    for f,l in zip(files,lines):
        assert f.endswith(l.split()[0]),(f,l)
        m=re.search(r'compile (\d+)',l)
        if ' ok start' in l and 'end: true' in l: ok.append(f); cp.append((int(m[1])+sum(map(int,re.search(r'link (\d+) encode (\d+)',l).groups())),int(re.search(r'start (\d+)',l)[1])))
        else: bad.append(f); print(f.split('Temporal/')[1],'|',l.split(' ',1)[1].strip()[:170])
c=sorted(x[0] for x in cp); s=sorted(x[1] for x in cp)
print('ok',len(ok),'bad',len(bad),'compile+link CPU median',c[len(c)//2],'max',c[-1],'start median',s[len(s)//2],'max',s[-1])
open('.tmp/full/bad.txt','w').write('\n'.join(bad)+'\n')
