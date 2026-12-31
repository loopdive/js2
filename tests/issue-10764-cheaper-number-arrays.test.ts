// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10764: comparisons, counters, stores, early exits and `concat` on proven arrays of numbers cost no more than they need. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, engineAnswerOf, hadArrays, POINT } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** Arrays have a form of their own only in a program with constructors (#9115). */
const PRELUDE = `${POINT} var name = new P(1, 2).who(), one = "x".length, zero = one - one, big = 65536 * one;
  function show(a) {
    var out = [];
    for (var i = 0; i < a.length; i++) out.push(a[i] === undefined ? "u" : 1 / a[i] === -Infinity ? "-0" : String(a[i]));
    return out.join();
  }`;

/** The code of \`f\`, once the program answers as the engine does. */
async function codeOf(source: string): Promise<string> {
  const program = `${PRELUDE}\n${source}`;
  const { answer, text } = await answerAndTextOf(program, "f");
  expect(answer).toBe(engineAnswerOf(program));
  expect(hadArrays()).toBe(true);
  return text;
}

const NUMBERS = "[0, zero * -1, zero / zero, 1, 0.5, 2147483647 * one, big * -32768, big * 32768]";

describe("#10764 number arrays", TIMEOUT, () => {
  it.each(["===", "!==", "==", "!="])("compares an element that may lack with a number by %s", async (operator) => {
    const text = await codeOf(`
      function f(a, x, i) { return i < 0 ? 0 : 2 * f(a, x, i - 1) + (a[i] ${operator} x ? 1 : 0); }
      function test() {
        var a = ${NUMBERS}, out = []; a.length = 10; a[12] = 3;
        for (var j = 0; j < 8; j++) out.push(f(a, a[j] + 0, 14));
        return out.join();
      }`);
    expect(text).toMatch(/f64\.(eq|ne)\s+(i32\.eqz\s+)?\(if \(result f64\)/);
  });

  it("compares two elements that may both lack", async () => {
    await codeOf(`
      function f(a, i, j) { return [a[i] === a[j], a[i] == a[j], a[i] !== a[j]].join(); }
      function test() { var a = [1, 0.5, zero / zero], out = []; a[5] = 1;
        for (var i = 0; i < 8; i++) for (var j = 0; j < 8; j++) out.push(f(a, i, j)); return out.join(";"); }`);
  });

  it("compares the first parameter, which may be undefined, with zero", async () => {
    await codeOf(`
      function f(v, i) { return i > 0 ? f(v, i - 1) : v === 0 && 1 / v < 0 ? "-0" : String(v); }
      function test() { var a = ${NUMBERS}, out = []; for (var i = 0; i < 10; i++) out.push(f(a[i], 2)); return out.join(); }`);
  });

  it("switches on an element", async () => {
    await codeOf(`
      function f(a, i) { switch (a[i]) { case 1: return "one"; case 0: return "zero"; case undefined: return "none"; default: return "other"; } }
      function test() { var a = ${NUMBERS}, out = []; for (var i = -1; i < 10; i++) out.push(f(a, i)); return out.join(); }`);
  });

  it.each([
    ["return", "function f(a, x) { for (var i = 0; i < a.length; i++) if (a[i] === x) return i; return -1; }"],
    ["break", "function f(a, x) { var i = 0; while (i < a.length) { if (a[i] === x) break; i++; } return i; }"],
    [
      "a break from two loops",
      "function f(a, x) { var n = 0; all: for (var j = 0; j < 3; j++) for (var i = 0; i < a.length; i++) { if (a[i] === x) break all; n++; } return n; }",
    ],
    [
      "continue and return",
      "function f(a, x) { var s = 0; for (var i = 0; i < a.length; i++) { if (a[i] === 2) continue; s += a[i]; if (a[i] === x) return s; } return -s; }",
    ],
    [
      "a store in front of a return",
      "function f(a, x) { for (var i = 0; i < a.length; i++) { a[i] = a[i] + 1; if (a[i] === x) return i; } return -1; }",
    ],
    [
      "a throw",
      "function f(a, x) { try { for (var i = 0; i < a.length; i++) if (a[i] === x) throw i; } catch (e) { return e; } finally { zero = 0; } return -1; }",
    ],
  ])("leaves a loop by %s", async (_, f) => {
    await codeOf(`${f}
      function test() {
        var out = [];
        for (var x = -1; x < 9; x++) { var a = [3, 1, 2]; for (var i = 0; i < 9; i++) a.push(i % 7); if (x > 4) a[4] = 0.5; if (x > 6) a[20] = 8; out.push(f(a, x), show(a)); }
        return out.join(";");
      }`);
  });

  it("counts from a parameter in integers", async () => {
    const text = await codeOf(`
      function f(a, from, to) { var out = []; for (var k = from; k < to; k++) out.push(a[k]); return out; }
      function test() { return show(f([1, 2, 3, 4], 1, 3)) + show(f([5, 6], -2, 4)) + show(f([7], 0, 1)); }`);
    expect(text).not.toMatch(/f64\.add\s+i32\.trunc_sat_f64_s/);
  });

  it("stores each sum of an array and a number", async () => {
    await codeOf(`
      function f(a, v) { for (var k = 0; k < a.length; k++) a[k] = v + k; return show(a); }
      function test() {
        var vs = ${NUMBERS}, out = [];
        for (var i = 0; i < vs.length; i++) { var a = [1, 2, 3, 4]; out.push(f(a, vs[i] - 0)); out.push(f(a, vs[i] - 1)); }
        return out.join(";");
      }`);
  });

  it("grows an array by every way to do so", async () => {
    await codeOf(`
      function f(n, step) { var a = []; for (var i = 0; i < n; i += step) a[i] = i + zero; a.length += 3; a.push(1); a.length = n; return a; }
      function test() { var out = []; for (var n = 0; n < 70; n += 3) out.push(show(f(n, 1)), show(f(n, 5))); return out.join(";"); }`);
  });

  it.each([
    ["int32s", "[1, 2, 3 * one]", "[4 * one, 5]"],
    ["fractions", "[1, 0.5, 3 * one]", "[4 * one, 0.25]"],
    ["texts", "['a', 'b' + one]", "['c', undefined, null]"],
    ["int32s and one that is none", "[1, 2, big * 32768]", "[4 * one, zero * -1, 5]"],
  ])("joins arrays of %s", async (_, first, second) => {
    await codeOf(`
      function f(a, b) { return a.concat(b, a, b); }
      function test() {
        var a = ${first}, b = ${second}, out = [];
        a.push(a[0]); b.push(b[1]);
        out.push(show(f(a, b)), show([...b, a[0], ...a, ...a]));
        a.length = 7; b[9] = b[0]; b.pop();
        var c = f(a, b); c.push(a[1]); out.push(show(c), show(f(b, a)), c.length, 5 in c, 6 in c);
        a[-1] = a[0]; a[9000000] = a[1]; out.push(a.concat(b).length, b.concat(a).length);
        return out.join(";");
      }`);
  });
});
