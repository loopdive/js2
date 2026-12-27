// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1315 — `import.defer(...)` and `import.source(...)` early error detection.
//
// A call without a specifier is an early error, also in code that never runs; a module that is not there is named.

import { describe, expect, it } from "vitest";

import { compile } from "../src/index.js";

async function compileAndCollect(src: string): Promise<{
  success: boolean;
  errors: { severity: string; message: string }[];
}> {
  const r = await compile(src, { fileName: "test.ts", emitWat: false });
  return {
    success: r.success,
    errors: r.errors.map((e) => ({ severity: e.severity, message: e.message })),
  };
}

function hasErrorMatching(errors: { severity: string; message: string }[], pattern: RegExp): boolean {
  return errors.some((e) => e.severity === "error" && pattern.test(e.message));
}

describe("#1315 import.defer / import.source early error detection", () => {
  describe("graceful handling (no Debug Failure crash)", () => {
    it.each(["import", "import.defer", "import.source"])("%s() of a module that is not there", async (call) => {
      const { success, errors } = await compileAndCollect(
        `async function f() { await ${call}('./x.js'); }\nexport {};\n`,
      );
      expect(success).toBe(false);
      expect(hasErrorMatching(errors, /the module '\.\/x\.js'/)).toBe(true);
    });

    it("does not crash on import.defer with no arguments", async () => {
      const { errors } = await compileAndCollect(`async function f() { return await import.defer(); }\nexport {};\n`);
      expect(hasErrorMatching(errors, /import\.defer\(\) requires at least one argument/)).toBe(true);
      expect(errors.some((e) => /Debug Failure/.test(e.message))).toBe(false);
    });
  });

  describe("early-error detection (catches dead code)", () => {
    it("flags import.defer() inside an unreferenced async arrow function (test262 negative-test pattern)", async () => {
      // This is the exact shape of test262 invalid/...-import-defer-assignment-expr-not-optional.js
      // The arrow function is never invoked, so without an early-error pass the codegen never visits
      // the body — but the test262 driver still expects compilation to reject the source as a SyntaxError.
      const { errors } = await compileAndCollect(`(async () => {\n  await import.defer()\n});\nexport {};\n`);
      expect(hasErrorMatching(errors, /import\.defer\(\) requires at least one argument/)).toBe(true);
    });

    it("flags import.source() inside an unreferenced async arrow function", async () => {
      const { errors } = await compileAndCollect(`(async () => await import.source());\nexport {};\n`);
      expect(hasErrorMatching(errors, /import\.source\(\) requires at least one argument/)).toBe(true);
    });
  });

  describe("regressions: legitimate import forms keep working", () => {
    it("import.meta access compiles without error", async () => {
      const { errors } = await compileAndCollect(`function f() { return import.meta; }\nexport {};\n`);
      expect(errors.filter((e) => e.severity === "error")).toHaveLength(0);
    });

    it("import.meta.url access compiles without error", async () => {
      const { errors } = await compileAndCollect(`function f() { return (import.meta as any).url; }\nexport {};\n`);
      expect(errors.filter((e) => e.severity === "error")).toHaveLength(0);
    });
  });
});
