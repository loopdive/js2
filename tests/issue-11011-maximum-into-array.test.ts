// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11011: a variable that takes elements of an array of numbers, perhaps missing ones, is stored into another array. */
import { it } from "vitest";
import { agrees } from "./helpers/sealed-programs.js";

/** Each has the arrays `a`, which has four elements, and `c`, and runs for `n` of 2 and 6. */
const BODIES: readonly string[] = [
  "let s = 0; for (let k = 0; k < n; k++) { const v = a[k]; if (v > s) s = v; } c[1] = s; return c[1];",
  "let s = 9; for (let k = 0; k < n; k++) if (a[k] < s) s = a[k]; c[0] = s; c[1] = s * 2; return c[0] + c[1];",
  "let s = 0; for (let k = 0; k < n; k++) s = a[k]; c[1] = s; return c[1] + 1;",
  "let s = 0; for (let k = 0; k < n; k++) s = a[k]; c[1] = s; return c[1] === undefined;",
  "let s = 0; for (let k = 0; k < n; k++) s = a[k]; c[1] = s; return typeof c[1] + typeof s;",
  "let s = 0; for (let k = 0; k < n; k++) s = a[k]; c[1] = s; return String(s) + c.join();",
  "let s = 0; for (let k = 0; k < n; k++) { s = a[k]; c.push(s); } return c.length + c[3] * 2;",
  "let s = 0, last = 0; for (let k = 0; k < n; k++) { last = s; s = a[k]; } c[0] = last; return s === c[0];",
  "let s = 0; for (let k = 0; k < n; k++) s = a[k]; c[1] = s; return c[s] === undefined;",
  "let s = 0; for (let k = 0; k < n; k++) s = a[k]; c[1] = s; return (s ?? 7) + (c[1] || 3);",
  "var s = 0; for (let k = 0; k < n; k++) if (a[k] > s) s = a[k]; c[1] = s; return c[1];",
  "let s = 0; for (let k = 0; k < n; k++) { s = a[k]; s++; } c[1] = s; return c[1];",
  "let s = 0; for (let k = 0; k < n; k++) { const v = a.pop(); if (v > s) s = v; } c[1] = s; return c[1];",
  "let s = 0; s = a[n]; a[n - 1] = a[0]; a[0] = s; return a[0] + a[n - 1];",
];

it("#11011 answers what the JS engine does", { timeout: 120_000 }, async () => {
  const functions = BODIES.map((body, i) => `function f${i}(n) { const a = [3, 5, 1, 4], c = [0, 0]; ${body} }`);
  await agrees(`${functions.join("\n")}
    function test() { return [${BODIES.map((_, i) => `f${i}(2), f${i}(6)`).join()}].join("|"); }`);
});
