// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the embedded CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python call expansion on %s", (backend) => {
  async function check(text: string, output: string) {
    const program = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(program)).toMatchObject({ output, error: undefined });
  }
  it("defers only a sole star until after mapping expansion", async () => {
    await check(
      `def f(*args, **kw): print(args, kw)
class Seq:
    def __iter__(self):
        print('iter')
        return iter((2,3))
class Map:
    def keys(self):
        print('keys')
        return ['x']
    def __getitem__(self,k):
        print('read',k)
        return 4
f(*Seq(), **Map())
f(1, *Seq(), **Map())
try: f(x=1, **Map())
except TypeError as e: print(e)
try: f(*3, **Map())
except TypeError as e: print(e)
try: f(*3, **[])
except TypeError as e: print(e)
try: f(*3, **{2:3})
except TypeError as e: print(e)
`,
      "keys\nread x\niter\n(2, 3) {'x': 4}\niter\nkeys\nread x\n(1, 2, 3) {'x': 4}\nkeys\n__main__.f() got multiple values for keyword argument 'x'\nkeys\nread x\n__main__.f() argument after * must be an iterable, not int\n__main__.f() argument after ** must be a mapping, not list\n__main__.f() argument after * must be an iterable, not int\n",
    );
  });
  it("evaluates a whole keyword group before checking conflicts and tests keys before fetching values", async () => {
    await check(
      `def f(**kw): print(kw)
def record(a):
    print('value',a)
    return a
try: f(**{'x':1},x=record(2),y=record(3),**{'z':4})
except TypeError as e: print(e)
class L:
    def keys(self): return ['a','b','a']
    def __getitem__(self,k): print('get',k); return 5
try: f(**L())
except TypeError as e: print(e)
class K(str):
    def __eq__(self, other): return other == 'b'
    def __hash__(self): return hash('b')
def g(*,b): print(b)
g(**{K('a'):9})
`,
      "value 2\nvalue 3\n__main__.f() got multiple values for keyword argument 'x'\nget a\nget b\n__main__.f() got multiple values for keyword argument 'a'\n9\n",
    );
  });
  it("retains original keys through equality callbacks that delete the source dictionary entries", async () => {
    await check(
      `class Name(str):
    def __eq__(self, other):
        print('compare',str(self),other)
        x.pop(self,None)
        return str.__eq__(self, other)
    def __hash__(self):
        return str.__hash__(self)
a=Name("a")
b=Name("b")
x={a:1, b:2}
def test(a,b): print(a,b)
test(**x)
print(len(x))
def other(**kw): print(next(iter(kw)) is a,kw[a])
other(**{a:3})
`,
      "compare a a\ncompare b a\ncompare b b\n1 2\n0\nTrue 3\n",
    );
  });
  it("distinguishes missing protocols from errors raised inside user methods", async () => {
    await check(
      `def f(*args,**kw): pass
class Broken:
    def __iter__(self): raise TypeError("own")
    def keys(self): raise TypeError("mapping")
for x in [None,42,Broken()]:
    try: f(*x)
    except TypeError as e: print(e)
    try: f(1,*x)
    except TypeError as e: print(e)
    try: f(**x)
    except TypeError as e: print(e)
    try: print({**x})
    except TypeError as e: print(e)
try: None(*42)
except TypeError as e: print(e)
`,
      "__main__.f() argument after * must be an iterable, not NoneType\nValue after * must be an iterable, not NoneType\n__main__.f() argument after ** must be a mapping, not NoneType\n'NoneType' object is not a mapping\n__main__.f() argument after * must be an iterable, not int\nValue after * must be an iterable, not int\n__main__.f() argument after ** must be a mapping, not int\n'int' object is not a mapping\nown\nown\nmapping\nmapping\nNone argument after * must be an iterable, not int\n",
    );
  });
  it("counts explicit keyword-only arguments and displays nested interactive expressions", async () => {
    await check(
      `def f(a=1,*,x=1,y=4): pass
try: f(1,2,x=3,y=4)
except TypeError as e: print(e)
try: f(1,2)
except TypeError as e: print(e)
exec(compile("if True:\\n    41+1\\n    None\\n","<stdin>","single"))
class Seq:
    def __getitem__(self, k):
        return [9,8][k]
print(*Seq())
`,
      "f() takes from 0 to 1 positional arguments but 2 positional arguments (and 2 keyword-only arguments) were given\nf() takes from 0 to 1 positional arguments but 2 were given\n42\n9 8\n",
    );
  });
  it("keeps set update errors distinct from list and tuple expansion", async () => {
    await check(
      `class C: pass
for v in [1, C()]:
    try: print({*v})
    except TypeError as e: print(e)
    try: print([*v])
    except TypeError as e: print(e)
    try: print((*v,))
    except TypeError as e: print(e)
    try: print((0,*v))
    except TypeError as e: print(e)
`,
      "'int' object is not iterable\nValue after * must be an iterable, not int\nValue after * must be an iterable, not int\nValue after * must be an iterable, not int\n'C' object is not iterable\nValue after * must be an iterable, not C\nValue after * must be an iterable, not C\nValue after * must be an iterable, not C\n",
    );
  });
  it("validates id after argument unpacking", async () => {
    await check(
      `for args, kw in [((),{}),((1,2),{}),((),{"obj":3}),((1,),{"foo":1}),((2,3),{"bad":0})]:
    try: id(*args,**kw)
    except TypeError as e: print(e)
`,
      "id() takes exactly one argument (0 given)\nid() takes exactly one argument (2 given)\nid() takes no keyword arguments\nid() takes no keyword arguments\nid() takes no keyword arguments\n",
    );
  });
});
