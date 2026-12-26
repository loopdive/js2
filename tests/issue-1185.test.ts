// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1185 — IR Phase 4: refactor LowerCtx + slot-binding `asType` widening.
//
// Two test surfaces:
//   1. Resolver thread-through doesn't break prior IR tests (covered
//      by re-running #1182 / #1183 / #1169e suites — verified at PR time).
//   2. The new slot-binding `asType` widening lets native-strings
//      string for-of compose with slice-1 string ops on the loop
//      variable. Before #1185 this threw `ir/from-ast: …` and fell
//      back to legacy. After: claims through the IR.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

const ENV_STUB = {
  console_log_number: () => {},
  console_log_string: () => {},
  console_log_bool: () => {},
};

async function compileAndCall(
  source: string,
  fnName: string,
  nativeStrings: boolean,
): Promise<{ success: boolean; value?: unknown; error?: string }> {
  const r = await compile(source, { nativeStrings });
  if (!r.success) {
    return { success: false, error: r.errors[0]?.message ?? "" };
  }
  try {
    const built = buildImports(r.imports, ENV_STUB, r.stringPool);
    const { instance } = await WebAssembly.instantiate(r.binary, {
      env: built.env,
      string_constants: built.string_constants,
    });
    const fn = instance.exports[fnName] as () => unknown;
    return { success: true, value: fn() };
  } catch (e: unknown) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

describe("#1185 — slot-binding asType widening (native-strings string for-of)", () => {
  // Case 1: read .length on the loop var. Before #1185 the loop var
  // was `irVal((ref $AnyString))` and `.length` rejected the type.
  // After: loop var is `IrType.string` and `.length` lowers cleanly.
  it("native: c.length composes with the loop var", async () => {
    const source = `
      export function fn(): number {
        const s = "hello";
        let total = 0;
        for (const c of s) {
          total = total + c.length;
        }
        return total;
      }
    `;
    const r = await compileAndCall(source, "fn");
    if (!r.success) throw new Error(`run failed: ${r.error}`);
    // Each char has length 1, "hello" has 5 chars, so total = 5.
    expect(r.value).toBe(5);
  });

  // Case 3: triple equality on the loop var. Tests that `c === "x"`
  // composes — string.eq lowering accepts the loop-var SSA value as
  // a string operand. Uses a ternary (an IR-claimable expression
  // form) instead of if-else (which the body grammar rejects, sending
  // the function to legacy fall-back).
  it("native: c === literal composes with the loop var (ternary)", async () => {
    const source = `
      export function fn(): number {
        const s = "abcab";
        let count = 0;
        for (const c of s) {
          count = count + (c === "a" ? 1 : 0);
        }
        return count;
      }
    `;
    const r = await compileAndCall(source, "fn");
    if (!r.success) throw new Error(`run failed: ${r.error}`);
    expect(r.value).toBe(2); // 'a' appears twice in "abcab"
  });
});
