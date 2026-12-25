// js2: a part of FormatJS's compare.ts, the comparison itself.
import {NUMERIC_PAYLOAD, collationElements} from '#packages/intl-collator/elements.js'
import {append} from '#packages/intl-collator/lists.js'
import {normalize} from '#packages/intl-collator/normalize.js'
import type {CollationElement} from '#packages/intl-collator/root.js'
import {type CompiledTailoring, reorderPrimary, tailoringEntries} from '#packages/intl-collator/tailoring.js'
import {elementCase, primaryWeight, tertiaryWeight} from '#packages/intl-collator/weights.js'

const VARIABLE = 1
const MERGE_SEPARATOR = 8

function compareNumbers(left: number, right: number): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function caseWeight(
  element: CollationElement,
  caseFirst: string
): number {
  const bits = elementCase(element)
  return caseFirst === 'upper' ? 3 - bits : 1 + bits
}

function comparisonWeight(
  element: CollationElement,
  level: number,
  slots: any,
  reordering: readonly number[] | undefined
): number {
  // LDML Case Parameters combine case and tertiary weights for caseFirst.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Case_Parameters
  if (level === 2) {
    if (slots.sensitivity === 'case') {
      return element[0] ? caseWeight(element, slots.caseFirst) : 0
    }
    const tertiary = tertiaryWeight(element)
    if (slots.caseFirst === 'false' || !tertiary) return tertiary
    // Pure tertiary CEs stay above primary and secondary CEs in either order.
    const order =
      element[0] || element[1] ? caseWeight(element, slots.caseFirst) : 4
    return order * 0x100000000 + tertiary
  }
  if (level !== 0 || element[4] & NUMERIC_PAYLOAD) return element[level]
  const weight = primaryWeight(element)
  return reordering ? reorderPrimary(weight, reordering) : weight
}

// UTS #10 §4 suppresses primary-ignorable elements after a shifted variable.
// ignorePunctuation also omits the variable's shifted quaternary weight.
// https://www.unicode.org/reports/tr10/#Variable_Weighting
function omitVariableWeights(elements: CollationElement[]) {
  let afterVariable = false
  let length = 0
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i]
    if (element[0] !== 0) afterVariable = (element[4] & VARIABLE) !== 0
    if (!afterVariable) elements[length++] = element
  }
  elements.length = length
}

function comparisonLevels(
  slots: any,
  tertiaryStrength?: boolean
): readonly number[] {
  switch (slots.sensitivity) {
    case 'base':
      return [0]
    case 'accent':
      return [0, 1]
    case 'case':
      return [0, 2]
    default:
      return tertiaryStrength ? [0, 1, 2] : [0, 1, 2, 3]
  }
}

// LDML backwards 2 reverses secondary weights inside each U+FFFE segment.
// https://www.unicode.org/reports/tr35/tr35-collation.html#Setting_Options
// https://www.unicode.org/reports/tr10/#Backward_Accents
function backwardsSecondaryWeights(
  elements: readonly CollationElement[]
): number[] {
  const weights: number[] = []
  let start = 0
  for (let end = 0; end <= elements.length; end++) {
    if (end < elements.length && !(elements[end][4] & MERGE_SEPARATOR)) continue
    for (let i = end - 1; i >= start; i--) {
      const weight = elements[i][1]
      if (weight) append(weights, weight)
    }
    // A boundary sorts before any secondary weight in its own segment.
    if (end < elements.length) append(weights, 0)
    start = end + 1
  }
  return weights
}

function compareCollationElements(
  left: readonly CollationElement[],
  right: readonly CollationElement[],
  slots: any,
  tailoring: CompiledTailoring
): number {
  // UCA compares level by level after applying variable weighting.
  // https://www.unicode.org/reports/tr10/#Multi_Level_Comparison
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Setting_Options
  const levels = comparisonLevels(slots, tailoring.tertiaryStrength)
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i]
    if (level === 1 && tailoring.backwardsSecondary) {
      const leftWeights = backwardsSecondaryWeights(left)
      const rightWeights = backwardsSecondaryWeights(right)
      for (let j = 0; j < leftWeights.length && j < rightWeights.length; j++) {
        const result = compareNumbers(leftWeights[j], rightWeights[j])
        if (result) return result
      }
      const result = compareNumbers(leftWeights.length, rightWeights.length)
      if (result) return result
      continue
    }
    let leftIndex = 0
    let rightIndex = 0
    while (leftIndex < left.length || rightIndex < right.length) {
      let leftWeight = 0
      let rightWeight = 0
      while (!leftWeight && leftIndex < left.length) {
        leftWeight = comparisonWeight(
          left[leftIndex++],
          level,
          slots,
          tailoring.reordering
        )
      }
      while (!rightWeight && rightIndex < right.length) {
        rightWeight = comparisonWeight(
          right[rightIndex++],
          level,
          slots,
          tailoring.reordering
        )
      }
      const result = compareNumbers(leftWeight, rightWeight)
      if (result) return result
    }
  }
  return 0
}

function comparePreparedStrings(
  left: string,
  right: string,
  slots: any
): number {
  const tailoring = tailoringEntries(
    slots.dataLocale,
    slots.comparisonCollation
  )
  const leftElements = collationElements(left, tailoring, slots.numeric)
  const rightElements = collationElements(right, tailoring, slots.numeric)
  if (slots.ignorePunctuation) {
    omitVariableWeights(leftElements)
    omitVariableWeights(rightElements)
  }
  return compareCollationElements(leftElements, rightElements, slots, tailoring)
}

export function compareCollatorStrings(
  slots: any,
  x: string,
  y: string
): number {
  // CompareStrings receives already-ToString-converted values from the
  // bound compare function and returns a negative/zero/positive Number.
  // https://tc39.es/ecma402/#sec-collator-comparestrings
  // Normalize before tailoring. Sensitivity selects levels after matching.
  return comparePreparedStrings(normalize(x), normalize(y), slots)
}
