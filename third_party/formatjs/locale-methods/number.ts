// js2: Number.prototype.toLocaleString and BigInt.prototype.toLocaleString.
import {definePrototype} from '#packages/ecma402-abstract/defineService.js'
import {createNumberFormat, formatNumber} from '#packages/intl-numberformat/formatter.js'

const apply = Reflect.apply

const localeMethods = (valueOf: () => unknown) => ({
  // ECMA-402 §20.1.1, §19.2.1 https://tc39.es/ecma402/#sup-number.prototype.tolocalestring
  toLocaleString() {
    const value = apply(valueOf, this, [])
    return formatNumber(createNumberFormat(arguments[0], arguments[1]), value)
  },
})

definePrototype(Number, localeMethods(Number.prototype.valueOf))
definePrototype(BigInt, localeMethods(BigInt.prototype.valueOf))
