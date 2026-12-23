// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6979 S7, #8057) `nativeStrings: false` used to select host `wasm:js-string`
 * strings. No WasmGC target keeps that representation, so the option is now a
 * compile error thrown by `compile()` itself. Root tests that once ran a
 * host-string lane assert that error in its place.
 */
import { expect } from "vitest";

import { compile, type CompileOptions } from "../../src/index.js";

/** The rejection every WasmGC target raises for `nativeStrings: false`. */
export const HOST_STRINGS_REMOVED = /nativeStrings: false \(host strings\) is not supported on the WasmGC backend/;

export async function expectHostStringsRemoved(source: string, options: CompileOptions = {}): Promise<void> {
  await expect(compile(source, { ...options, nativeStrings: false })).rejects.toThrow(HOST_STRINGS_REMOVED);
}
