// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491, #9497) Python programs on the shared IR. The expected texts are CPython 3.13's: `python3 <name>.py > <name>.txt` in
 * `tests/fixtures/python/`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { compilePython, outcomeOf, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";
import { forEachInstrDeep } from "../src/ir/core/nodes.js";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const FIXTURES = [
  "algorithms",
  "angles",
  "classes",
  "data-classes",
  "deques",
  "counters",
  "asdict",
  "equality",
  "properties",
  "matches",
  "operators",
  "enums",
  "functools-functions",
  "dictionaries",
  "exceptions",
  "iteration-rules",
  "iterators",
  "json-values",
  "texts",
  "formats",
  "list-methods",
  "library-arguments",
  "own-exceptions",
  "sets",
  "math-functions",
  "itertools-functions",
  "lambdas",
  "known-values",
  "library",
  "numbers",
  "optionals",
  "tuples",
  "long-tuples",
  "unions",
];
const NODE = `class Node:
    def __init__(self, value: int, next: "Node | None" = None) -> None:
        self.value = value
        self.next = next
    def plus(self, n: int) -> int:
        return self.value + n
`;

describe.each(["wasmgc", "linear"] as const)("Python on %s", (backend) => {
  const run = (source: string) => runPython(compilePython(source, { backend }));

  it.each(FIXTURES)("prints what CPython prints: %s", async (name) => {
    const { output, error } = await run(read(`fixtures/python/${name}.py`));
    expect(error).toBeUndefined();
    expect(output).toBe(read(`fixtures/python/${name}.txt`));
  });

  it("ends a program with Python's own error", async () => {
    const zero = "def zero() -> int:\n    return 0\n";
    // Each text is the last line of CPython's report, but for the first: Python's own integers have no bound.
    const failures: Record<string, string> = {
      "x = 9007199254740991\nx += 1": "OverflowError: an int beyond 2**53 - 1 is not supported",
      [`${zero}print(1 // zero())`]: "ZeroDivisionError: division by zero",
      [`${zero}print(1 % zero())`]: "ZeroDivisionError: division by zero",
      [`${zero}print(1 / zero())`]: "ZeroDivisionError: division by zero",
      [`${zero}print(1.0 / zero())`]: "ZeroDivisionError: division by zero",
      [`${zero}print(1.0 // zero())`]: "ZeroDivisionError: division by zero",
      [`${zero}print(1.0 % zero())`]: "ZeroDivisionError: division by zero",
      [`${zero}for i in range(0, 5, zero()):\n    pass`]: "ValueError: range() arg 3 must not be zero",
      "print([1, 2][-3])": "IndexError: list index out of range",
      "x = [1]\nx[1] = 2": "IndexError: list assignment index out of range",
      "print('ab'[2])": "IndexError: string index out of range",
      "x = [1]\nx.pop()\nx.pop()": "IndexError: pop from empty list",
      "import math\nprint(math.sqrt(-1))": "ValueError: math domain error",
      "import math\nprint(math.sin(-math.inf))": "ValueError: math domain error",
      "print(int(1e308 * 10.0))": "OverflowError: cannot convert float infinity to integer",
      "def check(n: int) -> int:\n    if n < 0:\n        raise ValueError(f'negative: {n}')\n    return n\ncheck(-1)":
        "ValueError: negative: -1",
      "raise ValueError('')": "ValueError",
      "def text(n: int) -> str:\n    return 'a\\0b' if n else ''\nraise ValueError(text(1))": "ValueError: a\0b",
      "def text(n: int) -> str:\n    return 'a\\0b' if n else ''\nraise ValueError(text(0))": "ValueError",
      "raise RuntimeError": "RuntimeError",
      [`${NODE}print(Node(1).next.value)`]: "AttributeError: 'NoneType' object has no attribute 'value'",
      [`${NODE}Node(1).next.value += 1 // 0`]: "AttributeError: 'NoneType' object has no attribute 'value'",
      [`${NODE}print(Node(1).next.plus(1 // 0))`]: "AttributeError: 'NoneType' object has no attribute 'plus'",
      [`${NODE}Node(1).next.value = 1`]:
        "AttributeError: 'NoneType' object has no attribute 'value' and no __dict__ for setting new attributes",
      [`${NODE}Node(1).next.value = 1 // 0`]: "ZeroDivisionError: division by zero",
    };
    for (const [source, expected] of Object.entries(failures)) {
      const { output, error } = await run(`print("before")\n${source}\nprint("behind")`);
      expect({ source, output, error }).toEqual({
        source,
        output: "before\n",
        error: expected,
      });
    }
  });

  it("reads a block on one line to the end of its logical line", async () => {
    const { output } = await run(
      "if False: print(1); \\\n  print(2)\nfor i in range(2): print(i); print(\n'a'); print('b')",
    );
    expect(output).toBe("0\na\nb\n1\na\nb\n");
  });

  it("exports the functions of numbers to the host", async () => {
    const { exports } = await run(
      "def half(n: int) -> float:\n    print(n)\n    return 1 / n\ndef _own() -> None:\n    pass",
    );
    expect(Object.keys(exports)).toContain("half");
    expect(Object.keys(exports)).not.toContain("_own");
    expect(exports.half!(4)).toBe(0.25);
    expect(outcomeOf(exports, () => exports.half!(0))).toEqual({
      output: "0\n",
      error: "ZeroDivisionError: division by zero",
    });
  });
});

it.each(["linear", "wasmgc"] as const)("writes complete Unicode literals on %s", async (backend) => {
  const binary = compilePython("print('😀', 'α', sep='🕊', end='🚀')", { backend });
  expect(await runPython(binary)).toMatchObject({ output: "😀🕊α🚀", error: undefined });
});

it("refuses what it would not run as Python does", () => {
  const refusals: Record<string, RegExp> = {
    "if 1 > 2:\n    x = 1\nprint(x)": /line 3, column 7: 'x' may have no value here/,
    "for i in range(3):\n    pass\nprint(i)": /'i' may have no value here/,
    "def f() -> int:\n    return x\nprint(f())\nx = 1": /f\(\) may run before 'x' has a value/,
    "print(f())\ndef f() -> int:\n    return 1": /f\(\) may run before 'f' has a value/,
    "def f(n: int) -> int:\n    if n:\n        return 1\nf(0)": /can end without returning a value/,
    "x = 1\nx = 1.5": /'?.*has to be of type int, not float/,
    "x: float = 1": /has to be of type float, not int/,
    "def f(x) -> int:\n    return x": /the parameter 'x' needs a type/,
    "x = []": /an empty list needs a type/,
    "x = None": /None needs a type here/,
    "x = [1]\nx *= 2": /'\*=' on a list/,
    "import math\ndef math() -> int:\n    return 1\nprint(math.sqrt(4.0))": /'math'/,
    [`x = [${"1, ".repeat(10_001)}]`]: /more than 10000 elements/,
    "x = 9007199254740992": /beyond 2\*\*53 - 1/,
    "print(len('😀'))": /characters beyond U\+FFFF/,
    "class A(B):\n    pass": /extends another one is not supported/,
    "class A:\n    count = 0": /a value of the class itself is not supported/,
    "class A:\n    def __ne__(self, other: 'A') -> bool:\n        return True": /'__ne__' is not supported/,
    "class A:\n    def __init__(self, n: int):\n        if n:\n            self.x = n":
      /'self.x' may have no value here/,
    "class A:\n    def __init__(self):\n        self.show()\n        self.x = 1\n    def show(self):\n        print(self.x)":
      /line 3, column 9: 'self.x' may have no value here/,
    "class A:\n    x: int\nA()": /has fields but no __init__/,
    "class A:\n    def same(self, other: A) -> bool:\n        return self is other": /'A' may have no value here/,
    "class A:\n    pass\nprint(A())": /A has no __repr__/,
    "class A:\n    def __repr__(self) -> str:\n        return name\nprint([A()])\nname = 'n'":
      /line 4, column 1: A.__repr__\(\) may run before 'name' has a value/,
    "class A:\n    def __init__(self):\n        self.x = 1\ndef __init__(a: A) -> None:\n    a.y = 3":
      /A has no field 'y'/,
    "class A:\n    def f(self) -> int:\n        return __g()": /the function '_A__g' is not defined or not supported/,
    "print(len('a'))\nlen = 5": /'len' is a variable, no function/,
    "class A:\n    def list(self) -> int:\n        return 1\n    def all(self) -> list[int]:\n        return [1]":
      /'list' can be a member of the class here/,
    "list = 3\nx: list[int] = [1]": /the program gives 'list' another meaning/,
    "class A:\n    'a' if print('hi') else 'b'": /code in a class is not supported/,
    [`${NODE}Node(1).__init__(2)`]: /a direct call of __init__ is not supported/,
    [`${NODE}Node(1).z = 1`]: /Node has no field 'z'/,
    [`x = Node(1)\n${NODE}`]: /Node\(\) may run before 'Node' has a value/,
    "x = 2 ** x": /'x' is not defined/,
    "print(_number_text(1.0))": /the function '_number_text' is not defined/,
    "x = (1": /expected '\)'/,
    "if True:\npass": /expected an indented block/,
  };
  for (const [source, message] of Object.entries(refusals))
    expect(() => pythonProgram(source, "main.py")).toThrow(message);
});

it("loads no TypeScript", async () => {
  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL("../packages/frontend-python/src/program.ts", import.meta.url))],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    packages: "external",
  });
  const modules = Object.keys(metafile.inputs);
  expect(modules.some((path) => path.endsWith("frontend-python/src/parser.ts"))).toBe(true);
  expect(modules.filter((path) => path.endsWith("ts-api.ts"))).toEqual([]);
});

it("needs no instruction of the JavaScript dialect", () => {
  const dialect = new Set(
    Array.from(read("../src/ir/core/dialect/js.ts").matchAll(/^ {2}readonly kind: "([^"]+)"/gm), ([, kind]) => kind),
  );
  expect(dialect.size).toBeGreaterThan(20);
  const used = new Set<string>();
  for (const name of FIXTURES)
    for (const { blocks } of pythonProgram(read(`fixtures/python/${name}.py`), name).input.ir.functions)
      for (const { instrs } of blocks)
        for (const instr of instrs) forEachInstrDeep(instr, ({ kind }) => used.add(kind));
  expect([...used].filter((kind) => dialect.has(kind))).toEqual([]);
});
