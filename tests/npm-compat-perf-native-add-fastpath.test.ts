// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Sums and texts whose operands have no declared type, as react's and clsx's benchmarks have them.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

it.each([
  [
    "the length of an untyped text plus a number",
    `const s = "hello"; const o = { a: 1 };
     function apply(input) { return Number(o ? input.length + 1 : input.length); }
     export function bench(n) { let c = 0; for (let i = 0; i < n; i++) c += apply(s); return c; }`,
    [3],
    18,
  ],
  [
    "a text of numbers and a remainder",
    `const prefix = "hello";
     export function bench(iterations, seed) {
       let c = 0;
       for (let index = 0; index < iterations; index += 1) {
         const input = prefix + "-" + (seed % 7) + "-" + index;
         c += input.length;
       }
       return c;
     }`,
    [12, 9],
    110,
  ],
  [
    "an object that the operator `%` converts, not the text around it",
    `export function bench() {
       let trace = 0;
       const value = { valueOf() { trace = trace * 10 + 1; return 10; }, toString() { trace = trace * 10 + 9; return "x"; } };
       const text = "v" + (value % 7) + (trace = trace * 10 + 2);
       return text + " " + trace;
     }`,
    [],
    "v312 12",
  ],
  [
    "arguments.length",
    `function count() { var n = arguments.length; return n; }
     export function bench(a, b) { return count(a, b, a) + count(); }`,
    [1, 2],
    3,
  ],
])("answers as Node: %s", async (_, source, args, answer) => {
  const { js2, node } = await bothAnswers(source, "bench", args, {
    fileName: "probe.js",
    skipSemanticDiagnostics: true,
  });
  expect(js2).toBe(answer);
  expect(node).toBe(answer);
});
