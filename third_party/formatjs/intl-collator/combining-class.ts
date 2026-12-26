// js2: Unicode's property Canonical_Combining_Class.
import readClasses from '#data/combining-classes.json'
import {numbers} from '#packages/ecma402-abstract/packed.js'
import {append, rangeBefore, textParts} from '#packages/intl-collator/lists.js'

function parseRanges(text: string): number[][] {
  const ranges: number[][] = []
  const texts = textParts(text, ';')
  for (let index = 0; index < texts.length; index++) append(ranges, numbers(texts[index]))
  return ranges
}

let classes: number[][] | undefined
/** The canonical combining class of a code point. */
export function combiningClass(point: number): number {
  if (point < 0x300) return 0
  classes ??= parseRanges(readClasses())
  const index = rangeBefore(classes, point)
  return index >= 0 && point <= classes[index][1] ? classes[index][2] : 0
}
