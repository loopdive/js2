// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8884) `Number.prototype.toFixed`, `toPrecision` and `toExponential` with a digit count (ECMA-262 §21.1.3.2, .3
 * and .5), compiled by the compiler itself.
 *
 * All three want the digits of the exact value of a double, rounded half up in magnitude, so they need as many digits
 * as they print and one more, which decides the rounding. The digits come in groups of four: of the integer part by
 * Horner's rule over its 16-bit limbs, of the fraction by multiplying its limbs by 10^4, where each carry out of the
 * first limb is a group. Every step is exact: a limb times 10^4 (or a group times 2^16) plus a carry is an int32.
 */
import { NUMBER_FORMAT_MODE } from "../../runtime/contracts/native-realm-catalog.js";
import { F64, INT32, TEXT, TEXT_BUFFER, type LibraryEntry, type LibraryFunction } from "../library-function.js";
import { TEXT_COPY, TEXT_DIGITS, TEXT_FOUR_DIGITS, TEXT_GET, TEXT_NEW, TEXT_OF, TEXT_SET } from "../text.js";

/** The groups of the largest double, and more than the 68 limbs of the smallest one's fraction. */
const LIMBS = 78;
/** The first digit in the working buffer, after a slot for the carry out of the rounded digits. */
const DIGITS = LIMBS + 1;
/** Six groups before the point (below 10^21) and 100 digits after it, or up to three zeros and 101 digits; then a group. */
const WORK = DIGITS + 6 * 4 + 100 + 4;

/** Where `Number_exactDecimal` finds the digit that decides the rounding: `digits` after the point or the first digit. */
const ROUNDING_SLOT = "(((isFixed ? point : start) + places) | 0)";

const code = (text: string): number => text.charCodeAt(0);

/** The number of decimal digits of the integer `value`, 0 to 9999, at least 1. */
const DIGIT_COUNT: LibraryFunction = {
  name: "Number_digitCount",
  params: [INT32],
  result: INT32,
  callees: [],
  source: `
export function Number_digitCount(value: number): number {
  if (value >= 100) return value >= 1000 ? 4 : 3;
  return value >= 10 ? 2 : 1;
}
`,
};

/** Stores the groups of four digits of a positive integral `value` in `work`, the lowest first; answers their count. */
const INTEGER_GROUPS: LibraryFunction = {
  name: "Number_integerGroups",
  params: [TEXT_BUFFER, F64],
  result: INT32,
  callees: [TEXT_GET, TEXT_SET],
  source: `
export function Number_integerGroups(work: unknown, value: number): number {
  let limbs = 0;
  let rest: number = value;
  while (rest >= ${2 ** 53}) {
    rest = rest * ${2 ** -16};
    limbs = (limbs + 1) | 0;
  }
  let high: number = Math.floor(rest);
  rest = rest - high;
  let count = 0;
  while (high >= 100000000) {
    const next: number = Math.floor(high / 100000000);
    const low = (high - next * 100000000) | 0;
    const group = (low / 10000) | 0;
    Text_set(work, count, (low - group * 10000) | 0);
    Text_set(work, (count + 1) | 0, group);
    count = (count + 2) | 0;
    high = next;
  }
  let carry = high | 0;
  while (true) {
    while (carry > 0) {
      const next = (carry / 10000) | 0;
      Text_set(work, count, (carry - next * 10000) | 0);
      count = (count + 1) | 0;
      carry = next;
    }
    if (limbs === 0) return count;
    limbs = (limbs - 1) | 0;
    rest = rest * 65536;
    carry = rest | 0;
    rest = rest - carry;
    let i = 0;
    while (i < count) {
      const group = Text_get(work, i) | 0;
      const product = (group * 65536 + carry) | 0;
      carry = (product / 10000) | 0;
      Text_set(work, i, (product - carry * 10000) | 0);
      i = (i + 1) | 0;
    }
  }
}
`,
};

/** Stores the 16-bit limbs of `fraction`, 0 to 1, in `work`, the highest first; answers the count up to the last nonzero one. */
const FRACTION_LIMBS: LibraryFunction = {
  name: "Number_fractionLimbs",
  params: [TEXT_BUFFER, F64],
  result: INT32,
  callees: [TEXT_SET],
  source: `
export function Number_fractionLimbs(work: unknown, fraction: number): number {
  let count = 0;
  let rest = fraction;
  while (rest > 0) {
    rest = rest * 65536;
    const limb = Math.floor(rest);
    Text_set(work, count, limb);
    rest = rest - limb;
    count = count + 1;
  }
  return count;
}
`,
};

/** Multiplies the fraction of the `count` limbs in `work` by 10^4; answers its integer part, the next four digits. */
const NEXT_GROUP: LibraryFunction = {
  name: "Number_nextGroup",
  params: [TEXT_BUFFER, INT32],
  result: INT32,
  callees: [TEXT_GET, TEXT_SET],
  source: `
export function Number_nextGroup(work: unknown, count: number): number {
  let carry = 0;
  let i = count | 0;
  while (i > 0) {
    i = (i - 1) | 0;
    const limb = Text_get(work, i) | 0;
    const product = (limb * 10000 + carry) | 0;
    Text_set(work, i, product & 65535);
    carry = product >> 16;
  }
  return carry;
}
`,
};

/** The first slot from `start` on that holds no digit 0. */
const SKIP_ZEROS: LibraryFunction = {
  name: "Number_skipZeros",
  params: [TEXT_BUFFER, INT32],
  result: INT32,
  callees: [TEXT_GET],
  source: `
export function Number_skipZeros(work: unknown, start: number): number {
  let at = start | 0;
  while (Text_get(work, at) === ${code("0")}) at = (at + 1) | 0;
  return at;
}
`,
};

/** Adds one to the decimal number whose last digit is at `last`. A slot of 0 before it takes a carry out of it. */
const ROUND_UP: LibraryFunction = {
  name: "Number_roundUp",
  params: [TEXT_BUFFER, INT32],
  result: INT32,
  callees: [TEXT_GET, TEXT_SET],
  source: `
export function Number_roundUp(work: unknown, last: number): number {
  let at = last;
  while (Text_get(work, at) === ${code("9")}) {
    Text_set(work, at, ${code("0")});
    at = at - 1;
  }
  Text_set(work, at, (Text_get(work, at) | ${code("0")}) + 1);
  return at;
}
`,
};

/** The text with `fraction` digits after the point, which stands `point` digits after `start` in `work`. */
const FIXED_TEXT: LibraryFunction = {
  name: "Number_fixedText",
  params: [TEXT_BUFFER, INT32, INT32, INT32, INT32],
  result: TEXT,
  callees: [TEXT_COPY, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Number_fixedText(work: unknown, start: number, point: number, fraction: number, sign: number) {
  const digits = point > 0 ? point : 1;
  const length = (sign + digits + (fraction > 0 ? fraction + 1 : 0)) | 0;
  const text = Text_new(length);
  Text_set(text, 0, ${code("-")});
  Text_set(text, sign, ${code("0")});
  if (point > 0) Text_copy(text, sign, work, start, point);
  if (fraction > 0) {
    let at = (sign + digits) | 0;
    Text_set(text, at, ${code(".")});
    at = (at + 1) | 0;
    let from = (start + point) | 0;
    while (from < start && at < length) {
      Text_set(text, at, ${code("0")});
      at = (at + 1) | 0;
      from = (from + 1) | 0;
    }
    Text_copy(text, at, work, from, length - at);
  }
  return Text_of(length, 0, text);
}
`,
};

/** The text of the `digits` digits from `start` on in `work` in exponential notation. */
const EXPONENTIAL_TEXT: LibraryFunction = {
  name: "Number_exponentialText",
  params: [TEXT_BUFFER, INT32, INT32, INT32, INT32],
  result: TEXT,
  callees: [DIGIT_COUNT, TEXT_COPY, TEXT_DIGITS, TEXT_GET, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Number_exponentialText(
  work: unknown, start: number, exponent: number, digits: number, sign: number
) {
  const size = Math.abs(exponent) | 0;
  const width = Number_digitCount(size) | 0;
  const e = (sign + (digits > 1 ? digits + 1 : 1)) | 0;
  const length = (e + 2 + width) | 0;
  const text = Text_new(length);
  Text_set(text, 0, ${code("-")});
  Text_set(text, sign, Text_get(work, start));
  if (digits > 1) {
    Text_set(text, sign + 1, ${code(".")});
    Text_copy(text, sign + 2, work, start + 1, digits - 1);
  }
  Text_set(text, e, ${code("e")});
  Text_set(text, e + 1, exponent < 0 ? ${code("-")} : ${code("+")});
  Text_digits(text, e + 2, size, width);
  return Text_of(length, 0, text);
}
`,
};

/**
 * A finite `value` with 0 to 100 `digits` after the point (`toFixed`, below 10^21), or with 1 to 101 significant ones.
 * The caller answers the values and digit counts these methods treat apart.
 */
export const EXACT_DECIMAL: LibraryEntry = {
  name: "Number_exactDecimal",
  params: [F64, F64, F64],
  result: TEXT,
  callees: [
    INTEGER_GROUPS,
    FRACTION_LIMBS,
    NEXT_GROUP,
    ROUND_UP,
    SKIP_ZEROS,
    FIXED_TEXT,
    EXPONENTIAL_TEXT,
    TEXT_FOUR_DIGITS,
    TEXT_GET,
    TEXT_NEW,
    TEXT_SET,
  ],
  source: `
export function Number_exactDecimal(value: number, digits: number, mode: number) {
  const work = Text_new(${WORK});
  const isFixed = mode === ${NUMBER_FORMAT_MODE.toFixed};
  const places = digits | 0;
  const magnitude = Math.abs(value);
  const integer = Math.floor(magnitude);
  let groups = Number_integerGroups(work, integer) | 0;
  // Slots of the working buffer: the first digit that is not 0, the end of the stored ones, the first after the point.
  let start = ${DIGITS};
  let end = ${DIGITS};
  let point = (${DIGITS} + groups * 4) | 0;
  if (magnitude === 0) point = ${DIGITS + 1};
  while (groups > 0 && end <= ${ROUNDING_SLOT}) {
    groups = (groups - 1) | 0;
    end = Text_fourDigits(work, end, Text_get(work, groups)) | 0;
    start = Number_skipZeros(work, start) | 0;
  }
  let limbs = end <= ${ROUNDING_SLOT} ? Number_fractionLimbs(work, magnitude - integer) | 0 : 0;
  while (limbs > 0 && end <= ${ROUNDING_SLOT}) {
    const group = Number_nextGroup(work, limbs) | 0;
    if (Text_get(work, limbs - 1) === 0) limbs = (limbs - 1) | 0;
    if (group > 0 || end > ${DIGITS}) {
      end = Text_fourDigits(work, end, group) | 0;
      start = Number_skipZeros(work, start) | 0;
    } else point = (point - 4) | 0;
  }
  const last = ${ROUNDING_SLOT};
  while (end <= last) {
    Text_set(work, end, ${code("0")});
    end = (end + 1) | 0;
  }
  if (last >= ${DIGITS} && Text_get(work, last) >= ${code("5")}) {
    const raised = Number_roundUp(work, last - 1) | 0;
    if (raised < start) start = raised;
  }
  const sign = value < 0 ? 1 : 0;
  const whole = (point - start) | 0;
  if (isFixed) return Number_fixedText(work, start, whole, digits, sign);
  if (mode === ${NUMBER_FORMAT_MODE.toExponential} || whole < -5 || whole > digits)
    return Number_exponentialText(work, start, whole - 1, digits, sign);
  return Number_fixedText(work, start, whole, digits - whole, sign);
}
`,
};
