// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9027) What a build prefers where speed costs size, or (#9354) the build's own time: `CompileOptions.prefer`.
 *
 * This is the one place that says how much a build spends on second versions of its code and on its analysis. Each takes its
 * limit from {@link BuildLimits}; the issue has the size and the time measured for each value.
 */
export type BuildPreference = "fast" | "compact" | "quick-build";

/**
 * (#8495) `CompileOptions.laneWidth`: how many bits run side by side in a loop whose iterations are independent. Wasm has
 * 128. `"open"`: whoever compiles the module further decides, for a processor whose vectors may be wider.
 */
export type LaneWidth = 128 | "open";

/** (#10170) `CompileOptions.optimizer`: what optimizes the finished module in front of Binaryen. */
export type ModuleOptimizer = "llvm";

/** What the compile options leave to the passes over the IR. No choice changes a result. */
export interface BuildChoices {
  /** (#9027) `CompileOptions.prefer`. */
  readonly prefer?: BuildPreference;
  /** (#8495) `CompileOptions.laneWidth`. */
  readonly laneWidth?: LaneWidth;
  /** (#9566) `CompileOptions.threads`. */
  readonly threads?: boolean;
}

export const buildChoices = ({ prefer, laneWidth, threads }: BuildChoices): BuildChoices => ({
  prefer,
  laneWidth,
  threads,
});

export interface BuildLimits {
  /**
   * (#9354) Whether the passes over the IR and Binaryen run: what a program that runs once does not gain back. (#10013) The
   * ones that its results depend on always run: dead-code elimination, realm copies, proper tail calls and (#11099) the
   * sharing of locals' slots, as the depth of a recursion depends on it.
   */
  readonly optimizes: boolean;
  /**
   * (#9445, #10686) How many calls an analysis of the types follows before the build does without what it finds. The
   * types of the exports are the interface of the module, so their analysis has the same limit in every build. */
  readonly analyzedCalls: number;
  /** Whether a loop over numbers may run several iterations at once, beside the loop for the rest. */
  readonly groupsIterations: boolean;
  /** Whether a loop whose bounds may be any number runs in one of two copies, by a check of them in front (#9659). */
  readonly checksLoopBounds: boolean;
  /** How many levels of its calls of itself a small function takes into its own body (#9381). */
  readonly recursionLevels: number;
  /** Whether a function gets a version for the kinds that its parameters seem to have (#9569). */
  readonly guessesParameters: boolean;
  /** Largest number of SSA values worth copying for callers that ask only for a string length (#9835). */
  readonly lengthVersionValues: number;
  /** Whether Binaryen optimizes for size (`-Oz`) whatever the level says. */
  readonly shrinks: boolean;
  /** Instructions of the greatest function without loops or calls that Binaryen copies to every caller. */
  readonly copiedCallee: number;
  /** Whether a module tells the engine which side of a branch is the usual one (#8977, #9460). */
  readonly hintsBranches: boolean;
  /** Whether functions that nobody calls make V8 inline as much as it can (#9403). */
  readonly fillsInliningBudget: boolean;
}

/** 20 is Binaryen's own default. */
const BALANCED: BuildLimits = Object.freeze({
  optimizes: true,
  // (#9554) Of 800 files in npm packages, analysed on their own on 2026-12-26, none took over 730,000 calls, and Acorn's
  // module 620,000 in two seconds. A program takes fewer: Octane's up to 6,000, and Acorn 31,000 (#9445).
  analyzedCalls: 2_000_000,
  groupsIterations: true,
  checksLoopBounds: true,
  recursionLevels: 3,
  guessesParameters: true,
  lengthVersionValues: 256,
  shrinks: false,
  copiedCallee: 20,
  hintsBranches: true,
  fillsInliningBudget: true,
});

const LIMITS: Readonly<Record<BuildPreference, BuildLimits>> = Object.freeze({
  fast: Object.freeze({ ...BALANCED, copiedCallee: 50 }),
  compact: Object.freeze({
    ...BALANCED,
    groupsIterations: false,
    checksLoopBounds: false,
    recursionLevels: 0,
    guessesParameters: false,
    lengthVersionValues: 0,
    shrinks: true,
    hintsBranches: false,
    fillsInliningBudget: false,
  }),
  "quick-build": Object.freeze({ ...BALANCED, optimizes: false, analyzedCalls: 20_000 }),
});

export const BUILD_PREFERENCES = Object.keys(LIMITS) as readonly BuildPreference[];

export const isBuildPreference = (value: string | undefined): value is BuildPreference =>
  value !== undefined && Object.hasOwn(LIMITS, value);

/** Without a preference: speed where it costs little size. */
export function buildLimits(preference: BuildPreference | undefined): BuildLimits {
  if (preference === undefined) return BALANCED;
  if (!isBuildPreference(preference))
    throw new TypeError(`prefer: '${preference}' is not ${BUILD_PREFERENCES.map((name) => `"${name}"`).join(" or ")}`);
  return LIMITS[preference];
}
