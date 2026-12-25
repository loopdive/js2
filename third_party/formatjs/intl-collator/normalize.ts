// js2: Unicode's Normalization Form D, which FormatJS leaves to the host where that has it.
import readDecompositions from '#data/decompositions.json'
import readClasses from '#data/combining-classes.json'
import {numbers} from '#packages/ecma402-abstract/packed.js'
import {append, rangeBefore, textParts} from '#packages/intl-collator/lists.js'

const apply = Reflect.apply
const arraySort = Array.prototype.sort
const charCodeAt = String.prototype.charCodeAt
const codePointAt = String.prototype.codePointAt
const fromCodePoint = String.fromCodePoint
const MapConstructor = Map
const mapGet = Map.prototype.get
const mapSet = Map.prototype.set

let decompositions: Map<number, number[]> | undefined
/** Rows of a code point, as the distance from the one before, and those it stands for. */
function parseDecompositions(text: string): Map<number, number[]> {
  const mappings = new MapConstructor<number, number[]>()
  const rows = textParts(text, ';')
  let point = 0
  for (let index = 0; index < rows.length; index++) {
    const [gap, ...parts] = numbers(rows[index])
    point += gap
    apply(mapSet, mappings, [point, parts])
  }
  return mappings
}

/** Whether `input` has no character that decomposes and no mark. */
function isUnchanged(input: string): boolean {
  for (let index = 0; index < input.length; index++) if (apply(charCodeAt, input, [index]) >= 0xc0) return false
  return true
}

// ECMA-402 §10.3.3.1 requires canonically equivalent strings to compare equal.
// https://tc39.es/ecma402/#sec-collator-comparestrings
// https://www.unicode.org/reports/tr15/#Description_Norm
export function normalize(input: string): string {
  if (isUnchanged(input)) return input
  decompositions ??= parseDecompositions(readDecompositions())
  let result = ''
  const marks: {point: number; ccc: number; order: number}[] = []
  function flushMarks() {
    if (marks.length > 1) {
      apply(arraySort, marks, [
        (a: (typeof marks)[number], b: (typeof marks)[number]) =>
          a.ccc - b.ccc || a.order - b.order,
      ])
    }
    for (let index = 0; index < marks.length; index++) {
      result += fromCodePoint(marks[index].point)
    }
    marks.length = 0
  }
  function emit(point: number) {
    const ccc = combiningClass(point)
    if (ccc === 0) {
      flushMarks()
      result += fromCodePoint(point)
    } else {
      append(marks, {point, ccc, order: marks.length})
    }
  }

  for (let index = 0; index < input.length; index++) {
    const point = apply(codePointAt, input, [index])!
    if (point > 0xffff) index++
    const syllable = point - 0xac00
    if (syllable >= 0 && syllable < 11172) {
      // Unicode §3.12.2 derives leading, vowel, and optional trailing Jamo.
      // https://www.unicode.org/versions/Unicode17.0.0/core-spec/chapter-3/#G56669
      emit(0x1100 + ((syllable / 588) | 0))
      emit(0x1161 + (((syllable % 588) / 28) | 0))
      const trailing = syllable % 28
      if (trailing !== 0) emit(0x11a7 + trailing)
      continue
    }
    const mapping: number[] | undefined = apply(mapGet, decompositions, [point])
    if (mapping === undefined) emit(point)
    else {
      for (let part = 0; part < mapping.length; part++) emit(mapping[part])
    }
  }
  flushMarks()
  return result
}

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
