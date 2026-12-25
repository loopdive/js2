// js2: replaces registerLocaleData.js, CanonicalizeLocaleList.js and @formatjs/intl-localematcher.
import {canonicalizeLocaleList} from '../../../src/stdlib/intl/locale-list.js'
import {filterLocales, resolveLocale} from '../../../src/stdlib/intl/locale-match.js'
import {objectCreate, setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {CoerceOptionsToObject} from '#packages/ecma402-abstract/CoerceOptionsToObject.js'
import {GetOption} from '#packages/ecma402-abstract/GetOption.js'

export const CanonicalizeLocaleList = canonicalizeLocaleList

/** What one constructor of Intl knows: the tags it supports, the default first, and the data of each. */
export function createLocaleStore() {
  const tags = []
  const producers = objectCreate(null)
  const data = objectCreate(null)
  return {
    tags,
    /** `aliases` are the tags of one locale: its canonical tag and those with the likely script and region. */
    add(aliases, produce) {
      for (let index = 0; index < aliases.length; index++) {
        setDataProperty(tags, tags.length, aliases[index])
        producers[aliases[index]] = {produce, main: aliases[0]}
      }
    },
    /** The data of a tag of {@link tags}, made on its first use. */
    get(tag) {
      const {produce, main} = producers[tag]
      return (data[main] ??= produce())
    },
  }
}

/** ResolveLocale: the values of `keys` are fields of the answer. */
export function ResolveLocale(store, requested, options, keys) {
  const {locale, dataLocale, values} = resolveLocale(
    store.tags,
    requested,
    keys,
    options,
    store.get
  )
  const resolved = {__proto__: null, locale, dataLocale, localeData: store.get(dataLocale)}
  for (let index = 0; index < keys.length; index++) resolved[keys[index]] = values[index]
  return resolved
}

const MATCHERS = ['lookup', 'best fit']

/** The option `localeMatcher`. Both matchers are the same one here, so only its reading and its errors count. */
export function readLocaleMatcher(options) {
  GetOption(options, 'localeMatcher', 'string', MATCHERS, 'best fit')
}

export function SupportedLocales(store, locales, options) {
  const requested = canonicalizeLocaleList(locales)
  readLocaleMatcher(CoerceOptionsToObject(options))
  return filterLocales(store.tags, requested)
}
