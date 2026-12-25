import {
  TypeErrorConstructor,
  createFromConstructor,
  nullClassBase,
  setDataProperty,
} from '#packages/ecma262-abstract/intrinsics.js'
import {defineService} from '#packages/ecma402-abstract/defineService.js'
import {GetOption} from '#packages/ecma402-abstract/GetOption.js'
import {GetOptionsObject} from '#packages/ecma402-abstract/GetOptionsObject.js'
import {CanonicalizeLocaleList, ResolveLocale, readLocaleMatcher} from '#packages/ecma402-abstract/locales.js'
import {PartitionPattern} from '#packages/ecma402-abstract/PartitionPattern.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {inRanges, invariant, isLiteralPart} from '#packages/ecma402-abstract/utils.js'
import readHebrewRanges from '#data/hebrew-ranges.json'
import {locales as store} from '#packages/intl-listformat/locales.js'

type Part = {type: 'literal' | 'element'; value: string}
type Placeable = Part | Placeable[]
interface ListFormatInternal {
  style: string
  type: string
  locale: string
  contextLanguage: string
  templatePair: string
  templateStart: string
  templateEnd: string
  templateMiddle: string
}
const isArray = Array.isArray
const slotMap = createSlots('Intl.ListFormat')

// ECMA-402 §14.5.5 steps 1–4 consume once and close on non-string values.
// https://tc39.es/ecma402/#sec-createstringlistfromiterable
// ECMA-262 §7.4.11 preserves the original throw during IteratorClose.
// https://tc39.es/ecma262/#sec-iteratorclose
function stringListFromIterable(iterable?: Iterable<unknown>): string[] {
  if (iterable === undefined) return []
  const elements: string[] = []
  for (const value of iterable) {
    if (typeof value !== 'string') {
      throw new TypeErrorConstructor('Iterable yielded a non-string value')
    }
    setDataProperty(elements, elements.length, value)
  }
  return elements
}

const charCodeAt = Function.prototype.call.bind(
  String.prototype.charCodeAt
) as (value: string, index: number) => number
const codePointAt = Function.prototype.call.bind(
  String.prototype.codePointAt
) as (value: string, index: number) => number | undefined
const stringIndexOf = Function.prototype.call.bind(
  String.prototype.indexOf
) as (value: string, search: string) => number
const stringSlice = Function.prototype.call.bind(String.prototype.slice) as (
  value: string,
  start: number,
  end: number
) => string

function startsWithHebrew(text: string): boolean {
  const first = codePointAt(text, 0)!
  // Unicode 17 Script data, matching the Rust ICU4X predicate.
  // https://www.unicode.org/Public/17.0.0/ucd/Scripts.txt
  return inRanges(readHebrewRanges(), first)
}

// ECMA-402 §14.5.2 steps 3.a and 7.b allow context-sensitive templates.
// https://tc39.es/ecma402/#sec-createpartsfromlist
// https://github.com/unicode-org/icu/blob/release-78.1/icu4c/source/i18n/listformatter.cpp#L124-L211
function contextualPattern(
  pattern: string,
  next: string,
  language: string
): string {
  if (!next.length) return pattern
  if (language === 'es') {
    const first = charCodeAt(next, 0) | 32
    const second = charCodeAt(next, 1) | 32
    if (pattern === '{0} y {1}') {
      // "i" or "hi", excluding "hia" and "hie".
      const third = charCodeAt(next, 2) | 32
      if (
        first === 105 ||
        (first === 104 && second === 105 && third !== 97 && third !== 101)
      )
        return '{0} e {1}'
    }
    if (pattern === '{0} o {1}') {
      // "o", "ho", "8", or the complete number "11".
      if (
        first === 111 ||
        first === 56 ||
        (first === 104 && second === 111) ||
        (first === 49 &&
          second === 49 &&
          (next.length === 2 || next[2] === ' '))
      )
        return '{0} u {1}'
    }
  } else if (
    (language === 'he' || language === 'iw') &&
    pattern === '{0} ו{1}' &&
    !startsWithHebrew(next)
  ) {
    return '{0} ו-{1}'
  }
  return pattern
}

// ECMA-402 §14.5.2: pair for two items, otherwise fold end, middle, and start.
// https://tc39.es/ecma402/#sec-createpartsfromlist
function createPartsFromList(slots: ListFormatInternal, list: string[]) {
  const size = list.length
  if (size === 0) {
    return []
  }
  if (size === 2) {
    const pattern = contextualPattern(
      slots.templatePair,
      list[1],
      slots.contextLanguage
    )
    const first: Part = {type: 'element', value: list[0]}
    const second: Part = {type: 'element', value: list[1]}
    return deconstructPattern(pattern, {'0': first, '1': second})
  }
  const last: Part = {
    type: 'element',
    value: list[size - 1],
  }
  let parts: Placeable = last
  let i = size - 2
  while (i >= 0) {
    let pattern
    if (i === 0) {
      pattern = slots.templateStart
    } else if (i < size - 2) {
      pattern = slots.templateMiddle
    } else {
      pattern = contextualPattern(
        slots.templateEnd,
        list[size - 1],
        slots.contextLanguage
      )
    }
    const head: Part = {type: 'element', value: list[i]}
    parts = deconstructPattern(pattern, {'0': head, '1': parts})
    i--
  }
  return parts
}

// ECMA-402 §14.5.1: substitute records and lists in pattern order.
// Keep substitutions nested until traversal to avoid copying each suffix.
// https://tc39.es/ecma402/#sec-deconstructpattern
function deconstructPattern(
  pattern: string,
  placeables: Record<string, Placeable>
) {
  const patternParts = PartitionPattern(pattern)
  const result: Placeable[] = []
  for (let index = 0; index < patternParts.length; index++) {
    const patternPart = patternParts[index]
    const {type: part} = patternPart
    if (isLiteralPart(patternPart)) {
      setDataProperty(result, result.length, {
        type: 'literal',
        value: patternPart.value,
      })
    } else {
      invariant(
        part === '0' || part === '1',
        `Invalid list placeholder ${part}`
      )
      setDataProperty(result, result.length, placeables[part])
    }
  }
  return result
}

function visitParts(parts: Placeable, visit: (part: Part) => void): void {
  const pending = [parts]
  while (pending.length) {
    const part = pending[pending.length - 1]
    pending.length--
    if (isArray(part)) {
      for (let index = part.length - 1; index >= 0; index--) {
        setDataProperty(pending, pending.length, part[index])
      }
    } else {
      visit(part)
    }
  }
}

// ECMA-402 §14.2 Constructor inherits Function.prototype.
// https://tc39.es/ecma402/#sec-properties-of-intl-listformat-constructor
//
// Class syntax supplies the prototype and constructor descriptors.
// ECMA-402 §14.2.1 https://tc39.es/ecma402/#sec-Intl.ListFormat.prototype
// ECMA-402 §14.3.1 https://tc39.es/ecma402/#sec-Intl.ListFormat.prototype.constructor
const NO_OPTIONS = {__proto__: null}

/** The slots of a list format, for the constructor and for the formatters that need one. */
export function initializeListFormat(slots: any, locales: unknown, options: unknown): void {
  // ECMA-402 §14.1.1 steps 3–7 https://tc39.es/ecma402/#sec-Intl.ListFormat
  const requestedLocales = CanonicalizeLocaleList(locales)
  const opts = GetOptionsObject(options)
  readLocaleMatcher(opts)
  const {locale, dataLocale, localeData} = ResolveLocale(store, requestedLocales, NO_OPTIONS, [])
  const type = GetOption(opts, 'type', 'string', ['conjunction', 'disjunction', 'unit'], 'conjunction')
  const style = GetOption(opts, 'style', 'string', ['long', 'short', 'narrow'], 'long')
  const separator = stringIndexOf(dataLocale, '-')
  const templates = localeData[type][style]
  slots.locale = locale
  slots.type = type
  slots.style = style
  slots.contextLanguage = separator < 0 ? dataLocale : stringSlice(dataLocale, 0, separator)
  slots.templatePair = templates.pair
  slots.templateStart = templates.start
  slots.templateMiddle = templates.middle
  slots.templateEnd = templates.end
}

/** FormatListToParts, of a List of strings. */
export function formatListToParts(slots: ListFormatInternal, list: string[]): Part[] {
  const result: Part[] = []
  visitParts(createPartsFromList(slots, list), ({type, value}) => {
    setDataProperty(result, result.length, {type, value})
  })
  return result
}

// ECMA-402 §14.1 https://tc39.es/ecma402/#sec-intl-listformat-constructor
export class ListFormat extends nullClassBase {
  // @ts-expect-error TS2377: extends null and returns its own receiver.
  constructor(locales?: string | string[], options?: unknown) {
    const receiver = createFromConstructor(new.target, ListFormat.prototype)
    initializeListFormat(slotMap.create(receiver), locales, options)
    return receiver
  }

  // ECMA-402 §14.3.2 https://tc39.es/ecma402/#sec-Intl.ListFormat.prototype.format
  format(elements: Iterable<string>): string {
    const slots = slotMap.require(this)
    let result = ''
    visitParts(createPartsFromList(slots, stringListFromIterable(elements)), part => {
      result += part.value
    })
    return result
  }

  // ECMA-402 §14.3.3 https://tc39.es/ecma402/#sec-Intl.ListFormat.prototype.formatToParts
  formatToParts(elements: Iterable<string>): Part[] {
    const slots = slotMap.require(this)
    return formatListToParts(slots, stringListFromIterable(elements))
  }

  // ECMA-402 §14.3.4 https://tc39.es/ecma402/#sec-Intl.ListFormat.prototype.resolvedoptions
  resolvedOptions(): object {
    const {locale, type, style} = slotMap.require(this)
    return {locale, type, style}
  }
}
defineService(ListFormat, 0, store)
