// js2: ECMA-262 §23.2.3.31 %TypedArray%.prototype.toLocaleString, which works as the method of Array does.
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {joinLocaleTexts} from '#packages/locale-methods/lists.js'

const apply = Reflect.apply
const TypedArray = Object.getPrototypeOf(Uint8Array)
const keys = TypedArray.prototype.keys
const lengthOf = Object.getOwnPropertyDescriptor(TypedArray.prototype, 'length')!.get!

definePrototype(TypedArray, {
  toLocaleString(this: ArrayLike<unknown>, locales: unknown = undefined, options: unknown = undefined): string {
    // ValidateTypedArray throws where `this` is no typed array or its buffer is gone. `length` does not.
    apply(keys, this, [])
    return joinLocaleTexts(this, apply(lengthOf, this, []), locales, options)
  },
})
