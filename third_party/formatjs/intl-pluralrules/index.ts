import {
  arrayIncludes,
  createFromConstructor,
  nullClassBase,
  setDataProperty,
  TypeErrorConstructor,
} from '#packages/ecma262-abstract/intrinsics.js'
import {definedFields, defineService} from '#packages/ecma402-abstract/defineService.js'
import {InitializePluralRules} from '#packages/ecma402-abstract/PluralRules/InitializePluralRules.js'
import {ResolvePlural} from '#packages/ecma402-abstract/PluralRules/ResolvePlural.js'
import {ResolvePluralRange} from '#packages/ecma402-abstract/PluralRules/ResolvePluralRange.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {ToIntlMathematicalValue} from '#packages/ecma402-abstract/ToIntlMathematicalValue.js'
import {locales as store} from '#packages/intl-pluralrules/locales.js'

const slotMap = createSlots('Intl.PluralRules')

const RESOLVED_OPTIONS_KEYS = [
  'locale',
  'type',
  'notation',
  'compactDisplay',
  'minimumIntegerDigits',
  'minimumFractionDigits',
  'maximumFractionDigits',
  'minimumSignificantDigits',
  'maximumSignificantDigits',
]
const ROUNDING_KEYS = ['roundingIncrement', 'roundingMode', 'roundingPriority', 'trailingZeroDisplay']
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other']

/** The plural rules of `locales`, for the constructor and for the formatters that need one. */
export function createPluralRules(internalSlots: any, locales: unknown, options: unknown): void {
  InitializePluralRules(internalSlots, store, locales, options)
}

// ECMA-402 §17.1 https://tc39.es/ecma402/#sec-intl-pluralrules-constructor
export class PluralRules extends nullClassBase {
  // @ts-expect-error TS2377: extends null and returns its own receiver.
  constructor(locales?: string | string[], options?: unknown) {
    const receiver = createFromConstructor(new.target, PluralRules.prototype)
    createPluralRules(slotMap.create(receiver), locales, options)
    return receiver
  }

  // ECMA-402 §17.3.4 https://tc39.es/ecma402/#sec-intl.pluralrules.prototype.resolvedoptions
  resolvedOptions(): object {
    const internalSlots = slotMap.require(this)
    const options = definedFields(internalSlots, RESOLVED_OPTIONS_KEYS)
    const categories = internalSlots.localeData.categories[internalSlots.type]
    const pluralCategories: string[] = []
    for (let index = 0; index < CATEGORIES.length; index++) {
      if (arrayIncludes(categories, CATEGORIES[index]))
        setDataProperty(pluralCategories, pluralCategories.length, CATEGORIES[index])
    }
    setDataProperty(options, 'pluralCategories', pluralCategories)
    for (let index = 0; index < ROUNDING_KEYS.length; index++)
      setDataProperty(options, ROUNDING_KEYS[index], internalSlots[ROUNDING_KEYS[index]])
    return options
  }

  // ECMA-402 §17.3.2 https://tc39.es/ecma402/#sec-intl.pluralrules.prototype.select
  select(value: unknown): string {
    return ResolvePlural(slotMap.require(this), ToIntlMathematicalValue(value))
  }

  // ECMA-402 §17.3.3 https://tc39.es/ecma402/#sec-intl.pluralrules.prototype.selectrange
  selectRange(start: unknown, end: unknown): string {
    const internalSlots = slotMap.require(this)
    if (start === undefined || end === undefined) {
      throw new TypeErrorConstructor('selectRange requires both start and end arguments')
    }
    const x = ToIntlMathematicalValue(start)
    return ResolvePluralRange(internalSlots, x, ToIntlMathematicalValue(end))
  }
}
defineService(PluralRules, 0, store)
