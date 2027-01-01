// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10726) `deque`, and the names that `typing` has for types. `deques.py`, which `issue-9491-python-frontend.test.ts`
 * runs, compares what they do with CPython.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { IntegerLibrary, ObjectLibrary } from "../packages/frontend-python/src/objects/library.js";

const DEQUE = "from collections import deque\n";

it.each([
  [
    "an empty deque without a type",
    `${DEQUE}q = deque()`,
    /an empty deque needs a type: name: deque\[int\] = deque\(\)/,
  ],
  [
    "a value of another type",
    `${DEQUE}q = deque([1])\nq.append("a")`,
    /a deque\[int\] cannot hold a value of type str/,
  ],
  ["a deque as a key", `${DEQUE}print({deque([1])})`, /deque\[int\] as the type of an element/],
  ["another operator", `${DEQUE}q = deque([1])\nq -= 1`, /line 3, .*'-=' on a deque is not supported/],
  ["the class as a value", `${DEQUE}print(deque)`, /'deque' is not supported as a value/],
  ["another meaning for the name", `${DEQUE}deque = 1`, /'deque' is defined twice/],
  ["a name of typing without its import", "x: Optional[int] = None", /'Optional' is not imported/],
  [
    "a name that is imported too late",
    "def f(x: Optional[int]) -> None:\n    pass\nfrom typing import Optional",
    /'Optional' may have no value here/,
  ],
  ["a name of a module that is not imported", "x: typing.List[int] = []", /'typing.List' is not imported/],
  ["a name that typing does not have", "import typing\nx: typing.list[int] = []", /this type is not supported/],
  [
    "an own class under a name of typing",
    "import typing\nclass A: pass\nx: typing.A = A()",
    /this type is not supported/,
  ],
  ["another name for one of typing", "from typing import List as L\nx: L[int] = []", /another name for typing.List/],
  [
    "a maxlen that would be asked for too early",
    `${DEQUE}def f(x: int) -> int:\n    return x\nprint(deque((x for x in range(f(2))), f(1)))`,
    /line 4, .*a maxlen beside a generator/,
  ],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});

it.each([
  ["def deque() -> int:\n    return 3\nclass Optional: pass\nprint(deque(), Optional() is None)", "3 False\n"],
  ['def deque() -> set[str]:\n    return {"a"}\nprint(",".join(deque()))', "a\n"],
  [
    'class A:\n    def deque(self) -> tuple[str, str]:\n        return ("a", "b")\nprint(",".join(A().deque()))',
    "a,b\n",
  ],
  ['def set() -> list[str]:\n    return ["a"]\nprint(",".join(set()))', "a\n"],
])("keeps the program's own meaning of a name: %s", async (source, expected) => {
  const { output } = await runPython(compilePython(source, { backend: "wasmgc" }));
  expect(output).toBe(expected);
});

it("raises an exception for an index that no list can have, also if it is the program's only long integer", async () => {
  const library = (name: string) => readFileSync(new URL(`../third_party/cpython/${name}`, import.meta.url));
  const objects = new ObjectLibrary(library("objects.wasm"), new IntegerLibrary(library("integers.wasm")));
  const errorOf = async (source: string) =>
    (await runPython(compilePython(source, { backend: "wasmgc", objects }))).error;
  expect(await errorOf("print([1, 2][99999999999999999999])")).toBe(
    "IndexError: cannot fit 'int' into an index-sized integer",
  );
  expect(await errorOf(`${DEQUE}deque([1, 2]).rotate(99999999999999999999)`)).toMatch(/cannot fit 'int'/);
  expect(await errorOf(`${DEQUE}deque([1, 2], 99999999999999999999)`)).toMatch(/^OverflowError/);
});
