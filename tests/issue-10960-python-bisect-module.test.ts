// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython _bisect on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("loads the four C methods and honors a blocked or fresh extension", async () => {
    await check(
      `import sys, bisect, _bisect
print(bisect.bisect is _bisect.bisect_right, bisect.insort is _bisect.insort_right)
print([s for s in dir(_bisect) if not s.startswith("_")])
print(_bisect.bisect_left.__self__ is _bisect, bisect.insort_left.__module__)
print(_bisect.__doc__.splitlines()[0], _bisect.insort_left.__doc__.splitlines()[0])
del sys.modules["bisect"]
sys.modules["_bisect"] = None
import bisect as pure
print(pure.bisect_left.__module__, pure.bisect_left([2,4], 5, hi=-1))
del sys.modules["_bisect"]
import _bisect as fresh
print(fresh is _bisect, fresh.bisect_left([2,4], 5, hi=-1))
`,
      `True True
['bisect_left', 'bisect_right', 'insort_left', 'insort_right']
True _bisect
Bisection algorithms. Insert item x in list a, and keep it sorted assuming a is sorted.
bisect 0
False 2
`,
    );
  });
  it("reenters the C search from a key and restores the frame after a failed key", async () => {
    await check(
      `import _bisect as b
calls = []
def key(x):
    calls.append(x)
    return b.bisect_left([0,2,4,6], abs(x))
a = [0,-2,2,4]
print(b.insort_left(a,1,key=key),a,calls)
calls.clear()
print(b.insort_right(a,-1,key=key),a,calls)
print(b.bisect_left(a=a,x=1,key=key),b.bisect_right(x=1,a=a,key=key))
def broken(x):
    raise LookupError("key")
try:
    b.insort_right(a,5,lo=-1,key=broken)
except LookupError as e:
    print(str(e),a)
print(b.bisect_left([2,4],3))
`,
      `None [0, 1, -2, 2, 4] [1, 2, -2, 0]
None [0, 1, -2, 2, -1, 4] [-1, -2, 4, 2]
1 5
key [0, 1, -2, 2, -1, 4]
1
`,
    );
  });
  it("uses unsigned midpoints, coerces bounds and calls overridden insertion", async () => {
    await check(
      `from _bisect import bisect_left, bisect_right, insort_right
class Span:
    def __len__(self): return 2147483647
    def __getitem__(self,i): return i
    def insert(self,i,x): print(i,x)
a = Span()
print(bisect_left(a,2147483646),bisect_right(a,2147483646))
insort_right(a,2147483647)
class Index:
    def __index__(self): return 2
class N(int):
    def __index__(self): return 0
print(bisect_left([1,2,3],0,Index()),bisect_right([1,2,3],4,hi=N(2)))
class L(list):
    def insert(self,i,x): print("insert",i,x)
insort_right(L([1,1]),1)
`,
      `2147483646 2147483647
2147483647 2147483647
2 2
insert 2 1
`,
    );
  });
  it("respects reflected comparison, truth conversion and exceptions", async () => {
    await check(
      `import _bisect as b
class Box:
    def __init__(self,x): self.x=x
    def __lt__(self,other): return NotImplemented
    def __gt__(self,other): return "yes" if self.x>other.x else ""
a = [Box(1),Box(2),Box(2)]
print(b.bisect_left(a,Box(2)),b.bisect_right(a,Box(2)))
class Broken:
    def __lt__(self,other): raise ZeroDivisionError("lt")
try:
    b.insort_left([Broken()],5)
except ZeroDivisionError as e:
    print(str(e))
print(b.bisect_left("abcc","c"),b.bisect_right((0,2,2,4),2))
`,
      `1 3
lt
2 3
`,
    );
  });
  it("matches Clinic argument and sequence errors including distinct overflow messages", async () => {
    await check(
      `import _bisect as b
for args,kwargs in [
    ([10],{}),([[],0,1,2,3],{}),([[],1],{"x":4}),([[],0],{"y":2}),
    ([[],0],{"lo":None}),([[],1],{"hi":1.5}),([[],1],{"lo":2147483648}),
    ([[],1],{"hi":2147483648}),([{},1],{}),([1,1,0,0],{}),([[1],0],{"key":"x"}),([[],1,-1],{})]:
    try: print(b.bisect_left(*args,**kwargs))
    except Exception as e: print(type(e).__name__,str(e))
`,
      `TypeError bisect_left() missing required argument 'x' (pos 2)
TypeError bisect_left() takes at most 4 positional arguments (5 given)
TypeError argument for bisect_left() given by name ('x') and position (2)
TypeError bisect_left() got an unexpected keyword argument 'y'
TypeError 'NoneType' object cannot be interpreted as an integer
TypeError argument should be integer or None, not 'float'
OverflowError Python int too large to convert to C ssize_t
OverflowError cannot fit 'int' into an index-sized integer
TypeError dict is not a sequence
TypeError 'int' object does not support indexing
TypeError 'str' object is not callable
ValueError lo must be non-negative
`,
    );
  });
  it("lowers ordered runtime values and keys through typed bisect and random.choices", async () => {
    await check(
      `import _bisect as b, random
random.seed(123)
a = [random.randrange(-5,6) for i in range(8)]
a.sort()
x = random.randrange(-5,6)
print(a,x,b.bisect_left(a,x),b.bisect_right(a,x,hi=-1))
b.insort_left(a,x)
print(a)
keys = []
for x in a:
    b.insort_right(keys,x,key=abs)
print(keys,b.bisect_right(keys,3,key=abs))
print(random.choices(list(range(3)), [1,2,3], k=4))
`,
      `[-5, -5, -4, -4, -1, -1, 1, 1] 3 8 8
[-5, -5, -4, -4, -1, -1, 1, 1, 3]
[-1, -1, 1, 1, 3, -4, -4, -5, -5] 5
[2, 1, 0, 0]
`,
    );
  });
  it("honors runtime bounds and the C sentinel for hi", async () => {
    await check(
      `import _bisect as b, random
random.seed(43)
a = [0,2,2,4,8]
lo = random.randrange(0,2)
hi = random.randrange(3,6)
print(lo,hi,b.bisect_left(a,2,lo,hi),b.bisect_right(a,2,lo,hi))
print(b.bisect_right(a,8,hi=random.randrange(-1,0)))
b.insort_right(a,3,lo,hi)
print(a)
`,
      `0 4 1 3
5
[0, 2, 2, 3, 4, 8]
`,
    );
  });
  it("reports conversion and insertion errors before mutating a sequence", async () => {
    await check(
      `import _bisect as b
class Index:
    def __index__(self): return 2**40
for f in [b.insort_left,b.bisect_right]:
    for args,kwargs in [
        ([(),1],{}),([[],0],{'hi':Index()}),([[],0],{'lo':Index()}),([[],2,0,1,3,4],{}),([[],2],{'ab':1,'ce':2,'y':3,'bad':4}),
        ([[],0],{'lo':1,'hi':1,'key':3}),([[],0],{'hi':1}),([[],0],{'key':3})]:
        try: print(f(*args,**kwargs))
        except Exception as e: print(type(e).__name__,str(e))
`,
      `AttributeError 'tuple' object has no attribute 'insert'
OverflowError cannot fit 'Index' into an index-sized integer
OverflowError Python int too large to convert to C ssize_t
TypeError insort_left() takes at most 5 arguments (6 given)
TypeError insort_left() takes at most 5 arguments (6 given)
TypeError 'int' object is not callable
IndexError list index out of range
TypeError 'int' object is not callable
0
OverflowError cannot fit 'Index' into an index-sized integer
OverflowError Python int too large to convert to C ssize_t
TypeError bisect_right() takes at most 5 arguments (6 given)
TypeError bisect_right() takes at most 5 arguments (6 given)
1
IndexError list index out of range
0
`,
    );
  });
});
