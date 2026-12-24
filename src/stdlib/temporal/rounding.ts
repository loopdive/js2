// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the nine rounding modes and rounding to an increment.
import { abs, sign } from "../shared/mathematical.js";
export type RoundingMode =
  | "ceil"
  | "floor"
  | "expand"
  | "trunc"
  | "halfCeil"
  | "halfFloor"
  | "halfExpand"
  | "halfTrunc"
  | "halfEven";

export type UnsignedRoundingMode = "zero" | "infinity" | "half-zero" | "half-infinity" | "half-even";

/** NegateRoundingMode. */
export function negateRoundingMode(roundingMode: RoundingMode): RoundingMode {
  if (roundingMode === "ceil") return "floor";
  if (roundingMode === "floor") return "ceil";
  if (roundingMode === "halfCeil") return "halfFloor";
  if (roundingMode === "halfFloor") return "halfCeil";
  return roundingMode;
}

/** GetUnsignedRoundingMode. */
export function getUnsignedRoundingMode(roundingMode: RoundingMode, isNegative: boolean): UnsignedRoundingMode {
  if (roundingMode === "ceil") return isNegative ? "zero" : "infinity";
  if (roundingMode === "floor") return isNegative ? "infinity" : "zero";
  if (roundingMode === "expand") return "infinity";
  if (roundingMode === "trunc") return "zero";
  if (roundingMode === "halfCeil") return isNegative ? "half-zero" : "half-infinity";
  if (roundingMode === "halfFloor") return isNegative ? "half-infinity" : "half-zero";
  if (roundingMode === "halfExpand") return "half-infinity";
  if (roundingMode === "halfTrunc") return "half-zero";
  return "half-even";
}

/**
 * ApplyUnsignedRoundingMode for a value strictly between r1 and r2: whether it rounds to r2. `half` is the sign of its
 * distance from their midpoint, and `isOdd` says whether r1 is an odd multiple of the increment.
 */
export function roundsToUpper(half: number, isOdd: boolean, mode: UnsignedRoundingMode): boolean {
  if (mode === "zero" || mode === "infinity") return mode === "infinity";
  if (half !== 0) return half > 0;
  return mode === "half-even" ? isOdd : mode === "half-infinity";
}

/** RoundNumberToIncrement, exact for a safe integer `x`. */
export function roundNumberToIncrement(x: number, increment: number, roundingMode: RoundingMode): number {
  const magnitude = abs(x);
  const remainder = magnitude % increment;
  if (remainder === 0) return x;
  const lower = magnitude - remainder;
  const half = sign(remainder - (increment - remainder));
  const isUp = roundsToUpper(half, (lower / increment) % 2 === 1, getUnsignedRoundingMode(roundingMode, x < 0));
  const rounded = isUp ? lower + increment : lower;
  return x < 0 ? -rounded : rounded;
}
