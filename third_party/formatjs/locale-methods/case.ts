// js2: String.prototype.toLocaleLowerCase and toLocaleUpperCase. ECMA-402 §19.1.2 (TransformCase) knows three languages
// with rules of their own, those of Unicode's SpecialCasing.txt. A rule changes the text before the general mapping.
// https://tc39.es/ecma402/#sec-transform-case
import {definePrototype} from '#packages/ecma402-abstract/defineService.js'
import {CanonicalizeLocaleList} from '#packages/ecma402-abstract/locales.js'
import {inRanges} from '#packages/ecma402-abstract/utils.js'
import {combiningClass} from '#packages/intl-collator/combining-class.js'
import {stringToCodePoints} from '#packages/intl-collator/lists.js'
import {textOfReceiver} from '#packages/locale-methods/receiver.js'

const apply = Reflect.apply
const fromCodePoint = String.fromCodePoint
const slice = String.prototype.slice
const toLowerCase = String.prototype.toLowerCase
const toUpperCase = String.prototype.toUpperCase

const DOT_ABOVE = 0x307
const ABOVE = 230
const CAPITAL_I = 0x49
const CAPITAL_I_WITH_DOT = 0x130

/** What a text becomes for the code point at `index`. */
type Rule = (points: readonly number[], index: number) => string

/** The next code point from `index` on, in steps of `step`, that stands at the base (class 0) or above it (class 230). */
function neighbour(points: readonly number[], index: number, step: 1 | -1): number {
  let position = index + step
  for (; position >= 0 && position < points.length; position += step) {
    const point = points[position]
    const place = combiningClass(point)
    if (place === 0 || place === ABOVE) return point
  }
  return -1
}

/** The code points with the property Soft_Dotted: an accent above takes their dot away. */
const SOFT_DOTTED = [
  [0x69, 0x6a], [0x12f, 0x12f], [0x249, 0x249], [0x268, 0x268], [0x29d, 0x29d], [0x2b2, 0x2b2], [0x3f3, 0x3f3],
  [0x456, 0x456], [0x458, 0x458], [0x1d62, 0x1d62], [0x1d96, 0x1d96], [0x1da4, 0x1da4], [0x1da8, 0x1da8],
  [0x1e2d, 0x1e2d], [0x1ecb, 0x1ecb], [0x2071, 0x2071], [0x2148, 0x2149], [0x2c7c, 0x2c7c], [0x1d422, 0x1d423],
  [0x1d456, 0x1d457], [0x1d48a, 0x1d48b], [0x1d4be, 0x1d4bf], [0x1d4f2, 0x1d4f3], [0x1d526, 0x1d527],
  [0x1d55a, 0x1d55b], [0x1d58e, 0x1d58f], [0x1d5c2, 0x1d5c3], [0x1d5f6, 0x1d5f7], [0x1d62a, 0x1d62b],
  [0x1d65e, 0x1d65f], [0x1d692, 0x1d693], [0x1df1a, 0x1df1a], [0x1e04c, 0x1e04d], [0x1e068, 0x1e068],
]

const lowerTurkic: Rule = (points, index) => {
  const point = points[index]
  if (point === CAPITAL_I_WITH_DOT) return 'i'
  if (point === CAPITAL_I) return neighbour(points, index, 1) === DOT_ABOVE ? 'i' : 'ı'
  return point === DOT_ABOVE && neighbour(points, index, -1) === CAPITAL_I ? '' : fromCodePoint(point)
}

const upperTurkic: Rule = (points, index) => (points[index] === 0x69 ? 'İ' : fromCodePoint(points[index]))

/** The letters whose dot stays under an accent, and those with the accent in them. */
const LITHUANIAN: Readonly<Record<string, string>> = {__proto__: null as never, Ì: 'i̇̀', Í: 'i̇́', Ĩ: 'i̇̃'}

const lowerLithuanian: Rule = (points, index) => {
  const point = points[index]
  const letter = fromCodePoint(point)
  if (point !== CAPITAL_I && point !== 0x4a && point !== 0x12e) return LITHUANIAN[letter] ?? letter
  const next = neighbour(points, index, 1)
  return next >= 0 && combiningClass(next) === ABOVE ? `${letter}̇` : letter
}

const upperLithuanian: Rule = (points, index) =>
  points[index] === DOT_ABOVE && inRanges(SOFT_DOTTED, neighbour(points, index, -1)) ? '' : fromCodePoint(points[index])

const turkic = {lower: lowerTurkic, upper: upperTurkic}
const RULES: Readonly<Record<string, {readonly lower: Rule; readonly upper: Rule}>> = {
  __proto__: null as never,
  az: turkic,
  lt: {lower: lowerLithuanian, upper: upperLithuanian},
  tr: turkic,
}

/** The language of a tag. */
function languageOf(tag: string): string {
  let length = 0
  while (length < tag.length && tag[length] !== '-') length++
  return apply(slice, tag, [0, length])
}

function transformCase(receiver: unknown, locales: unknown, target: 'lower' | 'upper'): string {
  const text = textOfReceiver(receiver)
  const rules = RULES[languageOf(CanonicalizeLocaleList(locales)[0] ?? '')]
  let changed = text
  if (rules !== undefined) {
    const points = stringToCodePoints(text)
    changed = ''
    for (let index = 0; index < points.length; index++) changed += rules[target](points, index)
  }
  return apply(target === 'lower' ? toLowerCase : toUpperCase, changed, [])
}

definePrototype(String, {
  // ECMA-402 §19.1.2 https://tc39.es/ecma402/#sup-string.prototype.tolocalelowercase
  toLocaleLowerCase() {
    return transformCase(this, arguments[0], 'lower')
  },
  // ECMA-402 §19.1.3 https://tc39.es/ecma402/#sup-string.prototype.tolocaleuppercase
  toLocaleUpperCase() {
    return transformCase(this, arguments[0], 'upper')
  },
})
