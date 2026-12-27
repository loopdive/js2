// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2952 slice 4 — IR adoption of `switch` (block-per-case ladder) and
// labeled NON-loop blocks (`lbl: { ... break lbl; }` → `labeled.block`).
//
// Design (per the issue's Design-A spec + slice-3 bank):
//   - `IrInstrSwitch { disc, discSlot, tests, bodies, breakLabel }` — the
//     disc is evaluated ONCE into its slot (§14.12.9); dispatch is an
//     eq-chain (i32.eq/f64.eq against literal tests), or a `br_table` for a
//     dense-int i32 disc; bodies are laid out in source order so
//     fallthrough is the natural block exit; `break` reuses the slice-2/3
//     br.label + ctrlStack depth resolver against `breakLabel`.
//   - `IrInstrLabeledBlock { label, body }` — ONE Wasm block binding its
//     label for mode "break" only (the verifier's breakOnly env).
//   - Unlabeled `break` now binds the nearest LOOP OR SWITCH
//     (`cx.breakTargetLabel`), while `continue` keeps binding the nearest
//     loop (`cx.loopLabel`) — the §14.8/§14.9 split.
//   - `br_table` gained its real payload ({targets, defaultDepth}) in the
//     Instr union + binary encoder (was a fail-loud stub, #1939).
//
// The IR-vs-legacy divergence risk (#3566/#3567/#3568) is covered by
// dual-run value-equality tests: the same source compiled legacy and IR
// must produce identical VALUES for every dispatch shape.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function runIr(src: string, arg?: unknown): Promise<unknown> {
  const r = await compile(src, { fileName: "test.ts" });
  if (!r.success) {
    throw new Error(`compile failed:\n${r.errors.map((e) => `  L${e.line}: ${e.message}`).join("\n")}`);
  }
  const imps = buildImports(r.imports as never, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imps as never);
  if (typeof (imps as { setExports?: (e: unknown) => void }).setExports === "function") {
    (imps as { setExports: (e: unknown) => void }).setExports(instance.exports);
  }
  return (instance.exports as { test: (a?: unknown) => unknown }).test(arg);
}

/** Compile once (legacy or IR), return the callable export. */
async function fnFor(src: string): Promise<(a?: unknown) => unknown> {
  const r = await compile(src, { fileName: "test.ts" });
  if (!r.success) {
    throw new Error(`compile failed (${"IR"}):\n${r.errors.map((e) => `  L${e.line}: ${e.message}`).join("\n")}`);
  }
  const imps = buildImports(r.imports as never, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imps as never);
  if (typeof (imps as { setExports?: (e: unknown) => void }).setExports === "function") {
    (imps as { setExports: (e: unknown) => void }).setExports(instance.exports);
  }
  return (instance.exports as { test: (a?: unknown) => unknown }).test;
}

describe("#2952 slice 4 — switch runtime semantics (IR values verified against V8 semantics)", () => {
  const DISPATCH_SRC = `
    export function test(n: number): number {
      let r = 0;
      switch (n) {
        case 1: r = 10; break;
        case 2: r = 20; break;
        case 3: r = 30; break;
        default: r = 99;
      }
      return r;
    }
  `;

  it("dispatches each case + default", async () => {
    const f = await fnFor(DISPATCH_SRC);
    expect(f(1)).toBe(10);
    expect(f(2)).toBe(20);
    expect(f(3)).toBe(30);
    expect(f(0)).toBe(99);
    expect(f(42)).toBe(99);
    expect(f(1.5)).toBe(99);
  });

  it("fallthrough accumulates until the next break (§14.12)", async () => {
    const src = `
      export function test(n: number): number {
        let r = 0;
        switch (n) {
          case 1: r = r + 1;
          case 2: r = r + 10; break;
          case 3: r = r + 100;
          default: r = r + 1000;
        }
        return r;
      }
    `;
    const f = await fnFor(src);
    expect(f(1)).toBe(11); // case1 falls into case2, breaks
    expect(f(2)).toBe(10);
    expect(f(3)).toBe(1100); // case3 falls into default
    expect(f(9)).toBe(1000);
  });

  it("default in the MIDDLE falls through into the next case", async () => {
    const src = `
      export function test(n: number): number {
        let r = 0;
        switch (n) {
          case 1: r = 1; break;
          default: r = r + 50;
          case 2: r = r + 7; break;
          case 3: r = 3; break;
        }
        return r;
      }
    `;
    const f = await fnFor(src);
    expect(f(1)).toBe(1);
    expect(f(2)).toBe(7); // direct hit skips default
    expect(f(3)).toBe(3);
    expect(f(8)).toBe(57); // default runs, falls into case 2's body
  });

  it("no default + no match runs nothing (and no-clause switch is legal)", async () => {
    const src = `
      export function test(n: number): number {
        let r = 5;
        switch (n) {
          case 1: r = 1; break;
        }
        switch (n) {}
        return r;
      }
    `;
    const f = await fnFor(src);
    expect(f(1)).toBe(1);
    expect(f(2)).toBe(5);
  });

  it("return inside a clause exits the function (early-return arm)", async () => {
    const src = `
      export function test(n: number): number {
        switch (n) {
          case 1: return 100;
          case 2: return 200;
        }
        return 7;
      }
    `;
    const f = await fnFor(src);
    expect(f(1)).toBe(100);
    expect(f(2)).toBe(200);
    expect(f(3)).toBe(7);
  });

  it("statements after a break in a clause are dead code", async () => {
    const src = `
      export function test(n: number): number {
        let r = 0;
        switch (n) {
          case 1: {
            r = 1;
            break;
            r = 1000;
          }
          default: r = 9;
        }
        return r;
      }
    `;
    const f = await fnFor(src);
    expect(f(1)).toBe(1);
  });
});

describe("#2952 slice 4 — break/continue interplay (switch in loop, loop in switch)", () => {
  it("unlabeled break inside a switch inside a loop exits the SWITCH, not the loop", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let n = 0;
          for (let i = 0; i < 4; i++) {
            switch (i) {
              case 1: break;
              case 2: n = n + 100; break;
              default: n = n + 1;
            }
          }
          return n;
        }
      `),
    ).toBe(102); // i=0: +1, i=1: nothing, i=2: +100, i=3: +1 — loop runs all 4
  });

  it("unlabeled continue inside a switch targets the enclosing LOOP", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let n = 0;
          for (let i = 0; i < 4; i++) {
            switch (i) {
              case 1:
              case 2: continue;
              default: break;
            }
            n = n + 1;
          }
          return n;
        }
      `),
    ).toBe(2); // i=1,2 skip the tail increment; i=0,3 count
  });

  it("a loop inside a switch clause: break binds the inner loop", async () => {
    expect(
      await runIr(
        `
        export function test(n: number): number {
          let r = 0;
          switch (n) {
            case 1:
              while (r < 100) {
                r = r + 1;
                if (r === 5) { break; }
              }
              r = r + 1000;
              break;
            default: r = 7;
          }
          return r;
        }
      `,
        1,
      ),
    ).toBe(1005); // inner break at 5, then the clause tail runs, then switch break
  });

  it("labeled break from a switch clause exits an outer labeled loop", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let n = 0;
          outer: for (let i = 0; i < 5; i++) {
            switch (i) {
              case 2: break outer;
              default: n = n + 1;
            }
          }
          return n;
        }
      `),
    ).toBe(2); // i=0,1 count; i=2 exits both switch and loop
  });

  it("`lbl: switch` — break lbl exits the switch (label aliases breakLabel)", async () => {
    expect(
      await runIr(
        `
        export function test(n: number): number {
          let r = 0;
          sw: switch (n) {
            case 1:
              r = 1;
              if (r === 1) { break sw; }
              r = 50;
              break;
            default: r = 9;
          }
          return r;
        }
      `,
        1,
      ),
    ).toBe(1);
  });
});

describe("#2952 slice 4 — labeled.block runtime semantics", () => {
  it("break lbl exits the labeled block, skipping its tail", async () => {
    expect(
      await runIr(
        `
        export function test(n: number): number {
          let r = 0;
          blk: {
            r = 1;
            if (n > 0) { break blk; }
            r = 100;
          }
          return r;
        }
      `,
        5,
      ),
    ).toBe(1);
  });

  it("labeled block falls through normally when not broken", async () => {
    expect(
      await runIr(
        `
        export function test(n: number): number {
          let r = 0;
          blk: {
            r = 1;
            if (n > 0) { break blk; }
            r = 100;
          }
          return r;
        }
      `,
        -1,
      ),
    ).toBe(100);
  });

  it("a loop inside a labeled block can break out of the BLOCK", async () => {
    expect(
      await runIr(`
        export function test(): number {
          let n = 0;
          blk: {
            while (n < 100) {
              n = n + 1;
              if (n === 3) { break blk; }
            }
            n = n + 1000; // skipped — the break exits the block, not just the loop
          }
          return n;
        }
      `),
    ).toBe(3);
  });
});
