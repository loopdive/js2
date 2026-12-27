// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2952 slice 1 — IR adoption of `do { body } while (cond)`.
//
// A do-while is a POST-test loop: the body runs once unconditionally, then
// the condition decides whether to repeat. This slice reuses the existing
// `while.loop` IR node with a new `postCond: true` flag; only the lowering
// emission order flips (body → cond-check). No new instr kind, so every IR
// pass treats a do-while exactly as a while.
//
//   - selector:  src/legacy/ir-bridge/selection/select.ts::isPhase1DoStatement
//   - lowering:  src/ir/from-ast.ts::lowerDoStatement (postCond while.loop)
//   - emission:  src/ir/lower.ts::case "while.loop" (postCond branch)
//
// The distinguishing correctness check is that the body runs AT LEAST ONCE
// even when the condition is immediately false — a `while` would run zero
// times, a `do-while` runs one time. Bodies containing break/continue are
// (still) rejected by the selector's body-shape gate, so this slice only
// claims the multi-exit-free subset (the shared blocker tracked in #2952
// for switch / labeled break / for-in is unaffected).

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function runIr(src: string): Promise<unknown> {
  const r = await compile(src, { fileName: "test.ts" });
  if (!r.success) {
    throw new Error(`compile failed:\n${r.errors.map((e) => `  L${e.line}: ${e.message}`).join("\n")}`);
  }
  const imps = buildImports(r.imports as never, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imps as never);
  if (typeof (imps as { setExports?: (e: unknown) => void }).setExports === "function") {
    (imps as { setExports: (e: unknown) => void }).setExports(instance.exports);
  }
  return (instance.exports as { test: () => unknown }).test();
}

describe("#2952 slice 1 — IR claims do-while (post-test loops)", () => {
  it("body runs at least once even when cond is immediately false (vs while == 0)", async () => {
    // The defining do-while semantic: `do { x++ } while (false)` runs the
    // body ONCE, so x === 1. A `while (false)` loop would leave x === 0.
    expect(
      await runIr(`
        export function test(): number {
          let x: number = 0;
          do {
            x = x + 1;
          } while (x < 0);
          return x;
        }
      `),
    ).toBe(1);
  });

  it("counts 0..4 then stops (post-test bound)", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let sum: number = 0;
          let i: number = 0;
          do {
            sum = sum + i;
            i = i + 1;
          } while (i < 5);
          return sum;
        }
      `),
    ).toBe(0 + 1 + 2 + 3 + 4);
  });

  it("nested do-while inside a while body", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let total: number = 0;
          let a: number = 0;
          while (a < 3) {
            let b: number = 0;
            do {
              total = total + 1;
              b = b + 1;
            } while (b < 2);
            a = a + 1;
          }
          return total;
        }
      `),
    ).toBe(3 * 2);
  });
});
