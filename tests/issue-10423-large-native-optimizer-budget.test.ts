// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { optimizationReceiptHolds, optimizeStandaloneLaneBinary } from "../scripts/lib/npm-compat-opt-budget.mjs";
import { optimizeBinaryAsync } from "../src/optimize.js";
import * as tool from "../src/wasm-opt-path.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";

// Keep the regular optimizer entry and budget selection. Only replace the expensive invocation.
vi.mock("../src/optimize.js", async (original) => ({
  ...(await original<typeof import("../src/optimize.js")>()),
  optimizeBinaryAsync: vi.fn(),
}));

// The budget only inspects the byte count. Avoid allocating or diffing a 76 MB fixture.
const raw = { length: 76_552_839 } as Uint8Array;
const budget = { requestedLevel: 4, deadline: 301_420, now: () => 0 };
const optimize = vi.mocked(optimizeBinaryAsync);
const native = { path: "wasm-opt", nativePackage: true };

afterEach(() => {
  vi.restoreAllMocks();
  optimize.mockReset();
});

describe("#10423 native O1 on large standalone modules", () => {
  it("uses the time left after resolution and reports the level that ran", async () => {
    let elapsed = 0;
    vi.spyOn(tool, "resolveWasmOpt").mockImplementation(() => {
      elapsed += 120;
      return native;
    });
    const bytes = new Uint8Array(12);
    optimize.mockResolvedValue({ optimized: true, binary: bytes });
    const onAttempt = vi.fn();
    const { binary, metadata } = await optimizeStandaloneLaneBinary(raw, { ...budget, now: () => elapsed, onAttempt });
    expect(binary).toBe(bytes);
    expect(onAttempt).toHaveBeenCalledExactlyOnceWith({ level: 1, timeoutMs: 301_300 });
    expect(optimize).toHaveBeenCalledExactlyOnceWith(
      raw,
      expect.objectContaining({ level: 1, timeoutMs: 301_300, staticBranchHints: "wasmgc" }),
    );
    expect(metadata).toMatchObject({
      optimizationLevelRequested: 4,
      optimizationLevel: 1,
      optimizationVerified: true,
      optimizationAttempts: [{ level: 1, outcome: "optimized" }],
    });
    expect(optimizationReceiptHolds(metadata, 4)).toBe(true);
  });

  it("leaves a user tool, an unknown tool and an injected optimizer on the original budget", async () => {
    const resolve = vi.spyOn(tool, "resolveWasmOpt");
    for (const found of [{ path: "wasm-opt", nativePackage: false }, null]) {
      resolve.mockReturnValue(found);
      const { binary, metadata } = await optimizeStandaloneLaneBinary(raw, budget);
      expect(binary).toBe(raw);
      expect(metadata.optimizationLevelReason).toBe("-O1 skipped: needs at least 459317 ms, 301420 ms available");
    }
    resolve.mockReturnValue(native);
    await optimizeStandaloneLaneBinary(raw, { ...budget, optimize });
    expect(optimize).not.toHaveBeenCalled();
  });

  it("keeps the original floor without a TypeScript loader and surfaces unrelated errors", async () => {
    const resolve = vi.spyOn(tool, "resolveWasmOpt");
    for (const code of ["ERR_UNKNOWN_FILE_EXTENSION", "ERR_MODULE_NOT_FOUND"]) {
      resolve.mockImplementationOnce(() => {
        throw Object.assign(new Error("Cannot import the resolver"), { code });
      });
      const { metadata } = await optimizeStandaloneLaneBinary(raw, budget);
      expect(metadata.optimizationLevelReason).toBe("-O1 skipped: needs at least 459317 ms, 301420 ms available");
    }
    resolve.mockImplementationOnce(() => {
      throw new Error("unexpected resolver failure");
    });
    await expect(optimizeStandaloneLaneBinary(raw, budget)).rejects.toThrow("unexpected resolver failure");
    expect(optimize).not.toHaveBeenCalled();
  });

  it("keeps the existing cutoff, alternate target and an exhausted budget out of the probe", async () => {
    const resolve = vi.spyOn(tool, "resolveWasmOpt").mockReturnValue(native);
    await optimizeStandaloneLaneBinary({ length: 12_000_000 } as Uint8Array, { ...budget, deadline: 50_000 });
    await optimizeStandaloneLaneBinary(raw, { ...budget, target: "linear" });
    await optimizeStandaloneLaneBinary(raw, { ...budget, deadline: 1_000 });
    expect(resolve).not.toHaveBeenCalled();
    expect(optimize).not.toHaveBeenCalled();
  });

  it("skips a native attempt if the probe spent its last millisecond", async () => {
    let elapsed = 0;
    vi.spyOn(tool, "resolveWasmOpt").mockImplementation(() => {
      elapsed++;
      return native;
    });
    const { metadata } = await optimizeStandaloneLaneBinary(raw, { ...budget, deadline: 153_106, now: () => elapsed });
    expect(metadata.optimizationLevelReason).toBe("-O1 skipped: needs at least 153106 ms, 153105 ms available");
    expect(optimize).not.toHaveBeenCalled();
  });

  it("keeps the raw module and a truthful receipt after a timeout", async () => {
    vi.spyOn(tool, "resolveWasmOpt").mockReturnValue(native);
    optimize.mockResolvedValue({ optimized: false, timedOut: true, binary: raw, warning: "timed out" });
    const { binary, metadata } = await optimizeStandaloneLaneBinary(raw, { ...budget, attemptTimeoutMs: 180_000 });
    expect(optimize).toHaveBeenCalledWith(raw, expect.objectContaining({ timeoutMs: 180_000 }));
    expect(binary).toBe(raw);
    expect(metadata).toMatchObject({
      optimizationLevel: 0,
      optimizationVerified: false,
      optimizationAttempts: [{ level: 1, outcome: "timeout" }],
    });
  });

  it.skipIf(process.platform === "win32")("keeps the selected tool's origin in step with PATH", async () => {
    const platform = `@wasm-opt/${process.platform}-${process.arch}`;
    const binary = fileURLToPath(new URL(`../node_modules/${platform}/bin/wasm-opt`, import.meta.url));
    const hasNative = spawnSync(binary, ["--version"], { timeout: 5000 }).status === 0;
    const previous = process.env.PATH;
    try {
      process.env.PATH = "";
      expect(tool.resolveWasmOpt()?.nativePackage === true).toBe(hasNative);
      await withFakeWasmOpt("", async (root) => {
        const path = join(root, "wasm-opt");
        expect(tool.resolveWasmOpt()).toEqual({ path, nativePackage: false });
        expect(tool.resolveWasmOptPath()).toBe(path);
      });
      expect(tool.resolveWasmOpt()?.nativePackage === true).toBe(hasNative);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, "PATH");
      else process.env.PATH = previous;
    }
  });
});
