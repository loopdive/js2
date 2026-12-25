// js2: a part of FormatJS's compare.ts, the collation elements of a text.
import readDigitZeros from '#data/decimal-digit-zeros.json'
import {append, appendAll, stringToCodePoints} from '#packages/intl-collator/lists.js'
import {combiningClass} from '#packages/intl-collator/combining-class.js'
import {
  type CollationElement,
  type Mapping,
  HAN_START,
  UNASSIGNED_START,
  rootElement,
  rootMappings,
  rootOrder,
  rootPrefixes,
} from '#packages/intl-collator/root.js'

export const NUMERIC_PAYLOAD = 2
const apply = Reflect.apply
const mapGet = Map.prototype.get
const setHas = Set.prototype.has

/** What the rules of a language add to the root table and take from it. */
export interface TailoringMappings {
  entries: Map<number, Mapping[]>
  suppressed: Set<number>
}

// js2: without FormatJS's 600 KB of radical-stroke ranks, by which it sorts the ideographs of all blocks together. Here the
// basic block, which is in that order itself, and the twelve ideographs among the compatibility characters come before the
// extensions, each block by its code points.
function fallbackElement(point: number): CollationElement {
  const isBasic = (point >= 0x4e00 && point <= 0x9fff) || isUnifiedCompatibility(point)
  if (isBasic) return [HAN_START + point, 5, 5, 0, 0]
  if ((point >= 0x3400 && point <= 0x4dbf) || (point >= 0x20000 && point <= 0x3347f))
    return [HAN_START + 0x10000 + point, 5, 5, 0, 0]
  return [UNASSIGNED_START + point, 5, 5, 0, 0]
}
/** Twelve characters of the compatibility block that are no variants of another one. */
const isUnifiedCompatibility = (point: number): boolean =>
  point >= 0xfa0e &&
  point <= 0xfa29 &&
  (point <= 0xfa0f || point === 0xfa11 || point === 0xfa13 || point === 0xfa14 || point === 0xfa1f ||
    point === 0xfa21 || point === 0xfa23 || point === 0xfa24 || point >= 0xfa27)

function matchesAt(
  codePoints: readonly number[],
  start: number,
  expected: readonly number[]
): boolean {
  if (start + expected.length > codePoints.length) {
    return false
  }
  for (let i = 0; i < expected.length; i++)
    if (codePoints[start + i] !== expected[i]) return false
  return true
}

function matchesBefore(
  codePoints: readonly number[],
  start: number,
  expected: readonly number[]
): boolean {
  return (
    start >= expected.length &&
    matchesAt(codePoints, start - expected.length, expected)
  )
}

function lookupPrefixElements(
  codePoints: readonly number[],
  start: number,
  context: readonly number[],
  contextStart: number
): Mapping | undefined {
  // UCA supports context-sensitive mappings. CLDR FractionalUCA encodes these
  // as prefix + code point sequences, so choose the longest applicable prefix
  // match before falling back to the other mappings.
  // https://www.unicode.org/reports/tr10/#Contextual_Sensitive_Mappings
  let bestEntry: Mapping | undefined
  const prefixes = rootPrefixes()
  for (let i = 0; i < prefixes.length; i++) {
    const entry = prefixes[i]
    if (
      matchesBefore(context, contextStart, entry.prefix) &&
      matchesAt(codePoints, start, entry.codePoints) &&
      (!bestEntry ||
        entry.prefix.length > bestEntry.prefix.length ||
        (entry.prefix.length === bestEntry.prefix.length &&
          entry.codePoints.length > bestEntry.codePoints.length))
    ) {
      bestEntry = entry
    }
  }

  return bestEntry
}

function lookupRootElements(
  codePoints: readonly number[],
  start: number,
  tailored: Mapping | undefined,
  suppressRootContext: boolean,
  context: readonly number[],
  contextStart: number
): {elements: readonly CollationElement[]; length: number} {
  const prefixMatch = suppressRootContext
    ? undefined
    : lookupPrefixElements(codePoints, start, context, contextStart)
  // Prefer the longest prefix, then the longest target within that prefix.
  // A tailored mapping replaces the matching root entry.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Context-Sensitive_Mappings
  if (prefixMatch || tailored?.prefix.length) {
    const match =
      tailored &&
      (!prefixMatch ||
        tailored.prefix.length > prefixMatch.prefix.length ||
        (tailored.prefix.length === prefixMatch.prefix.length &&
          tailored.codePoints.length >= prefixMatch.codePoints.length))
        ? tailored
        : prefixMatch!
    return {elements: match.elements, length: match.codePoints.length}
  }

  // UCA collation element lookup is longest-match so contractions such as
  // multi-code-point sequences beat their shorter prefixes.
  // https://www.unicode.org/reports/tr10/#Contractions
  const candidates = rootMappings(codePoints[start]) ?? []
  let match: Mapping | undefined
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]
    if (
      (!match || candidate.codePoints.length > match.codePoints.length) &&
      (!suppressRootContext || candidate.codePoints.length === 1) &&
      matchesAt(codePoints, start, candidate.codePoints)
    )
      match = candidate
  }
  const matchedLength = match ? match.codePoints.length : 1

  if (tailored && tailored.codePoints.length >= matchedLength) {
    return {elements: tailored.elements, length: tailored.codePoints.length}
  }
  if (match) return {elements: match.elements, length: matchedLength}
  return {elements: [rootElement(codePoints[start]) ?? fallbackElement(codePoints[start])], length: 1}
}

function lookupTailoredElements(
  entries: TailoringMappings['entries'],
  codePoints: readonly number[],
  start: number,
  context: readonly number[],
  contextStart: number
): Mapping | undefined {
  const bucket = apply(mapGet, entries, [codePoints[start]]) as
    | Mapping[]
    | undefined
  let best: Mapping | undefined
  if (!bucket) return best
  // Inspect later rules first so equal prefix/target mappings override earlier rules.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Context_Before
  for (let i = bucket.length - 1; i >= 0; i--) {
    const entry = bucket[i]
    if (
      (!best ||
        entry.prefix.length > best.prefix.length ||
        (entry.prefix.length === best.prefix.length &&
          entry.codePoints.length > best.codePoints.length)) &&
      matchesBefore(context, contextStart, entry.prefix) &&
      matchesAt(codePoints, start, entry.codePoints)
    )
      best = entry
  }
  return best
}

function lookupElements(
  codePoints: readonly number[],
  start: number,
  tailoring: TailoringMappings,
  context = codePoints,
  contextStart = start
) {
  return lookupRootElements(
    codePoints,
    start,
    lookupTailoredElements(
      tailoring.entries,
      codePoints,
      start,
      context,
      contextStart
    ),
    apply(setHas, tailoring.suppressed, [codePoints[start]]),
    context,
    contextStart
  )
}

function appendCollationElements(
  elements: CollationElement[],
  codePoints: readonly number[],
  tailoring: TailoringMappings,
  numeric: boolean
): void {
  let runEnds: Record<number, number> | undefined
  for (let i = 0; i < codePoints.length;) {
    const digit = numeric ? decimalDigit(codePoints[i]) : -1
    if (digit >= 0) {
      i = appendNumericRun(elements, codePoints, i, digit)
      continue
    }
    let match = lookupElements(codePoints, i, tailoring)
    let end = i + match.length
    // UCA S2.1.1–3 extends a match across marks of lower combining class.
    // Retain the original prefix context and emit skipped marks after the match.
    // https://www.unicode.org/reports/tr10/#S2.1.1
    const firstClass =
      end + 1 < codePoints.length ? combiningClass(codePoints[end]) : 0
    if (firstClass) {
      const probe: number[] = []
      for (let j = i; j < end; j++) append(probe, codePoints[j])
      const firstSkipped = end
      const consumed: number[] = []
      let blockingClass = firstClass
      for (let j = end + 1; j < codePoints.length;) {
        const point = codePoints[j]
        const nextClass = combiningClass(point)
        if (!nextClass) break
        if (blockingClass < nextClass) {
          append(probe, point)
          const next = lookupElements(probe, 0, tailoring, codePoints, i)
          if (next.length === probe.length) {
            match = next
            append(consumed, j++)
            end = j
            continue
          }
          probe.length--
        }
        blockingClass = nextClass
        // Skip equal-class runs once even when several lookaheads overlap.
        const knownEnd = runEnds?.[j]
        if (knownEnd !== undefined) {
          j = knownEnd
        } else {
          let next = j + 1
          while (
            next < codePoints.length &&
            combiningClass(codePoints[next]) === nextClass
          )
            next++
          if (next > j + 1) {
            runEnds ||= {__proto__: null} as Record<number, number>
            for (let k = j; k < next; k++) runEnds[k] = next
          }
          j = next
        }
      }
      appendAll(elements, match.elements)
      if (consumed.length) {
        const skipped: number[] = []
        let consumedIndex = 0
        for (let j = firstSkipped; j < end; j++) {
          if (consumedIndex < consumed.length && j === consumed[consumedIndex])
            consumedIndex++
          else append(skipped, codePoints[j])
        }
        appendCollationElements(elements, skipped, tailoring, false)
      }
    } else {
      appendAll(elements, match.elements)
    }
    i = end
  }
}

export function collationElements(
  input: string,
  tailoring: TailoringMappings,
  numeric: boolean
): CollationElement[] {
  const elements: CollationElement[] = []
  appendCollationElements(
    elements,
    stringToCodePoints(input),
    tailoring,
    numeric
  )
  return elements
}

let digitZeros: number[] | undefined
function decimalDigit(point: number): number {
  if (point < 0x80) return point >= 0x30 && point <= 0x39 ? point - 0x30 : -1
  digitZeros ??= readDigitZeros() as number[]
  let start = 0
  let end = digitZeros.length
  while (start < end) {
    const middle = (start + end) >>> 1
    if (digitZeros[middle] <= point) start = middle + 1
    else end = middle
  }
  const digit = point - digitZeros[start - 1]
  return digit < 10 ? digit : -1
}

// ECMA-402 §10.1.1 enables LDML kn. A digit run contributes at primary
// strength, with length and significant digits ordered after the group lead.
// https://tc39.es/ecma402/#sec-initializecollator
// https://www.unicode.org/reports/tr35/tr35-collation.html#Setting_Options
function appendNumericRun(
  elements: CollationElement[],
  points: readonly number[],
  index: number,
  digit: number
): number {
  const digits: number[] = []
  do {
    if (digit || digits.length) append(digits, digit)
    index++
    digit = index < points.length ? decimalDigit(points[index]) : -1
  } while (digit >= 0)
  append(elements, [rootOrder().numeric, 5, 5, 0, 0])
  // Payload weights are nonzero. Zero runs have no significant digits.
  append(elements, [digits.length + 1, 0, 0, 0, NUMERIC_PAYLOAD])
  for (let i = 0; i < digits.length; i++)
    append(elements, [digits[i] + 1, 0, 0, 0, NUMERIC_PAYLOAD])
  return index
}
