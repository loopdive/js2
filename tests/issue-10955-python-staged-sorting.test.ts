// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against CPython 3.14.6 on WASI, with _bisect blocked for pure Python comparisons. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python list ordering on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("keeps insort_left and insort_right stable with the original bisect.py", async () => {
    await check(
      `import sys
sys.modules.pop("bisect",None)
sys.modules["_bisect"]=None
import random,bisect
random.seed(11)
data=list(range(-10,11))+list(range(-20,20,2))
random.shuffle(data)
for f in [bisect.insort_left,bisect.insort_right]:
    target=[]
    for x in data:
        f(target,x,key=abs)
        if sorted(target,key=abs)!=target:
            print("invalid")
    print(target)
print(bisect.bisect_left(["a","Ab","b","Z"],"bb",key=str.casefold))
`,
      `[0, 0, 1, -1, 2, 2, -2, -2, 3, -3, -4, 4, 4, -4, -5, 5, -6, 6, -6, 6, -7, 7, 8, -8, 8, -8, -9, 9, 10, 10, -10, -10, -12, 12, 14, -14, 16, -16, 18, -18, -20]
[0, 0, -1, 1, -2, -2, 2, 2, -3, 3, -4, 4, 4, -4, 5, -5, 6, -6, 6, -6, 7, -7, -8, 8, -8, 8, 9, -9, -10, -10, 10, 10, 12, -12, -14, 14, -16, 16, -18, 18, -20]
3
`,
    );
  });
  it("uses unbound Unicode string methods and exposes Python argument errors", async () => {
    await check(
      `import sys
sys.modules.pop("bisect",None)
sys.modules["_bisect"]=None
import bisect
print(str.casefold("Straße"),str.upper("ß"),str.isalpha("ü"))
print(sorted(["Z", "AB", "a", "z", "B"],key=str.casefold))
class Word(str): pass
print(str.casefold(Word("TEST")))
for x in [None,123]:
    try: print(str.casefold(x))
    except TypeError as e: print(e)
for fn in [bisect.bisect_left,bisect.insort_left]:
    try: fn([],lo=0)
    except TypeError as e: print(e)
class LenOnly:
    def __len__(self): return 10
try: bisect.bisect_right(LenOnly(),4)
except TypeError as e: print(e)
`,
      `strasse SS True
['a', 'AB', 'B', 'Z', 'z']
test
descriptor 'casefold' for 'str' objects doesn't apply to a 'NoneType' object
descriptor 'casefold' for 'str' objects doesn't apply to a 'int' object
bisect_left() missing 1 required positional argument: 'x'
insort_left() missing 1 required positional argument: 'x'
'LenOnly' object is not subscriptable
`,
    );
  });
  it("validates insert positions before a protected call", async () => {
    await check(
      `import random
random.seed(11)
values=[1, 0, -2]
random.shuffle(values)
a=[]
for x in values: a.insert(0,x)
print(a)
try: a.insert(1,9)
except Exception as e: print(type(e).__name__,str(e))
print(a)
`,
      `[0, -2, 1]
[0, 9, -2, 1]
`,
    );
  });
  it("converts insert and pop indices with the guest ssize_t bounds", async () => {
    await check(
      `a=[0,-2,1]
class End:
    def __index__(self): return -1
class Bad:
    def __index__(self): return '0'
for ix in [End(),True,1.5,2**31,-2**31-1,Bad(),None]:
    try: a.insert(ix,9)
    except Exception as e: print(type(e).__name__,str(e))
print(a)
for ix in [End(),True,1.5,2**31,-2**31-1,Bad(),None]:
    try: print(a.pop(ix))
    except Exception as e: print(type(e).__name__,str(e))
`,
      `TypeError 'float' object cannot be interpreted as an integer
OverflowError Python int too large to convert to C ssize_t
OverflowError Python int too large to convert to C ssize_t
TypeError __index__ returned non-int (type str)
TypeError 'NoneType' object cannot be interpreted as an integer
[0, 9, -2, 9, 1]
1
9
TypeError 'float' object cannot be interpreted as an integer
OverflowError Python int too large to convert to C ssize_t
OverflowError Python int too large to convert to C ssize_t
TypeError __index__ returned non-int (type str)
TypeError 'NoneType' object cannot be interpreted as an integer
`,
    );
  });
  it("preserves equal absolute keys in both directions", async () => {
    await check(
      `import random
a=[2,-2,-1,1,-3,3,4,0]
random.seed(11)
random.shuffle(a)
print(a)
print(sorted(a,key=abs))
a.sort(key=abs,reverse=True)
print(a)
`,
      `[-2, 2, -1, 3, 1, -3, 4, 0]
[0, -1, 1, -2, 2, 3, -3, 4]
[4, 3, -3, -2, 2, -1, 1, 0]
`,
    );
  });
  it("runs a closed lambda, a named key and len over shuffled data", async () => {
    await check(
      `import random
random.seed(24)
data=list(range(-3,4))
random.shuffle(data)
print(data)
print(sorted(data,key=abs),data)
print(sorted(data,key=lambda x: -x))
def remainder(x): return x%3
data.sort(key=remainder,reverse=True)
print(data)
words=["bee","a","cc","AA","Z","x"]
random.shuffle(words)
print(words,sorted(words,key=len))
`,
      `[3, -1, -3, -2, 1, 0, 2]
[0, -1, 1, -2, 2, 3, -3] [3, -1, -3, -2, 1, 0, 2]
[3, 2, 1, 0, -1, -2, -3]
[-1, 2, -2, 1, 3, -3, 0]
['Z', 'AA', 'cc', 'bee', 'x', 'a'] ['Z', 'x', 'a', 'AA', 'cc', 'bee']
`,
    );
  });
  it("types the first insertion into an empty list with runtime positions", async () => {
    await check(
      `import random
random.seed(123)
items=[]
i=random.randrange(-4, 4)
items.insert(i,random.randrange(10))
print(i,items)
items.insert(i,12)
print(items)
items.insert(random.randrange(-1, 1),42)
print(items)
`,
      `-4 [4]
[12, 4]
[12, 42, 4]
`,
    );
  });
  it("sorts by remainders and comparisons", async () => {
    await check(
      `import random
rng=random.Random(12)
values=[1,3,-4,-1,2,-3]
rng.shuffle(values)
print(values)
print(sorted(values,key=lambda x:x%2,reverse=True))
values.sort(key=lambda i:i<0)
print(values)
`,
      `[-3, 3, 1, 2, -4, -1]
[-3, 3, 1, -1, 2, -4]
[3, 1, 2, -3, -4, -1]
`,
    );
  });

  it("reads the current list after __index__ mutates it", async () => {
    await check(
      `a=[1,2]
class Position:
    def __index__(self):
        a.clear()
        return -1
a.insert(Position(),3)
print(a)
`,
      "[3]\n",
    );
  });
  it("does not mistake a local abs for the builtin", async () => {
    await check(
      `import random
a=[2,-1,3]
random.seed(32)
random.shuffle(a)
def abs(x): return -x
print(sorted(a,key=abs))
`,
      "[3, 2, -1]\n",
    );
  });
  it("uses int subclass payloads before user overrides and binds descriptors", async () => {
    await check(
      `import random
random.seed(11)
class I(int):
    def __index__(self): return -1
a=[2,3]
a.insert(I(0),100)
print(a)
class Changed:
    def __index__(self):
        a.clear()
        a.append(4)
        return 2
a.insert(Changed(),3)
print(a)
print(str.replace("xaxa","a","b",1))
print(str.casefold("Straße"),str.casefold("İ"))
def abs(x): return -x
a=[2,-1,3]
random.shuffle(a)
print(sorted(a,key=abs))
`,
      `[100, 2, 3]
[4, 3]
xbxa
strasse i̇
[3, 2, -1]
`,
    );
  });
  it("rejects a runtime index outside the guest ssize_t range", async () => {
    const result = await runPython(
      build(`import random
random.seed(11)
a=[]
x=random.randrange(1,9)+2**31
a.insert(x,1)
print(a)`),
    );
    expect(result.error).toContain("OverflowError: Python int too large to convert to C ssize_t");
  });
  it("keeps the diagnostic for keys with unresolved captures", () => {
    expect(() =>
      build(`import random
a=[1,2,3]
random.shuffle(a)
n=2
print(sorted(a,key=lambda v:v % n))
`),
    ).toThrow(/key for items known only at run time/);
  });
});
