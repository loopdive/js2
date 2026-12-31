// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10794: the arrays of a program that has no constructor are proven ones too. */
import { describe, expect, it } from "vitest";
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
    "const a = [3, 1, , undefined, 2]; function test() { return all(a.slice().reverse()) + all(a.slice(0, 2).sort()) + (2 in a.slice().reverse()) + all(a); }",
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
function test() { const copy = a.slice().reverse(); return log + all(copy); }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("a quick build does not look for them", async () => {
    const source = `${SHOW} const a = [1, 2]; function test() { return all(a); }`;
    expect((await run(source, "real", { prefer: "quick-build" })).answer).toBe(engineAnswerOf(source));
    expect(hadArrays()).toBe(false);
  });
});
