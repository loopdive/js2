// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10100) The code of a warning that the optimizer was not there or gave up: the next build may fare better. */
export const OPTIMIZER_WARNING = "optimizer-warning";

/** These are also warnings, but they describe a successful, validated optimizer run. A different
 * wasm-opt may support the pass and gets its own cache entry. Keep the diagnostics on cache hits. */
export const FLATTEN_OMITTED = {
  brOn: "wasm-opt -O4 omitted Binaryen's unsupported flatten pass for br_on_non_null output; all remaining O4 passes completed.",
  tryTable:
    "wasm-opt -O4 omitted Binaryen's unsupported flatten pass for standardized try_table output; all remaining O4 passes completed.",
} as const;

export function completedRetry(message: string): boolean {
  return message === FLATTEN_OMITTED.brOn || message === FLATTEN_OMITTED.tryTable;
}
