// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python finalizers on %s", (backend) => {
  function compile(text: string) {
    return compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  }
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }
  it("waits for aliases and releases the failed unpack in reverse order", async () => {
    await check(
      `events = []
class C:
    def __init__(self, value): self.value = value
    def __del__(self): events.append(self.value)
a = b = C(1)
del a
print(events)
del b
print(events)
items = [C(2), C(3), C(4)]
try:
    x, y = iter(items)
except ValueError: pass
del items
print(events)
`,
      "[]\n[1]\n[1, 4, 3, 2]\n",
    );
  });
  it("notifies weak references only after the resurrected instance dies", async () => {
    await check(
      `from weakref import ref
live = []
events = []
class A:
    def __del__(self):
        events.append("del")
        live.append(self)
x = A()
r = ref(x, lambda ref: events.append("weak"))
del x
print(events, r() is live[0])
live.clear()
print(events, r())
`,
      "['del'] True\n['del', 'weak'] None\n",
    );
  });
  it("allows reentrant next on an exhausted sequence iterator", async () => {
    await check(
      `def wrapper():
    done = []
    class S:
        def __getitem__(self, index): raise IndexError
        def __del__(self):
            done.append(next(it, "done"))
    it = iter(S())
    print(done)
    print(next(it, None))
    print(done)
wrapper()
`,
      "[]\nNone\n['done']\n",
    );
  });
  it("keeps generator arguments up to exhaustion", async () => {
    await check(
      `class Item:
    def __del__(self): print("gone")
def hold(x):
    try:
        yield
    finally:
        pass
a = Item()
it = hold(a)
del a
print("start")
next(it)
print("held")
next(it, None)
print("end")
`,
      "start\nheld\ngone\nend\n",
    );
  });
  it("reports the failing frame and preserves the enclosing exception", async () => {
    await check(
      `import sys
events = []
def hook(record):
    events.append((record.exc_type.__name__, len(record), type(record).__name__, record.object, record.exc_traceback.tb_frame.f_code.co_name))
sys.unraisablehook = hook
class C:
    def __del__(self):
        try: 1/0
        except ZeroDivisionError: raise
x = C()
try:
    raise LookupError("original")
except LookupError as err:
    del x
    print(sys.exception() is err)
    print(events)
`,
      "True\n[('ZeroDivisionError', 5, 'UnraisableHookArgs', None, '__del__')]\n",
    );
  });
  it("runs registered exit handlers before global finalizers", async () => {
    await check(
      `import atexit
@atexit.register
def bye(): print("bye")
class X:
    def __del__(self): print("del")
x=X()
print("body")
`,
      "body\nbye\ndel\n",
    );
  });
  it("registers container and explicit object allocations once", async () => {
    await check(
      `class C(list):
    def __del__(self): print("released", list(self))
c = C([1, 2])
del c
class X:
    def __new__(cls): return object.__new__(cls)
    def __del__(self): print("del")
x = X()
del x
print("done")
`,
      "released [1, 2]\ndel\ndone\n",
    );
  });
  it("releases an unrelated object while a list iterator is suspended", async () => {
    await check(
      `class X:
    def __del__(self): print("released")
x = X()
def gen():
    for item in [0]:
        yield
it = gen()
next(it)
del x
print("after")
`,
      "released\nafter\n",
    );
  });
  it("keeps the unseen items of a suspended iterator until close", async () => {
    await check(
      `events=[]
class X:
    def __init__(self, value): self.value=value
    def __del__(self): events.append(self.value)
def gen():
    for item in [0,held]:
        yield
x=X("free")
held=X("held")
it=gen()
next(it)
del x, held
print(events)
it.close()
print(events)
`,
      "['free']\n['free', 'held']\n",
    );
  });
  it("refuses a disconnected cycle and a suspended loop with an opaque iterator", () => {
    const make = "class X:\n    def __del__(self): pass\nx=X()\n";
    expect(() => compile(make + "x.link=x\ndel x")).toThrow(/finalizer lifetime/);
    expect(() =>
      compile(
        make +
          `def gen():
    for item in map(str, [0]):
        yield
it = gen()
next(it)
del x
`,
      ),
    ).toThrow(/finalizer lifetime/);
  });
});
