// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python generator expressions on %s", (backend) => {
  function compile(text: string) {
    return compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  }
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }
  it("exposes code, frame, name, running and suspended flags", async () => {
    await check(
      `import types
g = (g.gi_running for i in range(2))
print(g.__name__,g.__qualname__,g.gi_code.co_name,g.gi_code.co_argcount)
print(g.gi_frame.f_code is g.gi_code, g.gi_suspended, g.gi_running, type(g.gi_running).__name__)
print(iter(g) is g, type(g) is types.GeneratorType, g.__next__.__doc__)
print(next(g), g.gi_suspended, g.gi_running, g.gi_yieldfrom)
print(g.send(32), g.gi_suspended)
print(g.close(),g.gi_frame,g.gi_suspended,next(g,7))
def f():
    return (x for x in range(1))
print(f().__qualname__)
print(repr(g).split(" at ")[0])
`,
      "<genexpr> <genexpr> <genexpr> 1\nTrue False False bool\nTrue True Implement next(self).\nTrue True False None\nTrue True\nNone None False 7\nf.<locals>.<genexpr>\n<generator object <genexpr>\n",
    );
  });
  it("closes after errors, rejects recursion and chains StopIteration", async () => {
    await check(
      `g=(next(g) for i in range(3))
try: next(g)
except ValueError as exc: print(exc)
print(next(g,'done'))
g=(10//i for i in (5,0,2))
print(next(g))
try: next(g)
except ZeroDivisionError as exc: print(exc)
print(next(g,'done'))
g=(next(iter(())) for i in [1])
try: next(g)
except RuntimeError as exc: print(exc,type(exc.__cause__).__name__)
print(next(g,'done'))
`,
      "generator already executing\ndone\n2\ndivision by zero\ndone\ngenerator raised StopIteration StopIteration\ndone\n",
    );
  });
  it("preserves lifecycle and re-entry checks during bulk collection", async () => {
    await check(
      `g=(g.gi_running for i in range(3))
print(list(g),g.gi_frame,next(g,None))
g=(next(g) for i in range(3))
try: list(g)
except ValueError as exc: print(exc)
print(next(g,None))
g=(n for n in range(5))
print(next(g),list(g),list(g))
g=(i for i in range(3))
g.close()
print(list(g))
`,
      "[True, True, True] None None\ngenerator already executing\nNone\n0 [1, 2, 3, 4] []\n[]\n",
    );
  });
  it("accepts generator weak references and proxy iteration", async () => {
    await check(
      `import weakref
g=(i*i for i in range(4))
w=weakref.ref(g)
print(w() is g)
p=weakref.proxy(g)
print(next(p),list(p),w() is g)
`,
      "True\n0 [1, 4, 9] True\n",
    );
  });
  it("reuses temporary tuples only under non-retaining consumers", async () => {
    await check(
      `items=list(map(id,((i,i) for i in range(10))))
print(len(set(items)))
pairs=list((i,i) for i in range(4))
print(pairs,len(set(map(id,pairs))))
print(len(set(map(id,(i for i in pairs)))))
`,
      "1\n[(0, 0), (1, 1), (2, 2), (3, 3)] 4\n4\n",
    );
  });
  it("matches Python 3.14 division errors across integers, floats and wide values", async () => {
    await check(
      `for x in [3,0,-1,2**90,3.0]:
    for y in [0,0.0]:
        try: print(x//y)
        except ZeroDivisionError as e: print(e)
        try: print(x%y)
        except ZeroDivisionError as e: print(e)
        try: print(x/y)
        except ZeroDivisionError as e: print(e)
`,
      "division by zero\n".repeat(30),
    );
  });
  it("caches weak proxies independently and expires them on release", async () => {
    await check(
      `import weakref
g=(i for i in range(2))
r=weakref.ref(g)
p=weakref.proxy(g)
print(weakref.getweakrefcount(g), p is weakref.proxy(g), p is r)
print(type(p).__name__,p.__name__,next(p),p.gi_suspended)
print(list(p))
del g
print(r())
try: iter(p)
except ReferenceError as e: print(e)
`,
      "2 True False\nProxyType <genexpr> 0 True\n[1]\nNone\nweakly-referenced object no longer exists\n",
    );
  });
  it("distinguishes captured names from the outer iterator and loop locals", async () => {
    await check(
      `def make(seq):
    n=2
    g=(i*n for i in seq if i)
    n=5
    return g
g=make([0,2,3])
print(g.gi_code.co_freevars, g.gi_code.co_varnames, g.gi_code.co_flags)
print(next(g),g.gi_frame.f_locals['i'])
print(list(g))
`,
      "('n',) ('.0', 'i') 51\n10 2\n[15]\n",
    );
  });
  it("shares the generator type, directory and send and throw protocol", async () => {
    await check(
      `import types
g=(x for x in range(2))
print(type(g), isinstance(g,types.GeneratorType), type(g).__module__)
def f(): yield 1
print(type(f()) is type(g), isinstance(f(), types.GeneratorType))
print(sorted(name for name in dir(g) if name.startswith('gi_')))
try: g.send(1)
except TypeError as e: print(e)
print(g.send(None), next(g))
try: g.throw(KeyError("x"))
except KeyError as e: print(e)
print(g.close(),g.gi_frame,next(g,"finished"))
`,
      "<class 'generator'> True builtins\nTrue True\n['gi_code', 'gi_frame', 'gi_running', 'gi_suspended', 'gi_yieldfrom']\ncan't send non-None value to a just-started generator\n0 1\n'x'\nNone None finished\n",
    );
  });
  it("acquires the first iterator eagerly and defers the inner loops", async () => {
    await check(
      `class Source:
    def __iter__(self):
        print('acquired')
        return iter((1,2))
n=2
g=((i,j) for i in Source() if i for j in range(n) if i+j>1)
n=3
print(next(g))
print(list(g))
g=(x for x in range(3))
print(list(g),list(g))
`,
      "acquired\n(1, 1)\n[(1, 2), (2, 0), (2, 1), (2, 2)]\n[0, 1, 2] []\n",
    );
  });
  it("calls weak proxy callbacks for suspended generators and forwards calls", async () => {
    await check(
      `import weakref
events=[]
def notify(obj): events.append(obj is p)
g=(x for x in range(2))
p=weakref.proxy(g,notify)
print(next(p))
del g
print(events)
def inc(n): return n+1
proxy=weakref.proxy(inc)
print(proxy(3),type(proxy).__name__)
`,
      "0\n[True]\n4 CallableProxyType\n",
    );
  });
});
