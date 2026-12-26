// js2: the text of a date on internal slots alone, for the methods toLocaleString.
import {objectCreate} from '#packages/ecma262-abstract/intrinsics.js'
import {InitializeDateTimeFormat} from '#packages/ecma402-abstract/DateTimeFormat/InitializeDateTimeFormat.js'
import {PartitionDateTimePattern} from '#packages/ecma402-abstract/DateTimeFormat/PartitionDateTimePattern.js'
import {joinParts} from '#packages/ecma402-abstract/utils.js'
import {locales as store} from '#packages/intl-datetimeformat/locales.js'

/** What a method asks of the options: the kind of field they must have, those it adds, and the zone of a ZonedDateTime. */
interface Fields {
  readonly required: string
  readonly defaults: string
  readonly timeZone?: string
}

export function createDateTimeFormat(locales: unknown, options: unknown, fields: Fields): any {
  const slots = objectCreate(null)
  InitializeDateTimeFormat(slots, store, locales, options, fields)
  return slots
}

/** The text of `value`, which ToDateTimeFormattable answered. */
export const formatDateTime = (value: unknown, locales: unknown, options: unknown, fields: Fields): string =>
  joinParts(PartitionDateTimePattern(createDateTimeFormat(locales, options, fields), value))
