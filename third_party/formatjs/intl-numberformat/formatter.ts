// js2: number formatting on internal slots alone, for Intl.NumberFormat and for the formatters that print numbers.
import {CreatePartsArray} from '#packages/ecma402-abstract/CreatePartsArray.js'
import {joinNumberParts} from '#packages/ecma402-abstract/NumberFormat/FormatNumeric.js'
import {FormatNumericToString} from '#packages/ecma402-abstract/NumberFormat/FormatNumericToString.js'
import {InitializeNumberFormat} from '#packages/ecma402-abstract/NumberFormat/InitializeNumberFormat.js'
import {PartitionNumberPattern} from '#packages/ecma402-abstract/NumberFormat/PartitionNumberPattern.js'
import {SetNumberFormatDigitOptions} from '#packages/ecma402-abstract/NumberFormat/SetNumberFormatDigitOptions.js'
import {ToIntlMathematicalValue} from '#packages/ecma402-abstract/ToIntlMathematicalValue.js'
import {objectCreate} from '#packages/ecma262-abstract/intrinsics.js'
import {locales as store} from '#packages/intl-numberformat/locales.js'

const DIGIT_OPTIONS = [
  'minimumFractionDigits',
  'maximumFractionDigits',
  'minimumIntegerDigits',
  'minimumSignificantDigits',
  'maximumSignificantDigits',
]

export function initializeNumberFormat(slots: any, locales: unknown, options: unknown): void {
  InitializeNumberFormat(slots, store, locales, options)
  let pluralDigits: any
  slots.selectPlural = (value: any, formatted?: string) => {
    if (!value.isFinite()) return 'other'
    if (formatted === undefined) {
      if (pluralDigits === undefined) {
        const pluralOptions = objectCreate(null)
        for (let index = 0; index < DIGIT_OPTIONS.length; index++)
          pluralOptions[DIGIT_OPTIONS[index]] = slots[DIGIT_OPTIONS[index]]
        pluralDigits = objectCreate(null)
        SetNumberFormatDigitOptions(pluralDigits, pluralOptions, 0, 3, 'standard')
      }
      formatted = FormatNumericToString(pluralDigits, value).formattedString
    }
    return slots.dataLocaleData.pluralRule(formatted, false)
  }
}

export function createNumberFormat(locale: string, options: unknown): any {
  const slots = objectCreate(null)
  initializeNumberFormat(slots, locale, options)
  return slots
}

export function formatNumber(slots: any, value: unknown): string {
  return joinNumberParts(PartitionNumberPattern(slots, ToIntlMathematicalValue(value)))
}

/** The parts of a number that is already a BigDecimal. */
export function formatDecimalToParts(slots: any, value: unknown): {type: string; value: string}[] {
  return CreatePartsArray(PartitionNumberPattern(slots, value))
}

export function formatNumberToParts(slots: any, value: unknown): {type: string; value: string}[] {
  return formatDecimalToParts(slots, ToIntlMathematicalValue(value))
}
