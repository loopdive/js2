// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../shared/contracts/prepared-validation.js";
import type { OptimizeOptions, OptimizeResult } from "../optimize.js";

export interface OptimizationStore {
  readonly optimize?: (
    binary: Uint8Array,
    options: OptimizeOptions,
    run: () => Promise<OptimizeResult>,
  ) => Promise<OptimizeResult>;
}
let store: OptimizationStore | undefined;

export function useOptimizationStore(next: OptimizationStore | undefined) {
  store = next;
}

/** The program's store already identifies the compiler, optimizer and switches. */
export function keptOptimization(
  binary: Uint8Array,
  options: OptimizeOptions,
  optimize: (input: Uint8Array, options: OptimizeOptions) => Promise<OptimizeResult>,
): Promise<OptimizeResult> {
  const run = () => optimize(binary, options);
  return store?.optimize && !preparedValidationEnabled() ? store.optimize(binary, options, run) : run();
}
