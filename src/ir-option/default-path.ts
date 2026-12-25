// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) Which compiler path serves a request that names none: the IR path, since the project lead's decision of
 * 2026-12-24. `JS2WASM_DEFAULT_PATH=direct` keeps the direct path for this repository's own tests, most of which test it.
 *
 * The environment is read here and nowhere else.
 */
import { readEnv } from "../env.js";

/** Whether the IR path serves a request. (#9190) Only it guards keys, and no build may leave a guard out in silence. */
export function usesIrPath(options: { readonly ir?: boolean; readonly guardKeys?: boolean } | undefined): boolean {
  if (options?.guardKeys) return true;
  return options?.ir ?? readEnv("JS2WASM_DEFAULT_PATH") !== "direct";
}
