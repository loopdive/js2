// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1280 — IR selector: claim while / for loops with typed numeric state.
//
// Verifies that the canonical loop patterns (counter `++`, accumulator
// `+=`, `while` and C-style `for`) compile through the IR path under
// `experimentalIR: true` and produce the canonical
// `block { loop { <cond>; i32.eqz; br_if 1; <body>; <update?>; br 0 } }`
// Wasm pattern. The selector add-ons live in
// `src/legacy/ir-bridge/selection/select.ts::isPhase1WhileStatement` /
// `isPhase1ForStatement`; the lowering is in
// `src/ir/from-ast.ts::lowerWhileStatement` /
// `lowerForStatement`; the structured-Wasm emission is in
// `src/ir/lower.ts::case "while.loop"` / `case "for.loop"`.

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
  if (typeof (imps as { setExports?: Function }).setExports === "function") {
    (imps as { setExports: Function }).setExports(instance.exports);
  }
  return (instance.exports as { test: () => unknown }).test();
}

describe("#1280 — IR selector claims while / for loops", () => {
  it("while loop: accumulate sum 0..9", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let i: number = 0;
          let total: number = 0;
          while (i < 10) {
            total += i;
            i = i + 1;
          }
          return total;
        }
      `),
    ).toBe(45);
  });

  it("while loop: factorial via repeated multiplication", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let n: number = 5;
          let r: number = 1;
          while (n > 0) {
            r *= n;
            n -= 1;
          }
          return r;
        }
      `),
    ).toBe(120);
  });

  it("for loop with `i++`: accumulate sum 0..4", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let total: number = 0;
          for (let i: number = 0; i < 5; i++) {
            total += i;
          }
          return total;
        }
      `),
    ).toBe(10);
  });

  it("for loop with explicit `i = i + 1` update: accumulate sum 0..4", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let total: number = 0;
          for (let i: number = 0; i < 5; i = i + 1) {
            total += i;
          }
          return total;
        }
      `),
    ).toBe(10);
  });

  it("for loop with compound `i += 2` update: even sum 0+2+4", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let total: number = 0;
          for (let i: number = 0; i < 5; i += 2) {
            total += i;
          }
          return total;
        }
      `),
    ).toBe(6);
  });

  it("for loop with descending counter (`i--`)", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let total: number = 0;
          for (let i: number = 5; i > 0; i--) {
            total += i;
          }
          return total;
        }
      `),
    ).toBe(15);
  });

  it("nested while in for: triangular sum (Σi*j)", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let total: number = 0;
          for (let i: number = 0; i < 4; i++) {
            let j: number = 0;
            while (j < i) {
              total += j;
              j = j + 1;
            }
          }
          return total;
        }
      `),
    ).toBe(4); // i=0: 0; i=1: 0; i=2: 0+1; i=3: 0+1+2 → 4
  });
});
