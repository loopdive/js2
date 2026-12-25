// js2: lists and the reading of the packed tables, for the modules of this folder.
import {numbers} from '#packages/ecma402-abstract/packed.js'
import {setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'

const apply = Reflect.apply
const split = String.prototype.split
const codePointAt = String.prototype.codePointAt

// CompareStrings uses private lists and records. Ignore inherited properties.
// https://tc39.es/ecma402/#sec-collator-comparestrings
export function append<T>(list: T[], value: T): void {
  setDataProperty(list, list.length, value)
}

export function appendAll<T>(list: T[], values: readonly T[]): void {
  for (let i = 0; i < values.length; i++) append(list, values[i])
}

export function stringToCodePoints(input: string): number[] {
  const codePoints: number[] = []
  for (let i = 0; i < input.length; i++) {
    const codePoint = apply(codePointAt, input, [i])
    if (codePoint === undefined) {
      continue
    }
    append(codePoints, codePoint)
    if (codePoint > 0xffff) {
      i++
    }
  }
  return codePoints
}

export const textParts = (text: string, separator: string): string[] => apply(split, text, [separator])

/** The index of the last of `ranges` that starts at `point` or before it, by the first field; -1 where none does. */
export function rangeBefore(ranges: readonly (readonly number[])[], point: number): number {
  let start = 0
  let end = ranges.length
  while (start < end) {
    const middle = (start + end) >>> 1
    if (ranges[middle][0] <= point) start = middle + 1
    else end = middle
  }
  return start - 1
}

/** Packed ranges: `;` between two, their numbers as `numbers` reads them. */
export function parseRanges(text: string): number[][] {
  const ranges: number[][] = []
  const texts = textParts(text, ';')
  for (let index = 0; index < texts.length; index++) append(ranges, numbers(texts[index]))
  return ranges
}
