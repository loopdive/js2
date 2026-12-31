// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10731) `defaultdict`, `Counter` and `dict(…)`. `counters.py`, which `issue-9491-python-frontend.test.ts` runs,
 * compares what they do with CPython.
 */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";

const IMPORT = "from collections import Counter, defaultdict\n";

it.each([
  ["a list as a constant", "d: defaultdict[str, list[int]] = defaultdict(lambda: [0, 0])", /a constant or empty/],
  [
    "an own class as the factory",
    "class A: pass\nd: defaultdict[str, A] = defaultdict(A)",
    /a class of Python such as/,
  ],
  [
    "a constant that raises an exception",
    "d: defaultdict[str, int] = defaultdict(lambda: 1 // 0)",
    /a constant or empty/,
  ],
  [
    "a class for optional values",
    "d: defaultdict[str, int | None] = defaultdict(int)",
    /needs a lambda with a constant/,
  ],
  ["counts of another type", 'Counter({"a": True})', /counts of type bool/],
  [
    "the entries of an Any",
    'import json\nfrom typing import Any\na: Any = json.loads("{}")\nCounter(a)',
    /line 5, .*the entries of a value of type Any/,
  ],
  ["a count that is no integer", 'c = Counter("a")\nc["a"] = 1.5', /of type int, not float/],
  ["counts as keyword arguments", "Counter(a=1)", /has no parameter 'a'/],
  [
    "a defaultdict in the place of a dict",
    "def f(d: dict[str, int]) -> None: pass\nx: defaultdict[str, int] = defaultdict(int)\nf(x)",
    /of type dict\[str, int\], not defaultdict\[str, int\]/,
  ],
  ["a new one in the place of a dict", "d: dict[str, int] = defaultdict(int)", /line 2, .*defaultdict/],
  ["the classes without their import", "", /'Counter' is not/, 'c: Counter[str] = Counter("a")'],
])("refuses %s", (_, source, message, whole = IMPORT + source) => {
  expect(() => compilePython(whole, { backend: "wasmgc" })).toThrow(message);
});

it("keeps the program's own meaning of the names", async () => {
  const source =
    "class Counter: pass\ndef defaultdict(x: int) -> int: return x\nprint(Counter() is None, defaultdict(4))";
  const { output } = await runPython(compilePython(source, { backend: "wasmgc" }));
  expect(output).toBe("False 4\n");
});
