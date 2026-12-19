// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The f64 remainder helpers behind `%`, shared below the backends, which define them (`codegen/fmod.ts`,
 * `codegen-linear/runtime.ts`), and the IR, which selects one per site (`fmod-selection.ts`) and declares both as
 * runtime callables (`runtime/number-remainder-callables.ts`).
 */
export const FMOD_FN = "__fmod";
/** Large-static-divisor variant that checks `|a| < |b|` before integer guards. */
export const FMOD_EARLY_MAGNITUDE_FN = "__fmod_early_magnitude";
