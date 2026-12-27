// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3912 — a number as text, and text as a number.
 *
 * Every case binds its value to a `const`, so that constant folding does not hide the formatter, and answers a number,
 * so that a wrong text shows as a wrong number and not as a fault of the export boundary.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const BODIES: readonly (readonly [title: string, body: string])[] = [
  ["(n).toString()", `const n = 3; return n.toString().charCodeAt(0);`],
  ["String(n)", `const n = 42; return String(n).length;`],
  ["n.toFixed(2)", `const n = 3.14159; return n.toFixed(2).charCodeAt(3);`],
  ["n.toString(16)", `const n = 255; return n.toString(16).charCodeAt(0);`],
  ['arr.join(",")', `const a = [1, 22, 333]; return a.join(",").length;`],
  ["template `v${n}`", "const n = 3; return `v${n}`.length;"],
  ['"v" + n', `const n = 3; return ("v" + n).length;`],
  ["arr.sort()", `const a = [10, 9, 1]; return a.sort()[0];`],
  ["JSON.stringify(number)", `const n = 42; return JSON.stringify(n).length;`],
  ["JSON.stringify(string)", `const s = "hi"; return JSON.stringify(s).length;`],
  ["JSON.stringify(array)", `const a = [1, 2]; return JSON.stringify(a).length;`],
  ["String(3.5)", `const n = 3.5; return String(n).length;`],
  ["String(0.25)", `const n = 0.25; return String(n).length;`],
  ["toFixed(2) of 3.14159", `const n = 3.14159; return n.toFixed(2).length;`],
  ["template `v${3.5}`", "const n = 3.5; return `v${n}`.length;"],
  ["toPrecision(3)", `const n = 3.14159; return n.toPrecision(3).length;`],
  ["toExponential(2)", `const n = 12345; return n.toExponential(2).length;`],
  ["String(0.1 + 0.2)", `const a = 0.1; const b = 0.2; return String(a + b).length;`],
  ["parseInt(literal)", `return parseInt("42", 10);`],
  ["parseInt(const string)", `const s = "42"; return parseInt(s, 10);`],
  ["parseInt(runtime concat)", `const a = "4"; const b = "2"; return parseInt(a + b, 10);`],
  ["parseInt(n.toString())", `const n = 42; return parseInt(n.toString(), 10);`],
  ["parseFloat(String(n))", `const n = 3.5; return parseFloat(String(n));`],
  ["Number(const string)", `const s = "42"; return Number(s);`],
  ["Number(String(n))", `const n = 42; return Number(String(n));`],
  ["a digit of a template", "const n = 7; return `v${n}`.charCodeAt(1);"],
  ["numbers and texts in one template", "const k = 12; const s = 'ab'; return `${s}-${k}-${s}`.length;"],
  ["JSON.stringify(object)", `const o = { a: 42 }; return JSON.stringify(o).length;`],
];

describe("#3912 — numbers and texts", () => {
  itAnswersAsNode(BODIES.map(([title, body]) => [title, `export function test(): number { ${body} }`, { test: [] }]));

  it("asks no host for the text of a number", async () => {
    const source = `export function test(): number { const n = 255; return n.toString(16).length + n.toFixed(2).length; }`;
    const { success, imports } = await compile(source);
    expect(success).toBe(true);
    expect(imports).toEqual([]);
  });
});
