// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python slice protocols on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("uses CPython's slice hash and keeps tuples separate", async () => {
    await check(
      `for s in (slice(5), slice(1,2), slice(-1, None, 2**100), slice('a', 'z', False)):
    print(s, hash(s), s.__hash__(), slice.__hash__(s))
d = {slice(1,2): "slice", (1,2,None): "tuple"}
print(len(d), d[slice(True,2)], d[(True,2,None)])
`,
      `slice(None, 5, None) 21038711 21038711 21038711
slice(1, 2, None) -1060757855 -1060757855 -1060757855
slice(-1, None, 1267650600228229401496703205376) -2098267086 -2098267086 -2098267086
slice('a', 'z', False) 923776345 923776345 923776345
2 slice tuple
`,
    );
  });
  it("preserves callback order and failures", async () => {
    await check(
      `calls = []
class Key:
    def __init__(self,n): self.n=n
    def __hash__(self):
        calls.append(self.n)
        return 2
    def __eq__(self,other): return self.n == other.n
s = slice(Key(1), Key(2), Key(3))
print(hash(s), calls)
d = {s: 23, slice(Key(2), Key(1), Key(3)): 24}
print(d[slice(Key(1), Key(2), Key(3))], len(d))
try: hash(slice([], 0))
except TypeError as e: print(e)
`,
      `-156806639 [1, 2, 3]
23 2
unhashable type: 'list'
`,
    );
  });
  it("round-trips through original copy and pickle protocols", async () => {
    await check(
      `import copy, pickle
a = [1]
s = slice(a, a, [2])
t = copy.deepcopy(s)
print(s, copy.copy(s) is s, s == t, t.start is a, t.start is t.stop)
for p in range(pickle.HIGHEST_PROTOCOL + 1):
    r = pickle.loads(pickle.dumps(s, p))
    print(p, r == s, r is s, r.start is r.stop)
`,
      `slice([1], [1], [2]) True True False True
0 True False True
1 True False True
2 True False True
3 True False True
4 True False True
5 True False True
`,
    );
  });
  it("clears a weak reference only after the last strong path disappears", async () => {
    await check(
      `import weakref
class Obj: pass
o = Obj()
o.back = slice(o)
ref = weakref.ref(o)
keep = o.back
del o
import gc
gc.collect()
print(ref() is keep.stop)
del keep
gc.collect()
print(ref() is None)
gc.collect()
print(ref() is None)
`,
      `True
True
True
`,
    );
  });
  it("checks protocol arguments and supports bound repr", async () => {
    await check(
      `s = slice(2, 6, 2)
print(s.__repr__(), slice.__repr__(s), s.__reduce__())
for fn in [lambda: s.__reduce__(1), lambda: s.__reduce_ex__(),lambda: s.__reduce_ex__("x"), lambda: s.__reduce_ex__(2**100), lambda: slice(start=2, stop=3), lambda: slice(stop=1),lambda: slice(3, step=1)]:
    try: print(fn())
    except Exception as e: print(type(e).__name__, e)
`,
      `slice(2, 6, 2) slice(2, 6, 2) (<class 'slice'>, (2, 6, 2))
TypeError slice.__reduce__() takes no arguments (1 given)
TypeError object.__reduce_ex__() takes exactly one argument (0 given)
TypeError 'str' object cannot be interpreted as an integer
OverflowError Python int too large to convert to C int
TypeError slice() takes no keyword arguments
TypeError slice() takes no keyword arguments
TypeError slice() takes no keyword arguments
`,
    );
  });
});
