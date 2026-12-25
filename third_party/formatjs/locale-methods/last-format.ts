// js2: the methods of numbers, dates and strings that ECMA-402 defines by a constructor of Intl.
/**
 * `create`, whose last answer for a locale without options is kept: a program calls these methods in loops, and to choose
 * a locale and its data costs far more than to format. An object can answer differently each time, so none is kept.
 */
export function keepingLast<Format>(
  create: (locales: unknown, options: unknown) => Format
): (locales: unknown, options: unknown) => Format {
  let lastLocales: unknown
  let last: Format | undefined
  return (locales, options) => {
    if (options !== undefined || (locales !== undefined && typeof locales !== 'string')) return create(locales, options)
    if (last === undefined || locales !== lastLocales) {
      last = create(locales, undefined)
      lastLocales = locales
    }
    return last
  }
}
