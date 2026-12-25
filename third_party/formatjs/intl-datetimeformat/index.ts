import {
  arrayIncludes,
  createFromConstructor,
  setDataProperty,
  TypeErrorConstructor,
} from '#packages/ecma262-abstract/intrinsics.js'
import {CreatePartsArray} from '#packages/ecma402-abstract/CreatePartsArray.js'
import {InitializeDateTimeFormat} from '#packages/ecma402-abstract/DateTimeFormat/InitializeDateTimeFormat.js'
import {PartitionDateTimePattern} from '#packages/ecma402-abstract/DateTimeFormat/PartitionDateTimePattern.js'
import {PartitionDateTimeRangePattern} from '#packages/ecma402-abstract/DateTimeFormat/PartitionDateTimeRangePattern.js'
import {ToDateTimeFormattable} from '#packages/ecma402-abstract/DateTimeFormat/TemporalDateTime.js'
import {DATE_TIME_PROPS} from '#packages/ecma402-abstract/DateTimeFormat/utils.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {chainLegacy, definedFields, defineService, unwrapLegacy, withoutName} from '#packages/ecma402-abstract/defineService.js'
import {joinParts} from '#packages/ecma402-abstract/utils.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {locales as store} from '#packages/intl-datetimeformat/locales.js'

const now = Date.now
const slotMap = createSlots('Intl.DateTimeFormat')

const RESOLVED_OPTIONS_KEYS = ['locale', 'calendar', 'numberingSystem', 'timeZone', 'hourCycle']
const STYLES = ['dateStyle', 'timeStyle']

// ECMA-402 §11.1.1 https://tc39.es/ecma402/#sec-intl.datetimeformat
export function DateTimeFormat(this: unknown, locales?: unknown, options?: unknown): unknown {
  const instance = createFromConstructor(new.target ?? DateTimeFormat, DateTimeFormat.prototype)
  InitializeDateTimeFormat(slotMap.create(instance), store, locales, options)
  return chainLegacy(DateTimeFormat, new.target, this, instance)
}

/** The slots of what a program calls `format` and `resolvedOptions` on (UnwrapDateTimeFormat). */
const slotsOf = (receiver: unknown) => slotMap.require(unwrapLegacy(DateTimeFormat, slotMap.has, receiver))

const dateParts = (slots: unknown, date: unknown) =>
  PartitionDateTimePattern(slots, date === undefined ? now() : ToDateTimeFormattable(date))

/** ECMA-402 §11.3.5, §11.3.6: the parts of a range. */
function rangeParts(receiver: unknown, startDate: unknown, endDate: unknown) {
  const slots = slotMap.require(receiver)
  if (startDate === undefined || endDate === undefined)
    throw new TypeErrorConstructor('startDate/endDate cannot be undefined')
  const x = ToDateTimeFormattable(startDate)
  return PartitionDateTimeRangePattern(slots, x, ToDateTimeFormattable(endDate))
}

definePrototype(DateTimeFormat, {
  // ECMA-402 §11.3.3 https://tc39.es/ecma402/#sec-intl.datetimeformat.prototype.format
  get format() {
    const slots = slotsOf(this)
    return (slots.boundFormat ??= withoutName((date: unknown) => joinParts(dateParts(slots, date))))
  },

  // ECMA-402 §11.3.5 https://tc39.es/ecma402/#sec-intl.datetimeformat.prototype.formatRange
  formatRange(startDate: unknown, endDate: unknown) {
    return joinParts(rangeParts(this, startDate, endDate))
  },

  // ECMA-402 §11.3.6 https://tc39.es/ecma402/#sec-Intl.DateTimeFormat.prototype.formatRangeToParts
  formatRangeToParts(startDate: unknown, endDate: unknown) {
    const parts = rangeParts(this, startDate, endDate)
    const result: object[] = []
    for (let index = 0; index < parts.length; index++) {
      const {type, value, source} = parts[index]
      setDataProperty(result, index, {type, value, source})
    }
    return result
  },

  // ECMA-402 §11.3.4 https://tc39.es/ecma402/#sec-Intl.DateTimeFormat.prototype.formatToParts
  formatToParts(date: unknown) {
    return CreatePartsArray(dateParts(slotMap.require(this), date))
  },

  // ECMA-402 §11.3.2 https://tc39.es/ecma402/#sec-intl.datetimeformat.prototype.resolvedoptions
  resolvedOptions() {
    const slots = slotsOf(this)
    const options: any = definedFields(slots, RESOLVED_OPTIONS_KEYS)
    const {hourCycle, dateStyle, timeStyle} = slots
    if (hourCycle !== undefined) setDataProperty(options, 'hour12', arrayIncludes(['h11', 'h12'], hourCycle))
    const fields = definedFields(slots, dateStyle ?? timeStyle ? STYLES : DATE_TIME_PROPS) as any
    return {...options, ...fields}
  },
})
defineService(DateTimeFormat, 0, store)
