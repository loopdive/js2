// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9882) Python values without a known type are objects of CPython. The expected texts are CPython 3.14's:
 * `python3.14 <name>.py > <name>.txt` in `tests/fixtures/python/objects/`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { compileSourceProgram } from "../src/compiler/source-program.js";
import { emitBinary } from "../src/emit/binary.js";
import { IntegerLibrary, ObjectLibrary } from "../packages/frontend-python/src/objects/library.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";
import { joinLibrary } from "../src/compiler/joined-library.js";

const file = (path: string): Buffer => readFileSync(new URL(path, import.meta.url));
const fixture = (name: string): string => file(`fixtures/python/${name}`).toString("utf8");
const library = file("../third_party/cpython/objects.wasm");
const objects = new ObjectLibrary(library, new IntegerLibrary(file("../third_party/cpython/integers.wasm")));
const compile = (source: string): Uint8Array => compilePython(source, { backend: "wasmgc", objects });
const SURROGATE =
  "UnicodeEncodeError: 'utf-8' codec can't encode character '\\ud800' in position 0: surrogates not allowed";
const run = (source: string) => runPython(compile(source));

describe("Python values without a known type", () => {
  it.each([
    "values",
    "typed-and-untyped",
    "everyday",
    "floats",
    "assignments",
    "control-flow",
    "leaving",
    "containers",
    "texts",
    "versions",
    "integers",
    "integers-everywhere",
    "integers-alone",
    "empty-containers",
    "empty-arguments",
    "missing-keys",
    "long-integers-in-containers",
    "long-literals",
    "steps",
    "classes-without-types",
    "values-that-can-be-none",
    "integers-at-the-top-level",
    "values-for-the-library",
    "loop-else",
  ])("print what CPython prints: %s", async (name) => {
    const { output, error } = await run(fixture(`objects/${name}.py`));
    expect(error).toBeUndefined();
    expect(output).toBe(fixture(`objects/${name}.txt`));
  });

  it.each([
    ["def f(a, b):\n    return a + b\nf(1, 'x')", "TypeError: unsupported operand type(s) for +: 'int' and 'str'"],
    ["def f(a):\n    return a['k']\nf({})", "KeyError: 'k'"],
    ["def f(a):\n    x, y = a\nf((1, 2, 3))", "ValueError: too many values to unpack (expected 2, got 3)"],
    ["def f(a):\n    for x in a:\n        pass\nf(1)", "TypeError: 'int' object is not iterable"],
    ["def f(a):\n    a.missing()\nf(1)", "AttributeError: 'int' object has no attribute 'missing'"],
    ["def f(a):\n    raise ValueError(a)\nf([1])", "ValueError: [1]"],
    ["def f(a):\n    print(a)\nf('\\ud800')", SURROGATE],
    ["def f(a, b):\n    return a ** b\nx: float = f(1, 1)", "TypeError: expected float, got int"],
    ["def f(a, b):\n    return [a ** b, True][1]\nn: int = f(1, 1)", "TypeError: expected int, got bool"],
    [
      "def f(a):\n    return (-a) ** 0.5\nf(8)",
      "NotImplementedError: a complex number is not supported in a compiled program",
    ],
    [
      "def f(a):\n    return a\nn: int = f(2 ** 70)",
      "OverflowError: an integer beyond 2**53 - 1 does not fit a value of type int",
    ],
  ])("ends with Python's own error: %s", async (source, expected) => {
    const { output, error } = await run(`print('before')\n${source}\nprint('behind')`);
    expect({ output, error }).toEqual({ output: "before\n", error: expected });
  });

  it.each(["references", "returning", "integers-in-lists", "fields"])(
    "releases what a program no longer holds: %s",
    async (name) => {
      const pagesAfter = async (times: number): Promise<number> => {
        const source = fixture(`objects/${name}.py`).replace("TIMES = 50", `TIMES = ${times}`);
        const { input, objects: use } = pythonProgram(source, "main.py", objects);
        const program = compileSourceProgram(input, "main.py", "wasmgc", 0);
        const module = joinLibrary(program, use!.library, use!.stubs, use!.selection);
        module.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
        const { instance } = await WebAssembly.instantiate(emitBinary(module) as BufferSource, {});
        (instance.exports.__module_init as () => void)();
        return (instance.exports.memory as WebAssembly.Memory).buffer.byteLength;
      };
      expect(await pagesAfter(400)).toBe(await pagesAfter(20));
    },
  );

  it("takes integers of any length from a small library if the program has no other objects", async () => {
    const source = fixture("objects/integers-alone.py");
    const whole = compilePython(source, { backend: "wasmgc", objects: new ObjectLibrary(library) });
    expect(compile(source).length).toBeLessThan(130_000);
    expect(whole.length).toBeGreaterThan(600_000);
    // Both have the same code for integers.
    expect((await runPython(whole)).output).toBe(fixture("objects/integers-alone.txt"));
  });

  it("have a smaller library than the program that uses more of it", () => {
    const small = compile("def same(a):\n    a = 'a' if a else a\n    return a\nprint(same(1), same(None))").length;
    expect(small).toBeLessThan(710_000);
    expect(compile(fixture("objects/values.py")).length).toBeGreaterThan(small);
  });

  it.each(["algorithms", "classes", "numbers"])("leave a program with types as it is: %s", (name) => {
    const source = fixture(`${name}.py`);
    expect(compile(source)).toEqual(compilePython(source, { backend: "wasmgc" }));
  });

  it("need the library", () => {
    const untyped = "def f(x):\n    return x";
    expect(() => compilePython(untyped, { backend: "wasmgc" })).toThrow("the parameter 'x' needs a type");
    expect(() => compilePython(untyped, { backend: "linear", objects })).toThrow("only supported with the backend");
  });

  it.each([
    [
      "class C:\n    def __init__(self, x):\n        self.x = x\ndef f(x):\n    return x + 1\nf(C(1))",
      "a value of type C cannot be used as an object yet",
    ],
    ["def f(x):\n    return x\nf([1, 2, *[3]])", "'*' in front of a value is not supported"],
    ["def f(x):\n    return x.__class__\nf([1, 'a'][0])", "the attribute '__class__' is not supported"],
    ["def f(x):\n    return x.__len__()\nf([1, 'a'][0])", "the attribute '__len__' is not supported"],
    [`def f(x):\n    ${"a, ".repeat(64)} = x\nf([1, 'a'][0])`, "more than 63 targets are not supported here"],
    [
      "def f(x):\n    return x + '\\ud83d\\ude00'\nf([1, 'a'][0])",
      "the two halves of a surrogate pair as escapes are not supported",
    ],
    ["def f(x):\n    return x is 5\nf([1, 'a'][0])", "'is' between numbers or texts is not supported"],
    ["def f(x):\n    return hash(x)\nf([1, 'a'][0])", "hash() is only supported in a __hash__"],
    [
      "def g(xs: list[int], y):\n    y.append(xs)\ng([1], [1, 'a'])",
      "a value of type list[int] cannot be used as an object yet",
    ],
  ])("are refused where they are not supported yet: %s", (source, message) => {
    expect(() => compile(source)).toThrow(message);
  });
});
