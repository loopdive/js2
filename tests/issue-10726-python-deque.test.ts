// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10726) `deque`, and the names that `typing` has for types. `deques.py`, which `issue-9491-python-frontend.test.ts`
 * runs, compares what they do with CPython.
 */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";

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
  ["the class as a value", `${DEQUE}print(deque)`, /the name 'deque' is not defined/],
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
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});

it("keeps the program's own meaning of a name", async () => {
  const source = "def deque() -> int:\n    return 3\nclass Optional: pass\nprint(deque(), Optional() is None)";
  const { output } = await runPython(compilePython(source, { backend: "wasmgc" }));
  expect(output).toBe("3 False\n");
});
