// js2: ECMA-402 §18.2.1 BigInt.prototype.toLocaleString.
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {createNumberFormat, formatNumber} from '#packages/intl-numberformat/formatter.js'
import {keepingLast} from '#packages/locale-methods/last-format.js'

const apply = Reflect.apply
const thisBigIntValue = BigInt.prototype.valueOf
const formatFor = keepingLast(createNumberFormat)

definePrototype(BigInt, {
  toLocaleString(this: unknown, locales: unknown = undefined, options: unknown = undefined): string {
    const value = apply(thisBigIntValue, this, [])
    return formatNumber(formatFor(locales, options), value)
  },
})
