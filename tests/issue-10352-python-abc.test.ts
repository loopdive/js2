// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10352. Refresh with python3.14 -I stdlib-abc.py > stdlib-abc.txt in tests/fixtures/python. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { finderFor } from "./dogfood/python-stdlib-imports.js";
import { nativeProgram } from "./native-helpers.js";

const fixture = (ext: string) => readFileSync(new URL("fixtures/python/stdlib-abc." + ext, import.meta.url), "utf8");
const source = { name: "main.py", text: fixture("py") };
const expected = fixture("txt");

describe.each(["wasmgc", "linear"] as const)("CPython abc on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });

  it("uses the original Python metaclass, including the virtual subclass caches", async () => {
    const result = await runPython(build(source.text));
    expect(result.error).toBeUndefined();
    expect(result.output).toBe(expected);
  });

  it("prefers files from the application and supports the unmodified library on the search path", async () => {
    const files = new Map(
      ["abc.py", "_py_abc.py"].map(
        (file) => [file, readFileSync(new URL("../third_party/cpython/Lib/" + file, import.meta.url), "utf8")] as const,
      ),
    );
    const lookup = finderFor(files);
    const loaded: string[] = [];
    const binary = compileEvaluatedPython(
      source,
      (name) => {
        const file = lookup(name);
        if (file) loaded.push(name);
        return file;
      },
      { backend },
    );
    expect(loaded).toEqual(["abc", "_py_abc"]);
    expect(await runPython(binary)).toMatchObject({ output: expected, error: undefined });
    const local = finderFor(new Map([["abc.py", "answer = 42"]]));
    const custom = compileEvaluatedPython({ name: "main.py", text: "import abc\nprint(abc.answer)" }, local, {
      backend,
    });
    expect(await runPython(custom)).toMatchObject({ output: "42\n", error: undefined });
  });

  it("offers a failing allocation to exit handlers in reverse order and preserves the exception", async () => {
    const binary = build(`from abc import ABC, abstractmethod
class Missing(ABC):
    @abstractmethod
    def run(self): pass
seen = []
class Catch:
    def __init__(self, number): self.number = number
    def __enter__(self): return self
    def __exit__(self, kind, value, trace):
        seen.append(value)
        print(self.number, kind is TypeError, isinstance(value, TypeError), trace is not None)
        return self.number == 1
with Catch(1), Catch(2):
    object.__new__(Missing)
print(seen[0] is seen[1])
try:
    with Catch(3):
        Missing()
except TypeError as error:
    print("raised", error is seen[2])
with Catch(4):
    pass`);
    expect(await runPython(binary)).toMatchObject({
      output: "2 True True True\n1 True True True\nTrue\n3 True True True\nraised True\n4 False False False\n",
      error: undefined,
    });
  });

  it("keeps registry changes local to an evaluation and rejects invalid operations", async () => {
    const text = `from abc import ABC, get_cache_token
class Root(ABC): pass
token = get_cache_token()
print(issubclass(int, Root), isinstance(None, Root))
Root.register(int)
print(get_cache_token() != token, issubclass(bool, Root), hasattr(Root.__abstractmethods__, 'add'))
try: Root.__abstractmethods__.add('extra')
except AttributeError: print('immutable')
try: Root.register(3)
except TypeError: print('bad registration')
try:
    class A(ABC, extra=5): pass
except TypeError: print('bad option')`;
    for (let i = 0; i < 2; i++) {
      expect(await runPython(build(text))).toMatchObject({
        output: "False False\nTrue True False\nimmutable\nbad registration\nbad option\n",
        error: undefined,
      });
    }
  });
  it("preserves keyword labels alongside private class, member and argument names", async () => {
    const binary = build(`from abc import ABC, abstractmethod
class Hook:
    def __init_subclass__(cls, **opts):
        print(cls.__name__, opts)
class Owner:
    __value = 7
    class __Reader(Hook, ABC, __option=__value):
        @abstractmethod
        def __private(self): pass
R = Owner._Owner__Reader
print(R.__name__, sorted(R.__abstractmethods__))`);
    expect(await runPython(binary)).toMatchObject({
      output: "__Reader {'__option': 7}\n__Reader ['_Reader__private']\n",
      error: undefined,
    });
  });

  it("uses the immutable set of missing methods as a key regardless of order", async () => {
    const binary = build(`from abc import ABC, abstractmethod
class Base(ABC):
    @abstractmethod
    def a(self): pass
    @abstractmethod
    def b(self): pass
keys = {Base.__abstractmethods__: 7, frozenset([1, 2]): 9}
print(keys[frozenset(['b', 'a'])], keys[frozenset([2, True])])
print(Base.__abstractmethods__.copy() is Base.__abstractmethods__)
try:
    keys[set()]
except TypeError:
    print("mutable")`);
    expect(await runPython(binary)).toMatchObject({ output: "7 9\nTrue\nmutable\n", error: undefined });
  });

  it("stores text and attributes separately for str subclasses", async () => {
    const binary = build(`class T(str): pass
x = T("ab")
x.note=7
print(x,x.note,type(x) is T,isinstance(x,str),x=="ab",x[0],x.upper(),len(x))
print(x+"c","b" in x,{"ab":4}[x],bool(T("")))`);
    expect(await runPython(binary)).toMatchObject({
      output: "ab 7 True True True a AB 2\nabc True 4 False\n",
      error: undefined,
    });
  });

  it("preserves integer subclass storage and index conversion", async () => {
    const binary = build("class T(int): pass\nx = T(1)\nprint(x, x + 2, int(x), [0, 7][x], {x: 4}[1])");
    expect(await runPython(binary)).toMatchObject({ output: "1 3 1 7 4\n", error: undefined });
  });

  it("lets a metaclass replace construction completely", async () => {
    const binary = build(
      "class M(type):\n    def __call__(self): pass\nclass C(metaclass=M): pass\nprint(C() is None)",
    );
    expect(await runPython(binary)).toMatchObject({ output: "True\n", error: undefined });
  });

  it("rejects repeated class keywords before producing a binary", () => {
    expect(() => build("class C(a=1, a=2): pass")).toThrow(/keyword argument repeated/);
  });
});

it("keeps the typed compiler from overlooking class keywords", () => {
  expect(() => compilePython("class C(a=1): pass", { backend: "linear" })).toThrow(/class keywords/);
});

it("matches the CPython fixture on the native target", () => {
  const binary = compileEvaluatedPython(source, () => undefined, { backend: "linear" });
  const program = nativeProgram(binary, {}, PYTHON_MAIN);
  try {
    const { status, stdout, stderr } = program.run();
    expect([status, stdout.toString(), stderr]).toEqual([0, expected, ""]);
  } finally {
    program.remove();
  }
});
