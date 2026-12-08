// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile as compileOrdinary, compileToObject } from "../src/index.js";
import {
  compile,
  requiredPreparedEmission,
  requiredPreparedFrontendFailure,
} from "../src/test262/test262-prepared-entry.js";

const options = {
  fileName: "test.js",
  allowJs: true,
  scriptGoal: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  backend: "wasmgc",
  optimize: false,
  sourceMap: false,
} as const;
const prepared = { ...options, wholeProgram: { kind: "prepared-program-required", version: 1 } } as const;
const prelude = "function f() {}\n";

describe("#7760 argument lists", () => {
  it.each(["f(1,,2);", "new f(,2);", "f?.(1,,2);"])("records the parser rejection of %s", async (expression) => {
    const source = prelude + expression;
    const result = await compile(source, prepared);
    expect(result.success).toBe(false);
    expect(requiredPreparedEmission(result)).toBeUndefined();
    expect(requiredPreparedFrontendFailure(result)).toMatchObject({
      phase: "syntax",
      diagnostics: [{ code: 1135, severity: "error", line: 2 }],
      sources: [{ file: "test.js", text: source }],
    });
  });

  it("rejects a missing argument before ordinary binary or object emission", async () => {
    const source = prelude + "f(1,,2);";
    const binary = await compileOrdinary(source, options);
    const object = compileToObject(source, { ...options, target: "js-host" });
    for (const result of [binary, object]) {
      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 1135, severity: "error" })]),
      );
    }
  });

  it.each(["f(1,);", "[1,,2].length;"])("accepts valid syntax in %s", async (expression) => {
    const result = await compile(prelude + expression, prepared);
    expect(result.success).toBe(true);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedFrontendFailure(result)).toBeUndefined();
  });
});
