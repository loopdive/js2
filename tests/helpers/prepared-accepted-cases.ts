// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8335, #8349) Programs the strict Prepared standalone entry must accept and answer like node. Every program runs
// twice: as written (node's answers return) and with one answer replaced by a wrong one (it throws), so a pass cannot
// come from a check that never ran.
import { afterEach, expect, it, vi } from "vitest";
import * as gc from "../../src/codegen/index.js";
import * as linear from "../../src/codegen-linear/index.js";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../../src/test262/test262-prepared-entry.js";

const options: Test262CompileOptions = {
  wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
  backend: "wasmgc",
  target: "standalone",
  sourceMap: false,
  optimize: false,
  emitWat: false,
  fileName: "test.js",
  allowJs: true,
  // As the test262 runner compiles: JavaScript is not held to the checker's operand rules (`1n < 2`, `1n + 1`).
  skipSemanticDiagnostics: true,
};

afterEach(() => vi.restoreAllMocks());

/** Compile through the strict Prepared entry with no abort body, run the top-level code and report whether it threw. */
async function run(source: string): Promise<"returned" | "threw"> {
  for (const spy of [
    vi.spyOn(gc, "generateModule"),
    vi.spyOn(gc, "generateMultiModule"),
    vi.spyOn(linear, "generateLinearModule"),
    vi.spyOn(linear, "generateLinearMultiModule"),
  ])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  const result = await compile(source, options);
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  try {
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

/** Each program carries node's answers; `[right, wrong]` is the one answer the second run replaces. */
export const acceptedOnPrepared = (cases: readonly (readonly [string, string, readonly [string, string]])[]) =>
  it.each(cases)("%s", async (_, source, [right, wrong]) => {
    expect(source).toContain(right);
    expect(await run(source)).toBe("returned");
    expect(await run(source.replace(right, wrong))).toBe("threw");
  });
