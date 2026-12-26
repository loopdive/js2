// js2: the reading of the packed tables in data/.
import {setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {FIRST_PAIR, SEPARATOR} from '#packages/ecma402-abstract/pair-codes.js'

const apply = Reflect.apply
const charCodeAt = String.prototype.charCodeAt
const SPACE = 32
const MINUS = 45
const NINE = 57

/** The numbers of a text that has them in base 36 with one space between them. */
export function numbers(text) {
  const values = []
  let value = 0
  let sign = 1
  for (let index = 0; index <= text.length; index++) {
    const code = index < text.length ? apply(charCodeAt, text, [index]) : SPACE
    if (code === SPACE) {
      setDataProperty(values, values.length, sign * value)
      value = 0
      sign = 1
    } else if (code === MINUS) sign = -1
    // The digits after 9 are the letters from `a`, whose code is 97.
    else value = value * 36 + (code <= NINE ? code - 48 : code - 87)
  }
  return values
}

/** The text that `packText` packed: pairs of characters, each made of those before it, and the text written with them. */
export function unpackText(packed) {
  const pairs = []
  const read = index => {
    const code = apply(charCodeAt, packed, [index])
    return code >= FIRST_PAIR && code < SEPARATOR ? pairs[code - FIRST_PAIR] : packed[index]
  }
  let index = 0
  for (; apply(charCodeAt, packed, [index]) !== SEPARATOR; index += 2)
    setDataProperty(pairs, pairs.length, read(index) + read(index + 1))
  let text = ''
  while (++index < packed.length) text += read(index)
  return text
}
