// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — long top-level code is cut into functions of a bounded size (`src/shared/module-init-chunk-plan.ts`).
import { describe, expect, it } from "vitest";
import { compile as compilePrepared } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { allAnswers } from "./helpers/both-answers.js";

describe("#7106 chunked <module-init> lowered by the IR", () => {
  it(
    "chunks the initializer on the prepared whole-IR route, which used to emit one unbounded body",
    { timeout: 180_000 },
    async () => {
      const steps = Array.from({ length: 400 }, (_, i) => i);
      for (const target of ["standalone"] as const) {
        const result = await compilePrepared(
          [
            "let tick: number = 0;",
            ...steps.map((step) => `tick = (tick * 31 + ${step}) % 1000003;`),
            "export function main(): number { return tick; }",
          ].join("\n"),
          {
            wholeProgram: { kind: "prepared-program-required", version: 1 },
            target,
            backend: "wasmgc",
            sourceMap: false,
            optimize: false,
            emitWat: true,
            fileName: "entry.ts",
          },
        );
        expect(result.success, JSON.stringify(result.errors)).toBe(true);
        // 1 declaration + 400 statements in chunks of 16: 26 chunks, two dispatchers.
        expect([...(result.wat ?? "").matchAll(/\(func \$__module_init_chunk_\d+ /g)]).toHaveLength(26);
        const exports = instantiatePreparedArtifact(result).instance.exports as Record<string, () => number>;
        // The initializer runs from the start section unless the route exports it.
        (exports.__module_init ?? exports._start)?.();
        expect(exports.main!()).toBe(steps.reduce((tick, step) => (tick * 31 + step) % 1000003, 0));
      }
    },
  );

  it("a class whose static method is empty", async () => {
    const { js2, node } = await allAnswers(
      "class C { constructor() {} static m() {} }\nvar x = C;\nexport function probe() { return x.name + x.m(); }",
    );
    expect(js2).toEqual(node);
  });

  it.each([0, 40])("a bare null condition after %d statements", async (statements) => {
    const { js2, node } = await allAnswers(
      [
        "let c: number = 0;",
        "let t: number = 0;",
        ...Array.from({ length: statements }, () => "t = t + 1;"),
        "if (null) { c = 2; } else { c = c + 1; }",
        "export function probe(): number { return c * 100 + t; }",
      ].join("\n"),
    );
    expect(js2).toEqual(node);
  });
});
