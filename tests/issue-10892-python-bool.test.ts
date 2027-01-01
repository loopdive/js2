// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python truth and marshal protocols on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("matches scalar wire bytes, preserves stream position and supports both APIs", async () => {
    await check(
      String.raw`import marshal
from io import BytesIO
f=BytesIO()
for x in (None,False,True,StopIteration,Ellipsis,42,-5,2**60,-2**71,0.5,1+2j,b'abc'):
    d=marshal.dumps(x)
    print(d, marshal.loads(d), marshal.dump(x,f,2))
print(f.getvalue())
f.seek(0)
for i in range(12):
    print(marshal.load(f),f.tell())
`,
      String.raw`b'N' None 1
b'F' False 1
b'T' True 1
b'S' <class 'StopIteration'> 1
b'.' Ellipsis 1
b'\xe9*\x00\x00\x00' 42 5
b'\xe9\xfb\xff\xff\xff' -5 5
b'\xec\x05\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00' 1152921504606846976 15
b'\xec\xfb\xff\xff\xff\x00\x00\x00\x00\x00\x00\x00\x00\x00\x08' -2361183241434822606848 15
b'\xe7\x00\x00\x00\x00\x00\x00\xe0?' 0.5 9
b'\xf9\x00\x00\x00\x00\x00\x00\xf0?\x00\x00\x00\x00\x00\x00\x00@' (1+2j) 17
b'\xf3\x03\x00\x00\x00abc' b'abc' 8
b'NFTS.i*\x00\x00\x00i\xfb\xff\xff\xffl\x05\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00l\xfb\xff\xff\xff\x00\x00\x00\x00\x00\x00\x00\x00\x00\x08g\x00\x00\x00\x00\x00\x00\xe0?y\x00\x00\x00\x00\x00\x00\xf0?\x00\x00\x00\x00\x00\x00\x00@s\x03\x00\x00\x00abc'
None 1
False 2
True 3
<class 'StopIteration'> 4
Ellipsis 5
42 10
-5 15
1152921504606846976 30
-2361183241434822606848 45
0.5 54
(1+2j) 71
b'abc' 79
`,
    );
  });
  it("rejects truncated or noncanonical records and reads a single value", async () => {
    await check(
      String.raw`import marshal
for x in [b'',b'i',b'l\x01\x00\x00\x00\xff\xff',b'l\x01\x00\x00\x00\0\0',b's\xff\xff\xff\xff',b'i\xff\xff\xff\xffxxx',b'\xd4']:
    try: print(marshal.loads(x))
    except Exception as e: print(type(e).__name__,e)
`,
      String.raw`EOFError EOF read where object expected
EOFError marshal data too short
ValueError bad marshal data (digit out of range in long)
ValueError bad marshal data (unnormalized long data)
ValueError bad marshal data (bytes object size out of range)
-1
True
`,
    );
  });
  it("checks conversion slots without recursively coercing invalid results", async () => {
    await check(
      String.raw`for f in (lambda:bool(1,2), lambda:bool(x=1),lambda:bool.__new__(),lambda:bool.__new__(int), lambda:bool.__new__(0),lambda: bool.__new__(bool,2,3),lambda:bool.__new__(bool,x=1),lambda:int.__new__(bool,0)):
    try: print(f())
    except Exception as e: print(type(e).__name__,e)
class B:
    def __bool__(self): return self
try: bool(B())
except Exception as e: print(type(e).__name__,e)
class L:
    def __len__(self): return -1
for fn in [len,bool]:
    try: print(fn(L()))
    except Exception as e: print(type(e).__name__,e)
class Index:
    def __index__(self): return 3
class A:
    def __len__(self): return Index()
print(len(A()),bool(A()),type(A().__len__()).__name__)
print(bool.__new__(bool), bool.__new__(bool,"a"))
`,
      String.raw`TypeError bool expected at most 1 argument, got 2
TypeError bool() takes no keyword arguments
TypeError bool.__new__(): not enough arguments
TypeError bool.__new__(int): int is not a subtype of bool
TypeError bool.__new__(X): X is not a type object (int)
TypeError bool expected at most 1 argument, got 2
TypeError bool() takes no keyword arguments
TypeError int.__new__(bool) is not safe, use bool.__new__()
TypeError __bool__ should return bool, returned B
ValueError __len__() should return >= 0
ValueError __len__() should return >= 0
3 True Index
False True
`,
    );
  });
  it("warns on inverted booleans and keeps integers quiet", async () => {
    await check(
      String.raw`import warnings
with warnings.catch_warnings(record=True) as seen:
    warnings.simplefilter("always")
    flag = True
    print(~flag, ~1, len(seen), seen[0].category is DeprecationWarning)
`,
      String.raw`-2 -2 1 True
`,
    );
  });
});
