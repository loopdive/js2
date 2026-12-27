// js2: String.prototype.localeCompare.
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {definePrototype} from '#packages/ecma402-abstract/defineService.js'
import {compareTexts} from '#packages/intl-collator/index.js'
import {textOfReceiver} from '#packages/locale-methods/receiver.js'

definePrototype(String, {
  // ECMA-402 §19.1.1 https://tc39.es/ecma402/#sup-String.prototype.localeCompare
  localeCompare(that: unknown) {
    const text = textOfReceiver(this)
    return compareTexts(text, ToString(that), arguments[1], arguments[2])
  },
})
