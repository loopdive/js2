import {
  createFromConstructor,
  nullClassBase,
  objectCreate,
  RangeErrorConstructor,
  setDataProperty,
} from '#packages/ecma262-abstract/intrinsics.js'
import {HasOwnProperty} from '#packages/ecma262-abstract/HasOwnProperty.js'
import {defineService} from '#packages/ecma402-abstract/defineService.js'
import {GetDurationUnitOptions} from '#packages/ecma402-abstract/DurationFormat/GetDurationUnitOptions.js'
import {ToTemporalDurationRecord} from '#packages/ecma402-abstract/DurationFormat/ToTemporalDurationRecord.js'
import {GetNumberOption} from '#packages/ecma402-abstract/GetNumberOption.js'
import {GetOption} from '#packages/ecma402-abstract/GetOption.js'
import {GetOptionsObject} from '#packages/ecma402-abstract/GetOptionsObject.js'
import {IsUnicodeLocaleIdentifierType} from '#packages/ecma402-abstract/IsUnicodeLocaleIdentifierType.js'
import {CanonicalizeLocaleList, ResolveLocale, readLocaleMatcher} from '#packages/ecma402-abstract/locales.js'
import {joinParts} from '#packages/ecma402-abstract/utils.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {PartitionDurationFormatPattern} from '#packages/intl-durationformat/abstract/PartitionDurationFormatPattern.js'
import {locales as store} from '#packages/intl-durationformat/locales.js'

const slotMap = createSlots('Intl.DurationFormat')

const RESOLVED_OPTIONS_KEYS = [
  'locale',
  'numberingSystem',
  'style',
  'years',
  'yearsDisplay',
  'months',
  'monthsDisplay',
  'weeks',
  'weeksDisplay',
  'days',
  'daysDisplay',
  'hours',
  'hoursDisplay',
  'minutes',
  'minutesDisplay',
  'seconds',
  'secondsDisplay',
  'milliseconds',
  'millisecondsDisplay',
  'microseconds',
  'microsecondsDisplay',
  'nanoseconds',
  'nanosecondsDisplay',
]

/** The units with the styles that an option can choose and the default style of a digital format. */
const TABLE_3 = [
  {
    styleSlot: 'years',
    displaySlot: 'yearsDisplay',
    unit: 'years',
    values: ['long', 'short', 'narrow'],
    digitalDefault: 'short',
  },
  {
    styleSlot: 'months',
    displaySlot: 'monthsDisplay',
    unit: 'months',
    values: ['long', 'short', 'narrow'],
    digitalDefault: 'short',
  },
  {
    styleSlot: 'weeks',
    displaySlot: 'weeksDisplay',
    unit: 'weeks',
    values: ['long', 'short', 'narrow'],
    digitalDefault: 'short',
  },
  {
    styleSlot: 'days',
    displaySlot: 'daysDisplay',
    unit: 'days',
    values: ['long', 'short', 'narrow'],
    digitalDefault: 'short',
  },
  {
    styleSlot: 'hours',
    displaySlot: 'hoursDisplay',
    unit: 'hours',
    values: ['long', 'short', 'narrow', 'numeric', '2-digit'],
    digitalDefault: 'numeric',
  },
  {
    styleSlot: 'minutes',
    displaySlot: 'minutesDisplay',
    unit: 'minutes',
    values: ['long', 'short', 'narrow', 'numeric', '2-digit'],
    digitalDefault: 'numeric',
  },
  {
    styleSlot: 'seconds',
    displaySlot: 'secondsDisplay',
    unit: 'seconds',
    values: ['long', 'short', 'narrow', 'numeric', '2-digit'],
    digitalDefault: 'numeric',
  },
  {
    styleSlot: 'milliseconds',
    displaySlot: 'millisecondsDisplay',
    unit: 'milliseconds',
    values: ['long', 'short', 'narrow', 'numeric'],
    digitalDefault: 'numeric',
  },
  {
    styleSlot: 'microseconds',
    displaySlot: 'microsecondsDisplay',
    unit: 'microseconds',
    values: ['long', 'short', 'narrow', 'numeric'],
    digitalDefault: 'numeric',
  },
  {
    styleSlot: 'nanoseconds',
    displaySlot: 'nanosecondsDisplay',
    unit: 'nanoseconds',
    values: ['long', 'short', 'narrow', 'numeric'],
    digitalDefault: 'numeric',
  },
] as const

// ECMA-402 §13.1.1 https://tc39.es/ecma402/#sec-Intl.DurationFormat
function initializeDurationFormat(slots: any, locales: unknown, options: unknown): void {
  const requestedLocales = CanonicalizeLocaleList(locales)
  const opts = GetOptionsObject(options)
  readLocaleMatcher(opts)
  const numberingSystem = GetOption(opts, 'numberingSystem', 'string', undefined, undefined)
  if (numberingSystem !== undefined && !IsUnicodeLocaleIdentifierType(numberingSystem)) {
    throw new RangeErrorConstructor(`Invalid numbering system ${numberingSystem}`)
  }
  const {locale, nu, localeData} = ResolveLocale(store, requestedLocales, {__proto__: null, nu: numberingSystem}, ['nu'])
  const {separator} = localeData
  slots.locale = locale
  slots.numberingSystem = nu
  slots.separator = HasOwnProperty(separator, nu) ? separator[nu] : separator.default
  const style = GetOption(opts, 'style', 'string', ['long', 'short', 'narrow', 'digital'], 'short')
  slots.style = style
  let previousStyle = ''
  for (let index = 0; index < TABLE_3.length; index++) {
    const {styleSlot, displaySlot, unit, values, digitalDefault} = TABLE_3[index]
    const chosen = GetDurationUnitOptions(unit, opts, style, values, digitalDefault, previousStyle)
    slots[styleSlot] = chosen.style
    slots[displaySlot] = chosen.display
    // Hours and everything after them follow the style of the unit before.
    if (index >= 4) previousStyle = chosen.style
  }
  slots.fractionalDigits = GetNumberOption(opts, 'fractionalDigits', 0, 9, undefined)
}

const durationParts = (slots: any, duration: unknown) =>
  PartitionDurationFormatPattern(slots, ToTemporalDurationRecord(duration))

/** The text of `duration`, for Temporal.Duration.prototype.toLocaleString. */
export function formatDuration(duration: unknown, locales: unknown, options: unknown): string {
  const slots = objectCreate(null)
  initializeDurationFormat(slots, locales, options)
  return joinParts(durationParts(slots, duration))
}

// ECMA-402 §13.1 https://tc39.es/ecma402/#sec-intl-durationformat-constructor
export class DurationFormat extends nullClassBase {
  // @ts-expect-error TS2377: extends null and returns its own receiver.
  constructor(locales?: unknown, options?: unknown) {
    const receiver = createFromConstructor(new.target, DurationFormat.prototype)
    initializeDurationFormat(slotMap.create(receiver), locales, options)
    return receiver
  }

  // ECMA-402 §13.3.3 https://tc39.es/ecma402/#sec-Intl.DurationFormat.prototype.format
  format(duration: unknown): string {
    return joinParts(durationParts(slotMap.require(this), duration))
  }

  // ECMA-402 §13.3.4 https://tc39.es/ecma402/#sec-Intl.DurationFormat.prototype.formatToParts
  formatToParts(duration: unknown): object[] {
    const parts = durationParts(slotMap.require(this), duration)
    const result: object[] = []
    for (let index = 0; index < parts.length; index++) {
      const {type, unit, value} = parts[index]
      setDataProperty(result, index, unit ? {type, value, unit} : {type, value})
    }
    return result
  }

  // ECMA-402 §13.3.2 https://tc39.es/ecma402/#sec-Intl.DurationFormat.prototype.resolvedOptions
  resolvedOptions(): object {
    const slots = slotMap.require(this)
    const options = {}
    for (let index = 0; index < RESOLVED_OPTIONS_KEYS.length; index++) {
      const key = RESOLVED_OPTIONS_KEYS[index]
      setDataProperty(options, key, slots[key] === 'fractional' ? 'numeric' : slots[key])
    }
    if (slots.fractionalDigits !== undefined) setDataProperty(options, 'fractionalDigits', slots.fractionalDigits)
    return options
  }
}
defineService(DurationFormat, 0, store)
