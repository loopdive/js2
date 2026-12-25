// js2: ECMA-402 §19.1.2 and §19.1.3, the methods of String.prototype that change case by the rules of a language.
import {TypeErrorConstructor} from '#packages/ecma262-abstract/intrinsics.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {CanonicalizeLocaleList} from '#packages/ecma402-abstract/locales.js'
import {combiningClass} from '#packages/intl-collator/combining-class.js'
import {append, parseRanges, rangeBefore, stringToCodePoints, textParts} from '#packages/intl-collator/lists.js'

const apply = Reflect.apply
const fromCodePoint = String.fromCodePoint
const toLowerCase = String.prototype.toLowerCase
const toUpperCase = String.prototype.toUpperCase

const DOT_ABOVE = 0x307
const ABOVE = 230

/** The code points with the property Soft_Dotted (PropList.txt), such as i and j. */
const SOFT_DOTTED =
  '2x 2y;8f 8f;g9 g9;h4 h4;il il;j6 j6;s3 s3;uu uu;uw uw;5sy 5sy;5ue 5ue;5us 5us;5uw 5uw;5yl 5yl;62z 62' +
  'z;6ep 6ep;6ko 6kp;8sc 8sc;2kgy 2kgz;2kie 2kif;2kju 2kjv;2kla 2klb;2kmq 2kmr;2ko6 2ko7;2kpm 2kpn;2kr2' +
  ' 2kr3;2ksi 2ksj;2kty 2ktz;2kve 2kvf;2kwu 2kwv;2kya 2kyb;2mmy 2mmy;2mvg 2mvh;2mw8 2mw8'
let softDotted: number[][] | undefined

function isSoftDotted(point: number): boolean {
  softDotted ??= parseRanges(SOFT_DOTTED)
  const index = rangeBefore(softDotted, point)
  return index >= 0 && point <= softDotted[index][1]
}

/** The index of the first mark above the letter at `index`, or -1. */
function markAbove(points: readonly number[], index: number): number {
  for (let next = index + 1; next < points.length; next++) {
    const ccc = combiningClass(points[next])
    if (ccc === ABOVE) return next
    if (ccc === 0) return -1
  }
  return -1
}

/** What stands for a letter before the case changes, and whether the dot above it goes away. */
type Rule = (point: number, above: number | undefined) => {points: readonly number[]; dropsDot: boolean}

const same = (point: number) => ({points: [point], dropsDot: false})

// The conditional mappings of a language in SpecialCasing.txt.
// https://www.unicode.org/Public/UCD/latest/ucd/SpecialCasing.txt
const lithuanianLower: Rule = (point, above) => {
  if (point === 0xcc) return {points: [0x69, DOT_ABOVE, 0x300], dropsDot: false}
  if (point === 0xcd) return {points: [0x69, DOT_ABOVE, 0x301], dropsDot: false}
  if (point === 0x128) return {points: [0x69, DOT_ABOVE, 0x303], dropsDot: false}
  const keepsDot = (point === 0x49 || point === 0x4a || point === 0x12e) && above !== undefined
  return keepsDot ? {points: [point, DOT_ABOVE], dropsDot: false} : same(point)
}
const lithuanianUpper: Rule = point => ({points: [point], dropsDot: isSoftDotted(point)})
const turkicLower: Rule = (point, above) => {
  if (point === 0x130) return same(0x69)
  if (point !== 0x49) return same(point)
  return above === DOT_ABOVE ? {points: [0x69], dropsDot: true} : same(0x131)
}
const turkicUpper: Rule = point => same(point === 0x69 ? 0x130 : point)

function prepare(text: string, rule: Rule): string {
  const points = stringToCodePoints(text)
  let result = ''
  let dropped = -1
  for (let index = 0; index < points.length; index++) {
    if (index === dropped) continue
    const above = markAbove(points, index)
    const change = rule(points[index], above < 0 ? undefined : points[above])
    for (let part = 0; part < change.points.length; part++) result += fromCodePoint(change.points[part])
    if (change.dropsDot && above >= 0 && points[above] === DOT_ABOVE) dropped = above
  }
  return result
}

// ECMA-402 §19.1.2.1 TransformCase
// https://tc39.es/ecma402/#sec-transform-case
function transformCase(value: unknown, locales: unknown, change: () => string, lithuanian: Rule, turkic: Rule): string {
  if (value === undefined || value === null)
    throw new TypeErrorConstructor('a locale case method of String.prototype called on null or undefined')
  const text = ToString(value)
  const requested = CanonicalizeLocaleList(locales)
  const language = requested.length > 0 ? textParts(requested[0], '-')[0] : ''
  if (language === 'lt') return apply(change, prepare(text, lithuanian), [])
  if (language === 'tr' || language === 'az') return apply(change, prepare(text, turkic), [])
  return apply(change, text, [])
}

definePrototype(String, {
  toLocaleLowerCase(this: unknown, locales: unknown = undefined): string {
    return transformCase(this, locales, toLowerCase, lithuanianLower, turkicLower)
  },
  toLocaleUpperCase(this: unknown, locales: unknown = undefined): string {
    return transformCase(this, locales, toUpperCase, lithuanianUpper, turkicUpper)
  },
})
