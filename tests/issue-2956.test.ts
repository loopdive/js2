// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #2956 — numbers, arrays, objects and strings on linear memory answer what JavaScript answers.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const NUMERIC_SRC = `export function add(a: number, b: number): number { return a + b; }
export function fib(n: number): number {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}
export function loopSum(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) { s = s + i; }
  return s;
}
export function test(): number { return add(fib(10), loopSum(5)); }`;

const VEC_SRC = `export function vecValue(): number {
  const values = [1.25, 2.5, 4.75];
  return values[1] + values.length;
}
export function vecAlias(): number {
  const values = [7, 11];
  const alias = values;
  return alias === values ? alias[0] + values[1] + alias.length : -1;
}
export function vecBounds(): number {
  const values = [3, 5];
  return values[99];
}
export function test(): number { return vecValue() + vecAlias() + vecBounds(); }`;

const VEC_MUT_SRC = `export function setInBounds(): number {
  const a = [1, 2, 3];
  a[1] = 9;
  return a[1] + a.length;
}
export function setGrow(): number {
  const a = [1];
  a[4] = 7;
  return a.length * 100 + a[4] + a[2];
}
export function pushStmt(): number {
  const a = [1, 2];
  a.push(5);
  return a[2] + a.length;
}
export function pushExpr(): number {
  const a = [1];
  const n = a.push(8);
  return n * 10 + a[1];
}
export function test(): number {
  return setInBounds() + setGrow() + pushStmt() + pushExpr();
}`;

const AGGREGATE_READ_SRC = `export function readPoint(): number {
  const point = { x: 2, y: 3 };
  return point.x + point.y;
}
export function nested(): number {
  const inner = { value: 3 };
  const outer = { bonus: 4, inner };
  return outer.inner.value + outer.bonus;
}
export function boolField(): number {
  const value = { ok: true, n: 4 };
  return value.ok ? value.n : 0;
}
export function test(): number { return readPoint() + nested() + boolField(); }`;

const STRING_CORE_SRC = `export function greet(name: string): string {
  return "hi " + name;
}
export function unicode(): number {
  const value = "Grüße " + "🌍";
  return value === "Grüße 🌍" ? value.length : -1;
}
export function relation(): number {
  return "alpha" < "beta" && "same" !== "other" ? 1 : 0;
}
export function sliced(): number {
  return "abcdef".slice(1, 4).length;
}
export function objectString(): number {
  const wrapped = { text: "hi" };
  return wrapped.text === "hi" ? wrapped.text.length : 0;
}
export function test(): number {
  return greet("x").length + unicode() + relation() + sliced() + objectString();
}`;

describe("#2956 linear memory", () => {
  it.each([
    ["numbers", NUMERIC_SRC],
    ["arrays", VEC_SRC],
    ["array writes", VEC_MUT_SRC],
    ["objects", AGGREGATE_READ_SRC],
    ["strings", STRING_CORE_SRC],
  ])("%s", async (_label, source) => {
    const js2 = await js2Exports(source, { target: "linear" });
    expect(js2.test!()).toBe(nodeExports(source).test!());
  });
});
