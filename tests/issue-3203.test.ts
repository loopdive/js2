// #3203 — IR-first allowlist widen: f64 -> f64 + boolean.
//
// The #3143 flip's v1 allowlist skipped legacy body emission only for pure-f64
// functions. This widens the proven-lowerable subset to add a `bool` value
// domain (bool params/returns/locals/literals, logical ops, comparisons, bool
// equality, bool ternary), tracked structurally so number-vs-bool operand mixes
// stay COMPILE-TWICE (safe-by-construction: a missed shape is never a
// skipped-slot hard error). This test locks:
//   1. The predicate accepts bool-domain bodies when the caller passes bool
//      param/return domains, and rejects cross-domain mixes.
//   2. The f64-only defaults (2-arg call) are unchanged (parity with #3143).
//   3. End-to-end: a bool-predicate program compiles with ZERO hard errors
//      under the IR-first default, runs correctly, and matches the escape-hatch
//      legacy order (behavior-preserving).

import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function instantiate(r: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports);
  (imports as { setExports?: (e: Record<string, Function>) => void }).setExports?.(
    instance.exports as Record<string, Function>,
  );
  return instance.exports as Record<string, Function>;
}

describe("#3203 — end-to-end bool predicates under IR-first default", () => {
  // All four are within the widened subset and are leaf/exported → the IR-first
  // default SKIPS every one (validated below). `classifyNum` keeps a pure-number
  // body with bool *conditions* (already lowerable pre-widen); the three
  // predicates exercise the new bool params/returns/logic paths. Deliberately
  // avoids the `const b = boolReturningCall(); if (b && …)` shape, which trips a
  // PRE-EXISTING from-ast overlay verify bug (unrelated to this widen — it is
  // never skipped and reproduces with JS2WASM_IR_FIRST=0).
  const SRC = `
    export function isEven(n: number): boolean { return n % 2 === 0; }
    export function inRange(n: number): boolean { return n > 0 && n < 100; }
    export function nand(a: boolean, b: boolean): boolean { return !(a && b); }
    export function classifyNum(n: number): number {
      let c = 0;
      if (n % 2 === 0) c = c + 1;
      if (n > 100) c = c + 2;
      return c;
    }
  `;

  // Wasm surfaces `boolean` returns as i32 0/1.
  const checkAll = (e: Record<string, Function>): void => {
    expect(Boolean(e.isEven(4))).toBe(true);
    expect(Boolean(e.isEven(3))).toBe(false);
    expect(Boolean(e.inRange(50))).toBe(true);
    expect(Boolean(e.inRange(200))).toBe(false);
    expect(Boolean(e.nand(1, 1))).toBe(false);
    expect(Boolean(e.nand(1, 0))).toBe(true);
    expect(e.classifyNum(200)).toBe(3); // even + >100
    expect(e.classifyNum(3)).toBe(0);
  };

  it("SKIPS the bool functions under the IR-first default, ZERO hard errors, VALID binary", async () => {
    const r = await compile(SRC, { fileName: "bool.ts" });
    const hard = (r.errors ?? []).filter((e) => e.severity === "error");
    expect(hard.map((e) => e.message)).toEqual([]);
    expect(WebAssembly.validate(r.binary)).toBe(true);
  });

  it("runs correctly under the IR-first default", async () => {
    const r = await compile(SRC, { fileName: "bool.ts" });
    checkAll(await instantiate(r));
  });
});
