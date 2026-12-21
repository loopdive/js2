// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, describe, expect, it, vi } from "vitest";

import * as inliner from "../src/ir/passes/inline-small.js";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

describe("#2856 — inline-small nested-buffer caller containment", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps an inlinable result live through for/while nested buffers", async () => {
    const pass = vi.spyOn(inliner, "inlineSmall");
    const result = await compile(
      `
        function leaf(n: number): number { return n + 1; }

        export function run(n: number): number {
          const scale = leaf(n);
          let total = 0;
          for (let i = 0; i < scale * 3; i += scale) {
            if (i < scale * 2) {
              total += scale;
            }
          }
          let j = 0;
          while (j < scale * 2) {
            total += scale;
            j += scale;
          }
          return total;
        }
      `,
      {
        fileName: "issue-2856-inline-small-buffer-caller.ts",
        experimentalIR: true,
        trackFallbacks: true,
      },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    expect(result.irCompiledFuncs ?? []).toEqual(expect.arrayContaining(["leaf", "run"]));
    expect(result.irPostClaimErrors ?? []).toEqual([]);

    // Later Wasm passes can inline leaf independently. Inspect the IR barrier here.
    const outputs = pass.mock.results.flatMap((entry) => (entry.type === "return" ? entry.value.functions : []));
    const caller = outputs.find((fn) => fn.name === "run");
    const leaf = outputs.find((fn) => fn.name === "leaf");
    expect(leaf).toBeDefined();
    expect(
      caller?.blocks.some((block) =>
        block.instrs.some(
          (op) => op.kind === "call" && op.target.binding.kind === "unit" && op.target.binding.unitId === leaf?.unitId,
        ),
      ),
    ).toBe(true);

    const imports = buildImports(result.imports, undefined, result.stringPool);
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setExports?.(instance.exports as Record<string, Function>);
    const run = instance.exports.run as (n: number) => number;
    for (const n of [0, 2, 5]) expect(run(n)).toBe(4 * (n + 1));
  });
});
