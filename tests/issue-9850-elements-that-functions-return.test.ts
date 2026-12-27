// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9850: a function that returns an element of an array answers a number, and a missing element stays `undefined`. */
import { describe, expect, it } from "vitest";
import type { Backend } from "./helpers/neutral-programs.js";
import { buildNumberProgram, expectedNumber, numberProgramSource, seen } from "./helpers/number-programs.js";

/** Forms of `g(a, i)`, which gives the element or an undefined of its own. */
const FUNCTIONS = {
  "the element itself": "function g(a, i) { return a[i]; }",
  "a variable that takes it": "function g(a, i) { let m = 1; if (i > 0) m = a[i]; return m; }",
  "one of two values": "const g = (a, i) => (i > 0 ? a[i] : 2);",
  "the answer of another function": "function h(a, i) { return a[i]; } function g(a, i) { return h(a, i); }",
  "the answer of itself": "function g(a, i) { if (i <= 0) return a[9]; return g(a, i - 1); }",
  "two functions that call each other":
    "function g(a, i) { return i > 20 ? 1 : h(a, i); } function h(a, i) { return i > 30 ? 2 : g(a, i + 5); }",
  "an undefined of its own": "function g(a, i) { if (i > 3) return undefined; return a[0]; }",
  "a variable that takes undefined": "function g(a, i) { let m = 1; if (i > 3) m = undefined; return m; }",
  "a function that ends without a value":
    "function h(a, i) { if (i > 3) return; return 4; } function g(a, i) { return h(a, i); }",
  "a function that is replaced":
    "let h = (a, i) => a[i]; function g(a, i) { return h(a, i); } if (started < 9) h = () => {};",
};
/** What tells an undefined from NaN and from a number. */
const USES = (array: string) =>
  `const A = ${array}; const r = g(A, 9), b = [5]; let q = g(A, 9); q = q || 7; b[0] = g(A, 9); b.push(g(A, 1));
   out.push(g(A, 9) === undefined, typeof g(A, 9), String(r), r === undefined, g(A, 9) ?? 5, g(A, 9) + 1, g(A, 1) + 1, q);
   out.push(b[0] === undefined, b[1], [g(A, 9)].join() + "|", ((x = 3) => x)(g(A, 9)), g(A, 9) !== g(A, 9));`;
const ARRAYS = ["[1, 2, 3]", "new Float64Array([1, 2, 3])", 'new Array(3).fill("p")'];

describe.each(["wasmgc", "linear"] as const)("#9850 elements that functions return (%s)", (backend: Backend) => {
  it.each(Object.entries(FUNCTIONS))("%s", async (_name, functions) => {
    for (const array of ARRAYS) {
      const source = numberProgramSource(seen(functions, USES(array)));
      expect((await buildNumberProgram(source, backend)).value, array).toBe(expectedNumber(source));
    }
  });
  it("needs no realm for the least element", async () => {
    const least = `function min(a) { let m = Infinity; for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i]; return m; }`;
    const source = numberProgramSource([least, "return min([3, -4, 5]) * 10;"]);
    const { value, realm } = await buildNumberProgram(source, backend);
    expect({ value, realm }).toEqual({ value: -40, realm: false });
  });
});
