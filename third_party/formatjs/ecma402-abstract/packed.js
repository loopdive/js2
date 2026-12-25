// js2: the reading of the packed tables in data/.
import {setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'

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
