# neg.py <list> <outdir>: copies of test262 files with the LAST assertion of the test made wrong
import re,sys,os
out=sys.argv[2]
for f in open(sys.argv[1]).read().split():
    f=f if f.startswith('test262/') else 'test262/'+f
    s=open(f).read(); h=s.index('---*/')+5; b=s[h:]
    rules=[(r'assert\.sameValue\(',lambda m:'assert.notSameValue('),(r'assert\.notSameValue\(',lambda m:'assert.sameValue('),
      (r'assert\.throws\(\w+',lambda m:'assert.throws(EvalError'),(r'(enumerable: )(true|false)',lambda m:m[1]+('false' if m[2]=='true' else 'true')),
      (r'assert\(',lambda m:'assert(!'),(r'assert\.compareArray\(',lambda m:'assert.notSameValue(1, 1); (')]
    rules.append((r'(assert(?:PlainTime|PlainDate|PlainDateTime|PlainYearMonth|PlainMonthDay|Duration|InstantsEqual|DurationsEqual|ZonedDateTimesEqual|PlainDatesEqual))\(([^,]+), ',lambda m:m[1]+"("+m[2]+", 1 + "))
    best=None
    for r,k in rules:
        for m in re.finditer(r,b):
            if best is None or m.start()>best[0].start(): best=(m,k)
    if not best:
        print("SKIP",f,file=sys.stderr); continue
    m,k=best; n=b[:m.start()]+k(m)+b[m.end():]
    p=os.path.join(out,'test262/test',f.split('test262/test/')[1]); os.makedirs(os.path.dirname(p),exist_ok=True); open(p,'w').write(s[:h]+n)
    print(p)
