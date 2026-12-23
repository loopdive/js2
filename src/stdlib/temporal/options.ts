// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — reading options. The order in which a caller invokes these functions is observable, so each one reads a single
// property and validates it at once.
import { type PropertyBag, isObject, toIntegerWithTruncation, valueOr } from "./abstract-ops.js";
import { createObject, rangeError, sliceText, typeError } from "./intrinsics.js";
import {
  AUTO_PRECISION,
  type SecondsPrecision,
  type SecondsStringPrecision,
  type ShowCalendar,
  toSecondsStringPrecisionRecord,
} from "./iso-format.js";
import { indexOf } from "./lists.js";
import { floor } from "./mathematical.js";
import { type RoundingMode, negateRoundingMode } from "./rounding.js";
import {
  type TemporalUnit,
  type TimeUnit,
  largerOfTwoTemporalUnits,
  maximumTemporalDurationRoundingIncrement,
  temporalUnitCategory,
} from "./units.js";
import type { ShowOffset, ShowTimeZone } from "./zoned-format.js";

export type Overflow = "constrain" | "reject";
export type OffsetOption = "prefer" | "use" | "ignore" | "reject";

export interface RoundSettings<Unit> {
  readonly smallestUnit: Unit;
  readonly roundingMode: RoundingMode;
  readonly roundingIncrement: number;
}

export interface DifferenceSettings extends RoundSettings<TemporalUnit> {
  readonly largestUnit: TemporalUnit;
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
  if (options === undefined) return createObject(null);
  if (isObject(options)) return options;
  throw typeError("options must be an object or undefined");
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
  if (indexOf(values, value) < 0) throw rangeError(`${value} is not a valid value for ${property}`);
  return value;
}

/** GetTemporalOverflowOption. */
export function getTemporalOverflowOption(options: PropertyBag): Overflow {
  return getOption(options, "overflow", ["constrain", "reject"], "constrain") as Overflow;
}

/** GetTemporalDisambiguationOption, only as a check: with UTC and fixed offsets no wall-clock time is ambiguous. */
export function checkTemporalDisambiguationOption(options: PropertyBag): void {
  getOption(options, "disambiguation", ["compatible", "earlier", "later", "reject"], "compatible");
}

/** GetTemporalOffsetOption. */
export function getTemporalOffsetOption(options: PropertyBag, fallback: OffsetOption): OffsetOption {
  return getOption(options, "offset", ["prefer", "use", "ignore", "reject"], fallback) as OffsetOption;
}

/** GetRoundingModeOption. */
export function getRoundingModeOption(options: PropertyBag, fallback: RoundingMode): RoundingMode {
  return getOption(options, "roundingMode", ROUNDING_MODES, fallback) as RoundingMode;
}

/** GetTemporalShowCalendarNameOption. */
export function getTemporalShowCalendarNameOption(options: PropertyBag): ShowCalendar {
  return getOption(options, "calendarName", ["auto", "always", "never", "critical"], "auto") as ShowCalendar;
}

/** GetTemporalShowTimeZoneNameOption. */
export function getTemporalShowTimeZoneNameOption(options: PropertyBag): ShowTimeZone {
  return getOption(options, "timeZoneName", ["auto", "never", "critical"], "auto") as ShowTimeZone;
}

/** GetTemporalShowOffsetOption. */
export function getTemporalShowOffsetOption(options: PropertyBag): ShowOffset {
  return getOption(options, "offset", ["auto", "never"], "auto") as ShowOffset;
}

/** GetDirectionOption, only as a check: a zone with a fixed offset has no transition. */
export function checkDirectionOption(options: PropertyBag): void {
  if (getOption(options, "direction", ["next", "previous"], "") === "") throw rangeError("direction is required");
}

/** GetRoundingIncrementOption. */
export function getRoundingIncrementOption(options: PropertyBag): number {
  const value = options.roundingIncrement;
  if (value === undefined) return 1;
  const increment = toIntegerWithTruncation(value);
  if (increment < 1 || increment > 1e9) throw rangeError("roundingIncrement must be between 1 and 1000000000");
  return increment;
}

/** ValidateTemporalRoundingIncrement: the increment divides the dividend and may equal it only if `inclusive`. */
export function validateTemporalRoundingIncrement(increment: number, dividend: number, inclusive: boolean): void {
  if (dividend % increment !== 0 || (increment === dividend && !inclusive)) {
    throw rangeError(`roundingIncrement must divide ${dividend}${inclusive ? "" : " and be smaller"}`);
  }
}

/** GetTemporalFractionalSecondDigitsOption. */
export function getTemporalFractionalSecondDigitsOption(options: PropertyBag): SecondsPrecision {
  const value = options.fractionalSecondDigits;
  if (value === undefined) return AUTO_PRECISION;
  if (typeof value !== "number") {
    if (`${value}` !== "auto") throw rangeError("fractionalSecondDigits must be a number or 'auto'");
    return AUTO_PRECISION;
  }
  const digits = floor(value);
  if (!(digits >= 0 && digits <= 9)) throw rangeError("fractionalSecondDigits must be between 0 and 9");
  return digits;
}

/** The unit that an option's value names, which may be plural. The caller validates the category. */
function toTemporalUnitValue(value: string, key: string): TemporalUnit | "auto" {
  if (value === "auto") return value;
  const last = value.length - 1;
  const unit = last > 0 && value[last] === "s" ? sliceText(value, 0, last) : value;
  if (temporalUnitCategory(unit) === undefined) throw rangeError(`${value} is not a valid value for ${key}`);
  return unit as TemporalUnit;
}

/** GetTemporalUnitValuedOption with the default ~unset~, which is undefined here. */
export function getTemporalUnitValuedOption(options: PropertyBag, key: string): TemporalUnit | "auto" | undefined {
  const value = getStringOption(options, key);
  return value === undefined ? undefined : toTemporalUnitValue(value, key);
}

/** A unit group of the specification, or "year-month": the group ~date~ where ~week~ and ~day~ are disallowed. */
type UnitGroup = "date" | "year-month" | "time" | "datetime";

/** Whether the group holds a value of the option. No group holds "auto". */
function isInUnitGroup(value: TemporalUnit | "auto", unitGroup: UnitGroup): value is TemporalUnit {
  if (unitGroup === "year-month") return value === "year" || value === "month";
  return unitGroup === "datetime" ? value !== "auto" : temporalUnitCategory(value) === unitGroup;
}

function smallestUnitOfGroup(unitGroup: UnitGroup): TemporalUnit {
  if (unitGroup === "year-month") return "month";
  return unitGroup === "date" ? "day" : "nanosecond";
}

/** ValidateTemporalUnitValue. */
export function validateTemporalUnitValue(
  value: TemporalUnit | "auto" | undefined,
  unitGroup: UnitGroup,
): TemporalUnit | undefined {
  if (value === undefined) return undefined;
  if (!isInUnitGroup(value, unitGroup)) throw rangeError(`${value} is not a ${unitGroup} unit`);
  return value;
}

/** The checks that a difference and the rounding of a duration share. Only the caller knows which increment a date unit may have. */
export function validateUnitsAndIncrement(
  largestUnit: TemporalUnit,
  smallestUnit: TemporalUnit,
  increment: number,
): void {
  if (largerOfTwoTemporalUnits(largestUnit, smallestUnit) !== largestUnit) {
    throw rangeError("smallestUnit must not be larger than largestUnit");
  }
  if (temporalUnitCategory(smallestUnit) === "time") {
    const maximum = maximumTemporalDurationRoundingIncrement(smallestUnit as TimeUnit);
    validateTemporalRoundingIncrement(increment, maximum, false);
  }
}

/** GetDifferenceSettings, with the smallest unit of the group as the fallback for smallestUnit. */
export function getDifferenceSettings(
  operation: "since" | "until",
  options: PropertyBag,
  unitGroup: UnitGroup,
  smallestLargestDefaultUnit: TemporalUnit,
): DifferenceSettings {
  const largestOption = getTemporalUnitValuedOption(options, "largestUnit");
  const roundingIncrement = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "trunc");
  const smallestOption = getTemporalUnitValuedOption(options, "smallestUnit");
  const requestedLargest = largestOption === "auto" ? undefined : validateTemporalUnitValue(largestOption, unitGroup);
  const smallestUnit = valueOr(validateTemporalUnitValue(smallestOption, unitGroup), smallestUnitOfGroup(unitGroup));
  const largestUnit = valueOr(requestedLargest, largerOfTwoTemporalUnits(smallestLargestDefaultUnit, smallestUnit));
  validateUnitsAndIncrement(largestUnit, smallestUnit, roundingIncrement);
  return {
    smallestUnit,
    largestUnit,
    roundingMode: operation === "since" ? negateRoundingMode(roundingMode) : roundingMode,
    roundingIncrement,
  };
}

/** The options object of a method that takes a unit in its place: a string leaves all other options absent. */
export function getOptionsUnlessUnit(optionsOrUnit: unknown): PropertyBag {
  if (optionsOrUnit === undefined) throw typeError("options or a unit are required");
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

/** The options that every `round` method reads. */
function readRoundSettings(roundTo: unknown) {
  const options = getOptionsUnlessUnit(roundTo);
  const roundingIncrement = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "halfExpand");
  const smallestUnit = getUnitOrOption(roundTo, options, "smallestUnit");
  if (smallestUnit === undefined) throw rangeError("smallestUnit is required");
  return { smallestUnit, roundingMode, roundingIncrement };
}

/** The steps that a `round` method for time units begins with. The caller validates the increment. */
export function getTimeRoundSettings(roundTo: unknown): RoundSettings<TimeUnit> {
  const { smallestUnit: smallestOption, roundingMode, roundingIncrement } = readRoundSettings(roundTo);
  const smallestUnit = validateTemporalUnitValue(smallestOption, "time") as TimeUnit;
  return { smallestUnit, roundingMode, roundingIncrement };
}

/** The steps that the `round` method of a date with a time begins with. It can round to one day. */
export function getDateTimeRoundSettings(roundTo: unknown): RoundSettings<TimeUnit | "day"> {
  const { smallestUnit: smallestOption, roundingMode, roundingIncrement } = readRoundSettings(roundTo);
  const isDay = smallestOption === "day";
  const smallestUnit = isDay ? "day" : (validateTemporalUnitValue(smallestOption, "time") as TimeUnit);
  validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit), isDay);
  return { smallestUnit, roundingMode, roundingIncrement };
}

/** ToSecondsStringPrecisionRecord for the value of the smallestUnit option, which must be a time unit below ~hour~. */
export function resolveSecondsStringPrecision(
  smallestOption: TemporalUnit | "auto" | undefined,
  fractionalDigitCount: SecondsPrecision,
): SecondsStringPrecision {
  const smallestUnit = validateTemporalUnitValue(smallestOption, "time");
  if (smallestUnit === "hour") throw rangeError("smallestUnit must not be hour");
  return toSecondsStringPrecisionRecord(smallestUnit as TimeUnit | undefined, fractionalDigitCount);
}

/** How a `toString` method rounds the seconds and how many digits it writes. */
export interface SecondsStringSettings extends SecondsStringPrecision {
  readonly roundingMode: RoundingMode;
}

/** The steps that three `toString` methods share. Instant and ZonedDateTime read another option between these. */
export function getSecondsStringSettings(options: PropertyBag): SecondsStringSettings {
  const digits = getTemporalFractionalSecondDigitsOption(options);
  const roundingMode = getRoundingModeOption(options, "trunc");
  const smallestOption = getTemporalUnitValuedOption(options, "smallestUnit");
  const { precision, unit, increment } = resolveSecondsStringPrecision(smallestOption, digits);
  return { precision, unit, increment, roundingMode };
}
