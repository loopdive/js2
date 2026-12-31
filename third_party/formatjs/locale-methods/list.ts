// js2: Array.prototype.toLocaleString and %TypedArray%.prototype.toLocaleString, which hand the locale to their elements.
import {toLength} from '../../../src/stdlib/intl/locale-list.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {ToObject} from '#packages/ecma262-abstract/ToObject.js'
import {definePrototype} from '#packages/ecma402-abstract/defineService.js'

const apply = Reflect.apply
const typedArray = Object.getPrototypeOf(Int8Array)
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArray.prototype, 'length')!.get!
const typedArrayKeys = typedArray.prototype.keys

/** ECMA-402 §19.5.1 https://tc39.es/ecma402/#sup-array.prototype.tolocalestring */
function joinElements(list: any, length: number, locales: unknown, options: unknown): string {
  let text = ''
  for (let index = 0; index < length; index++) {
    if (index > 0) text += ','
    const element = list[index]
    if (element !== undefined && element !== null) text += ToString(element.toLocaleString(locales, options))
  }
  return text
}

definePrototype(Array, {
  toLocaleString() {
    const list = ToObject(this)
    return joinElements(list, toLength(list.length), arguments[0], arguments[1])
  },
})

definePrototype(typedArray, {
  toLocaleString() {
    // ValidateTypedArray, which `length` leaves out.
    apply(typedArrayKeys, this, [])
    return joinElements(this, apply(typedArrayLength, this, []), arguments[0], arguments[1])
  },
})
