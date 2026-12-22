const durationSlots = new WeakMap();
const plainTimeSlots = new WeakMap();
const plainDateTimeSlots = new WeakMap();
const zonedDateTimeSlots = new WeakMap();
function abs(x) {
  return x < 0 ? -x : x;
}
function truncate(x) {
  return x - (x % 1);
}
function modulo(x, y) {
  const remainder = x % y;
  return remainder < 0 ? remainder + y : remainder;
}
function floor(x) {
  return x - modulo(x, 1);
}
function isObject(value) {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}
function valueOr(value, fallback) {
  return value === undefined ? fallback : value;
}
function toFiniteNumber(argument) {
  const number = +argument;
  if (!(abs(number) < Infinity)) throw new RangeError("expected a finite number");
  return number;
}
function toIntegerWithTruncation(argument) {
  return truncate(toFiniteNumber(argument)) + 0;
}
function toIntegerIfIntegral(argument) {
  const number = toFiniteNumber(argument);
  if (truncate(number) !== number) throw new RangeError("expected an integer");
  return number + 0;
}
function isPartialTemporalObject(value) {
  if (!isObject(value)) return false;
  if (plainTimeSlots.has(value) || plainDateTimeSlots.has(value) || zonedDateTimeSlots.has(value)) return false;
  return value.calendar === undefined && value.timeZone === undefined;
}
const UNITS_BY_MAGNITUDE = [
  "year",
  "month",
  "week",
  "day",
  "hour",
  "minute",
  "second",
  "millisecond",
  "microsecond",
  "nanosecond",
];
function largerOfTwoTemporalUnits(one, two) {
  return UNITS_BY_MAGNITUDE.indexOf(one) < UNITS_BY_MAGNITUDE.indexOf(two) ? one : two;
}
function temporalUnitCategory(value) {
  const index = UNITS_BY_MAGNITUDE.indexOf(value);
  if (index < 0) return undefined;
  return index < 4 ? "date" : "time";
}
function nanosecondsPerUnit(unit) {
  if (unit === "hour") return 3.6e12;
  if (unit === "minute") return 6e10;
  if (unit === "second") return 1e9;
  if (unit === "millisecond") return 1e6;
  if (unit === "microsecond") return 1e3;
  return 1;
}
function maximumTemporalDurationRoundingIncrement(unit) {
  if (unit === "hour") return 24;
  if (unit === "minute" || unit === "second") return 60;
  return 1000;
}
function negateRoundingMode(roundingMode) {
  if (roundingMode === "ceil") return "floor";
  if (roundingMode === "floor") return "ceil";
  if (roundingMode === "halfCeil") return "halfFloor";
  if (roundingMode === "halfFloor") return "halfCeil";
  return roundingMode;
}
function getUnsignedRoundingMode(roundingMode, isNegative) {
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
function roundsToUpperMultiple(remainder, increment, quotient, mode) {
  if (remainder === 0 || mode === "zero") return false;
  if (mode === "infinity") return true;
  const upperDistance = increment - remainder;
  if (remainder !== upperDistance) return remainder > upperDistance;
  if (mode === "half-even") return quotient % 2 === 1;
  return mode === "half-infinity";
}
function roundNumberToIncrement(x, increment, roundingMode) {
  const magnitude = abs(x);
  const remainder = magnitude % increment;
  const lower = magnitude - remainder;
  const mode = getUnsignedRoundingMode(roundingMode, x < 0);
  const rounded = roundsToUpperMultiple(remainder, increment, lower / increment, mode) ? lower + increment : lower;
  return x < 0 ? -rounded : rounded;
}
const AUTO_PRECISION = -1;
const MINUTE_PRECISION = -2;
function toSecondsStringPrecisionRecord(smallestUnit, fractionalDigitCount) {
  if (smallestUnit === "minute") return { precision: MINUTE_PRECISION, unit: "minute", increment: 1 };
  if (smallestUnit === "second") return { precision: 0, unit: "second", increment: 1 };
  if (smallestUnit === "millisecond") return { precision: 3, unit: "millisecond", increment: 1 };
  if (smallestUnit === "microsecond") return { precision: 6, unit: "microsecond", increment: 1 };
  if (smallestUnit === "nanosecond") return { precision: 9, unit: "nanosecond", increment: 1 };
  const precision = fractionalDigitCount;
  if (precision === AUTO_PRECISION) return { precision, unit: "nanosecond", increment: 1 };
  if (precision === 0) return { precision, unit: "second", increment: 1 };
  if (precision <= 3) return { precision, unit: "millisecond", increment: 10 ** (3 - precision) };
  if (precision <= 6) return { precision, unit: "microsecond", increment: 10 ** (6 - precision) };
  return { precision, unit: "nanosecond", increment: 10 ** (9 - precision) };
}
function toZeroPaddedDecimalString(value, minimumLength) {
  let digits = String(value);
  while (digits.length < minimumLength) digits = "0" + digits;
  return digits;
}
function formatFractionalSeconds(subSecondNanoseconds, precision) {
  if (precision === 0 || (precision === AUTO_PRECISION && subSecondNanoseconds === 0)) return "";
  const digits = toZeroPaddedDecimalString(subSecondNanoseconds, 9);
  let length = precision === AUTO_PRECISION ? 9 : precision;
  if (precision === AUTO_PRECISION) while (digits[length - 1] === "0") length--;
  return "." + digits.slice(0, length);
}
function timeRecordToString(time, precision) {
  const minutes = toZeroPaddedDecimalString(time.hour, 2) + ":" + toZeroPaddedDecimalString(time.minute, 2);
  if (precision === MINUTE_PRECISION) return minutes;
  const subSecondNanoseconds = time.millisecond * 1e6 + time.microsecond * 1e3 + time.nanosecond;
  const seconds = toZeroPaddedDecimalString(time.second, 2);
  return minutes + ":" + seconds + formatFractionalSeconds(subSecondNanoseconds, precision);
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
function getOptionsObject(options) {
  if (options === undefined) return Object.create(null);
  if (isObject(options)) return options;
  throw new TypeError("options must be an object or undefined");
}
function getRoundToOptions(roundTo) {
  if (roundTo === undefined) throw new TypeError("options or a smallest unit are required");
  if (typeof roundTo !== "string") return getOptionsObject(roundTo);
  return Object.create(null, { smallestUnit: { value: roundTo } });
}
function getStringOption(options, property) {
  const value = options[property];
  return value === undefined ? undefined : `${value}`;
}
function getOption(options, property, values, fallback) {
  const value = getStringOption(options, property);
  if (value === undefined) return fallback;
  if (!values.includes(value)) throw new RangeError(`${value} is not a valid value for ${property}`);
  return value;
}
function getTemporalOverflowOption(options) {
  return getOption(options, "overflow", ["constrain", "reject"], "constrain");
}
function getRoundingModeOption(options, fallback) {
  return getOption(options, "roundingMode", ROUNDING_MODES, fallback);
}
function getRoundingIncrementOption(options) {
  const value = options.roundingIncrement;
  if (value === undefined) return 1;
  const increment = toIntegerWithTruncation(value);
  if (increment < 1 || increment > 1e9) throw new RangeError("roundingIncrement must be between 1 and 1000000000");
  return increment;
}
function validateTemporalRoundingIncrement(increment, dividend) {
  if (increment >= dividend || dividend % increment !== 0) {
    throw new RangeError(`roundingIncrement must divide ${dividend} and be smaller`);
  }
}
function getTemporalFractionalSecondDigitsOption(options) {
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
function getTemporalUnitValuedOption(options, key) {
  const value = getStringOption(options, key);
  if (value === undefined || value === "auto") return value;
  const unit = value.endsWith("s") ? value.slice(0, -1) : value;
  if (temporalUnitCategory(unit) === undefined) throw new RangeError(`${value} is not a valid value for ${key}`);
  return unit;
}
function validateTimeUnitValue(value) {
  if (value !== undefined && temporalUnitCategory(value) !== "time")
    throw new RangeError(`${value} is not a time unit`);
  return value;
}
function getTimeDifferenceSettings(operation, options) {
  const largestOption = getTemporalUnitValuedOption(options, "largestUnit");
  const roundingIncrement = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "trunc");
  const smallestOption = getTemporalUnitValuedOption(options, "smallestUnit");
  const requestedLargest = largestOption === "auto" ? undefined : validateTimeUnitValue(largestOption);
  const smallestUnit = valueOr(validateTimeUnitValue(smallestOption), "nanosecond");
  const largestUnit = valueOr(requestedLargest, "hour");
  if (largerOfTwoTemporalUnits(largestUnit, smallestUnit) !== largestUnit) {
    throw new RangeError("smallestUnit must not be larger than largestUnit");
  }
  validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit));
  return {
    smallestUnit,
    largestUnit,
    roundingMode: operation === "since" ? negateRoundingMode(roundingMode) : roundingMode,
    roundingIncrement,
  };
}
function createTimeDuration(seconds, nanoseconds) {
  const rest = nanoseconds % 1e9;
  const wholeSeconds = seconds + (nanoseconds - rest) / 1e9;
  if (wholeSeconds > 0 && rest < 0) return { seconds: wholeSeconds - 1, nanoseconds: rest + 1e9 };
  if (wholeSeconds < 0 && rest > 0) return { seconds: wholeSeconds + 1, nanoseconds: rest - 1e9 };
  return { seconds: wholeSeconds, nanoseconds: rest };
}
function negateTimeDuration(duration) {
  return { seconds: -duration.seconds, nanoseconds: -duration.nanoseconds };
}
function wholeSecondsIn(amount, perSecond) {
  const block = perSecond * 2 ** 21;
  const rest = amount % block;
  return ((amount - rest) / block) * 2 ** 21 + (rest - (rest % perSecond)) / perSecond;
}
function timeDurationFromComponents(duration) {
  const { hours, minutes, seconds, milliseconds, microseconds, nanoseconds } = duration;
  return createTimeDuration(
    hours * 3600 +
      minutes * 60 +
      seconds +
      wholeSecondsIn(milliseconds, 1e3) +
      wholeSecondsIn(microseconds, 1e6) +
      wholeSecondsIn(nanoseconds, 1e9),
    (milliseconds % 1e3) * 1e6 + (microseconds % 1e6) * 1e3 + (nanoseconds % 1e9),
  );
}
function roundTimeDuration(duration, increment, unit, roundingMode) {
  const divisor = nanosecondsPerUnit(unit) * increment;
  const rest = duration.seconds % (2 * Math.max(1, divisor / 1e9));
  const rounded = roundNumberToIncrement(rest * 1e9 + duration.nanoseconds, divisor, roundingMode);
  return createTimeDuration(duration.seconds - rest, rounded);
}
function hasOneSign(duration) {
  const { years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds } = duration;
  const components = [years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds];
  return !(components.some((component) => component < 0) && components.some((component) => component > 0));
}
function isValidDuration(duration) {
  if (!hasOneSign(duration)) return false;
  const { years, months, weeks, days } = duration;
  if (abs(years) >= 2 ** 32 || abs(months) >= 2 ** 32 || abs(weeks) >= 2 ** 32) return false;
  return abs(timeDurationFromComponents(duration).seconds + days * 86400) < 2 ** 53;
}
function readComponent(bag, name) {
  const value = bag[name];
  return value === undefined ? undefined : toIntegerIfIntegral(value);
}
function toDurationRecord(bag) {
  const days = readComponent(bag, "days");
  const hours = readComponent(bag, "hours");
  const microseconds = readComponent(bag, "microseconds");
  const milliseconds = readComponent(bag, "milliseconds");
  const minutes = readComponent(bag, "minutes");
  const months = readComponent(bag, "months");
  const nanoseconds = readComponent(bag, "nanoseconds");
  const seconds = readComponent(bag, "seconds");
  const weeks = readComponent(bag, "weeks");
  const years = readComponent(bag, "years");
  const components = [years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds];
  if (components.every((component) => component === undefined)) {
    throw new TypeError("expected an object with at least one duration property");
  }
  return {
    years: valueOr(years, 0),
    months: valueOr(months, 0),
    weeks: valueOr(weeks, 0),
    days: valueOr(days, 0),
    hours: valueOr(hours, 0),
    minutes: valueOr(minutes, 0),
    seconds: valueOr(seconds, 0),
    milliseconds: valueOr(milliseconds, 0),
    microseconds: valueOr(microseconds, 0),
    nanoseconds: valueOr(nanoseconds, 0),
  };
}
function createTimeOnlyDuration(hours, minutes, seconds, milliseconds, microseconds, nanoseconds) {
  return {
    years: 0,
    months: 0,
    weeks: 0,
    days: 0,
    hours,
    minutes,
    seconds,
    milliseconds,
    microseconds,
    nanoseconds,
  };
}
function balanceTimeDuration(duration, largestUnit) {
  const { seconds, nanoseconds: fraction } = duration;
  const milliseconds = truncate(fraction / 1e6);
  const microseconds = truncate(fraction / 1e3);
  const nanosecond = fraction % 1e3;
  const microsecond = microseconds % 1e3;
  if (largestUnit === "hour") {
    const hours = truncate(seconds / 3600);
    const minutes = truncate(seconds / 60) % 60;
    return createTimeOnlyDuration(hours, minutes, seconds % 60, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "minute") {
    const minutes = truncate(seconds / 60);
    return createTimeOnlyDuration(0, minutes, seconds % 60, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "second") {
    return createTimeOnlyDuration(0, 0, seconds, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "millisecond") {
    return createTimeOnlyDuration(0, 0, 0, seconds * 1e3 + milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "microsecond") {
    return createTimeOnlyDuration(0, 0, 0, 0, seconds * 1e6 + microseconds, nanosecond);
  }
  return createTimeOnlyDuration(0, 0, 0, 0, 0, seconds * 1e9 + fraction);
}
const NANOSECONDS_PER_DAY = 8.64e13;
function isBetween(value, minimum, maximum) {
  return value >= minimum && value <= maximum;
}
function clamp(value, maximum) {
  return Math.min(Math.max(value, 0), maximum);
}
function isValidTime(time) {
  return (
    isBetween(time.hour, 0, 23) &&
    isBetween(time.minute, 0, 59) &&
    isBetween(time.second, 0, 59) &&
    isBetween(time.millisecond, 0, 999) &&
    isBetween(time.microsecond, 0, 999) &&
    isBetween(time.nanosecond, 0, 999)
  );
}
function regulateTime(time, overflow) {
  if (overflow === "constrain") {
    return {
      hour: clamp(time.hour, 23),
      minute: clamp(time.minute, 59),
      second: clamp(time.second, 59),
      millisecond: clamp(time.millisecond, 999),
      microsecond: clamp(time.microsecond, 999),
      nanosecond: clamp(time.nanosecond, 999),
    };
  }
  if (!isValidTime(time)) throw new RangeError("time is out of range");
  return time;
}
function nanosecondsSinceMidnight(time) {
  const seconds = (time.hour * 60 + time.minute) * 60 + time.second;
  return ((seconds * 1e3 + time.millisecond) * 1e3 + time.microsecond) * 1e3 + time.nanosecond;
}
function balanceTime(nanoseconds) {
  const time = modulo(nanoseconds, NANOSECONDS_PER_DAY);
  return {
    hour: floor(time / 3.6e12),
    minute: floor(time / 6e10) % 60,
    second: floor(time / 1e9) % 60,
    millisecond: floor(time / 1e6) % 1000,
    microsecond: floor(time / 1e3) % 1000,
    nanosecond: time % 1000,
  };
}
function compareTimeRecord(one, two) {
  const difference = nanosecondsSinceMidnight(one) - nanosecondsSinceMidnight(two);
  if (difference === 0) return 0;
  return difference < 0 ? -1 : 1;
}
function differenceTime(one, two) {
  return createTimeDuration(0, nanosecondsSinceMidnight(two) - nanosecondsSinceMidnight(one));
}
function addTime(time, duration) {
  return balanceTime(nanosecondsSinceMidnight(time) + (duration.seconds % 86400) * 1e9 + duration.nanoseconds);
}
function roundTime(time, increment, unit, roundingMode) {
  const unitLength = nanosecondsPerUnit(unit);
  const total = nanosecondsSinceMidnight(time);
  const quantity = total % (unitLength * maximumTemporalDurationRoundingIncrement(unit));
  return balanceTime(total - quantity + roundNumberToIncrement(quantity, increment * unitLength, roundingMode));
}
function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
function isoDaysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}
function isValidISODate(date) {
  const { year, month, day } = date;
  return month >= 1 && month <= 12 && day >= 1 && day <= isoDaysInMonth(year, month);
}
function isoDateToEpochDays(date) {
  const year = date.month > 2 ? date.year : date.year - 1;
  const month = date.month > 2 ? date.month - 3 : date.month + 9;
  const leapDays = floor(year / 4) - floor(year / 100) + floor(year / 400);
  return year * 365 + leapDays + floor((month * 153 + 2) / 5) + date.day - 719469;
}
function isoDateTimeWithinLimits(date, time) {
  const days = isoDateToEpochDays(date);
  return days >= -100000001 && days <= 100000000 && (days > -100000001 || nanosecondsSinceMidnight(time) > 0);
}
const ZERO = 48;
function atEnd(cursor) {
  return cursor.position === cursor.text.length;
}
function isDigitCode(code) {
  return code >= ZERO && code <= 57;
}
function atDigit(cursor) {
  return isDigitCode(cursor.text.charCodeAt(cursor.position));
}
function takeCharacter(cursor, character) {
  const next = cursor.text.charAt(cursor.position);
  if (next !== character && next !== character.toLowerCase()) return false;
  cursor.position++;
  return true;
}
function takeSign(cursor) {
  if (takeCharacter(cursor, "+")) return 1;
  return takeCharacter(cursor, "-") ? -1 : 0;
}
function takeDigits(cursor, count) {
  let value = 0;
  for (let taken = 0; taken < count; taken++) {
    if (!atDigit(cursor)) return undefined;
    value = value * 10 + cursor.text.charCodeAt(cursor.position) - ZERO;
    cursor.position++;
  }
  return value;
}
function takeTwoDigits(cursor, minimum, maximum) {
  const value = takeDigits(cursor, 2);
  return value !== undefined && value >= minimum && value <= maximum ? value : undefined;
}
function atDecimalSeparator(cursor) {
  const character = cursor.text.charAt(cursor.position);
  return character === "." || character === ",";
}
function takeFraction(cursor) {
  cursor.position++;
  if (!atDigit(cursor)) return undefined;
  let billionths = 0;
  let scale = 1e8;
  while (scale >= 1 && atDigit(cursor)) {
    billionths += (cursor.text.charCodeAt(cursor.position) - ZERO) * scale;
    scale /= 10;
    cursor.position++;
  }
  return billionths;
}
function takeSeparator(cursor, separator, extended) {
  return extended ? takeCharacter(cursor, separator) : atDigit(cursor);
}
function createWholeMinute(hour, minute) {
  return { hour, minute, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };
}
function takeTime(cursor, lastSecond) {
  const hour = takeTwoDigits(cursor, 0, 23);
  if (hour === undefined) return undefined;
  const extended = takeCharacter(cursor, ":");
  if (!extended && !atDigit(cursor)) return createWholeMinute(hour, 0);
  const minute = takeTwoDigits(cursor, 0, 59);
  if (minute === undefined) return undefined;
  if (!takeSeparator(cursor, ":", extended)) return createWholeMinute(hour, minute);
  const second = takeTwoDigits(cursor, 0, lastSecond);
  if (second === undefined) return undefined;
  const fraction = atDecimalSeparator(cursor) ? takeFraction(cursor) : 0;
  if (fraction === undefined) return undefined;
  return {
    hour,
    minute,
    second: Math.min(second, 59),
    millisecond: floor(fraction / 1e6),
    microsecond: floor(fraction / 1e3) % 1000,
    nanosecond: fraction % 1000,
  };
}
function takeUTCOffset(cursor) {
  const sign = takeSign(cursor);
  if (sign === 0) return undefined;
  const time = takeTime(cursor, 59);
  return time === undefined ? undefined : sign * nanosecondsSinceMidnight(time);
}
function takeYear(cursor) {
  const sign = takeSign(cursor);
  if (sign === 0) return takeDigits(cursor, 4);
  const year = takeDigits(cursor, 6);
  if (year === undefined || (year === 0 && sign < 0)) return undefined;
  return sign * year;
}
function takeDate(cursor) {
  const year = takeYear(cursor);
  if (year === undefined) return false;
  const extended = takeCharacter(cursor, "-");
  const month = takeDigits(cursor, 2);
  if (month === undefined || !takeSeparator(cursor, "-", extended)) return false;
  const day = takeDigits(cursor, 2);
  return day !== undefined && isValidISODate({ year, month, day });
}
function isYearMonth(text) {
  const cursor = { text, position: 0 };
  if (takeYear(cursor) === undefined) return false;
  takeCharacter(cursor, "-");
  return takeTwoDigits(cursor, 1, 12) !== undefined && atEnd(cursor);
}
function isMonthDay(text) {
  const cursor = { text, position: 0 };
  const month = takeDigits(cursor, 2);
  if (month === undefined) return false;
  takeCharacter(cursor, "-");
  const day = takeDigits(cursor, 2);
  return day !== undefined && atEnd(cursor) && isValidISODate({ year: 1972, month, day });
}
function isAlphaCode(code) {
  return (code >= 65 && code <= 90) || isLowercaseCode(code);
}
function isLowercaseCode(code) {
  return code >= 97 && code <= 122;
}
function isTimeZoneName(text) {
  let atStart = true;
  for (let index = 0; index < text.length; index++) {
    const character = text.charAt(index);
    const code = text.charCodeAt(index);
    if (character === "/" && !atStart) {
      atStart = true;
      continue;
    }
    const leads = isAlphaCode(code) || character === "." || character === "_";
    if (!leads && (atStart || !(isDigitCode(code) || character === "-" || character === "+"))) return false;
    atStart = false;
  }
  return !atStart;
}
const MINUTE_OFFSET_LENGTH = 6;
function parseTimeZoneIdentifier(identifier) {
  if (isTimeZoneName(identifier)) return { offsetNanoseconds: undefined };
  const cursor = { text: identifier, position: 0 };
  const offsetNanoseconds = takeUTCOffset(cursor);
  if (offsetNanoseconds === undefined || !atEnd(cursor) || identifier.length > MINUTE_OFFSET_LENGTH) return undefined;
  return { offsetNanoseconds };
}
function isAnnotationKey(text) {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (isLowercaseCode(code) || text.charAt(index) === "_") continue;
    if (index === 0 || !(isDigitCode(code) || text.charAt(index) === "-")) return false;
  }
  return text !== "";
}
function isAnnotationValue(text) {
  let atStart = true;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (isAlphaCode(code) || isDigitCode(code)) atStart = false;
    else if (text.charAt(index) === "-" && !atStart) atStart = true;
    else return false;
  }
  return !atStart;
}
function takeAnnotations(cursor) {
  let calendars = 0;
  let hasCriticalCalendar = false;
  for (let isFirst = true; takeCharacter(cursor, "["); isFirst = false) {
    const critical = takeCharacter(cursor, "!");
    const end = cursor.text.indexOf("]", cursor.position);
    if (end < 0) return false;
    const annotation = cursor.text.slice(cursor.position, end);
    cursor.position = end + 1;
    if (isFirst && parseTimeZoneIdentifier(annotation) !== undefined) continue;
    const equals = annotation.indexOf("=");
    if (equals < 0) return false;
    const key = annotation.slice(0, equals);
    if (!isAnnotationKey(key) || !isAnnotationValue(annotation.slice(equals + 1))) return false;
    if (key !== "u-ca") {
      if (critical) return false;
      continue;
    }
    calendars++;
    if (critical) hasCriticalCalendar = true;
  }
  return atEnd(cursor) && !(calendars > 1 && hasCriticalCalendar);
}
function takeTimeAndOffset(cursor) {
  const time = takeTime(cursor, 60);
  if (time === undefined) return undefined;
  const next = cursor.text.charAt(cursor.position);
  if ((next === "+" || next === "-") && takeUTCOffset(cursor) === undefined) return undefined;
  return time;
}
function parseAnnotatedTime(text) {
  const cursor = { text, position: 0 };
  const hasDesignator = takeCharacter(cursor, "T");
  const time = takeTimeAndOffset(cursor);
  if (time === undefined) return undefined;
  const timeText = text.slice(0, cursor.position);
  if (!takeAnnotations(cursor)) return undefined;
  if (!hasDesignator && (isMonthDay(timeText) || isYearMonth(timeText))) return undefined;
  return time;
}
function parseAnnotatedDateTime(text) {
  const cursor = { text, position: 0 };
  if (!takeDate(cursor)) return undefined;
  if (!takeCharacter(cursor, "T") && !takeCharacter(cursor, " ")) return undefined;
  const time = takeTimeAndOffset(cursor);
  return time !== undefined && takeAnnotations(cursor) ? time : undefined;
}
function parseTemporalTimeString(text) {
  let time = parseAnnotatedTime(text);
  if (time === undefined) time = parseAnnotatedDateTime(text);
  if (time === undefined) throw new RangeError(`${text} is not a valid ISO 8601 time`);
  return time;
}
const DESIGNATORS = "YMWDHMS";
const DATE_DESIGNATORS = 4;
const SECONDS_PER_TIME_UNIT = [3600, 60, 1];
function takeComponents(cursor, amounts, index, end) {
  let next = index;
  do {
    const start = cursor.position;
    while (atDigit(cursor)) cursor.position++;
    if (start === cursor.position) return undefined;
    const digits = cursor.text.slice(start, cursor.position);
    const hasFraction = atDecimalSeparator(cursor);
    const billionths = hasFraction ? takeFraction(cursor) : 0;
    while (next < end && !takeCharacter(cursor, DESIGNATORS.charAt(next))) next++;
    if (next === end || billionths === undefined) return undefined;
    amounts[next] = toIntegerWithTruncation(digits);
    if (hasFraction) {
      const isAllowed = next >= DATE_DESIGNATORS && atEnd(cursor);
      return isAllowed ? billionths * SECONDS_PER_TIME_UNIT[next - DATE_DESIGNATORS] : undefined;
    }
    next++;
  } while (atDigit(cursor));
  return 0;
}
function toSignedDuration(sign, amounts, fraction) {
  return {
    years: sign * amounts[0],
    months: sign * amounts[1],
    weeks: sign * amounts[2],
    days: sign * amounts[3],
    hours: sign * amounts[4],
    minutes: sign * (amounts[5] + floor(fraction / 6e10)),
    seconds: sign * (amounts[6] + (floor(fraction / 1e9) % 60)),
    milliseconds: sign * (floor(fraction / 1e6) % 1000),
    microseconds: sign * (floor(fraction / 1e3) % 1000),
    nanoseconds: sign * (fraction % 1000),
  };
}
function parseDuration(text) {
  const cursor = { text, position: 0 };
  const sign = takeSign(cursor) || 1;
  if (!takeCharacter(cursor, "P")) return undefined;
  const amounts = [0, 0, 0, 0, 0, 0, 0];
  if (!takeCharacter(cursor, "T")) {
    if (takeComponents(cursor, amounts, 0, DATE_DESIGNATORS) === undefined) return undefined;
    if (atEnd(cursor)) return toSignedDuration(sign, amounts, 0);
    if (!takeCharacter(cursor, "T")) return undefined;
  }
  const fraction = takeComponents(cursor, amounts, DATE_DESIGNATORS, DESIGNATORS.length);
  return fraction === undefined || !atEnd(cursor) ? undefined : toSignedDuration(sign, amounts, fraction);
}
function parseTemporalDurationString(text) {
  const duration = parseDuration(text);
  if (duration === undefined) throw new RangeError(`${text} is not a valid ISO 8601 duration`);
  return duration;
}
const CALENDARS = [
  "iso8601",
  "buddhist",
  "chinese",
  "coptic",
  "dangi",
  "ethioaa",
  "ethiopic",
  "gregory",
  "hebrew",
  "indian",
  "islamic-civil",
  "islamic-tbla",
  "islamic-umalqura",
  "japanese",
  "persian",
  "roc",
];
function canonicalizeCalendar(identifier) {
  const lowercase = identifier.toLowerCase();
  if (lowercase === "ethiopic-amete-alem") return "ethioaa";
  if (lowercase === "islamicc") return "islamic-civil";
  if (!CALENDARS.includes(lowercase)) throw new RangeError(`${identifier} is not a calendar`);
  return lowercase;
}
function toConstructorCalendar(calendar) {
  if (calendar === undefined) return "iso8601";
  if (typeof calendar !== "string") throw new TypeError("calendar must be a string");
  return canonicalizeCalendar(calendar);
}
const MAXIMUM_EPOCH_SECONDS = 8.64e12;
function isValidEpochNanoseconds(epoch) {
  const seconds = abs(epoch.seconds);
  return seconds < MAXIMUM_EPOCH_SECONDS || (seconds === MAXIMUM_EPOCH_SECONDS && epoch.nanoseconds === 0);
}
const FRACTION_DIGITS = 9;
function toBigInt(value) {
  if (typeof value === "number") throw new TypeError("cannot convert a number to a BigInt");
  return BigInt(value);
}
function toEpochNanoseconds(value) {
  const text = `${toBigInt(value)}`;
  const sign = text.startsWith("-") ? -1 : 1;
  const digits = sign < 0 ? text.slice(1) : text;
  const epoch = {
    seconds: sign * Number(digits.slice(0, -FRACTION_DIGITS)) + 0,
    nanoseconds: sign * Number(digits.slice(-FRACTION_DIGITS)) + 0,
  };
  if (!isValidEpochNanoseconds(epoch)) throw new RangeError("epoch nanoseconds are out of range");
  return epoch;
}
function getAvailableNamedTimeZoneIdentifier(name) {
  const lowercase = name.toLowerCase();
  if (lowercase === "utc") return "UTC";
  if (lowercase === "gmt") return "GMT";
  if (lowercase === "etc/utc") return "Etc/UTC";
  if (lowercase === "etc/gmt") return "Etc/GMT";
  throw new RangeError(`${name} is not an available time zone`);
}
function formatOffsetTimeZoneIdentifier(offsetNanoseconds) {
  const sign = offsetNanoseconds < 0 ? "-" : "+";
  return sign + timeRecordToString(balanceTime(abs(offsetNanoseconds)), MINUTE_PRECISION);
}
function toConstructorTimeZone(timeZone) {
  if (typeof timeZone !== "string") throw new TypeError("time zone must be a string");
  const parsed = parseTimeZoneIdentifier(timeZone);
  if (parsed === undefined) throw new RangeError(`${timeZone} is not a time zone identifier`);
  if (parsed.offsetNanoseconds === undefined) return getAvailableNamedTimeZoneIdentifier(timeZone);
  return formatOffsetTimeZoneIdentifier(parsed.offsetNanoseconds);
}
function getOffsetNanosecondsFor(timeZone) {
  const parsed = parseTimeZoneIdentifier(timeZone);
  return valueOr(parsed.offsetNanoseconds, 0);
}
function getTimeFor(timeZone, epoch) {
  return balanceTime((epoch.seconds % 86400) * 1e9 + epoch.nanoseconds + getOffsetNanosecondsFor(timeZone));
}
function requireDuration(value) {
  const duration = durationSlots.get(value);
  if (duration === undefined) throw new TypeError("receiver is not a Temporal.Duration");
  return duration;
}
function toTemporalDurationRecord(item) {
  let duration;
  if (isObject(item)) {
    const slots = durationSlots.get(item);
    if (slots !== undefined) return slots;
    duration = toDurationRecord(item);
  } else {
    if (typeof item !== "string") throw new TypeError("expected a duration, an object or a string");
    duration = parseTemporalDurationString(item);
  }
  if (!isValidDuration(duration)) throw new RangeError("duration is out of range or has mixed signs");
  return duration;
}
function createTemporalDuration(newTarget, duration) {
  return new newTarget(
    duration.years,
    duration.months,
    duration.weeks,
    duration.days,
    duration.hours,
    duration.minutes,
    duration.seconds,
    duration.milliseconds,
    duration.microseconds,
    duration.nanoseconds,
  );
}
class Duration {
  constructor(
    years = 0,
    months = 0,
    weeks = 0,
    days = 0,
    hours = 0,
    minutes = 0,
    seconds = 0,
    milliseconds = 0,
    microseconds = 0,
    nanoseconds = 0,
  ) {
    const duration = {
      years: toIntegerIfIntegral(years),
      months: toIntegerIfIntegral(months),
      weeks: toIntegerIfIntegral(weeks),
      days: toIntegerIfIntegral(days),
      hours: toIntegerIfIntegral(hours),
      minutes: toIntegerIfIntegral(minutes),
      seconds: toIntegerIfIntegral(seconds),
      milliseconds: toIntegerIfIntegral(milliseconds),
      microseconds: toIntegerIfIntegral(microseconds),
      nanoseconds: toIntegerIfIntegral(nanoseconds),
    };
    if (!isValidDuration(duration)) throw new RangeError("duration is out of range or has mixed signs");
    durationSlots.set(this, duration);
  }
  static from(item) {
    return createTemporalDuration(Duration, toTemporalDurationRecord(item));
  }
  get years() {
    return requireDuration(this).years;
  }
  get months() {
    return requireDuration(this).months;
  }
  get weeks() {
    return requireDuration(this).weeks;
  }
  get days() {
    return requireDuration(this).days;
  }
  get hours() {
    return requireDuration(this).hours;
  }
  get minutes() {
    return requireDuration(this).minutes;
  }
  get seconds() {
    return requireDuration(this).seconds;
  }
  get milliseconds() {
    return requireDuration(this).milliseconds;
  }
  get microseconds() {
    return requireDuration(this).microseconds;
  }
  get nanoseconds() {
    return requireDuration(this).nanoseconds;
  }
}
class PlainDateTime {
  constructor(
    isoYear,
    isoMonth,
    isoDay,
    hour = 0,
    minute = 0,
    second = 0,
    millisecond = 0,
    microsecond = 0,
    nanosecond = 0,
    calendar = undefined,
  ) {
    const isoDate = {
      year: toIntegerWithTruncation(isoYear),
      month: toIntegerWithTruncation(isoMonth),
      day: toIntegerWithTruncation(isoDay),
    };
    const time = {
      hour: toIntegerWithTruncation(hour),
      minute: toIntegerWithTruncation(minute),
      second: toIntegerWithTruncation(second),
      millisecond: toIntegerWithTruncation(millisecond),
      microsecond: toIntegerWithTruncation(microsecond),
      nanosecond: toIntegerWithTruncation(nanosecond),
    };
    const calendarId = toConstructorCalendar(calendar);
    if (!isValidISODate(isoDate) || !isValidTime(time) || !isoDateTimeWithinLimits(isoDate, time)) {
      throw new RangeError("date and time are out of range");
    }
    plainDateTimeSlots.set(this, { isoDate, time, calendar: calendarId });
  }
}
class ZonedDateTime {
  constructor(epochNanoseconds, timeZone, calendar = undefined) {
    zonedDateTimeSlots.set(this, {
      epochNanoseconds: toEpochNanoseconds(epochNanoseconds),
      timeZone: toConstructorTimeZone(timeZone),
      calendar: toConstructorCalendar(calendar),
    });
  }
}
function requirePlainTime(value) {
  const time = plainTimeSlots.get(value);
  if (time === undefined) throw new TypeError("receiver is not a Temporal.PlainTime");
  return time;
}
function getTimeSlot(item) {
  const dateTime = plainDateTimeSlots.get(item);
  if (dateTime !== undefined) return dateTime.time;
  const zoned = zonedDateTimeSlots.get(item);
  if (zoned !== undefined) return getTimeFor(zoned.timeZone, zoned.epochNanoseconds);
  return plainTimeSlots.get(item);
}
const MIDNIGHT = { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };
function readTimeField(bag, name) {
  const value = bag[name];
  return value === undefined ? undefined : toIntegerWithTruncation(value);
}
function toTemporalTimeRecord(bag, absent) {
  const hour = readTimeField(bag, "hour");
  const microsecond = readTimeField(bag, "microsecond");
  const millisecond = readTimeField(bag, "millisecond");
  const minute = readTimeField(bag, "minute");
  const nanosecond = readTimeField(bag, "nanosecond");
  const second = readTimeField(bag, "second");
  if ([hour, minute, second, millisecond, microsecond, nanosecond].every((field) => field === undefined)) {
    throw new TypeError("expected an object with at least one time property");
  }
  return {
    hour: valueOr(hour, absent.hour),
    minute: valueOr(minute, absent.minute),
    second: valueOr(second, absent.second),
    millisecond: valueOr(millisecond, absent.millisecond),
    microsecond: valueOr(microsecond, absent.microsecond),
    nanosecond: valueOr(nanosecond, absent.nanosecond),
  };
}
function toTemporalTime(item, options) {
  if (!isObject(item)) {
    if (typeof item !== "string") throw new TypeError("expected a time, an object or a string");
    const parsed = parseTemporalTimeString(item);
    getTemporalOverflowOption(getOptionsObject(options));
    return parsed;
  }
  const slot = getTimeSlot(item);
  if (slot !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slot;
  }
  const time = toTemporalTimeRecord(item, MIDNIGHT);
  return regulateTime(time, getTemporalOverflowOption(getOptionsObject(options)));
}
function differenceTemporalPlainTime(operation, time, other, options) {
  const otherTime = toTemporalTime(other, undefined);
  const settings = getTimeDifferenceSettings(operation, getOptionsObject(options));
  const { roundingIncrement, smallestUnit, roundingMode } = settings;
  const difference = differenceTime(time, otherTime);
  const rounded = roundTimeDuration(difference, roundingIncrement, smallestUnit, roundingMode);
  const signed = operation === "since" ? negateTimeDuration(rounded) : rounded;
  return balanceTimeDuration(signed, settings.largestUnit);
}
function createTemporalTime(newTarget, time) {
  return new newTarget(time.hour, time.minute, time.second, time.millisecond, time.microsecond, time.nanosecond);
}
class PlainTime {
  constructor(hour = 0, minute = 0, second = 0, millisecond = 0, microsecond = 0, nanosecond = 0) {
    const time = {
      hour: toIntegerWithTruncation(hour),
      minute: toIntegerWithTruncation(minute),
      second: toIntegerWithTruncation(second),
      millisecond: toIntegerWithTruncation(millisecond),
      microsecond: toIntegerWithTruncation(microsecond),
      nanosecond: toIntegerWithTruncation(nanosecond),
    };
    if (!isValidTime(time)) throw new RangeError("time is out of range");
    plainTimeSlots.set(this, time);
  }
  static from(item, options = undefined) {
    return createTemporalTime(PlainTime, toTemporalTime(item, options));
  }
  static compare(one, two) {
    const oneTime = toTemporalTime(one, undefined);
    return compareTimeRecord(oneTime, toTemporalTime(two, undefined));
  }
  get hour() {
    return requirePlainTime(this).hour;
  }
  get minute() {
    return requirePlainTime(this).minute;
  }
  get second() {
    return requirePlainTime(this).second;
  }
  get millisecond() {
    return requirePlainTime(this).millisecond;
  }
  get microsecond() {
    return requirePlainTime(this).microsecond;
  }
  get nanosecond() {
    return requirePlainTime(this).nanosecond;
  }
  add(temporalDurationLike) {
    const time = requirePlainTime(this);
    const duration = timeDurationFromComponents(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalTime(PlainTime, addTime(time, duration));
  }
  subtract(temporalDurationLike) {
    const time = requirePlainTime(this);
    const duration = timeDurationFromComponents(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalTime(PlainTime, addTime(time, negateTimeDuration(duration)));
  }
  with(temporalTimeLike, options = undefined) {
    const time = requirePlainTime(this);
    if (!isPartialTemporalObject(temporalTimeLike)) {
      throw new TypeError("expected an object with time properties and neither calendar nor timeZone");
    }
    const merged = toTemporalTimeRecord(temporalTimeLike, time);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalTime(PlainTime, regulateTime(merged, overflow));
  }
  until(other, options = undefined) {
    const difference = differenceTemporalPlainTime("until", requirePlainTime(this), other, options);
    return createTemporalDuration(Duration, difference);
  }
  since(other, options = undefined) {
    const difference = differenceTemporalPlainTime("since", requirePlainTime(this), other, options);
    return createTemporalDuration(Duration, difference);
  }
  round(roundTo) {
    const time = requirePlainTime(this);
    const options = getRoundToOptions(roundTo);
    const roundingIncrement = getRoundingIncrementOption(options);
    const roundingMode = getRoundingModeOption(options, "halfExpand");
    const smallestUnit = validateTimeUnitValue(getTemporalUnitValuedOption(options, "smallestUnit"));
    if (smallestUnit === undefined) throw new RangeError("smallestUnit is required");
    validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit));
    return createTemporalTime(PlainTime, roundTime(time, roundingIncrement, smallestUnit, roundingMode));
  }
  equals(other) {
    const time = requirePlainTime(this);
    return compareTimeRecord(time, toTemporalTime(other, undefined)) === 0;
  }
  toString(options = undefined) {
    const time = requirePlainTime(this);
    const resolved = getOptionsObject(options);
    const digits = getTemporalFractionalSecondDigitsOption(resolved);
    const roundingMode = getRoundingModeOption(resolved, "trunc");
    const smallestUnit = validateTimeUnitValue(getTemporalUnitValuedOption(resolved, "smallestUnit"));
    if (smallestUnit === "hour") throw new RangeError("smallestUnit must not be hour");
    const { precision, unit, increment } = toSecondsStringPrecisionRecord(smallestUnit, digits);
    return timeRecordToString(roundTime(time, increment, unit, roundingMode), precision);
  }
  toLocaleString() {
    return timeRecordToString(requirePlainTime(this), AUTO_PRECISION);
  }
  toJSON() {
    return timeRecordToString(requirePlainTime(this), AUTO_PRECISION);
  }
  valueOf() {
    throw new TypeError("use compare() or equals() to compare Temporal.PlainTime");
  }
}
function defineToStringTag(target, tag) {
  Object.defineProperty(target, Symbol.toStringTag, { value: tag, configurable: true });
}
const Temporal = {};
function defineType(name, type) {
  defineToStringTag(type.prototype, `Temporal.${name}`);
  Object.defineProperty(Temporal, name, { value: type, writable: true, configurable: true });
}
defineToStringTag(Temporal, "Temporal");
defineType("Duration", Duration);
defineType("PlainDateTime", PlainDateTime);
defineType("PlainTime", PlainTime);
defineType("ZonedDateTime", ZonedDateTime);
