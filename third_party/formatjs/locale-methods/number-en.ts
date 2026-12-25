// js2: Number.prototype.toLocaleString for English without options (see ./english-number.ts).
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {formatEnglishNumber} from '#packages/locale-methods/english-number.js'

const apply = Reflect.apply
const thisNumberValue = Number.prototype.valueOf

definePrototype(Number, {
  toLocaleString(this: unknown, _locales: unknown = undefined, _options: unknown = undefined): string {
    return formatEnglishNumber(apply(thisNumberValue, this, []))
  },
})
