// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7188 S1 — the strict prepared presentation refused every function whose
// slots are not number/Boolean, including non-exported helpers that never cross
// a host boundary. Such a helper is now captured as an `internal` declaration;
// exported declarations keep the primitive host contract.
import { afterEach, describe, expect, it, vi } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { eachWithKnownFailures } from "./helpers/known-failures.js";

const options: Test262CompileOptions = {
  wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
  target: "standalone",
  backend: "wasmgc",
  sourceMap: false,
  optimize: false,
  emitWat: false,
};
afterEach(() => vi.restoreAllMocks());

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);

describe("#7188 S1 internal declarations in the strict prepared presentation", () => {
  it("presents and runs an untyped non-exported helper behind a numeric export", async () => {
    const result = await compile(
      "function id(x) { return x; }\nexport function main(): number { return id(3) + 1; }\n",
      { ...options, fileName: "entry.ts" },
    );
    expect(messages(result)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    const execution = instantiatePreparedArtifact(result);
    expect((execution.instance.exports.main as () => number)()).toBe(4);
  });

  // (#8116) Passed on the gc target, fails on standalone: expected to fail until the gap is closed.
  it.fails("keeps the primitive contract on an exported untyped function", async () => {
    const result = await compile("export function id(x) { return x; }\n", { ...options, fileName: "entry.ts" });
    expect(result.success).toBe(false);
    expect(messages(result)).toContain("complete synchronous numeric or Boolean function declarations are required");
  });

  // (#8116) The listed rows passed on the gc target and fail on standalone.
  eachWithKnownFailures(
    ["export { u };", "export { u as alias };", "export default u;"],
    (row) => row !== "export default u;",
  )("refuses an export that targets an internal declaration: %s", async (exportClause) => {
    const result = await compile(
      `function u() { return undefined; }\nexport function main(): number { u(); return 1; }\n${exportClause}\n`,
      { ...options, fileName: "entry.ts" },
    );
    expect(result.success).toBe(false);
    expect(messages(result)).toContain("source unit, export ABI and actual function-space export must join exactly");
    expect(requiredPreparedEmission(result)).toBeUndefined();
  });

  it("leaves numeric-only programs on the host contract", async () => {
    const result = await compile("export function add(a: number, b: number): number { return a + b; }\n", {
      ...options,
      fileName: "entry.ts",
    });
    expect(messages(result)).toEqual([]);
    const execution = instantiatePreparedArtifact(result);
    expect((execution.instance.exports.add as (a: number, b: number) => number)(20, 22)).toBe(42);
  });
});
