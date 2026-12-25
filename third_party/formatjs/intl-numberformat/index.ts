import {createFromConstructor, setDataProperty, TypeErrorConstructor} from '#packages/ecma262-abstract/intrinsics.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {chainLegacy, definedFields, defineService, unwrapLegacy, withoutName} from '#packages/ecma402-abstract/defineService.js'
import {joinParts} from '#packages/ecma402-abstract/utils.js'
import {PartitionNumberRangePattern} from '#packages/ecma402-abstract/NumberFormat/PartitionNumberRangePattern.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {ToIntlMathematicalValue} from '#packages/ecma402-abstract/ToIntlMathematicalValue.js'
import {formatNumber, formatNumberToParts, initializeNumberFormat} from '#packages/intl-numberformat/formatter.js'
import {locales as store} from '#packages/intl-numberformat/locales.js'

const slotMap = createSlots('Intl.NumberFormat')

const RESOLVED_OPTIONS_KEYS = [
  'locale',
  'numberingSystem',
  'style',
  'currency',
  'currencyDisplay',
  'currencySign',
  'unit',
  'unitDisplay',
  'minimumIntegerDigits',
  'minimumFractionDigits',
  'maximumFractionDigits',
  'minimumSignificantDigits',
  'maximumSignificantDigits',
  'useGrouping',
  'notation',
  'compactDisplay',
  'signDisplay',
  'roundingIncrement',
  'roundingMode',
]

// ECMA-402 §16.1.1 https://tc39.es/ecma402/#sec-intl.numberformat
export function NumberFormat(this: unknown, locales?: unknown, options?: unknown): unknown {
  const instance = createFromConstructor(new.target ?? NumberFormat, NumberFormat.prototype)
  initializeNumberFormat(slotMap.create(instance), locales, options)
  return chainLegacy(NumberFormat, new.target, this, instance)
}

/** The slots of what a program calls `format` and `resolvedOptions` on (UnwrapNumberFormat). */
const slotsOf = (receiver: unknown) => slotMap.require(unwrapLegacy(NumberFormat, slotMap.has, receiver))

/** ECMA-402 §16.3.4, §16.3.6: the parts of a range. */
function rangeParts(receiver: unknown, start: unknown, end: unknown) {
  const slots = slotMap.require(receiver)
  if (start === undefined || end === undefined) {
    throw new TypeErrorConstructor('Range endpoints must not be undefined')
  }
  const x = ToIntlMathematicalValue(start)
  return PartitionNumberRangePattern(slots, x, ToIntlMathematicalValue(end))
}

definePrototype(NumberFormat, {
  // ECMA-402 §16.3.3 https://tc39.es/ecma402/#sec-intl.numberformat.prototype.format
  get format() {
    const slots = slotsOf(this)
    return (slots.boundFormat ??= withoutName((value: unknown) => formatNumber(slots, value)))
  },

  // ECMA-402 §16.3.4 https://tc39.es/ecma402/#sec-intl.numberformat.prototype.formatrange
  formatRange(start: unknown, end: unknown) {
    return joinParts(rangeParts(this, start, end))
  },

  // ECMA-402 §16.3.5 https://tc39.es/ecma402/#sec-intl.numberformat.prototype.formatrangetoparts
  formatRangeToParts(start: unknown, end: unknown) {
    const parts = rangeParts(this, start, end)
    const result: object[] = []
    for (let index = 0; index < parts.length; index++) {
      const {type, value, source} = parts[index]
      setDataProperty(result, index, {type, value, source})
    }
    return result
  },

  // ECMA-402 §16.3.6 https://tc39.es/ecma402/#sec-intl.numberformat.prototype.formattoparts
  formatToParts(value: unknown) {
    return formatNumberToParts(slotMap.require(this), value)
  },

  // ECMA-402 §16.3.2 https://tc39.es/ecma402/#sec-intl.numberformat.prototype.resolvedoptions
  resolvedOptions() {
    const slots = slotsOf(this)
    const options = definedFields(slots, RESOLVED_OPTIONS_KEYS)
    const {roundingType} = slots
    const isPriority = roundingType === 'morePrecision' || roundingType === 'lessPrecision'
    setDataProperty(options, 'roundingPriority', isPriority ? roundingType : 'auto')
    setDataProperty(options, 'trailingZeroDisplay', slots.trailingZeroDisplay)
    return options
  },
})
defineService(NumberFormat, 0, store)
