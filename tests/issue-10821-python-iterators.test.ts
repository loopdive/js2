// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python iterator state on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("keeps the callable alive across a recoverable error and pickles its live position", async () => {
    await check(
      String.raw`import pickle
class Counter:
    def __init__(self): self.i = 0
    def __call__(self):
        self.i += 1
        if self.i == 1: raise RuntimeError("once")
        return self.i

fn = Counter()
it = iter(fn, 4)
try: next(it)
except RuntimeError as err: print(err)
print(type(it).__name__, iter(it) is it, it.__reduce__()[1] == (fn, 4))
print(next(it), list(pickle.loads(pickle.dumps(it))), list(it), next(it, None), fn.i)
print(it.__reduce__()[1])
try: iter(1, 2)
except TypeError as err: print(err)
`,
      "once\ncallable_iterator True True\n2 [3] [3] None 4\n((),)\niter(v, w): v must be callable\n",
    );
  });
  it("observes recursive exhaustion, sentinel comparison order and sticky StopIteration", async () => {
    await check(
      String.raw`def consume():
    if consume.busy: return 0
    consume.busy = True
    list(it)
    return 7

consume.busy = False
it = iter(consume, 0)
print(next(it, None), list(it))

class Stop:
    def __eq__(self, value):
        print("compare", value)
        return value == 4

items = iter([1, 4, 8])
print(list(iter(items.__next__, Stop())), next(items))

calls = []
def done():
    calls.append(0)
    raise StopIteration
it = iter(done, 1)
print(next(it, None), next(it, None), len(calls))
`,
      "None []\ncompare 1\ncompare 4\n[1] 8\nNone None 1\n",
    );
  });
  it("restores sequence offsets and raises repeatedly at the WASI index limit", async () => {
    await check(
      String.raw`import sys
class Count:
    def __getitem__(self, index): return index

it = iter(Count())
it.__setstate__(-42)
print(next(it), next(it), it.__length_hint__())
it.__setstate__(sys.maxsize - 2)
print(next(it), next(it))
for i in range(2):
    try: next(it)
    except OverflowError as e: print(e)

for source in ([1, 2], (1, 2), "🐠x", b"ab", bytearray(b"ab"), range(2)):
    it = iter(source)
    it.__setstate__(1)
    print(it.__length_hint__(), next(it), list(it))
    it.__setstate__(0)
    print(next(it, None))
`,
      "0 1 NotImplemented\n2147483645 2147483646\niter index too large\niter index too large\n1 2 []\nNone\n1 2 []\nNone\n1 x []\nNone\n1 98 []\nNone\n1 98 []\nNone\n1 1 []\nNone\n",
    );
  });
  it("queries user length hints in CPython order and keeps reverse bounds stable", async () => {
    await check(
      String.raw`from operator import length_hint
class Data:
    def __iter__(self):
        print("iter")
        return iter((1, 2))
    def __len__(self): raise TypeError
    def __length_hint__(self):
        print("hint")
        raise RuntimeError("size")

for fn in (list, tuple, [].extend, bytearray().extend):
    try: fn(Data())
    except RuntimeError as e: print(e)

seq = [1, 2, 3]
a, b = iter(seq), reversed(seq)
seq.append(4)
print(length_hint(a), length_hint(b), next(b))
del seq[1:]
print(length_hint(b), list(b))
seq.append(5)
print(length_hint(b), list(a))
`,
      "iter\nhint\nsize\niter\niter\nhint\nsize\niter\nhint\nsize\n4 3 3\n0 []\n0 [1, 5]\n",
    );
  });
  it("uses identity before equality and raises TypeError for noncontainers", async () => {
    await check(
      String.raw`from operator import countOf, indexOf
print(countOf("122325", "2"), indexOf(["ab"], "".join(("a", "b"))))
class Marker:
    def __eq__(self, x):
        print("equality")
        return x == 2

m = Marker()
print(countOf([m, 2, 3], m))
for value in (1, map, None):
    try: print(1 in value)
    except TypeError as e: print(e)
`,
      "3 0\nequality\nequality\n2\nargument of type 'int' is not a container or iterable\nargument of type 'type' is not a container or iterable\nargument of type 'NoneType' is not a container or iterable\n",
    );
  });
  it("keeps a failed dictionary cursor invalid and preserves calls with side effects", async () => {
    await check(
      String.raw`from operator import length_hint
d = {1: "A", 2: "B"}
it = iter(d)
print(next(it), length_hint(it))
d[3] = "C"
for n in range(2):
    try: print(next(it))
    except RuntimeError as err: print(err, length_hint(it))
    if n == 0: del d[3]

class Hint:
    def __iter__(self): return iter((1,))
    def __length_hint__(self): return -1
try: list(Hint())
except ValueError as err: print(err)

events = []
def side_effect():
    events.append(1)
    return 0
a = 1
print(a is side_effect() or a == side_effect(), events)
`,
      "1 1\ndictionary changed size during iteration 0\ndictionary changed size during iteration 0\n__length_hint__() should return >= 0\nFalse [1, 1]\n",
    );
  });
  it("pickles remaining dictionary entries and set items without consuming them", async () => {
    await check(
      String.raw`import pickle
d = {"red": 1, "blue": 2, "gold": 3}
for seq in (d, d.keys(), d.values(), d.items(), {1, 2, 3}):
    it = iter(seq)
    print(type(it).__name__, next(it), it.__length_hint__())
    d["blue"] = 20
    it2 = pickle.loads(pickle.dumps(it))
    print(type(it2).__name__, list(it2), list(it), it.__length_hint__())
`,
      "dict_keyiterator red 2\nlist_iterator ['blue', 'gold'] ['blue', 'gold'] 0\ndict_keyiterator red 2\nlist_iterator ['blue', 'gold'] ['blue', 'gold'] 0\ndict_valueiterator 1 2\nlist_iterator [20, 3] [20, 3] 0\ndict_itemiterator ('red', 1) 2\nlist_iterator [('blue', 20), ('gold', 3)] [('blue', 20), ('gold', 3)] 0\nset_iterator 1 2\nlist_iterator [2, 3] [2, 3] 0\n",
    );
  });
  it("preserves the shared sequence across all six pickle protocols", async () => {
    await check(
      String.raw`import pickle
class Seq:
    def __init__(self, n): self.n = n
    def __getitem__(self, i):
        if i >= self.n: raise IndexError
        return i

seq = Seq(3)
it = iter(seq)
next(it)
for proto in range(6):
    a, b = pickle.loads(pickle.dumps((it, seq), proto))
    b.n = 5
    print(proto, type(a) is type(it), list(a))
`,
      "0 True [1, 2, 3, 4]\n1 True [1, 2, 3, 4]\n2 True [1, 2, 3, 4]\n3 True [1, 2, 3, 4]\n4 True [1, 2, 3, 4]\n5 True [1, 2, 3, 4]\n",
    );
  });
  it("restores forward and reversed ranges from their remaining bounds", async () => {
    await check(
      String.raw`import pickle
for source in (range(8, -5, -3), reversed(range(1, 12, 3))):
    it = iter(source)
    print(next(it), it.__length_hint__())
    it.__setstate__(1)
    print(list(pickle.loads(pickle.dumps(it))), list(it))
    print(list(pickle.loads(pickle.dumps(it))))
`,
      "8 4\n[2, -1, -4] [2, -1, -4]\n[]\n10 3\n[4, 1] [4, 1]\n[]\n",
    );
  });
});
