// js2: the methods toLocaleString of Temporal. The library Temporal has run before, if the program has it.
import {RangeErrorConstructor, TypeErrorConstructor} from '#packages/ecma262-abstract/intrinsics.js'
import {readTemporalObject} from '#packages/ecma402-abstract/DateTimeFormat/TemporalDateTime.js'
import {PartitionDateTimePattern} from '#packages/ecma402-abstract/DateTimeFormat/PartitionDateTimePattern.js'
import {definePrototype} from '#packages/ecma402-abstract/defineService.js'
import {joinParts} from '#packages/ecma402-abstract/utils.js'
import {createDateTimeFormat, formatDateTime} from '#packages/intl-datetimeformat/formatter.js'
import {formatDuration} from '#packages/intl-durationformat/index.js'

const {Temporal} = globalThis as any
const apply = Reflect.apply
const getterOf = (type: string, name: string) =>
  Object.getOwnPropertyDescriptor(Temporal[type].prototype, name)!.get!

function readReceiver(receiver: unknown, kind: string) {
  const value = readTemporalObject(receiver)
  if (value?.kind !== kind) throw new TypeErrorConstructor(`the receiver is no Temporal.${kind}`)
  return value
}

/** The type `kind` with a method that wants the fields `required` and adds `defaults`. */
function defineDateTimeMethod(kind: string, required: string, defaults: string) {
  definePrototype(Temporal[kind], {
    toLocaleString() {
      return formatDateTime(readReceiver(this, kind), arguments[0], arguments[1], {required, defaults})
    },
  })
}

if (Temporal !== undefined) {
  // https://tc39.es/proposal-temporal/#sec-temporal.plaindate.prototype.tolocalestring and those of the other types
  defineDateTimeMethod('PlainDate', 'date', 'date')
  defineDateTimeMethod('PlainYearMonth', 'date', 'date')
  defineDateTimeMethod('PlainMonthDay', 'date', 'date')
  defineDateTimeMethod('PlainTime', 'time', 'time')
  defineDateTimeMethod('PlainDateTime', 'any', 'any')
  defineDateTimeMethod('Instant', 'any', 'all')

  const timeZoneOf = getterOf('ZonedDateTime', 'timeZoneId')
  const calendarOf = getterOf('ZonedDateTime', 'calendarId')
  definePrototype(Temporal.ZonedDateTime, {
    // https://tc39.es/proposal-temporal/#sec-temporal.zoneddatetime.prototype.tolocalestring
    toLocaleString() {
      const {epochNanoseconds} = readReceiver(this, 'ZonedDateTime')
      const timeZone = apply(timeZoneOf, this, [])
      const format = createDateTimeFormat(arguments[0], arguments[1], {required: 'any', defaults: 'all', timeZone})
      const calendar = apply(calendarOf, this, [])
      if (calendar !== 'iso8601' && calendar !== format.calendar)
        throw new RangeErrorConstructor(`the format has not the calendar ${calendar}`)
      return joinParts(PartitionDateTimePattern(format, {kind: 'Instant', epochNanoseconds}))
    },
  })

  const yearsOf = getterOf('Duration', 'years')
  definePrototype(Temporal.Duration, {
    // https://tc39.es/proposal-temporal/#sec-temporal.duration.prototype.tolocalestring
    toLocaleString() {
      // Its only use is the TypeError for another receiver.
      apply(yearsOf, this, [])
      return formatDuration(this, arguments[0], arguments[1])
    },
  })
}
