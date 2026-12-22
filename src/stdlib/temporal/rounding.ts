// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the nine rounding modes and rounding to an increment.
import { abs } from "./mathematical.js";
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

type UnsignedRoundingMode = "zero" | "infinity" | "half-zero" | "half-infinity" | "half-even";

/** NegateRoundingMode. */
export function negateRoundingMode(roundingMode: RoundingMode): RoundingMode {
  if (roundingMode === "ceil") return "floor";
  if (roundingMode === "floor") return "ceil";
  if (roundingMode === "halfCeil") return "halfFloor";
  if (roundingMode === "halfFloor") return "halfCeil";
  return roundingMode;
}

/** GetUnsignedRoundingMode. */
function getUnsignedRoundingMode(roundingMode: RoundingMode, isNegative: boolean): UnsignedRoundingMode {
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
 * ApplyUnsignedRoundingMode for a value between the multiples r1 = `quotient` × increment and r2 = r1 + increment:
 * whether it rounds to r2. The value is given by its distance `remainder` from r1, so no division loses a digit.
 */
function roundsToUpperMultiple(remainder: number, increment: number, quotient: number, mode: UnsignedRoundingMode) {
  if (remainder === 0 || mode === "zero") return false;
  if (mode === "infinity") return true;
  const upperDistance = increment - remainder;
  if (remainder !== upperDistance) return remainder > upperDistance;
  if (mode === "half-even") return quotient % 2 === 1;
  return mode === "half-infinity";
}

/** RoundNumberToIncrement, exact for a safe integer `x`. */
export function roundNumberToIncrement(x: number, increment: number, roundingMode: RoundingMode): number {
  const magnitude = abs(x);
  const remainder = magnitude % increment;
  const lower = magnitude - remainder;
  const mode = getUnsignedRoundingMode(roundingMode, x < 0);
  const rounded = roundsToUpperMultiple(remainder, increment, lower / increment, mode) ? lower + increment : lower;
  return x < 0 ? -rounded : rounded;
}
