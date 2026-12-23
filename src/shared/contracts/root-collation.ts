// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8689) The part of CLDR's root collation `String.prototype.localeCompare` answers natively: the ASCII characters
 * that are not ignorable, and that every CJK ideograph follows them. In this part each code unit is one collation
 * element, and no two of them combine, so the order is that of the weights.
 */

/** The characters in their order. Each letter precedes its capital and differs from it by case only. */
const SYMBOLS_AND_DIGITS = "\t\n\v\f\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789";
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** The code units `COLLATION_WEIGHTS` covers. */
export const COLLATION_TABLE_SIZE = 0x80;
/** A weight is twice the character's place in the order, plus one for a capital: `weight >> 1` compares without case. */
const weightOf = (place: number, capital: boolean): number => 2 * place + (capital ? 1 : 0);
/** The weight of a code unit outside this part of the collation. */
export const NO_WEIGHT = 0;
/** The weight past the end of a string: before every character. */
export const END_WEIGHT = weightOf(1, false);

/** The weight of each code unit below {@link COLLATION_TABLE_SIZE}, as the code unit of a string at that index. */
export const COLLATION_WEIGHTS: string = Array.from({ length: COLLATION_TABLE_SIZE }, (_, unit) => {
  const character = String.fromCharCode(unit);
  const symbol = SYMBOLS_AND_DIGITS.indexOf(character);
  if (symbol >= 0) return weightOf(symbol + 2, false);
  const letter = LETTERS.indexOf(character.toLowerCase());
  return letter < 0 ? NO_WEIGHT : weightOf(SYMBOLS_AND_DIGITS.length + letter + 2, !LETTERS.includes(character));
})
  .map((weight) => String.fromCharCode(weight))
  .join("");

/** The CJK Unified Ideographs of Unicode 1.1: after every weight of the table, their own order not modelled. */
export const IDEOGRAPHS = { first: 0x4e00, count: 0x9fa5 - 0x4e00 + 1, weight: weightOf(0x100, false) } as const;

/** What the native comparison answers where the strings leave this part of the collation. */
export const OUTSIDE_COLLATION = 2;
