// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// Cross-check against CPython 3.14, including exact encodings and signs of zero.
const cases = [
  {
    name: "runtime complex components, mixed operands, loop joins and formatting",
    text: `import math,random
random.seed(417)
n=random.random()
t=n-n
z=complex(t+3,t+4)
print(z,z==3+4j,z!=3+4j,z==3,3==z,z==2**79+1,abs(z),z.conjugate(),z**2,z**-1)
print(complex.__truediv__(z,1j),2/z,2-z,z-1j,5+z,z*2,2*z)
print(f"{z:+.2f}",format(-z, "*>12.2e"),repr(complex(t,-t)),complex(-t,t).__format__("#"))
print(complex.from_number(n)==n,complex(n,1).__getnewargs__(),bool(complex(t,-t)),not z)
print(math.copysign(1,complex(-t,t).real),math.isfinite(z.imag))
print(complex(t+1e200,t+1e200)/complex(t+1e200,t+1e200),complex(1e-200+t,1e-200+t)/complex(t+1e-200,1e-200+t))
p=complex(t+math.inf,t+math.nan)
q=p*complex(t+1,t+2)
print(q,math.isnan(p.imag),math.isinf(p.real),math.isfinite(q.real))
def probe(x):
    if x: return 12
    print('empty')
probe(z)
probe(complex(t))
v=complex(1,2)
for i in range(10):
    v=(v+(t+1j)) if n>0.5 else v.conjugate()
print(v)
`,
    output: `(3+4j) True False False False False 5.0 (3-4j) (-7+24j) (0.12-0.16j)
(4-3j) (0.24-0.32j) (-1-4j) (3+3j) (8+4j) (6+8j) (6+8j)
+3.00+4.00j -3.00e+00-4.00e+00j -0j (-0.+0.j)
True (0.9310406118445338, 1.0) False False
-1.0 True
(1+0j) (1+0j)
(inf+infj) True True False
empty
(1+12j)
`,
  },
  {
    name: "slot storage across pickle protocols 2 to 5",
    text: `import pickle, operator
class Data:
    __slots__=("a","b")
    def __init__(self):
        self.b=2j
        self.a=-3
class Child(Data):
    pass
d=Data()
print(hasattr(d,'__dict__'),operator.attrgetter("a","b")(d))
try:
    d.other=11
except AttributeError:
    print("sealed")
for p in range(2,6):
    v=Child()
    v.c="text"
    v.__dict__["a"]=42
    w=pickle.loads(pickle.dumps(v,p))
    print(w.a,w.b,w.c,w.__dict__)
del d.b
print(hasattr(d,"b"))
`,
    output: `False (-3, 2j)
sealed
-3 2j text {'c': 'text', 'a': 42}
-3 2j text {'c': 'text', 'a': 42}
-3 2j text {'c': 'text', 'a': 42}
-3 2j text {'c': 'text', 'a': 42}
False
`,
  },
  {
    name: "complex arithmetic, conversion and binary layouts",
    text: `import operator, struct, math
from itertools import combinations
print(list(combinations('abc',2)),list(combinations([],0)))
class C(complex):
    pass
class Z:
    def __complex__(self):
        return 2-3j
v=C.from_number(Z())
print(v, type(v) is C, type(+v) is complex, v.real,v.imag,v.conjugate(),abs(C(3,4)))
print(complex(" (1_000.0e-3-j) "),complex(imag=-0.), repr(-0j), (-0.0)+complex(-0.,-0.))
print(complex(' ٢.٥+٣j '),math.copysign(1,complex("-nanj").imag))
for n in (1,1.0,True,2**72,3.75,-1):
    print(hash(complex(n,0))==hash(n),{complex(n,0): "ok"}[n])
print(complex(2**65)==2**65+1, 1j!=1, eval('2.5e+2-3.1j'))
for f in ('>F','<D'):
    b=bytearray(struct.calcsize(f)*2)
    struct.pack_into(f,b,0,1.5-2.25j)
    struct.pack_into(f,b,-struct.calcsize(f),Z())
    print(b.hex(),list(struct.iter_unpack(f,b)))
try:
    operator.mul(1j,None)
except TypeError:
    print('caught')
try:
    print(1j/0j)
except ZeroDivisionError:
    print("zero")
`,
    output: `[('a', 'b'), ('a', 'c'), ('b', 'c')] [()]
(2-3j) True True 2.0 -3.0 (2+3j) 5.0
(1-1j) -0j (-0-0j) (-0-0j)
(2.5+3j) -1.0
True ok
True ok
True ok
True ok
True ok
True ok
False True (250-3.1j)
3fc00000c010000040000000c0400000 [((1.5-2.25j),), ((2-3j),)]
000000000000f83f00000000000002c0000000000000004000000000000008c0 [((1.5-2.25j),), ((2-3j),)]
caught
zero
`,
  },
  {
    name: "wire bytes, rounding, overflow recovery and invalid inputs",
    text: `import pickle,struct
for p in range(6):
    raw=pickle.dumps(1+2j,p)
    print(p,pickle.loads(raw),raw.hex() if p==5 else len(raw))
for z in [1.5+0.5j,1.5e21-3000j,complex(-0.,-0.)]:
    print(format(z,"#.0f"),format(z,"#.1E"),format(z,".2g"),f"{z:,.2f}")
for s in ('1__1j','2j+1','1+2j+3j','..3','( 1 -2j )'):
    try:
        complex(s)
    except ValueError:
        print(s)
print(complex(1e300,1)*complex(float('inf'),float('nan')))
print(pow(1j,3), pow(1j,-3),1/(-1j))
try:
    struct.pack('D','3j')
except struct.error:
    print('type')
`,
    output: `0 (1+2j) 44
1 (1+2j) 49
2 (1+2j) 50
3 (1+2j) 47
4 (1+2j) 57
5 (1+2j) 8005952e000000000000008c086275696c74696e73948c07636f6d706c6578949394473ff0000000000000474000000000000000869452942e
2.+0.j 1.5E+00+5.0E-01j 1.5+0.5j 1.50+0.50j
1500000000000000000000.-3000.j 1.5E+21-3.0E+03j 1.5e+21-3e+03j 1,500,000,000,000,000,000,000.00-3,000.00j
-0.-0.j -0.0E+00-0.0E+00j -0-0j -0.00-0.00j
1__1j
2j+1
1+2j+3j
..3
( 1 -2j )
(inf+infj)
(-0-1j) (-0+1j) (-0+1j)
type
`,
  },
];
for (const backend of ["wasmgc", "linear"] as const) {
  it.each(cases)("matches CPython for $name on " + backend, async ({ text, output }) => {
    const bytes = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(bytes)).toMatchObject({ output, error: undefined });
  });
  it("uses the CPython operations for random operands without importing arithmetic on " + backend, async () => {
    // CPython 3.14.6 WASI, no fused multiply-add. The real part of z/z can round differently with contraction.
    const text = `from random import random,seed
seed(417)
x=random()
y=random()
z=complex(x,y)
a=complex(3,4)*z
print(z.real,z.imag,a.real,a.imag)
print(bool(z),z==0,z==complex(x,y),z!=2+3j,z.conjugate().imag)
print((a/z).real,(a/z).imag,(-a).imag,(+a).imag)
print(abs(z),abs(a), (a+1j).imag, (z**3).real)
print(complex.__truediv__(z,z)==1,complex.from_number(x)==x)
`;
    const bytes = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(
      WebAssembly.Module.imports(new WebAssembly.Module(bytes as BufferSource))
        .map((i) => i.name)
        .filter((name) => name !== "__random_bits"),
    ).toEqual([]);
    expect(await runPython(bytes)).toMatchObject({
      output: `0.9310406118445338 0.8013051659689948 -0.41209882834237765 6.12807794528512
True False True True -0.8013051659689948
3.0 4.0 -6.12807794528512 6.12807794528512
1.2283837307260472 6.141918653630237 7.12807794528512 -0.9863754149194464
True True
`,
      error: undefined,
    });
  });
  it.each([
    ["z/(z-z)", "ZeroDivisionError: complex division by zero"],
    ["(z-z)**-1", "ZeroDivisionError: zero to a negative or complex power"],
    ["abs(complex(r+1.79e308,r+1.79e308))", "OverflowError: absolute value too large"],
    ["complex(r+1e200,r)**2", "OverflowError: complex exponentiation"],
  ])("reports runtime errors for %s on " + backend, async (expression, error) => {
    const text = `from random import random,seed
seed(417)
r=random()
z=complex(r,r)
print(${expression})`;
    const bytes = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(bytes)).toMatchObject({ error, output: "" });
  });
  it("keeps both libraries' data separate on " + backend, async () => {
    const text = `import torch, random
random.seed(417)
n=random.random()
z=complex(n-n+1,n-n+2)
print(torch.nn.functional.softmax(torch.ones(2),0).tolist())
print(z*z)
print(torch.nn.functional.softmax(torch.ones(2),0).tolist())
`;
    const bytes = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(bytes)).toMatchObject({ output: "[0.5, 0.5]\n(-3+4j)\n[0.5, 0.5]\n", error: undefined });
  });
}
