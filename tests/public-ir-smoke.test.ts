// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9959) The public API on both backends, including calls across the value bridge.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

afterEach(() => void vi.unstubAllEnvs());

const source = `
export function adjust(item: { value: number }, delta = 1) {
  return { before: item, after: { ...item, value: item.value + delta } };
}
`;

describe.each(["standalone", "linear"] as const)("public compiler on %s", (target) => {
  it.each([
    { mode: "package default", options: {} },
    { mode: "explicit IR", options: { ir: true } },
  ])(
    "calls an exported function with the $mode",
    async ({ options }) => {
      // Explicit IR must win even if the repository has opted into the old default.
      vi.stubEnv("JS2WASM_DEFAULT_PATH", "ir" in options ? "direct" : undefined);
      const result = await compile(source, { target, ...options });
      expect(result.success, JSON.stringify(result.errors)).toBe(true);
      expect(result.targetProfile?.backend).toBe(target === "standalone" ? "wasmgc" : "linear");
      // Only the IR path reports the source function.
      expect(result.performanceReport?.functions.some(({ name }) => name === "adjust")).toBe(true);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
      const api = wrapCompiledExports(result, instance);
      expect(api.adjust({ value: 41 })).toStrictEqual({ before: { value: 41 }, after: { value: 42 } });
      expect(api.adjust({ value: 10 }, 7)).toStrictEqual({ before: { value: 10 }, after: { value: 17 } });
    },
    90_000,
  );
});
