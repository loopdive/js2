// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) Which compiler path serves a request that names none: the IR path, since the project lead's decision of
 * 2026-12-24. `JS2WASM_DEFAULT_PATH=direct` keeps the direct path for this repository's own tests, most of which test it.
 *
 * The environment is read here and nowhere else.
 */
import { failResult } from "../compiler/output.js";
import { readEnv } from "../env.js";
import type { CompileResult } from "../index.js";

/** Whether the IR path serves a request. */
export function usesIrPath(options: { readonly ir?: boolean } | undefined): boolean {
  return options?.ir ?? readEnv("JS2WASM_DEFAULT_PATH") !== "direct";
}

/** (#9504) The direct path's answer for a program with a Python file. */
export function refusedOnDirectPath(files: Readonly<Record<string, string>>): CompileResult | undefined {
  const file = Object.keys(files).find((name) => name.endsWith(".py"));
  const message = "Only the IR path compiles Python files: leave out 'ir: false' (--no-ir)";
  return file === undefined ? undefined : failResult([{ message, file, line: 1, column: 1, severity: "error" }]);
}
