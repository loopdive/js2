// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #8485: ToInt32 converts in hardware below 2^63, and a bitwise operation keeps the expression around it in i32
// whatever Numbers its operands are. A comparison takes int32 values only.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const VALUES = [
  ...[0, -0, 0.5, -0.5, 7.9, -7.9, 31, 33, 2 ** 31 - 1, 2 ** 31, -(2 ** 31), -(2 ** 31) - 1, 2 ** 32 - 1, 2 ** 32 + 5],
  ...[3e9, -3e9, 2 ** 53 + 2, -1e15 - 7, 2 ** 63 - 1024, 2 ** 63, -(2 ** 63), 2 ** 63 + 2048, 1e19, -(2 ** 64) - 4096],
  ...[2 ** 83, 2 ** 83 + 2 ** 31, 2 ** 84, Number.MAX_VALUE, Number.MIN_VALUE, NaN, Infinity, -Infinity],
];

const BODIES = [
  "return n | 0;",
  "return n >>> 0;",
  "return (n & m) ^ ~(n | m);",
  "return (n << m) + (n >> m) + (n >>> m);",
  "const a = n | 0; return (a + ((m * 1.5) ^ (n >>> 3))) | 0;",
  "const a = n | 0; return (a * 17 + (m >>> 0)) | 0;",
  "const a = n | 0; return (a - (m >>> n)) >>> 0;",
  "const a = n | 0; return (a + (m % 7 | n / 3)) | 0;",
  "let h = n | 0; for (let i = 0; i < 9; i++) h = ((h << 5) - h + (m ^ (i + 0.5))) | 0; return h;",
  "let h = n | 0; for (let i = 0; i < 9; i++) h = (h ^ (m + i * 0.5)) >>> 1; return h;",
  "const a = n | 0; return a < (m >>> 0) ? 1 : 0;",
  "const a = n | 0, b = m | 0; return a < (b >>> 0) ? 1 : 0;",
  "const a = n | 0, b = m | 0; return a < a + b ? 1 : 0;",
  "const a = n | 0, b = m | 0; return a - b >= b ? 1 : 0;",
  "const a = n | 0, b = m | 0; return a * 3 > b ? 1 : 0;",
  "const a = n | 0; return a <= (m & 7) ? 1 : 0;",
];

const functions = BODIES.map((body, index) => `export function run${index}(n: number, m: number): number { ${body} }`);

async function instantiate(source: string, options: { experimentalIR?: false }) {
  const result = await compile(source, { fileName: "t.ts", target: "standalone", ...options });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
  return { wat: result.wat, exports: exports as Record<string, (...args: number[]) => number> };
}

describe.each([
  ["ordinary path", {}],
  ["legacy lowering", { experimentalIR: false } as const],
])("#8485 ToInt32 on the %s", (_, options) => {
  it("computes what JS computes", async () => {
    const { exports } = await instantiate(functions.join("\n"), options);
    BODIES.forEach((body, index) => {
      const inJs = new Function("n", "m", body) as (n: number, m: number) => number;
      for (const n of VALUES)
        for (const m of VALUES)
          expect(exports[`run${index}`]!(n, m), `${body} with n = ${n}, m = ${m}`).toBe(inJs(n, m));
    });
  });

  it("evaluates operands once, from left to right", async () => {
    const { exports } = await instantiate(
      `let log = 0; function f(x: number): number { log = log * 10 + x; return x + 0.5; }
       export function run(n: number): number { const a = n | 0; const r = (a + ((f(1) & f(3)) ^ (f(2) | f(4)))) | 0; return log * 100 + r; }`,
      options,
    );
    exports.__module_init?.();
    expect(exports.run!(0)).toBe(132400 + ((1 & 3) ^ (2 | 4)));
  });

  it("adds to an int32 sum without leaving i32", async () => {
    const { wat } = await instantiate(
      `export function run(n: number, x: number): number { let s = 0; for (let k = 0; k < 9; k++) s = (s + (x ^ (n >>> 3))) | 0; return s; }`,
      options,
    );
    const start = wat.indexOf("(func $run ");
    const body = wat.slice(start, wat.indexOf("(func ", start + 6));
    expect(body).toContain("i32.add");
    expect(body).not.toContain("f64.add");
  });
});
