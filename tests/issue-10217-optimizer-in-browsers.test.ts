// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10217: a browser has no wasm-opt program, so the playground optimizes with Binaryen's module.
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { optimizeBinaryAsync } from "../src/optimize.js";

vi.mock("../src/wasm-opt-path.js", () => ({ resolveWasmOptPath: () => undefined }));

const SOURCE = `
  const words = ["b", "a"].map((word) => word + word);
  try { words.sort(); } catch { words.length = 0; }
  export function answer(x: number): number { return Math.trunc(x) + words.length; }
`;

describe("Binaryen's module, without the wasm-opt program", () => {
  it.each(["standalone", "linear"] as const)("optimizes a program for %s", async (target) => {
    const { success, binary } = await compile(SOURCE, { target });
    expect(success).toBe(true);
    const { optimized, warning, binary: smaller } = await optimizeBinaryAsync(binary, { isWholeProgram: true });
    expect(warning).toBeUndefined();
    expect(optimized).toBe(true);
    expect(smaller.length).toBeLessThan(binary.length);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(smaller as BufferSource));
    expect((exports.answer as (x: number) => number)(2.5)).toBe(4);
  });
});
