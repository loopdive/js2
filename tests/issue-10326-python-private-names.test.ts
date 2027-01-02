// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compilePython, compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { parsePython } from "../packages/frontend-python/src/parser.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { nativeProgram } from "./native-helpers.js";
import { finderFor } from "./dogfood/python-stdlib-imports.js";

// The expected outputs are CPython's. Access the same fields with both spellings.
const TYPED = `__unittest = True
class ___Box:
    def __init__(self, __value: int):
        self.__value = __value
    def __scale(self, __factor: int) -> int:
        return self.__value * __factor
    def read(self) -> int:
        return self.__scale(3)
box = ___Box(7)
print(__unittest, box.read(), box._Box__value, box._Box__scale(2))
`;
const NESTED = `__hidden = "outside"
class _Outer:
    __hidden = 42
    class __Inner:
        __hidden = 7
    def __method(self, __arg):
        def read():
            return f"{self.__hidden} {__arg}"
        return read()
    def values(self):
        return self.__method(9)
print(__hidden, _Outer().values())
print(_Outer._Outer__Inner.__name__, _Outer._Outer__Inner._Inner__hidden)
print(_Outer._Outer__method.__name__)
`;
const SCOPES = `_B__x = 3
class B:
    def get(self):
        global __x
        __x = 7
        def add():
            nonlocal __y
            __y += 1
        __y = 5
        add()
        return __y
print(B().get(), _B__x)
`;
const BASES = `class Parent:
    value = 2
class _A:
    __base = Parent
    class __B(__base):
        __value = 7
    __after = 8
    def read(self):
        return self.__B.value + self.__after
print(_A().read(), _A._A__B._B__value, _A._A__B.__qualname__)
`;
const LABELS = `def take(__arg):
    return __arg
class ___:
    __x = 5
    def read(self):
        return self.__x
class __C:
    __x = 4
    __trailing_ = 7
    def read(self):
        __arg = 8
        return take(__arg=__arg) + self.__x + self.__trailing_
print(___().read(), __C().read())
`;

const CACHE = `class Cache:
    def __init__(self):
        self.__keys = set()
    def remember(self, key):
        self.__keys.add(key)
    def reset(self):
        return self.__keys.clear()
c = Cache()
keys = c._Cache__keys
c.remember("name")
saved = keys.copy()
print(len(keys), c.reset(), len(keys), len(saved))
c.remember("value")
print("name" in keys, "value" in keys)
`;

const IMPORTS = `class C:
    def get(self):
        import __pkg.sub
        import __pkg.sub as __sub
        from __mod import __value
        return __pkg.x, __sub.x, __value
print(C().get())
`;
const find = finderFor(
  new Map([
    ["__pkg/__init__.py", "x = 2\n"],
    ["__pkg/sub.py", "x = 3\n"],
    ["_C__mod.py", "_C__value = 4\n"],
  ]),
);
const staged = (text: string, backend: "linear" | "wasmgc") =>
  compileEvaluatedPython({ name: "main.py", text }, find, { backend });

describe("#10326 Python private names", { timeout: 60_000 }, () => {
  for (const backend of ["linear", "wasmgc"] as const) {
    it("resolves private methods, parameters and fields in typed " + backend, async () => {
      expect(await runPython(compilePython(TYPED, { backend }))).toMatchObject({
        output: "True 21 7 14\n",
        error: undefined,
      });
    });
    it.each([
      ["nested definitions and f-strings", NESTED, "outside 42 9\n__Inner 7\n__method\n"],
      ["a private set shared with its caller", CACHE, "1 None 0 1\nFalse True\n"],
      ["global and nonlocal bindings", SCOPES, "6 7\n"],
      ["base expression and outer class restoration", BASES, "10 7 _A.__B\n"],
      ["keyword labels and underscore-only class names", LABELS, "5 19\n"],
      ["import paths, aliases and local roots", IMPORTS, "(2, 3, 4)\n"],
    ])("stages %s on " + backend, async (_, text, output) => {
      expect(await runPython(staged(text, backend))).toMatchObject({ output, error: undefined });
    });
  }
  it("uses the same bindings in native programs", () => {
    for (const [binary, expected] of [
      [compilePython(TYPED, { backend: "linear" }), "True 21 7 14\n"],
      [staged(NESTED, "linear"), "outside 42 9\n__Inner 7\n__method\n"],
    ] as const) {
      const program = nativeProgram(binary, {}, PYTHON_MAIN);
      try {
        const { status, stdout, stderr } = program.run();
        expect([status, stdout.toString(), stderr]).toEqual([0, expected, ""]);
      } finally {
        program.remove();
      }
    }
  });
  it("keeps magic names, module names and literal strings intact", () => {
    expect(parsePython('class C:\n    __magic__ = "__x"\n__unittest = True\n')).toMatchObject([
      { body: [{ target: { name: "__magic__" }, value: { value: "__x" } }] },
      { target: { name: "__unittest" } },
    ]);
  });
});
