// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { PYTHON_IMPORTS, runPythonInstance } from "../src/runtime/python-run.js";
import { EMBEDDER_CLOCK } from "../src/shared/contracts/host-time.js";
import { nativeProgram } from "./native-helpers.js";

describe.each(["linear", "wasmgc"] as const)("#10379 staged frozenset on %s", (backend) => {
  async function check(text: string, expected: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    const result = await runPython(binary);
    expect(result.error).toBeUndefined();
    expect(result.output).toBe(expected);
  }

  it("imports the original keyword predicates without an interpreter", async () => {
    await check(
      `import keyword
from keyword import iskeyword, issoftkeyword
print(len(keyword.kwlist), len(keyword.softkwlist))
print(all(map(iskeyword, keyword.kwlist)), all(map(issoftkeyword, keyword.softkwlist)))
print(iskeyword("True"), iskeyword("TRUE"), iskeyword(None))
print(iskeyword("async"), issoftkeyword("async"), issoftkeyword("match"), iskeyword("match"))
keyword.kwlist.append("eggs")
keyword.softkwlist = ["spam"]
print(iskeyword("eggs"), issoftkeyword("spam"), issoftkeyword("_"))`,
      "35 4\nTrue True\nTrue False False\nTrue False True False\nFalse False True\n",
    );
  });

  it("uses frozen abstract methods as keys alongside the keyword predicates", async () => {
    await check(
      `from abc import ABC, abstractmethod
from keyword import iskeyword

class Base(ABC):
    @abstractmethod
    def run(self):
        pass

methods = Base.__abstractmethods__
contains = methods.__contains__
print(contains("run"), contains("while"), iskeyword("while"))
print({methods: "base"}[frozenset(["run"])])
try:
    Base()
except TypeError:
    print("abstract")

class Ready(Base):
    def run(self):
        return "ready"

print(Ready().run(), len(Ready.__abstractmethods__))`,
      "True False True\nbase\nabstract\nready 0\n",
    );
  });

  it("preserves identity and separates mutable and immutable methods", async () => {
    await check(
      `source = {1, 2}
probe = source.__contains__
f = frozenset(source)
source.add(3)
print(probe(3), f.__contains__(3), f.__contains__.__self__ is f)
print(type(f) is frozenset, isinstance(f, frozenset), isinstance(f, set))
print(f.copy() is f, frozenset(f) is f, set(f) == f)
print(frozenset(), bool(frozenset()), bool(f), list(f), repr(f))
print(hasattr(f, "add"), hasattr(f, "discard"), hasattr(f, "remove"), hasattr(f, "clear"))
try:
    f.clear()
except AttributeError:
    print("immutable")`,
      "True False True\nTrue True False\nTrue True True\nfrozenset() False True [1, 2] frozenset({1, 2})\nFalse False False False\nimmutable\n",
    );
  });

  it("compares frozen keys independently of order and accepts mutable probes only in sets", async () => {
    await check(
      `a = frozenset(["a", "b", "a"])
b = frozenset(["b", "a"])
print(a == b, a == {"a", "b"}, len({a, b}))
print({a: "yes"}[b], {frozenset([1]): "number"}[frozenset([True])])
print(frozenset([b]) in {frozenset([a])})
items = {a}
print({"b", "a"} in items, set() in frozenset(items))
items.remove({"b", "a"})
print(len(items))
try:
    print({"a"} in {a: 1})
except TypeError:
    print("unhashable")
try:
    frozenset([[]])
except TypeError:
    print("bad element")`,
      "True True 1\nyes number\nTrue\nTrue False\n0\nunhashable\nbad element\n",
    );
  });

  it("keeps key boundaries intact in nested frozen sets", async () => {
    await check(
      `a = frozenset(["a", "bc"])
b = frozenset(["ab", "c"])
for i in range(32):
    a = frozenset([(a,)])
    b = frozenset([(b,)])
print(len({a, b}), a != b, a in {a, b})`,
      "2 True True\n",
    );
  });

  it("consumes input only up to the first unhashable value", async () => {
    await check(
      `for make in (frozenset, set):
    source = iter([1, [], 7])
    try:
        make(source)
    except TypeError:
        print(next(source, 0))`,
      "7\n7\n",
    );
  });

  it("uses iteration order for equal sort keys and identity for NaN keys and bound methods", async () => {
    await check(
      `f = frozenset([2, 1])
print(list(f), min(f, key=lambda x: 0), max(f, key=lambda x: 0), sorted(f, key=lambda x: 0))
print(sorted(frozenset([200, 100]), key=None))
print(f.__contains__ == f.__contains__, f.__contains__ == frozenset(f.copy()).__contains__)
print(f.__contains__ == frozenset([2, 1]).__contains__)
a, b = float("nan"), float("nan")
print(a in frozenset([a]), b in frozenset([a]), len(frozenset([a, b])))`,
      "[1, 2] 1 1 [1, 2]\n[100, 200]\nTrue True\nFalse\nTrue False 2\n",
    );
  });

  it("uses the same binary for different keys supplied at run time", async () => {
    const text = `import time
from keyword import iskeyword, issoftkeyword
i = int(time.time())
name = ["match", "while", "foo"][i]
print(iskeyword(name), issoftkeyword(name))
print(frozenset([2, 4]).__contains__(i + 2), i in frozenset([1, 2]))`;
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    const module = new WebAssembly.Module(binary as BufferSource);
    for (const [i, output] of [
      "False True\nTrue False\n",
      "True False\nFalse True\n",
      "False False\nTrue True\n",
    ].entries()) {
      const instance = new WebAssembly.Instance(module, {
        env: { ...PYTHON_IMPORTS.env, [EMBEDDER_CLOCK.name]: () => i * 1000 },
      });
      expect(await runPythonInstance(instance)).toMatchObject({ error: undefined, output });
    }
  });
});

it("runs the bundled keyword predicates in a native AOT program", () => {
  const text = `from keyword import iskeyword, issoftkeyword
for word in ["await", "match", "MATCH", "_"]:
    print(word, iskeyword(word), issoftkeyword(word))`;
  const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend: "linear" });
  const program = nativeProgram(binary, {}, PYTHON_MAIN);
  try {
    const { status, stdout, stderr } = program.run();
    expect([status, stdout.toString(), stderr]).toEqual([
      0,
      "await True False\nmatch False True\nMATCH False False\n_ False True\n",
      "",
    ]);
  } finally {
    program.remove();
  }
});
