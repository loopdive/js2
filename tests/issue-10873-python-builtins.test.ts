// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Live Python builtins on %s", (backend) => {
  function compile(text: string) {
    return compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  }
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }
  it("uses CPython factory lookup order for live cursors and snapshots", async () => {
    await check(
      `import builtins
ns = vars(builtins)
def check(name, it):
    saved = ns.pop(name)
    class Key:
        def __hash__(self): return hash(name)
        def __eq__(self, other):
            list(it)
            return name == other
    ns[Key()] = saved
    try:
        reduced = it.__reduce__()
        print(reduced[0] is saved, reduced[1:], next(it, None))
    finally:
        del ns[name]
        ns[name] = saved
check("iter", iter("abc"))
check("iter", iter(tuple[str]))
check("reversed", reversed([1, 2]))
check("iter", iter(range(3)))
check("iter", iter(range(10**22,10**22 + 3)))
check("iter", iter({"first": 1, "second": 2}))
check("iter", iter({3}))
`,
      "True (('',),) None\nTrue (((),),) None\nTrue (([],),) None\nTrue ((range(0, 3),), None) None\nTrue ((range(10000000000000000000000, 10000000000000000000003),), None) None\nTrue ((['first', 'second'],),) None\nTrue (([3],),) None\n",
    );
  });
  it("shares module, function and global lookup through deletion and restoration", async () => {
    await check(
      `import builtins
ns = builtins.__dict__
def use(x): return len(x)
print(ns is use.__builtins__, ns is vars(builtins))
old = len
ns['len'] = lambda x: 41
print(use([]), builtins.len([]), old([1, 2]))
del ns['len']
try: use([])
except NameError: print('deleted')
print(hasattr(builtins, 'len'))
builtins.len = old
print(use("abc"))
builtins.other_name = 6
print(other_name)
del builtins.other_name
print(getattr(builtins, 'other_name', None))
`,
      "True True\n41 41 2\ndeleted\nFalse\n3\n6\nNone\n",
    );
  });
  it("publishes the module at startup and its dictionary in eval", async () => {
    await check(
      `import builtins
print(type(__builtins__).__name__, __builtins__ is builtins)
print(globals()["__builtins__"] is builtins)
print(builtins.__dict__["False"], builtins.__dict__["True"], builtins.__dict__["None"])
print("__debug__" in builtins.__dict__, builtins.__debug__)
print(eval("__builtins__ is expected", {"expected": builtins.__dict__}))
`,
      "module True\nTrue\nFalse True None\nTrue True\nTrue\n",
    );
  });
  it("looks up iterator factories in the calling frame", async () => {
    await check(
      `import builtins
old = iter
it = iter([1,2])
def my_iter(x): return old(x)
ns = {"__builtins__": {"iter": my_iter}, "it": it}
print(eval("it.__reduce__()[0]", ns) is my_iter)
print(it.__reduce__()[0] is old)
print(eval("len('abc')", {"__builtins__": {"len": lambda x: 10}}))
`,
      "True\nTrue\n10\n",
    );
  });
  it("observes a factory replacement and a missing factory", async () => {
    await check(
      `import builtins
ns = builtins.__dict__
saved = iter
a = iter("ab")
b = iter([1,2])
def replacement(x): return x
ns["iter"] = replacement
print(a.__reduce__()[0] is replacement, b.__reduce__()[0] is replacement)
del ns["iter"]
try: a.__reduce__()
except AttributeError as e: print(e.args)
ns["iter"] = saved
print(a.__reduce__()[0] is saved, list(b))
`,
      "True True\n('iter',)\nTrue [1, 2]\n",
    );
  });
  it("keeps independent forward and reverse list constructors", async () => {
    await check(
      `import builtins
a, b = iter([1, 2]), reversed([1, 2])
ri, rr = iter, reversed
builtins.iter = reversed
builtins.reversed = tuple
print(a.__reduce__()[0] is rr, b.__reduce__()[0] is tuple)
print(a.__reduce__()[2], b.__reduce__()[2])
builtins.iter, builtins.reversed = ri, rr
print(list(a), list(b))
`,
      "True True\n0 1\n[1, 2] [2, 1]\n",
    );
  });
  it("releases a generic alias on the first successful next", async () => {
    await check(
      `import builtins
alias = tuple[int]
it = iter(alias)
print(it.__reduce__() == (iter, (alias,)))
next(it)
print(it.__reduce__() == (iter, ((),)), next(it, None))
it = iter(tuple[str])
print(it.__reduce_ex__(4) == (iter, (tuple[str],)))
`,
      "True\nTrue None\nTrue\n",
    );
  });
  it("uses the implicit receiver only for the original super", async () => {
    await check(
      `import builtins
class A:
    def go(self): return 42
class B(A):
    def go(self): return super().go()
class Fake:
    def go(self): return 17
saved = super
print(B().go())
builtins.super = Fake
print(B().go())
builtins.super = saved
print(B().go())
`,
      "42\n17\n42\n",
    );
  });
});
