import {createFromConstructor, nullClassBase} from '#packages/ecma262-abstract/intrinsics.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {defineService} from '#packages/ecma402-abstract/defineService.js'
import {joinNumberParts} from '#packages/ecma402-abstract/NumberFormat/FormatNumeric.js'
import {InitializeRelativeTimeFormat} from '#packages/ecma402-abstract/RelativeTimeFormat/InitializeRelativeTimeFormat.js'
import {PartitionRelativeTimePattern} from '#packages/ecma402-abstract/RelativeTimeFormat/PartitionRelativeTimePattern.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {locales as store} from '#packages/intl-relativetimeformat/locales.js'

const slotMap = createSlots('Intl.RelativeTimeFormat')

// ECMA-402 §18.1 https://tc39.es/ecma402/#sec-intl-relativetimeformat-constructor
export class RelativeTimeFormat extends nullClassBase {
  // @ts-expect-error TS2377: extends null and returns its own receiver.
  constructor(locales?: unknown, options?: unknown) {
    const receiver = createFromConstructor(new.target, RelativeTimeFormat.prototype)
    InitializeRelativeTimeFormat(slotMap.create(receiver), store, locales, options)
    return receiver
  }

  // ECMA-402 §18.3.3 https://tc39.es/ecma402/#sec-Intl.RelativeTimeFormat.prototype.format
  format(value: unknown, unit: unknown): string {
    return joinNumberParts(PartitionRelativeTimePattern(slotMap.require(this), +(value as number), ToString(unit)))
  }

  // ECMA-402 §18.3.4 https://tc39.es/ecma402/#sec-Intl.RelativeTimeFormat.prototype.formatToParts
  formatToParts(value: unknown, unit: unknown): object[] {
    return PartitionRelativeTimePattern(slotMap.require(this), +(value as number), ToString(unit))
  }

  // ECMA-402 §18.3.2 https://tc39.es/ecma402/#sec-intl.relativetimeformat.prototype.resolvedoptions
  resolvedOptions(): object {
    const {locale, style, numeric, numberingSystem} = slotMap.require(this)
    return {locale, style, numeric, numberingSystem}
  }
}
defineService(RelativeTimeFormat, 0, store)
