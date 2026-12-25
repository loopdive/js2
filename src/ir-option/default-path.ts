// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) Which compiler path serves a request that names none: the IR path, since the project lead's decision of
 * 2026-12-24. `JS2WASM_DEFAULT_PATH=direct` keeps the direct path for this repository's own tests, most of which test it.
 *
 * The environment is read here and nowhere else.
 */
import { readEnv } from "../env.js";

/** Whether a request may be served on the IR path; whether that has all it asks for shows there. */
export function mayUseIrPath(options: { readonly ir?: boolean } | undefined): boolean {
  return options?.ir ?? readEnv("JS2WASM_DEFAULT_PATH") !== "direct";
}
