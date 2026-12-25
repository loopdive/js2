import {RangeErrorConstructor, createFromConstructor, objectCreate} from '#packages/ecma262-abstract/intrinsics.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'
import {CoerceOptionsToObject} from '#packages/ecma402-abstract/CoerceOptionsToObject.js'
import {GetOption} from '#packages/ecma402-abstract/GetOption.js'
import {IsUnicodeLocaleIdentifierType} from '#packages/ecma402-abstract/IsUnicodeLocaleIdentifierType.js'
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'
import {defineService, definedFields, withoutName} from '#packages/ecma402-abstract/defineService.js'
import {CanonicalizeLocaleList, ResolveLocale, readLocaleMatcher} from '#packages/ecma402-abstract/locales.js'
import {createSlots} from '#packages/ecma402-abstract/slots.js'
import {compareCollatorStrings} from '#packages/intl-collator/compare.js'
import {locales as store} from '#packages/intl-collator/locales.js'

const slotMap = createSlots('Intl.Collator')

const RESOLVED_OPTIONS_KEYS = [
  'locale',
  'usage',
  'sensitivity',
  'ignorePunctuation',
  'collation',
  'numeric',
  'caseFirst',
]

// ECMA-402 §10.1.1, steps 9–11: search uses distinct locale data.
// Its collation is selected by usage, not a sort-specific co keyword.
// https://tc39.es/ecma402/#sec-intl.collator
const NO_COLLATIONS = [null]
const searchStore = {
  tags: store.tags,
  get(tag: string) {
    const data = store.get(tag)
    return {...data, co: NO_COLLATIONS, kf: data.searchKf, ignorePunctuation: data.searchIgnorePunctuation}
  },
}

function initializeCollator(internalSlots: any, locales: unknown, options: unknown): void {
  // Steps 5–11: canonicalize, read usage, then negotiate locale options.
  const requestedLocales = CanonicalizeLocaleList(locales)
  const opts = CoerceOptionsToObject(options)
  const usage = GetOption(opts, 'usage', 'string', ['sort', 'search'], 'sort')
  readLocaleMatcher(opts)
  const opt = objectCreate(null)
  const collation = GetOption(opts, 'collation', 'string', undefined, undefined)
  // ResolveOptions step 6.d.ii rejects malformed Unicode types.
  // https://tc39.es/ecma402/#sec-resolveoptions
  if (collation !== undefined && !IsUnicodeLocaleIdentifierType(collation)) {
    throw new RangeErrorConstructor('Invalid collation')
  }
  opt.co = collation
  // ResolutionOptionDescriptors order: co, kn, kf.
  // https://tc39.es/ecma402/#sec-intl-collator-internal-slots
  const numeric = GetOption(opts, 'numeric', 'boolean', undefined, undefined)
  if (numeric !== undefined) opt.kn = numeric ? 'true' : 'false'
  opt.kf = GetOption(opts, 'caseFirst', 'string', ['upper', 'lower', 'false'], undefined)
  const r: any = ResolveLocale(usage === 'search' ? searchStore : store, requestedLocales, opt, ['co', 'kn', 'kf'])
  const {localeData} = r

  internalSlots.locale = r.locale
  internalSlots.usage = usage
  // Steps 19–22: sort defaults to variant. Search and punctuation use locale data.
  internalSlots.sensitivity = GetOption(
    opts,
    'sensitivity',
    'string',
    ['base', 'accent', 'case', 'variant'],
    usage === 'sort' ? 'variant' : localeData.sensitivity
  )
  internalSlots.ignorePunctuation = GetOption(
    opts,
    'ignorePunctuation',
    'boolean',
    undefined,
    localeData.ignorePunctuation
  )
  internalSlots.collation = r.co ?? 'default'
  internalSlots.numeric = r.kn === 'true'
  internalSlots.caseFirst = r.kf
  // The data locale and its collation, for CompareStrings.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Collation_Type_Fallback
  internalSlots.dataLocale = r.dataLocale
  internalSlots.comparisonCollation = usage === 'search' ? 'search' : (r.co ?? localeData.defaultCollation)
}

/** The slots of a collator without an object, for String.prototype.localeCompare. */
export function createCollator(locales: unknown, options: unknown): unknown {
  const slots = objectCreate(null)
  initializeCollator(slots, locales, options)
  return slots
}

// ECMA-402 §10.1 https://tc39.es/ecma402/#sec-the-intl-collator-constructor
export function Collator(this: unknown, locales?: unknown, options?: unknown): unknown {
  const collator = createFromConstructor(new.target ?? Collator, Collator.prototype)
  initializeCollator(slotMap.create(collator), locales, options)
  return collator
}
defineService(Collator, 0, store)

definePrototype(Collator, {
  // ECMA-402 §10.3.2 https://tc39.es/ecma402/#sec-intl.collator.prototype.resolvedoptions
  resolvedOptions(this: unknown): object {
    return definedFields(slotMap.require(this), RESOLVED_OPTIONS_KEYS)
  },

  // ECMA-402 §10.3.3: check the receiver's slot and cache the bound function.
  // https://tc39.es/ecma402/#sec-intl.collator.prototype.compare
  get compare(): (x: unknown, y: unknown) => number {
    const internalSlots = slotMap.require(this)
    return (internalSlots.boundCompare ??= withoutName((x: unknown, y: unknown) =>
      compareCollatorStrings(internalSlots, ToString(x), ToString(y))
    ))
  },
})
