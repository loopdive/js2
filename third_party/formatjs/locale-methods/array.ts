// js2: ECMA-402 §19.5.1 Array.prototype.toLocaleString.
import {ToNumber} from '#packages/ecma262-abstract/ToNumber.js'
import {ToObject} from '#packages/ecma262-abstract/ToObject.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {joinLocaleTexts} from '#packages/locale-methods/lists.js'

const floor = Math.floor

/** ToLength, whose upper limit no loop here reaches. */
const lengthOf = (value: unknown): number => {
  const length = ToNumber(value)
  return length > 0 ? floor(length) : 0
}

definePrototype(Array, {
  toLocaleString(this: unknown, locales: unknown = undefined, options: unknown = undefined): string {
    const list = ToObject(this) as ArrayLike<unknown>
    return joinLocaleTexts(list, lengthOf(list.length), locales, options)
  },
})
