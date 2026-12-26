// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3783 — function-local `var` adoption. The selector proves that every
// accepted binding is observationally equivalent to the IR's lexical
// local/slot representation before the function is claimed.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function compileNumberExport(
  source: string,
  exportName: string,
): Promise<{ fn: (...args: number[]) => number; emitted: ReadonlySet<string> }> {
  const result = await compile(source, { fileName: "var.ts" });
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join("\n"));
  const imports = buildImports(result.imports as never, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports as never);
  if (typeof (imports as { setExports?: (exports: unknown) => void }).setExports === "function") {
    (imports as { setExports: (exports: unknown) => void }).setExports(instance.exports);
  }
  return {
    fn: (instance.exports as Record<string, (...args: number[]) => number>)[exportName]!,
    emitted: new Set(
      (result.irOutcomes ?? []).filter((outcome) => outcome.kind === "emitted").map((outcome) => outcome.displayName),
    ),
  };
}

describe("#3783 — function-local var execution", () => {
  it("executes body and loop-carried bindings", async () => {
    const { fn } = await compileNumberExport(
      `
        export function sum(n: number): number {
          var total = 0;
          for (var i = 0; i < n; i++) {
            total += i;
          }
          return total;
        }
      `,
      "sum",
    );
    expect(fn(0)).toBe(0);
    expect(fn(1)).toBe(0);
    expect(fn(8)).toBe(28);
  });

  it("executes branch-local declarations", async () => {
    const { fn } = await compileNumberExport(
      `
        export function choose(flag: boolean): number {
          if (flag) {
            var yes = 7;
            return yes;
          } else {
            var no = 9;
            return no;
          }
        }
      `,
      "choose",
    );
    expect(fn(1)).toBe(7);
    expect(fn(0)).toBe(9);
  });
});
