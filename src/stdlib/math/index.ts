// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The Math library: every `Math.*` member that needs a function body, and the
 * helpers those bodies call. Each member agrees with node on every input.
 *
 * A body is either dialect source — ordinary TypeScript in the subset the IR
 * front end claims, compiled by the compiler's own pipeline
 * (`src/codegen/stdlib-selfhost.ts`) — or a physical Wasm leaf for what the
 * dialect cannot spell. Both have a pure f64 signature; a leaf may address the
 * module state the library has (`storage.ts`).
 *
 * Dialect rules for a source body:
 *   - every param and local is annotated `: number`;
 *   - no `NaN` / `Infinity` identifiers: test NaN with `x !== x`, produce it
 *     with `0 / 0`, produce an infinity with `1 / 0`, and test for one with
 *     `Math.abs(x) > 1.7976931348623157e308`;
 *   - `Math.abs/sqrt/floor/ceil/trunc` are the only `Math` members available;
 *   - a function calls another library function by its `name`, and lists it
 *     in `callees`.
 */
import type { WasmFunction } from "../../wasm/model/module-records.js";
import type { NeutralFunction } from "../../wasm/model/neutral-instructions.js";
import type { MathGlobal, MathStorage } from "../../wasm/physical/math-storage.js";
import { MATH_CBRT } from "./cbrt.js";
import { MATH_EXPM1, MATH_LOG10, MATH_LOG1P, MATH_LOG2 } from "./exp-log-es2015.js";
import { MATH_EXP, MATH_LOG } from "./exp-log.js";
import { HYPERBOLIC_FUNCTIONS } from "./hyperbolic.js";
import { INVERSE_TRIG_FUNCTIONS } from "./inverse-trig.js";
import { MATH_POW, POW_STEPS } from "./pow.js";
import { MATH_F16ROUND, MATH_ROUND, MATH_SIGN } from "./rounding.js";
import { TRIG_FUNCTIONS } from "./trig.js";
import {
  F64_FROM_WORDS,
  F64_HIGH_26,
  F64_HIGH_PART,
  F64_HIGH_WORD,
  F64_OUTWARD_23,
  F64_SCALE,
  F64_SIGNIFICAND,
} from "./words.js";

interface MathLibrarySignature {
  /** Module function name; a `Math.<member>` body is named `Math_<member>`. */
  readonly name: string;
  /** Number of f64 parameters; the result is always one f64. */
  readonly arity: 0 | 1 | 2 | 3;
  readonly callees: readonly MathLibraryFunction[];
}

export interface MathSourceFunction extends MathLibrarySignature {
  /** Dialect source declaring one exported function called `name`. */
  readonly source: string;
}

interface MathWasmFunction extends MathLibrarySignature {
  /** Builds fresh instructions on each call; a module may rewrite the ones it owns. */
  readonly build: () => Pick<WasmFunction, "locals" | "body">;
}

export interface MathStorageFunction extends MathLibrarySignature {
  /** The globals the body addresses. */
  readonly uses: readonly MathGlobal[];
  /** As `build`, over the storage the emitting module holds (`storage.ts`). */
  readonly buildOver: (storage: MathStorage) => NeutralFunction;
}

export type MathLibraryFunction = MathSourceFunction | MathWasmFunction | MathStorageFunction;

/**
 * Every library function, callees before callers; a module emits its functions
 * in this order.
 */
export const MATH_LIBRARY: readonly MathLibraryFunction[] = [
  F64_HIGH_WORD,
  F64_FROM_WORDS,
  F64_HIGH_PART,
  F64_SIGNIFICAND,
  F64_SCALE,
  F64_OUTWARD_23,
  MATH_EXP,
  MATH_LOG,
  F64_HIGH_26,
  ...POW_STEPS,
  MATH_POW,
  ...INVERSE_TRIG_FUNCTIONS,
  ...TRIG_FUNCTIONS,
  MATH_LOG2,
  MATH_LOG10,
  MATH_CBRT,
  MATH_F16ROUND,
  MATH_ROUND,
  MATH_SIGN,
  MATH_EXPM1,
  MATH_LOG1P,
  ...HYPERBOLIC_FUNCTIONS,
];

const MEMBER_PREFIX = "Math_";

/** The `Math` member a library function is the body of; undefined for a helper only library bodies call. */
export function mathLibraryMember(fn: MathLibraryFunction): string | undefined {
  return fn.name.startsWith(MEMBER_PREFIX) ? fn.name.slice(MEMBER_PREFIX.length) : undefined;
}

/** The globals the given functions address, each once. */
export function mathGlobalsOf(functions: readonly MathLibraryFunction[]): readonly MathGlobal[] {
  return [...new Set(functions.flatMap((fn) => ("uses" in fn ? fn.uses : [])))];
}

/** `roots` and everything they call. */
export function withMathCallees(roots: readonly MathLibraryFunction[]): ReadonlySet<MathLibraryFunction> {
  const reached = new Set<MathLibraryFunction>();
  const reach = (fn: MathLibraryFunction): void => {
    if (reached.has(fn)) return;
    reached.add(fn);
    fn.callees.forEach(reach);
  };
  roots.forEach(reach);
  return reached;
}

/** The functions the given `Math` members need, callees included, in library order. */
export function mathLibraryClosure(members: Iterable<string>): readonly MathLibraryFunction[] {
  const wanted = new Set<string | undefined>(members);
  const reached = withMathCallees(MATH_LIBRARY.filter((fn) => wanted.has(mathLibraryMember(fn))));
  return MATH_LIBRARY.filter((fn) => reached.has(fn));
}
