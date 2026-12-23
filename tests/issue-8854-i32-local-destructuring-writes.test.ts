// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8854 — the i32-local promotion (`collectI32CoercedLocals`) missed two destructuring writes, so the local kept an
// i32 slot although the write can store any number: a property target with a default (`{ p: a = 0 } = o`) and a
// parenthesised loop head (`for ((a) of xs)`).
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { collectI32CoercedLocals } from "../src/ir/analysis/i32-coerced-locals.js";
import { ts } from "../src/ts-api.js";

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
  ["let a: number = 0; for ({ p: a = 0 } of [{ p: 1.5 }]) {} return a;", 1.5],
  // Already right before: the same writes without the default and without the parentheses.
  ["let a: number = 0; ({ p: a } = { p: 1.5 }); return a;", 1.5],
  ["let a: number = 0; for (a of [1.5, 2.5]) {} return a;", 2.5],
  ["let a: number = 0; for (let i = 0; i < 5; i++) a = (a + i) | 0; return a;", 10],
  // Promoted since the depth limit of 64 wrappers went away.
  [`let a: number = 0; a = ${"(".repeat(70)}7${")".repeat(70)}; return a;`, 7],
];

function promoted(body: string): string[] {
  const file = ts.createSourceFile("test.ts", `function f(o: any, xs: any) { ${body} }`, ts.ScriptTarget.Latest, true);
  return [...collectI32CoercedLocals(file.statements[0] as ts.FunctionDeclaration)].sort();
}

// [function body, the locals that get an i32 slot]
const PROMOTED: readonly (readonly [string, readonly string[]])[] = [
  ["let a = 0; let b = 1; const next = (a + b) | 0; a = b; b = next;", ["a", "b", "next"]],
  ["let a = 0; a = a + 1;", []],
  ["let a = 0; a &= 3; a <<= 1; let b = 0; b >>>= 1; let c = 0; c++;", ["a"]],
  ["let a = -1; let b = -0; let c = ~a; let d = 3000000000; let e = 1.5;", ["a", "c"]],
  ["let a = 0; const f = () => a;", []],
  ["let a = 0; { let a = 1; }", []],
  ["let a = 0; ({ p: a = 0 } = o);", []],
  ["let a = 0; ({ p: [a] } = o); let b = 0; [...[b]] = o; let c = 0; ({ c = 1 } = o);", []],
  ["let a = 0; [a!] = o; let b = 0; ({ p: b as any } = o);", []],
  ["let a = 0; for ((a) of xs) {} let b = 0; for (b in o) {} let c = 0; for ([c] of xs) {}", []],
  ["let a = 0; let b = 0; b = a; ({ p: a = 0 } = o);", []],
  ["let a = 0; o.p = 1.5; o[a] = 2.5;", ["a"]],
];

describe("#8854 — which locals the analysis promotes", () => {
  for (const [body, expected] of PROMOTED) {
    it(body, () => expect(promoted(body)).toEqual(expected));
  }
});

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
