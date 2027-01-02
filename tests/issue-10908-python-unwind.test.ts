// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { Heap } from "../packages/frontend-python/src/staged/heap.js";
import { DictCells, str } from "../packages/frontend-python/src/staged/values.js";

it("restores keys, values and order across nested deletion and permutation marks", () => {
  const heap = new Heap();
  const cells = new DictCells(["", "a", "b", "c"].map((k) => [k, str(k)] as const));
  const original = [...cells];
  const start = heap.mark();
  heap.delete(cells, "");
  expect(heap.hasOrderOf(cells, start)).toBe(false);
  heap.delete(cells, "b");
  heap.set(cells, "", str("again"));
  const middle = heap.mark();
  heap.set(cells, "c", str("changed"));
  expect(heap.hasOrderOf(cells, middle)).toBe(true);
  heap.reorder(cells, ["", "c", "a"]);
  heap.delete(cells, "a");
  heap.delete(cells, "c");
  heap.set(cells, "b", str("new"));
  heap.undoTo(middle);
  expect([...cells]).toEqual([
    ["a", str("a")],
    ["c", str("c")],
    ["", str("again")],
  ]);
  heap.undoTo(start);
  expect([...cells]).toEqual(original);
});

describe.each(["linear", "wasmgc"] as const)("Python exception unwinding on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("keeps the original call chain when a suspended handler raises again", async () => {
    await check(
      `def fail():
    raise ValueError()
async def main():
    try:
        try:
            fail()
        except ValueError as exc:
            raise exc
    except ValueError as exc:
        tb = exc.__traceback__
        while tb:
            print(tb.tb_frame.f_code.co_name, tb.tb_lineno)
            tb = tb.tb_next
try:
    main().send(None)
except StopIteration:
    pass
`,
      "main 8\nmain 6\nfail 2\n",
    );
  });
  it("retains an explicitly cleared context on generator exit", async () => {
    await check(
      `class Exit:
    def __enter__(self): pass
    def __exit__(self, *exc):
        try: raise LookupError("cleanup")
        finally:
            import sys
            sys.exception().__context__ = None
def gen():
    with Exit():
        yield 1
g = gen()
print(next(g))
try: g.throw(ValueError())
except LookupError as exc: print(exc.__context__ is None)
`,
      "1\nTrue\n",
    );
  });
  it("links a lazy builtin exception during cleanup", async () => {
    await check(
      `class Exit:
    def __enter__(self): pass
    def __exit__(self, *exc): {}["miss"]
def it():
    with Exit():
        yield 1
g = it()
next(g)
try: g.throw(ValueError())
except KeyError as exc: print(type(exc.__context__).__name__)
`,
      "ValueError\n",
    );
  });
  it("copies wrapper metadata and masks inherited docs", async () => {
    await check(
      `from functools import wraps, update_wrapper
class Base:
    "parent"
class Child(Base):
    pass
print(Base().__doc__, Child().__doc__)
def f(x):
    "original"
    return x
f.foo = "bar"
f.__wrapped__ = 17
@wraps(f)
def wrapped(x):
    return f(x)
print(wrapped.__name__, wrapped.__doc__, wrapped.foo, wrapped.__wrapped__ is f)
def other():
    "other"
update_wrapper(other, f, assigned=("__doc__",), updated=())
print(other.__name__, other.__doc__, hasattr(other, "foo"), other.__wrapped__ is f)
`,
      "parent None\nf original bar True\nother original False True\n",
    );
  });
  it("uses the globals at definition time for a function's module", async () => {
    await check(
      `ns = {}
exec("def f(): pass", ns)
print(ns["f"].__module__)
ns["__name__"] = "first"
exec("def g(): pass", ns)
ns["__name__"] = "second"
print(ns["g"].__module__)
`,
      "None\nfirst\n",
    );
  });
});
