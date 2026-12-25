// js2: BigInt.prototype.toLocaleString for English without options (see ./english-number.ts).
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {groupThousands} from '#packages/locale-methods/english-number.js'

const apply = Reflect.apply
const thisBigIntValue = BigInt.prototype.valueOf
const TextOf = String

definePrototype(BigInt, {
  toLocaleString(this: unknown, _locales: unknown = undefined, _options: unknown = undefined): string {
    const value: bigint = apply(thisBigIntValue, this, [])
    return value < 0n ? '-' + groupThousands(TextOf(-value)) : groupThousands(TextOf(value))
  },
})
