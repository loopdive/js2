// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) Which compiler path serves a request that names none: the IR path, since the project lead's decision of
 * 2026-12-24. `JS2WASM_DEFAULT_PATH=direct` keeps the direct path for this repository's own tests, most of which test it.
 *
 * The environment is read here and nowhere else.
 */
import { readEnv } from "../env.js";

/** (#9190, #9262) The run-time guards. Only the IR path has them, and no build may leave one out in silence. */
const GUARDS = ["guardKeys", "freezeBuiltIns"] as const;

type PathOptions = { readonly ir?: boolean } & { readonly [Guard in (typeof GUARDS)[number]]?: boolean };

/** The first run-time guard that the options ask for. */
export const guardOf = (options: PathOptions | undefined) => GUARDS.find((guard) => options?.[guard]);

/** Whether the IR path serves a request. */
export function usesIrPath(options: PathOptions | undefined): boolean {
  if (guardOf(options)) return true;
  return options?.ir ?? readEnv("JS2WASM_DEFAULT_PATH") !== "direct";
}
