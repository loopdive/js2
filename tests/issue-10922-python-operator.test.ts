// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10922) `operator` in typed Python. `operators.py`, which `issue-9491-python-frontend.test.ts` runs, compares it with CPython. */
import { expect, it } from "vitest";
import { compilePython } from "../src/compiler/python-program.js";

it.each([
  ["itemgetter()", /itemgetter\(\) needs an argument/],
  ["itemgetter(item=1)", /takes no keyword arguments/],
  ["attrgetter(1)", /needs the name as a text/],
  ["methodcaller()", /needs the name of a method/],
  ["add", /not supported as a value/],
  ["matmul(1, 2)", /matmul/],
  ["pow(2, int('3'))", /the exponent of '\*\*'/],
  ["attrgetter('x')([1])", /'x'/],
])("refuses %s", (code, message) => {
  const source = `from operator import add, attrgetter, itemgetter, matmul, methodcaller, pow\na = ${code}\n`;
  const withoutMatmul = code.startsWith("matmul") ? source : source.replace(" matmul,", "");
  expect(() => compilePython(withoutMatmul, { backend: "wasmgc" })).toThrow(message);
});
