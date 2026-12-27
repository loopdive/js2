// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1862 — residual `Binary emit error: offset is out of bounds` rows kept
// escaping into the published test262 baseline. The live vitest path uses the
// unified worker, so it must recycle and retry poison-class compile results
// before JSONL recording, not only in the older compile-only worker.

import { describe, expect, it } from "vitest";
import { isPoisonCompileError, poisonRecycleReason } from "../scripts/test262-poison-error.mjs";
import { runTest262Row } from "../scripts/test262-row.mjs";

function fail(message: string): never {
  throw new Error(message);
}

describe("#1862 poison-class test262 worker failures", () => {
  it("classifies the exact published residual signature as poison", () => {
    const error = "L1:1 Binary emit error: offset is out of bounds";

    expect(isPoisonCompileError(error)).toBe(true);
    expect(poisonRecycleReason(error)).toBe("poison-class compile error (#1862)");
  });

  it("keeps ordinary compile/runtime failures out of the poison retry path", () => {
    expect(isPoisonCompileError("L12:4 Cannot find name 'x'")).toBe(false);
    expect(isPoisonCompileError("returned -1 [in test()]")).toBe(false);
    expect(isPoisonCompileError("WebAssembly.LinkError: import object field is not a Function")).toBe(false);
  });

  it("asks for a new worker after a poison-class compile error, and only after one", async () => {
    const recyclesAfter = async (message: string) => {
      const compiler = new Proxy({}, { get: () => () => fail(message) });
      const job = { id: 1, source: "1;" };
      const row = await runTest262Row(compiler as never, job, { request: {}, realmLibraries: [], workerPid: 1 });
      expect(row.status).toBe("compile_error");
      return row.recycle === true;
    };
    expect(await recyclesAfter("Binary emit error: offset is out of bounds")).toBe(true);
    expect(await recyclesAfter("Cannot find name 'x'")).toBe(false);
  });
});
