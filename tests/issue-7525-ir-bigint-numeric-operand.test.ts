// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7525 — number operators on an `any` that a `typeof` test narrowed to `bigint` work on the BigInt, and throw a
// TypeError where JavaScript does.
import { describe, expect, it } from "vitest";
import { compile as compilePrepared, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { js2Exports } from "./helpers/both-answers.js";

const NARROW = (body: string, result = "string"): string =>
  `function f(t: any, u: any): ${result} { if (typeof t === "bigint" && typeof u === "bigint") { ${body} } ` +
  `return "o" as any; }`;
const CATCH = (expression: string): string =>
  `function f(t: any): number { if (typeof t === "bigint") { try { return ${expression}; } catch (e) { ` +
  `return e instanceof TypeError ? 7 : 8; } } return 0; }`;

// [shape, function f, `main()`'s check — true is node's answer]
const ROWS: readonly (readonly [string, string, string])[] = [
  ["String(-t)", NARROW("return String(-t);"), 'f(5n, 2n) === "-5" && f(-7n, 2n) === "7"'],
  ["typeof -t", NARROW("return typeof -t;"), 'f(5n, 2n) === "bigint"'],
  ["+t throws", CATCH("+t"), "f(5n) === 7"],
  ["t * t", NARROW("return String(t * t);"), 'f(5n, 2n) === "25"'],
  ["t - u", NARROW("return String(t - u);"), 'f(5n, 2n) === "3"'],
  ["t / u", NARROW("return String(t / u);"), 'f(5n, 2n) === "2"'],
  ["t % u", NARROW("return String(t % u);"), 'f(5n, 2n) === "1"'],
  ["t * 2 throws", CATCH("t * 2"), "f(5n) === 7"],
  ["k++", NARROW("let k = t; k++; return String(k);"), 'f(5n, 2n) === "6"'],
  ["--k", NARROW("let k = t; --k; return String(k);"), 'f(5n, 2n) === "4"'],
  ["t + u", NARROW("return String(t + u);"), 'f(5n, 2n) === "7"'],
  ["t < u", NARROW("return String(t < u);"), 'f(5n, 6n) === "true" && f(7n, 6n) === "false"'],
  ["t == u", NARROW("return String(t == u);"), 'f(5n, 5n) === "true" && f(5n, 6n) === "false"'],
  ["t != u", NARROW("return String(t != u);"), 'f(5n, 5n) === "false"'],
  ["t == 1", NARROW("return String(t == 1);"), 'f(1n, 1n) === "true"'],
  ["t === u", NARROW("return String(t === u);"), 'f(5n, 5n) === "true" && f(5n, 6n) === "false"'],
  ["!t", NARROW("return String(!t);"), 'f(0n, 2n) === "true" && f(5n, 2n) === "false"'],
  [
    "-t on a bigint or a number",
    'function f(t: any): string { if (typeof t === "bigint" || typeof t === "number") return String(-t); return "o"; }',
    'f(3) === "-3" && f(3n) === "-3"',
  ],
  ['t + ""', NARROW('return t + "";'), 'f(5n, 2n) === "5"'],
];

const program = (fn: string, check: string): string =>
  `${fn} export function main(): number { return ${check} ? 1 : 0; }`;

async function runMain(source: string): Promise<unknown> {
  return (await js2Exports(source)).main!();
}

describe("#7525 — numeric operators on a narrowed BigInt", () => {
  it.each(ROWS)("%s answers like node", async (_, fn, check) => {
    expect(await runMain(program(fn, check))).toBe(1);
  });

  it("a narrowed number", async () => {
    const source = program(
      'function f(t: any): string { if (typeof t === "number") return String(-t * 2); return "o"; }',
      'f(3) === "-6"',
    );
    expect(await runMain(source)).toBe(1);
  });
});

describe("#7525 — the Prepared path computes these operators", () => {
  const options = (): Test262CompileOptions =>
    ({
      wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
      backend: "wasmgc",
      target: "standalone",
      sourceMap: false,
      optimize: false,
      emitWat: false,
      fileName: "test.js",
      allowJs: true,
    }) as Test262CompileOptions;

  // (#8378) Unary `+` is no longer refused either: ToNumber of a BigInt throws its TypeError at run time. The checker
  // still reports `+t` on a bigint (TS2736), which is not the compiler's refusal.
  it("no longer refuses unary + on a narrowed BigInt", async () => {
    const source = 'function f(t) { if (typeof t === "bigint") return typeof +t; return "o"; }';
    const result = await compilePrepared(source, options(), undefined, "refuse");
    expect(result.errors.map((error) => error.code)).not.toContain("operand-coercion-unsupported");
  });

  // (#8349, #8377) The operators of BigInts are the legalization's exact arithmetic.
  it.each([
    [
      "binary ** on narrowed BigInts",
      'function f(t, u) { if (typeof t === "bigint" && typeof u === "bigint") return typeof (t ** u); return "o"; }',
    ],
    ["++ on a narrowed BigInt", 'function f(t) { if (typeof t === "bigint") { t++; return typeof t; } return "o"; }'],
    ...["*=", "**=", "+=", "-=", "<<="].map(
      (op) =>
        [
          `${op} on narrowed BigInts`,
          `function f(t, u) { if (typeof t === "bigint" && typeof u === "bigint") { t ${op} u; return typeof t; } return "o"; }`,
        ] as const,
    ),
    [
      "*= on a narrowed copy",
      'function f(t, u) { if (typeof t === "bigint" && typeof u === "bigint") { var k = t; k *= u; return typeof k; } return "o"; }',
    ],
    [
      "*= into a dynamic member",
      'function f(o, u) { if (typeof u === "bigint") { o.x *= u; return typeof o.x; } return "o"; }',
    ],
    ["unary - on a narrowed BigInt", 'function f(t) { if (typeof t === "bigint") return typeof -t; return "o"; }'],
    [
      "binary * on narrowed BigInts",
      'function f(t, u) { if (typeof t === "bigint" && typeof u === "bigint") return typeof (t * u); return "o"; }',
    ],
    ["unary - on a narrowed number", 'function f(t) { if (typeof t === "number") return typeof -t; return "o"; }'],
    [
      "*= on narrowed numbers",
      'function f(t, u) { if (typeof t === "number" && typeof u === "number") { t *= u; return typeof t; } return "o"; }',
    ],
  ])("compiles %s", async (_, source) => {
    const result = await compilePrepared(source, options(), undefined, "refuse");
    expect(result.errors).toEqual([]);
    expect(result.success).toBe(true);
  });
});
