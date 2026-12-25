// js2: ECMA-402 §19.2.1 Number.prototype.toLocaleString.
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {createNumberFormat, formatNumber} from '#packages/intl-numberformat/formatter.js'
import {keepingLast} from '#packages/locale-methods/last-format.js'

const apply = Reflect.apply
const thisNumberValue = Number.prototype.valueOf
const formatFor = keepingLast(createNumberFormat)

definePrototype(Number, {
  toLocaleString(this: unknown, locales: unknown = undefined, options: unknown = undefined): string {
    const value = apply(thisNumberValue, this, [])
    return formatNumber(formatFor(locales, options), value)
  },
})
