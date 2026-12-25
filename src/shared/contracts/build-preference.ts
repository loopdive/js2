// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9027) What a build prefers where speed costs size: `CompileOptions.prefer`.
 *
 * This is the one place that says how much a build spends on second versions of its code. A pass that adds one takes its
 * limit from {@link BuildLimits}; the issue has the size and the time measured for each value.
 */
export type BuildPreference = "fast" | "compact";

export interface BuildLimits {
  /** Whether a nest of number loops runs four outer iterations at once, beside the loop for the rest. */
  readonly jamsLoops: boolean;
  /** How many levels of its calls of itself a small function takes into its own body (#9381). */
  readonly recursionLevels: number;
  /** Whether Binaryen optimizes for size (`-Oz`) whatever the level says. */
  readonly shrinks: boolean;
  /** Instructions of the greatest function without loops or calls that Binaryen copies to every caller. */
  readonly copiedCallee: number;
  /** Whether a module on linear memory tells the engine which side of a branch is the usual one (#8977). */
  readonly hintsBranches: boolean;
  /** Whether functions that nobody calls make V8 inline as much as it can (#9403). */
  readonly fillsInliningBudget: boolean;
}

/** 20 is Binaryen's own default. */
const BALANCED: BuildLimits = Object.freeze({
  jamsLoops: true,
  recursionLevels: 3,
  shrinks: false,
  copiedCallee: 20,
  hintsBranches: true,
  fillsInliningBudget: true,
});

const LIMITS: Readonly<Record<BuildPreference, BuildLimits>> = Object.freeze({
  fast: Object.freeze({ ...BALANCED, copiedCallee: 50 }),
  compact: Object.freeze({
    ...BALANCED,
    jamsLoops: false,
    recursionLevels: 0,
    shrinks: true,
    hintsBranches: false,
    fillsInliningBudget: false,
  }),
});

/** Without a preference: speed where it costs little size. */
export function buildLimits(preference: BuildPreference | undefined): BuildLimits {
  if (preference === undefined) return BALANCED;
  if (!Object.hasOwn(LIMITS, preference)) throw new TypeError(`prefer: '${preference}' is not "fast" or "compact"`);
  return LIMITS[preference];
}
