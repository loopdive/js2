// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — reading options. The order in which a caller invokes these functions is observable, so each one reads a single
// property and validates it at once.
import { type PropertyBag, isObject, toIntegerWithTruncation, valueOr } from "./abstract-ops.js";
import {
  AUTO_PRECISION,
  type SecondsPrecision,
  type SecondsStringPrecision,
  toSecondsStringPrecisionRecord,
} from "./iso-format.js";
import { floor } from "./mathematical.js";
import { type RoundingMode, negateRoundingMode } from "./rounding.js";
import {
  type TemporalUnit,
  type TimeUnit,
  largerOfTwoTemporalUnits,
  maximumTemporalDurationRoundingIncrement,
  temporalUnitCategory,
} from "./units.js";

export type Overflow = "constrain" | "reject";

export interface DifferenceSettings {
  readonly smallestUnit: TimeUnit;
  readonly largestUnit: TimeUnit;
  readonly roundingMode: RoundingMode;
  readonly roundingIncrement: number;
}

const ROUNDING_MODES = [
  "ceil",
  "floor",
  "expand",
  "trunc",
  "halfCeil",
  "halfFloor",
  "halfExpand",
  "halfTrunc",
  "halfEven",
];

/** GetOptionsObject. */
export function getOptionsObject(options: unknown): PropertyBag {
  if (options === undefined) return Object.create(null);
  if (isObject(options)) return options;
  throw new TypeError("options must be an object or undefined");
}

/** The option as a string, or undefined. A template literal is ToString, which throws for a Symbol. */
function getStringOption(options: PropertyBag, property: string): string | undefined {
  const value = options[property];
  return value === undefined ? undefined : `${value}`;
}

/** GetOption of type string, for an option with a fixed list of values and a default. */
function getOption(options: PropertyBag, property: string, values: readonly string[], fallback: string): string {
  const value = getStringOption(options, property);
  if (value === undefined) return fallback;
  if (!values.includes(value)) throw new RangeError(`${value} is not a valid value for ${property}`);
  return value;
}

/** GetTemporalOverflowOption. */
export function getTemporalOverflowOption(options: PropertyBag): Overflow {
  return getOption(options, "overflow", ["constrain", "reject"], "constrain") as Overflow;
}

/** GetRoundingModeOption. */
export function getRoundingModeOption(options: PropertyBag, fallback: RoundingMode): RoundingMode {
  return getOption(options, "roundingMode", ROUNDING_MODES, fallback) as RoundingMode;
}

/** GetRoundingIncrementOption. */
export function getRoundingIncrementOption(options: PropertyBag): number {
  const value = options.roundingIncrement;
  if (value === undefined) return 1;
  const increment = toIntegerWithTruncation(value);
  if (increment < 1 || increment > 1e9) throw new RangeError("roundingIncrement must be between 1 and 1000000000");
  return increment;
}

/** ValidateTemporalRoundingIncrement: the increment divides the dividend and may equal it only if `inclusive`. */
export function validateTemporalRoundingIncrement(increment: number, dividend: number, inclusive: boolean): void {
  if (dividend % increment !== 0 || (increment === dividend && !inclusive)) {
    throw new RangeError(`roundingIncrement must divide ${dividend}${inclusive ? "" : " and be smaller"}`);
  }
}

/** GetTemporalFractionalSecondDigitsOption. */
export function getTemporalFractionalSecondDigitsOption(options: PropertyBag): SecondsPrecision {
  const value = options.fractionalSecondDigits;
  if (value === undefined) return AUTO_PRECISION;
  if (typeof value !== "number") {
    if (`${value}` !== "auto") throw new RangeError("fractionalSecondDigits must be a number or 'auto'");
    return AUTO_PRECISION;
  }
  const digits = floor(value);
  if (!(digits >= 0 && digits <= 9)) throw new RangeError("fractionalSecondDigits must be between 0 and 9");
  return digits;
}

/** The unit that an option's value names, which may be plural. The caller validates the category. */
function toTemporalUnitValue(value: string, key: string): TemporalUnit | "auto" {
  if (value === "auto") return value;
  const unit = value.endsWith("s") ? value.slice(0, -1) : value;
  if (temporalUnitCategory(unit) === undefined) throw new RangeError(`${value} is not a valid value for ${key}`);
  return unit as TemporalUnit;
}

/** GetTemporalUnitValuedOption with the default ~unset~, which is undefined here. */
export function getTemporalUnitValuedOption(options: PropertyBag, key: string): TemporalUnit | "auto" | undefined {
  const value = getStringOption(options, key);
  return value === undefined ? undefined : toTemporalUnitValue(value, key);
}

/** ValidateTemporalUnitValue with the unit group ~time~. */
function validateTimeUnitValue(value: TemporalUnit | "auto" | undefined): TimeUnit | undefined {
  if (value !== undefined && temporalUnitCategory(value) !== "time")
    throw new RangeError(`${value} is not a time unit`);
  return value as TimeUnit | undefined;
}

/**
 * GetDifferenceSettings for the unit group ~time~, with no disallowed unit and ~nanosecond~ as the fallback for
 * smallestUnit.
 */
export function getTimeDifferenceSettings(
  operation: "since" | "until",
  options: PropertyBag,
  smallestLargestDefaultUnit: TimeUnit,
): DifferenceSettings {
  const largestOption = getTemporalUnitValuedOption(options, "largestUnit");
  const roundingIncrement = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "trunc");
  const smallestOption = getTemporalUnitValuedOption(options, "smallestUnit");
  const requestedLargest = largestOption === "auto" ? undefined : validateTimeUnitValue(largestOption);
  const smallestUnit = valueOr(validateTimeUnitValue(smallestOption), "nanosecond");
  const defaultLargest = largerOfTwoTemporalUnits(smallestLargestDefaultUnit, smallestUnit) as TimeUnit;
  const largestUnit = valueOr(requestedLargest, defaultLargest);
  if (largerOfTwoTemporalUnits(largestUnit, smallestUnit) !== largestUnit) {
    throw new RangeError("smallestUnit must not be larger than largestUnit");
  }
  validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit), false);
  return {
    smallestUnit,
    largestUnit,
    roundingMode: operation === "since" ? negateRoundingMode(roundingMode) : roundingMode,
    roundingIncrement,
  };
}

export interface RoundSettings {
  readonly smallestUnit: TimeUnit;
  readonly roundingMode: RoundingMode;
  readonly roundingIncrement: number;
}

/** The options object of a method that takes a unit in its place: a string leaves all other options absent. */
export function getOptionsUnlessUnit(optionsOrUnit: unknown): PropertyBag {
  if (optionsOrUnit === undefined) throw new TypeError("options or a unit are required");
  return getOptionsObject(typeof optionsOrUnit === "string" ? undefined : optionsOrUnit);
}

/** The option `key` of the same method, which such a string is. */
export function getUnitOrOption(
  optionsOrUnit: unknown,
  options: PropertyBag,
  key: string,
): TemporalUnit | "auto" | undefined {
  return typeof optionsOrUnit === "string"
    ? toTemporalUnitValue(optionsOrUnit, key)
    : getTemporalUnitValuedOption(options, key);
}

/** The steps that a `round` method for time units begins with. The caller validates the increment. */
export function getTimeRoundSettings(roundTo: unknown): RoundSettings {
  const options = getOptionsUnlessUnit(roundTo);
  const roundingIncrement = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "halfExpand");
  const smallestUnit = validateTimeUnitValue(getUnitOrOption(roundTo, options, "smallestUnit"));
  if (smallestUnit === undefined) throw new RangeError("smallestUnit is required");
  return { smallestUnit, roundingMode, roundingIncrement };
}

/** ToSecondsStringPrecisionRecord for the value of the smallestUnit option, which must be a time unit below ~hour~. */
export function resolveSecondsStringPrecision(
  smallestOption: TemporalUnit | "auto" | undefined,
  fractionalDigitCount: SecondsPrecision,
): SecondsStringPrecision {
  const smallestUnit = validateTimeUnitValue(smallestOption);
  if (smallestUnit === "hour") throw new RangeError("smallestUnit must not be hour");
  return toSecondsStringPrecisionRecord(smallestUnit, fractionalDigitCount);
}
