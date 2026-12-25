// js2: ECMA-402 §19.1.1 String.prototype.localeCompare.
import {TypeErrorConstructor} from '#packages/ecma262-abstract/intrinsics.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {createCollator} from '#packages/intl-collator/index.js'
import {compareCollatorStrings} from '#packages/intl-collator/compare.js'
import {keepingLast} from '#packages/locale-methods/last-format.js'

const collatorFor = keepingLast(createCollator)

definePrototype(String, {
  localeCompare(this: unknown, that: unknown, locales: unknown = undefined, options: unknown = undefined): number {
    if (this === undefined || this === null)
      throw new TypeErrorConstructor('String.prototype.localeCompare called on null or undefined')
    const text = ToString(this)
    const other = ToString(that)
    return compareCollatorStrings(collatorFor(locales, options), text, other)
  },
})
