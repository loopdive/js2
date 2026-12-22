// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3760: a `for` counter lives in an `i32` slot only while every value it takes fits. Each program runs on the ordinary
 * pipeline, on the legacy lowering alone and on the Prepared pipeline against the JS engine. A counter that wraps may
 * never reach its bound, so every loop that could wrap also counts its iterations.
 */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { detectI32LoopVar } from "../src/ir/analysis/loop-counter.js";
import { ts } from "../src/ts-api.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

const LIMITED = "if (++s > 40) break;";
const big = "Number('3000000000')";

const PROGRAMS: Record<string, string> = {
  "a literal bound above int32": `let s = 0; for (let i = 0; i < 3000000000; i += 500000000) { ${LIMITED} } return s;`,
  "a step past int32 behind a bound inside it": `let s = 0; for (let i = 0; i < 2147483647; i += 2000000000) { ${LIMITED} } return s;`,
  "an inclusive bound at the int32 end": `let s = 0; for (let i = 2147483640; i <= 2147483647; i++) { ${LIMITED} } return s;`,
  "a bound below int32": `let s = 0; for (let i = 0; i > -3000000000; i -= 500000000) { ${LIMITED} } return s;`,
  "an unknown bound above int32": `let s = 0; const n = ${big}; for (let i = 0; i < n; i += 500000000) { ${LIMITED} } return s;`,
  "an unknown bound of NaN": `let s = 0; const n = Number('x'); for (let i = 0; i < n; i++) { ${LIMITED} } return s;`,
  "an unknown bound inside int32": `let s = 0; const n = Number('7'); for (let i = 0; i < n; i++) s += (i * 17) & 1023; return s;`,
  "an unknown fractional bound": `let s = 0; const n = Number('6.5'); for (let i = 0; i <= n; i++) s += i; return s;`,
  "an unknown bound that changes": `let s = 0; let n = Number('4'); for (let i = 0; i < n; i++) { if (i === 2) n = 8; s += i; } return s;`,
  "nested loops of which the inner one needs the general copy": `let s = 0; const n = Number('3'), m = ${big}; for (let i = 0; i < n; i++) for (let j = 0; j < m; j += 1000000000) s += j; return s;`,
  "leaving both copies": `let s = 0; const n = Number('9'); for (let i = 0; i < n; i++) { if (i === 1) continue; if (i === 5) break; s += i; } return s;`,
  "a body that adds a fraction": "let s = 0; for (let i = 0; i < 10; i++) { i += 0.5; s++; } return s;",
  "a body that assigns a fractional sum": "let s = 0; for (let i = 0; i < 10; i++) { i = i + 1.5; s++; } return s;",
  "a body that multiplies the counter": "let s = 0; for (let i = 1; i < 10; i++) { i *= 1.25; s++; } return s;",
  "a body that moves the counter past int32": `let s = 0; for (let i = 0; i < 10; i++) { if (s === 3) i += 4294967290; ${LIMITED} } return s;`,
  "a body that steps the counter": "let s = 0; for (let i = 0; i < 10; i++) { if (s % 2) i++; s += i; } return s;",
  "a var counter stored into after its loop": "let s = 0; for (var i = 0; i < 4; i++) s += i; i += 0.5; return s + i;",
};

const names = Object.keys(PROGRAMS);
const functions = names.map((name, index) => `export function run${index}(): number { ${PROGRAMS[name]} }`).join("\n");
const inJs = names.map((name) => new Function(PROGRAMS[name]!)());

function results(binary: Uint8Array): unknown[] {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {}).exports as Record<
    string,
    () => number
  >;
  exports.__module_init?.();
  return names.map((_, index) => exports[`run${index}`]!());
}

async function ordinary(source: string, options: { experimentalIR?: false } = {}) {
  const result = await compile(source, { fileName: "t.ts", target: "standalone", ...options });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  return result;
}

describe("#3760 the range of a for counter", () => {
  it("computes what JS computes on the ordinary pipeline", async () => {
    expect(results((await ordinary(functions)).binary)).toEqual(inJs);
  });

  it("computes what JS computes on the legacy lowering", async () => {
    expect(results((await ordinary(functions, { experimentalIR: false })).binary)).toEqual(inJs);
  });

  it("computes what JS computes on the Prepared pipeline", async () => {
    await yieldToRpc();
    const entries = names.map((_, index) => ({ name: `run${index}`, arity: 0 }));
    const untyped = functions.replaceAll("(): number", "()");
    const result = await compilePreparedBenchmark(typedEntryProgram(untyped, entries), { target: "standalone" });
    if (!result.ok) throw new Error(result.error);
    expect(results(result.binary)).toEqual(inJs);
  });

  const part = (step: string): string =>
    `export function part(n: number): number { let t = 0; for (let i = 0; i < 10; i++) { ${step}; t = (t + 1) | 0; } return t; }`;

  it.each([
    ["a sum", "i = i + n", (i: number, n: number) => i + n],
    ["+=", "i += n", (i: number, n: number) => i + n],
    ["-=", "i -= -n", (i: number, n: number) => i + n],
  ])("a body that stores %s of an unknown number", async (_, step, next) => {
    for (const options of [{}, { experimentalIR: false } as const]) {
      const { exports } = new WebAssembly.Instance(
        new WebAssembly.Module((await ordinary(part(step), options)).binary as BufferSource),
        {},
      );
      for (const n of [0.5, 0.25, 0.1, 1.5]) {
        let turns = 0;
        for (let i = 0; i < 10; i++, turns++) i = next(i, n);
        expect((exports.part as (n: number) => number)(n)).toBe(turns);
      }
    }
  });

  it.each([{}, { experimentalIR: false } as const])("keeps the int32 counter of a plain loop (%o)", async (options) => {
    const plain =
      "export function run(a: number[]): number { let s = 0; for (let i = 0; i < a.length; i++) s ^= i; return s; }";
    const { wat } = await ordinary(plain, options);
    const body = wat.slice(wat.indexOf("(func $run "), wat.indexOf("(func ", wat.indexOf("(func $run ") + 6));
    expect(body).toContain("i32.add");
    expect(body).not.toContain("f64.add");
  });

  it.each([
    ["for (let i = 0; i < 2147483647; i++) use(i);", { min: 0, max: 2147483647 }],
    ["for (let i = 0; i <= 2147483647; i++) use(i);", undefined],
    ["for (let i = 0; i < a.length; i += 4) use(i);", { min: 0, max: 2 ** 30 + 3 }],
    ["for (let i = 0; i < n; i++) use(i);", undefined],
    ["for (let i = 9; i >= 0; i--) use(i);", { min: -1, max: 9 }],
    ["for (let i = 0; i < 9; i++) { i += 2; }", { min: 0, max: 11 }],
    ["for (let i = 0; i < 9; i++) { while (use(i)) i++; }", undefined],
    ["for (let i = 0; i < 9; i++) { use(() => i++); }", undefined],
    ["for (let i = 0; i < 9; i++) { i -= 2; }", undefined],
  ])("%s", (source, range) => {
    const file = ts.createSourceFile("t.ts", source, ts.ScriptTarget.Latest, true);
    const counter = detectI32LoopVar(file.statements[0] as ts.ForStatement);
    expect(counter ? { min: counter.min, max: counter.max } : undefined).toEqual(range);
  });
});
