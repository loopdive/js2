// js2: ECMA-402 §19.5.1 and §23.1.3.32, the texts of lists whose elements get the locales and options.
import {ToString} from '#packages/ecma262-abstract/ToString.js'

/** The first `length` elements of `list`, each as its own `toLocaleString` writes it. */
export function joinLocaleTexts(list: ArrayLike<unknown>, length: number, locales: unknown, options: unknown): string {
  let result = ''
  for (let index = 0; index < length; index++) {
    if (index > 0) result += ','
    const element = list[index]
    if (element !== undefined && element !== null) result += ToString((element as {toLocaleString(...rest: unknown[]): unknown}).toLocaleString(locales, options))
  }
  return result
}
