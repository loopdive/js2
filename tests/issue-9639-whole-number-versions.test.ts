// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9639: a function that divides what it gets in a loop has a version for whole numbers from 0 to 2^31 - 1. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { describeEveryValue } from "./helpers/every-value-programs.js";
import { watFunction } from "./helpers/wat-functions.js";

/** On both sides of what the version takes, and what gives a remainder of -0 or one past int32. */
const NUMBERS = ["1", "2", "6", "-1", "-6", "46341", "2147483647", "2147483648", "-2147483648", "1e300", "5e-324"];

describeEveryValue(
  "#9639",
  {
    "the greatest common divisor": `function f(a, b) { let k = 0; while (b && k++ < 60) { const t = a % b; a = b; b = t; } return a; }`,
    "a prime": `function f(n) { for (let d = 2; d < 50 && d * d <= n; d++) if (n % d === 0) return d; return n; }`,
    "the sum of the digits": `function f(n, by) { let s = 0; for (let i = 0; i < 12 && n > 0; i++) { s += n % by; n = Math.floor(n / by); } return s; }`,
    "a product that leaves int32": `function f(a, m) { let r = a; for (let i = 0; i < 9; i++) r = (r * a + i) % m; return r; }`,
    "a power": `function f(b, e) { let r = 1; for (let i = 0; i < 40 && e; i++) { if (e % 2) r = (r * b) % 65521; b = (b * b) % 65521; e = Math.trunc(e / 2); } return r; }`,
    "the sign of a zero": `function f(a, b) { let s = 1; for (let i = 0; i < 3; i++) s = s / (a % b); return 1 / a + s; }`,
    "a call of itself": `function f(a, b) { let t = 0; for (let i = 0; i < 2; i++) t = a % b; return b > 0 && b < 100 ? f(b, t) : a; }`,
    "a division that changes nothing": `function f(a, b) { for (let i = 0; i < 3; i++) if (Math.floor(a / b) === i) return "at " + i; return a; }`,
    "an exception on the way": `function f(a, b) { for (let i = 1; i < 9; i++) if (a % (b - i) === 3) throw new RangeError("three"); return a; }`,
    "an array": `function f(a, b) { const parts = [a, b]; for (let i = 0; i < 3; i++) parts.push(parts[i] % 3, a % 7); return parts.join(); }`,
    "a truth of a number": `function f(n, m) { let k = 0; while (n && k < 5) { k++; n = n - m; } return n ? k : -k; }`,
    "a truth the other way round": `function f(n, m) { let k = 0; do { k++; if (!n) return k; n = n % m; } while (k < 5); return n; }`,
  },
  NUMBERS,
);

describe("#9639 in a build", () => {
  const GCD = `export function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }`;
  const wat = async (source: string, fileName = "a.js"): Promise<string> =>
    (await compile(source, { fileName, target: "standalone", emitWat: true, ir: true })).wat ?? "";

  it("divides int32s, for a guessed number and for a declared one", async () => {
    const typed = GCD.replace("(a, b)", "(a: number, b: number): number");
    for (const [name, text] of [
      ["gcd$guessed$whole", await wat(GCD)],
      ["gcd$whole", await wat(typed, "a.ts")],
    ] as const) {
      const body = watFunction(text, name);
      expect(body).toContain("i32.rem_s");
      expect(body).not.toMatch(/f64|call/);
    }
  }, 60_000);

  it("is not there where the callers show that the numbers are int32s", async () => {
    const text = await wat(`function f(a, b) { let s = 0; for (let i = 0; i < 6; i++) s += (a + i) % b; return s; }
      export function run() { let r = 0; for (let i = 0; i < 900; i++) r += f(i - 9, 7 + (i & 3)); return r; }`);
    expect(text).not.toMatch(/\(func \$\S*\$whole /);
  }, 60_000);

  it("is not there where a function calls itself, which would need more of the stack", async () => {
    const text =
      await wat(`export function f(n, m) { if (!n) return 0; let s = 0; for (let i = 0; i < 1; i++) s += n % m;
      return s + f(n - 1, m); }`);
    expect(text).not.toMatch(/\(func \$\S*\$whole /);
  }, 60_000);

  it("is not there without a division in a loop", async () => {
    const text = await wat(`export const even = (n) => n % 2 === 0;
      export function sum(n) { let s = 0; for (let i = 0; i < n; i++) s += i * n; return s; }`);
    expect(text).not.toMatch(/\(func \$\S*\$whole /);
  }, 60_000);
});
