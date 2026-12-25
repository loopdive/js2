// js2: apart from the normalization, so that a program which only changes the case of a text does not carry that.
import readClasses from '#data/combining-classes.json'
import {parseRanges, rangeBefore} from '#packages/intl-collator/lists.js'

let classes: number[][] | undefined
/** The canonical combining class of a code point. */
export function combiningClass(point: number): number {
  if (point < 0x300) return 0
  classes ??= parseRanges(readClasses())
  const index = rangeBefore(classes, point)
  return index >= 0 && point <= classes[index][1] ? classes[index][2] : 0
}
