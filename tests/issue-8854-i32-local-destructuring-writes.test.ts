// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8854 — the i32-local promotion (`collectI32CoercedLocals`) missed two destructuring writes, so the local kept an
// i32 slot although the write can store any number: a property target with a default (`{ p: a = 0 } = o`) and a
// parenthesised loop head (`for ((a) of xs)`).
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function runMain(body: string, experimentalIR?: false): Promise<number> {
  const source = `export function main(): number { ${body} }`;
  const result = await compile(source, { fileName: "test.ts", target: "standalone", experimentalIR });
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join(" | "));
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports.main as () => number)();
}

// [program body, what JavaScript returns]
const CASES: readonly (readonly [string, number])[] = [
  ["let a: number = 0; const o = { p: 1.5 }; ({ p: a = 0 } = o); return a;", 1.5],
  ["let a: number = 0; const o = { p: 3000000000 }; ({ p: a = 0 } = o); return a;", 3000000000],
  ["let a: number = 0; for ((a) of [1.5, 2.5]) {} return a;", 2.5],
  // Already right before: the same writes without the default and without the parentheses.
  ["let a: number = 0; ({ p: a } = { p: 1.5 }); return a;", 1.5],
  ["let a: number = 0; for (a of [1.5, 2.5]) {} return a;", 2.5],
  // Still promoted: a local that only bitwise results reach.
  ["let a: number = 0; for (let i = 0; i < 5; i++) a = (a + i) | 0; return a;", 10],
];

describe("#8854 — a destructuring write keeps a local out of an i32 slot", () => {
  for (const experimentalIR of [undefined, false] as const) {
    const pipeline = experimentalIR === false ? "legacy" : "default";
    for (const [body, expected] of CASES) {
      it(`${pipeline}: ${body}`, async () => {
        expect(await runMain(body, experimentalIR)).toBe(expected);
      });
    }
  }
});
