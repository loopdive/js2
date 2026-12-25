import {
  createFromConstructor,
  nullClassBase,
  setDataProperty,
  TypeErrorConstructor,
} from '#packages/ecma262-abstract/intrinsics.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {defineService} from '#packages/ecma402-abstract/defineService.js'
import {CanonicalCodeForDisplayNames} from '#packages/ecma402-abstract/DisplayNames/CanonicalCodeForDisplayNames.js'
import {GetOption} from '#packages/ecma402-abstract/GetOption.js'
import {GetOptionsObject} from '#packages/ecma402-abstract/GetOptionsObject.js'
import {CanonicalizeLocaleList, ResolveLocale, readLocaleMatcher} from '#packages/ecma402-abstract/locales.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {locales as store} from '#packages/intl-displaynames/locales.js'

type Style = 'narrow' | 'short' | 'long'
type Names = Record<Style, Record<string, string>>

const apply = Reflect.apply
const stringSlice = String.prototype.slice
const stringIndexOf = String.prototype.indexOf
const stringSplit = String.prototype.split
const ownKeys = Object.keys
const hasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty)
const slotMap = createSlots('Intl.DisplayNames')
const NO_OPTIONS = {__proto__: null}
const TYPES = ['language', 'region', 'script', 'currency', 'calendar', 'dateTimeField']

// ECMA-402 §12.1 https://tc39.es/ecma402/#sec-intl-displaynames-constructor
export class DisplayNames extends nullClassBase {
  // @ts-expect-error TS2377: extends null and returns its own receiver.
  constructor(locales: unknown, options: any) {
    const receiver = createFromConstructor(new.target, DisplayNames.prototype)
    const requestedLocales = CanonicalizeLocaleList(locales)
    if (options === undefined) throw new TypeErrorConstructor('Intl.DisplayNames requires options')
    options = GetOptionsObject(options)
    readLocaleMatcher(options)
    const {locale, localeData} = ResolveLocale(store, requestedLocales, NO_OPTIONS, [])
    const style = GetOption(options, 'style', 'string', ['narrow', 'short', 'long'], 'long')
    const type = GetOption(options, 'type', 'string', TYPES, undefined)
    if (type === undefined) throw new TypeErrorConstructor('Intl.DisplayNames requires the option "type"')
    const fallback = GetOption(options, 'fallback', 'string', ['code', 'none'], 'code')
    const languageDisplay = GetOption(options, 'languageDisplay', 'string', ['dialect', 'standard'], 'dialect')
    const slots = slotMap.create(receiver)
    slots.locale = locale
    slots.style = style
    slots.type = type
    slots.fallback = fallback
    slots.languageDisplay = type === 'language' ? languageDisplay : undefined
    slots.localeData = localeData
    return receiver
  }

  // ECMA-402 §12.3.3 https://tc39.es/ecma402/#sec-Intl.DisplayNames.prototype.of
  of(code: unknown): string | undefined {
    const {type, localeData, style, fallback, languageDisplay} = slotMap.require(this)
    const canonicalCode = CanonicalCodeForDisplayNames(type, ToString(code))
    const name =
      type === 'language'
        ? getNameForTypeLanguage(languageDisplay, localeData, style, canonicalCode, fallback)
        : lookupName(
            localeData.types[type],
            style,
            canonicalCode,
            type === 'dateTimeField' && canonicalCode === 'dayPeriod' ? 'dayperiod' : undefined
          )
    return name === undefined && fallback === 'code' ? canonicalCode : name
  }

  // ECMA-402 §12.3.2 https://tc39.es/ecma402/#sec-Intl.DisplayNames.prototype.resolvedOptions
  resolvedOptions(): object {
    const {locale, style, type, fallback, languageDisplay} = slotMap.require(this)
    return languageDisplay === undefined
      ? {locale, style, type, fallback}
      : {locale, style, type, fallback, languageDisplay}
  }
}
defineService(DisplayNames, 2, store)

// ECMA-402 §12.3.3 step 6 checks Record field presence. Empty strings are names.
// https://tc39.es/ecma402/#sec-Intl.DisplayNames.prototype.of
function lookupName(
  names: Names,
  style: Style,
  code: string,
  legacyCode?: string
): string | undefined {
  const tables = namesByStyle(names, style)
  for (let index = 0; index < tables.length; index++) {
    const fields = tables[index]
    if (hasOwn(fields, code)) return fields[code]
    if (legacyCode !== undefined && hasOwn(fields, legacyCode))
      return fields[legacyCode]
  }
}

/** The names of a style and of the longer ones, which stand in for a missing name. */
function namesByStyle({narrow, short, long}: Names, style: Style) {
  if (style === 'long') return [long]
  return style === 'short' ? [short, long] : [narrow, short, long]
}

// UTS 35 Part 2, Locale Display Name Algorithm steps 2–4.
// https://unicode.org/reports/tr35/tr35-general.html#Locale_Display_Name_Algorithm
function matchVariantLanguage(
  names: Names,
  style: Style,
  subtags: readonly string[]
): {code: string; consumed: number[]} {
  let code = subtags[0]
  let consumed: number[] = []
  const prefix = code + '-'
  const fields = namesByStyle(names, style)
  for (let table = 0; table < fields.length; table++) {
    const keys = ownKeys(fields[table])
    for (let k = 0; k < keys.length; k++) {
      const candidate = keys[k]
      if (apply(stringIndexOf, candidate, [prefix]) !== 0) continue
      const suffix = apply(stringSlice, candidate, [prefix.length])
      const parts = apply(stringSplit, suffix, ['-']) as string[]
      if (parts.length < consumed.length || parts.length >= subtags.length)
        continue
      const positions: number[] = []
      let input = 1
      for (let j = 0; j < parts.length; j++) {
        while (input < subtags.length && subtags[input] !== parts[j]) input++
        if (input === subtags.length) break
        setDataProperty(positions, positions.length, input++)
      }
      if (positions.length !== parts.length) continue
      let better = positions.length > consumed.length
      if (positions.length === consumed.length) {
        for (let j = 0; j < positions.length; j++) {
          if (positions[j] === consumed[j]) continue
          better = positions[j] < consumed[j]
          break
        }
      }
      if (better) {
        code = candidate
        consumed = positions
      }
    }
  }
  return {code, consumed}
}

function getNameForTypeLanguage(
  languageDisplay: 'dialect' | 'standard',
  localeData: any,
  style: Style,
  canonicalCode: string,
  fallback: 'code' | 'none'
): string | undefined {
  const typesData = localeData.types.language[languageDisplay]
  const exact = lookupName(typesData, style, canonicalCode)
  if (exact !== undefined) return exact

  const subtags = apply(stringSplit, canonicalCode, ['-']) as string[]
  let cursor = 1
  const first = subtags.length > 1 ? subtags[1] : undefined
  // A canonical four-letter script starts uppercase.
  const script =
    first?.length === 4 && first[0] >= 'A' && first[0] <= 'Z' ? cursor++ : -1
  const second = cursor < subtags.length ? subtags[cursor] : undefined
  const region = second?.length === 2 || second?.length === 3 ? cursor++ : -1
  const language = subtags[0]
  let code = language
  let consumed: number[] = []
  if (languageDisplay === 'dialect') {
    if (cursor < subtags.length) {
      const match = matchVariantLanguage(typesData, style, subtags)
      code = match.code
      consumed = match.consumed
    } else if (script >= 0 && region >= 0) {
      // With only script and region left, the script wins equal-length matches.
      const withScript = language + '-' + subtags[script]
      const withRegion = language + '-' + subtags[region]
      if (lookupName(typesData, style, withScript) !== undefined) {
        code = withScript
        consumed = [script]
      } else if (lookupName(typesData, style, withRegion) !== undefined) {
        code = withRegion
        consumed = [region]
      }
    }
  }
  const name = lookupName(typesData, style, code)
  if (name === undefined) return undefined

  const pattern = localeData.patterns.locale
  const usesAsciiBrackets = apply(stringIndexOf, pattern, ['(']) !== -1
  const usesWideBrackets = apply(stringIndexOf, pattern, ['（']) !== -1
  const nested = (value: string) => {
    let result = ''
    for (let index = 0; index < value.length; index++) {
      const char = value[index]
      if (usesAsciiBrackets && char === '(') result += '['
      else if (usesAsciiBrackets && char === ')') result += ']'
      else if (usesWideBrackets && char === '（') result += '［'
      else if (usesWideBrackets && char === '）') result += '］'
      else result += char
    }
    return result
  }
  let qualifier: string | undefined
  let skip = 0
  const separator = localeData.patterns.separator ?? '{0}, {1}'
  for (let i = 1; i < subtags.length; i++) {
    if (skip < consumed.length && consumed[skip] === i) {
      skip++
      continue
    }
    const map =
      i === script
        ? localeData.types.script
        : i === region
          ? localeData.types.region
          : localeData.types.variant
    const label = lookupName(map, style, subtags[i])
    if (label === undefined && fallback === 'none') return undefined
    const part = nested(label ?? subtags[i])
    qualifier =
      qualifier === undefined
        ? part
        : substitutePattern(separator, qualifier, part)
  }
  return qualifier === undefined
    ? name
    : substitutePattern(pattern, nested(name), qualifier)
}

function substitutePattern(
  pattern: string,
  first: string,
  second: string
): string {
  let result = ''
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (
      char === '{' &&
      index + 2 < pattern.length &&
      pattern[index + 2] === '}'
    ) {
      const field = pattern[index + 1]
      if (field === '0' || field === '1') {
        result += field === '0' ? first : second
        index += 2
        continue
      }
    }
    result += char
  }
  return result
}
