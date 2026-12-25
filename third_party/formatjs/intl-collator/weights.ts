// js2: a part of FormatJS's compare.ts, the weights of a collation element.
import type {CollationElement} from '#packages/intl-collator/root.js'

export const CASE_OVERRIDE = 64
export const CASE_SHIFT = 4
/** A primary weight that rules made: it is on the scale that leaves room between the weights of the root table. */
export const SCALED_PRIMARY = 128
export const PRIMARY_SCALE = 0x2000

export function elementCase(element: CollationElement): number {
  if (element[4] & CASE_OVERRIDE) return (element[4] >>> CASE_SHIFT) & 3
  // FractionalUCA stores root case bits in the first tertiary byte.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Case_Parameters
  let tertiary = element[2]
  while (tertiary > 0xff) tertiary >>>= 8
  return tertiary >>> 6
}

export function tertiaryWeight(element: CollationElement): number {
  const weight = element[2]
  if (element[4] & CASE_OVERRIDE) return weight
  let firstByte = weight
  let scale = 1
  while (firstByte > 0xff) {
    firstByte >>>= 8
    scale *= 0x100
  }
  return weight - (firstByte & 0xc0) * scale
}

/** The primary weight with room for those that rules put behind it. */
export const primaryWeight = (element: CollationElement): number =>
  element[4] & SCALED_PRIMARY ? element[0] : element[0] * PRIMARY_SCALE
