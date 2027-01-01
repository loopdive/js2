// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python enumeration and reversal on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("preserves subclass, source and arbitrary precision index through all pickle protocols", async () => {
    await check(
      String.raw`import pickle
class Index:
    def __index__(self): return 2**80
class E(enumerate): pass
for cls in (enumerate, E):
    it = cls(iterable="abc", start=Index())
    print(type(it) is cls, iter(it) is it, next(it))
    make, (source, index) = it.__reduce__()
    print(make is cls, source is it.__reduce__()[1][0], index)
    for protocol in range(6):
        copy = pickle.loads(pickle.dumps(it, protocol))
        assert type(copy) is cls and list(copy) == [(2**80+1, "b"), (2**80+2, "c")]
    print(list(it))
`,
      "True True (1208925819614629174706176, 'a')\nTrue True 1208925819614629174706177\n[(1208925819614629174706177, 'b'), (1208925819614629174706178, 'c')]\nTrue True (1208925819614629174706176, 'a')\nTrue True 1208925819614629174706177\n[(1208925819614629174706177, 'b'), (1208925819614629174706178, 'c')]\n",
    );
  });
  it("reuses only borrowed results and keeps escaped tuples stable", async () => {
    await check(
      String.raw`import gc
pairs = list(enumerate("abc"))
print(pairs, len(set(map(id, pairs))))
print(len(set(map(id, enumerate("abc")))))
print(list(map(lambda x: x, enumerate("abc"))))
it = enumerate([0, []])
first = next(it)
gc.collect()
second = next(it)
print(first, second, first is second, gc.is_tracked(first), gc.is_tracked(second))
`,
      "[(0, 'a'), (1, 'b'), (2, 'c')] 3\n1\n[(0, 'a'), (1, 'b'), (2, 'c')]\n(0, 0) (1, []) False False True\n",
    );
  });
  it("reads live indices, supports dictionary views and releases failing sequences", async () => {
    await check(
      String.raw`class S:
    def __len__(self): return 3
    def __getitem__(self, i):
        if i == 1: raise RuntimeError("once")
        return i
it = reversed(S())
print(next(it), it.__length_hint__())
try: next(it)
except RuntimeError as err: print(err, next(it, None))
a = [1, 2, 3]
it = reversed(a)
a[2] = 4
print(next(it), it.__reduce__()[2], it.__length_hint__())
it.__setstate__(0)
print(list(it), list(reversed("a😀c")))
d = {"a": 1, "b": 2}
print(list(reversed(d)), list(reversed(d.items())), list(reversed(d.values())))
`,
      "2 2\nonce None\n4 1 2\n[1] ['c', '😀', 'a']\n['b', 'a'] [('b', 2), ('a', 1)] [2, 1]\n",
    );
  });
  it("distinguishes Python references from undo records and collects a cycle once", async () => {
    await check(
      String.raw`import sys, gc
v = object()
print(sys.getrefcount(v))
a = [v, v]
print(sys.getrefcount(v))
del a
print(sys.getrefcount(v))
cycle = []
cycle.append(cycle)
gc.collect()
del cycle
print(gc.collect(), gc.collect())
`,
      "2\n4\n2\n1 0\n",
    );
  });
});
