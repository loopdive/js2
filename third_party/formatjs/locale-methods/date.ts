// js2: ECMA-402 §20.4 the methods of Date.prototype that write a date for a locale.
import {objectCreate} from '#packages/ecma262-abstract/intrinsics.js'
import {InitializeDateTimeFormat} from '#packages/ecma402-abstract/DateTimeFormat/InitializeDateTimeFormat.js'
import {PartitionDateTimePattern} from '#packages/ecma402-abstract/DateTimeFormat/PartitionDateTimePattern.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {joinParts} from '#packages/ecma402-abstract/utils.js'
import {locales as store} from '#packages/intl-datetimeformat/locales.js'
import {keepingLast} from '#packages/locale-methods/last-format.js'

const apply = Reflect.apply
const thisTimeValue = Date.prototype.getTime

/** The method that asks for the fields `required` and adds the fields `defaults` where the options have none of them. */
function dateMethod(required: string, defaults: string) {
  const formatFor = keepingLast((locales, options) => {
    const slots = objectCreate(null)
    InitializeDateTimeFormat(slots, store, locales, options, {required, defaults})
    return slots
  })
  return (date: unknown, locales: unknown, options: unknown): string => {
    const time: number = apply(thisTimeValue, date, [])
    // The specification answers this before it reads the options.
    if (time !== time) return 'Invalid Date'
    return joinParts(PartitionDateTimePattern(formatFor(locales, options), time))
  }
}
const formatAll = dateMethod('any', 'all')
const formatDate = dateMethod('date', 'date')
const formatTime = dateMethod('time', 'time')

definePrototype(Date, {
  toLocaleString(this: unknown, locales: unknown = undefined, options: unknown = undefined): string {
    return formatAll(this, locales, options)
  },
  toLocaleDateString(this: unknown, locales: unknown = undefined, options: unknown = undefined): string {
    return formatDate(this, locales, options)
  },
  toLocaleTimeString(this: unknown, locales: unknown = undefined, options: unknown = undefined): string {
    return formatTime(this, locales, options)
  },
})
