// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — the methods of a string answer as in Node, on a text that was put together at run time and with every
// argument left out or written as another kind of value.

import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const PARAMETERS = "p: string, q: string, u: string, v: string, w: string, z: string";
const ARGUMENTS = ["ab", "cd", " a", "b ", "ab", "AB"];

const ROWS: Record<string, readonly string[]> = {
  toUpperCase: ["(p + q).toUpperCase()"],
  toLowerCase: ["(z + z).toLowerCase()"],
  toLocaleUpperCase: ["(p + q).toLocaleUpperCase()"],
  toLocaleLowerCase: ["(z + z).toLocaleLowerCase()"],
  trim: ["(u + v).trim()"],
  trimStart: ["(u + v).trimStart()"],
  trimEnd: ["(u + v).trimEnd()"],
  padStart: [
    '(p + q).padStart(6, "xy")',
    "(p + q).padStart(6)",
    "(p + q).padStart(6, undefined)",
    "(p + q).padStart()",
  ],
  padEnd: ['(p + q).padEnd(7, "xy")', "(p + q).padEnd(6)", "(p + q).padEnd(6, undefined)", "(p + q).padEnd(null)"],
  charAt: ["(p + q).charAt(2)", "(p + q).charAt()", "(p + q).charAt(true)"],
  charCodeAt: ["(p + q).charCodeAt(3)", "(p + q).charCodeAt()"],
  slice: ["(p + q).slice(1)", "(p + q).slice(1, 3)", "(p + q).slice(undefined, 2)"],
  substring: ["(p + q).substring()", "(p + q).substring(1)", "(p + q).substring(3, 1)"],
  indexOf: ['(p + q).indexOf("c")', '(p + q).indexOf("c", 3)', '(p + q).indexOf("a", null)'],
  lastIndexOf: [
    '(w + w).lastIndexOf("b")',
    '(w + w).lastIndexOf("b", 2)',
    '(w + w).lastIndexOf("b", NaN)',
    '(w + w).lastIndexOf("b", undefined)',
  ],
  includes: ['(p + q).includes("bc")', '(p + q).includes("a", 1)'],
  startsWith: ['(p + q).startsWith("ab")', '(p + q).startsWith("cd", 2)', '(p + q).startsWith("ab", true)'],
  endsWith: ['(p + q).endsWith("cd")', '(p + q).endsWith("ab", 2)', '(p + q).endsWith("cd", undefined)'],
};

describe("#7106 the methods of a string", () => {
  it("answer as in Node", async () => {
    const methods = Object.entries(ROWS);
    const source = methods
      .map(
        ([method, expressions]) =>
          `export function ${method}(${PARAMETERS}): string { return [${expressions}].map(String).join("|"); }`,
      )
      .join("\n");
    const [js2, node] = [await js2Exports(source, { skipSemanticDiagnostics: true }), nodeExports(source)];
    for (const [method] of methods) expect(js2[method]!(...ARGUMENTS), method).toBe(node[method]!(...ARGUMENTS));
  });

  it("a number as the text to look for", async () => {
    const source = `export function test(): boolean { return "a1b".includes(1 as any); }`;
    expect(Boolean((await js2Exports(source)).test!())).toBe(true);
  });

  it("a local named `undefined` is a value, not a missing argument", async () => {
    const source = `export function test(p: string, q: string): string {
      return ((undefined: number) => (p + q).charAt(undefined))(2);
    }`;
    expect((await js2Exports(source)).test!("ab", "cd")).toBe("c");
  });
});
