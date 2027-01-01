// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10794: the arrays of a program that has no constructor are proven ones too. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { TARGETS } from "./helpers/array-programs.js";
import { engineAnswerOf, hadArrays, run } from "./helpers/sealed-programs.js";

const SHOW = `
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v + String(v); }
function all(a) { var s = a.length + ":"; for (var i = 0; i <= a.length; i++) s += show(a[i]) + ","; return s; }`;

/** Programs without a constructor, whose arrays are proven ones. */
const PROVEN: readonly (readonly [name: string, program: string])[] = [
  ["a literal", "const a = [1, 2.5, -0]; function test() { a[1] = a[0] + 1; a.push(7); return all(a); }"],
  ["new Array", "const a = new Array(3); function test() { for (let i = 0; i < 5; i++) a[i] = i * i; return all(a); }"],
  ["Array as a function", "const a = Array(2); function test() { a[0] = 1; return all(a); }"],
  ["Array.from", "const a = Array.from({ length: 3 }, (_, i) => i * 2); function test() { return all(a); }"],
  [
    "callbacks",
    "const a = [3, 1, 2]; let n = 0; function test() { a.forEach((x) => { n += x; }); return n + all(a.map((x) => x * 2)) + a.reduce((s, x) => s + x, 0); }",
  ],
  [
    "a copy that is an ordinary array",
    "const a = [3, 1]; function test() { a.push(2.5); return a.slice().copyWithin(0, 0).join() + a.slice(0, 2).toSorted().join() + (1 in a.slice().copyWithin(0, 0)) + all(a); }",
  ],
  ["texts", "const a = ['x', 'y']; function test() { a.push('z'); return all(a) + a.join('-'); }"],
];

describe("#10794 arrays without constructors", { timeout: 120_000 }, () => {
  it.each(PROVEN)("%s", async (_name, program) => {
    const source = SHOW + program;
    for (const target of TARGETS) {
      expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
      expect(hadArrays()).toBe(true);
    }
  });

  it("a copy into an ordinary array runs no setter of the program", async () => {
    const source = `${SHOW} let log = ""; const a = [1, 2, 3];
Object.defineProperty(Array.prototype, "1", { set(v) { log += v; }, get() { return "inherited"; }, configurable: true });
function test() { const copy = a.slice().copyWithin(0, 0); return log + all(copy); }`;
    for (const target of TARGETS) expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });

  it.each(TARGETS)("a program of numbers alone holds arrays (%s)", async (target) => {
    const source = `
function differ(a: any, b: any, c: any): number { if (a !== b) return 1; return 0; }
export function total(): number {
  const a: number[] = [2, 3, 4]; let n = 0;
  for (let i = 0; i < 3; i++) n += differ(a[i]! * 2, a[i]! * 3, a[i]);
  return n;
}`;
    const options = { target, wholeProgram: { kind: "prepared-program-required", version: 1 } } as const;
    const { success, binary } = await compile(source, options as never);
    expect(success).toBe(true);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect((instance.exports.total as () => number)()).toBe(3);
  });

  it("a quick build does not look for them", async () => {
    const source = `${SHOW} const a = [1, 2]; function test() { return all(a); }`;
    expect((await run(source, "real", { prefer: "quick-build" })).answer).toBe(engineAnswerOf(source));
    expect(hadArrays()).toBe(false);
  });
});
