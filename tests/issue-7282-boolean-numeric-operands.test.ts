// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7282 — a numeric reader (`& | ^ << >> >>> - * / % < > <= >=`) converts a
// boolean operand (ToNumber(true) = 1, ToNumber(false) = 0), whatever stands
// beside it. Every program answers as in Node.
import { expect, it } from "vitest";
import { bothAnswers, printedLines } from "./helpers/both-answers.js";

/** A module's `test()` answers as in Node, and a script, which throws what it finds wrong, completes. */
async function agrees(source: string): Promise<void> {
  if (!/\bexport\b/.test(source)) {
    new Function(source)();
    return expect(await printedLines(`${source}\nconsole.log("completed");`)).toEqual(["completed"]);
  }
  const { js2, node } = await bothAnswers(source, "test", [], { skipSemanticDiagnostics: true });
  expect(js2).toBe(node);
}

const CASES: Record<string, string> = {
  "script: true & undefined, undefined & true": `var a = true & undefined; var b = undefined & true; var c = (false | null) + (true - undefined);`,
  "module: undefined and null beside booleans": `const a = true & undefined; const b = null | true; const c = true - undefined; const d = false * null;
export function test(): number { return a * 1 + b * 10 + (c !== c ? 100 : 0) + (d === 0 ? 1000 : 0); }`,
  "module: null beside booleans": `const b = null | true; const d = false * null; const e = true >= null;
export function test(): number { return b + (d === 0 ? 10 : 0) + (e ? 100 : 0); }`,
  "bitwise and shifts with booleans": `export function test(): number {
  const t = true; const f = false; const n = 7;
  return (t & 3) + (3 | f) * 10 + (t ^ 1) * 100 + (t << 31) + (t >>> 0) * 1000 + (n >> t);
}`,
  "arithmetic with booleans: -0, NaN, Infinity": `export function test(): number {
  const t = true; const f = false; const nan = 0 / 0;
  const a = 1 / (f * -1); // -Infinity: false * -1 is -0
  const b = t - nan; // NaN
  const c = t / f; // Infinity
  const d = f % t; // 0
  return (a === -Infinity ? 1 : 0) + (b !== b ? 10 : 0) + (c === Infinity ? 100 : 0) + (d === 0 ? 1000 : 0);
}`,
  "relational with booleans, null and NaN": `export function test(): number {
  const t = true; const f = false; const nan = 0 / 0;
  return (t > 0 ? 1 : 0) + (f < 1 ? 10 : 0) + (t >= 1 ? 100 : 0) + (f <= nan ? 1000 : 0) + (t > null ? 10000 : 0);
}`,
  "2^32 wrap: ToInt32 of a number beside a boolean": `export function test(): number {
  const t = true; const big = 4294967297; // 2^32 + 1
  return (big & t) + (t | 4294967296) * 10 + (-1 >>> t);
}`,
  "a boolean beside values of unknown type": `function f(x: any, b: boolean): number { return (b - x) + (x * b) * 10 + (8 >> b) * 100; }
export function test(): number { return f(3, true) + f("2", false) * 10000; }`,
  "script: fresh Boolean wrapper beside a boolean": `var a = new Boolean(true) < true; var b = true < new Boolean(true);
var c = new Boolean(false) >= false; var d = true > new Boolean(false);`,
  "module: fresh Boolean wrapper beside a boolean (values)": `const a = new Boolean(true) < true; const b = true < new Boolean(true);
const c = new Boolean(false) >= false; const d = true > new Boolean(false);
export function test() { return (a ? 1 : 0) + (b ? 10 : 0) + (c ? 100 : 0) + (d ? 1000 : 0); }`,
  "module: a boolean beside undefined": `const a = true < undefined; const b = undefined >= false;
export function test() { return (a ? 1 : 0) + (b ? 10 : 0); }`,
  "module: a boolean beside an `any` binding": `let d: any = 3; let mt: boolean = true; const a = mt < d; const b = true >= d;
export function test() { return (a ? 1 : 0) + (b ? 10 : 0); }`,
  "a boolean beside a string": `export function test(): number { const t = true; return t & ("3" as any); }`,
};

it.each(Object.entries(CASES))("#7282 %s", (_, source) => agrees(source));
