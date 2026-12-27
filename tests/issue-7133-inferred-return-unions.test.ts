// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

describe("inferred literal unions at function returns", () => {
  const cases = [
    {
      name: "four-argument early-return numeric literals",
      source: `function g(a,b,c,d) { if (a > 2) return 1; return 0; }
        export function run() { return g(3,0,0,0) * 10 + g(0,0,0,0); }`,
      expected: 10,
    },
    {
      name: "signed fractional literals",
      source: `function g(n) { if (n > 0) return -1.25; return 2.5; }
        export function run() { return g(1) * 10 + g(0); }`,
      expected: -10,
    },
    {
      name: "string literals",
      source: `function g(n) { if (n > 0) return 'abc'; return 'z'; }
        export function run() { return g(1).length * 10 + g(0).length; }`,
      expected: 31,
    },
  ];

  for (const target of ["standalone"] as const) {
    for (const testCase of cases) {
      it(`${testCase.name} emits an IR body and preserves both branches (${target})`, async () => {
        const result = await compile(testCase.source, {
          allowJs: true,
          fileName: "return-unions.js",
          skipSemanticDiagnostics: true,
          target,
        });
        expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
        const imports = target === "gc" ? buildImports(result.imports, {}, result.stringPool) : {};
        const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
        (imports as { setExports?: (exports: object) => void }).setExports?.(instance.exports);
        (instance.exports.__module_init as (() => void) | undefined)?.();
        expect((instance.exports.run as () => number)()).toBe(testCase.expected);
      });
    }
  }
});
