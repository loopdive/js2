// js2: a part of FormatJS's compare.ts, the rules that a language adds to the root table.
import {setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {HasOwnProperty} from '#packages/ecma262-abstract/HasOwnProperty.js'
import {type TailoringMappings, collationElements} from '#packages/intl-collator/elements.js'
import {append, appendAll, stringToCodePoints} from '#packages/intl-collator/lists.js'
import {normalize} from '#packages/intl-collator/normalize.js'
import {type CollationElement, type Mapping, TRAILING_START, addMapping, rootOrder} from '#packages/intl-collator/root.js'
import {elementCase, primaryWeight, tertiaryWeight, CASE_OVERRIDE, CASE_SHIFT, PRIMARY_SCALE, SCALED_PRIMARY} from '#packages/intl-collator/weights.js'

/**
 * The rules of a collation: `&` and the value of a reset, a digit in front for `[before n]`; the letter of a relation and
 * its value, in a list with an expansion and a prefix where it has them; a list of the name and the value of a setting
 * behind `=`.
 */
type PackedRule = string | readonly [string, string?, string?] | readonly ['=', string, Setting[2]]
type Setting = readonly ['setting', string, string | readonly string[] | readonly number[]]
type Reset = readonly ['reset', string, (1 | 2 | 3)?]
type Relation = readonly ['relation', string, string, string?, string?]
/** The rules of a collation of a language, as LDML has them. */
export type Rules = readonly PackedRule[]
/** The collations of the locales that the program has, by the locale's tag and the name of the collation. */
export const collationRules: Record<string, Record<string, Rules>> = {__proto__: null} as never

/** The data of a locale with `tags`, whose `rules` go where the tailoring finds them. */
export function takeRules<Data extends {rules?: Record<string, Rules>}>(tags: readonly string[], data: Data): Data {
  if (data.rules) for (let index = 0; index < tags.length; index++) collationRules[tags[index]] = data.rules
  return data
}

const COLLATION_EXTENSION = '-u-co-'
const REORDERING_STRIDE = 0x100000000 * PRIMARY_SCALE
const apply = Reflect.apply
const stringSlice = String.prototype.slice
const lastIndexOf = String.prototype.lastIndexOf
const isArray = Array.isArray
const MapConstructor = Map
const mapGet = Map.prototype.get
const mapSet = Map.prototype.set
const SetConstructor = Set
const setHas = Set.prototype.has
const setAdd = Set.prototype.add
const setDelete = Set.prototype.delete

export type CompiledTailoring = TailoringMappings & {
  backwardsSecondary: boolean
  reordering?: readonly number[]
  tertiaryStrength?: boolean
}
const compiled = new Map<string, CompiledTailoring>()

const ownValue = <T>(record: Record<string, T>, key: string): T | undefined =>
  HasOwnProperty(record, key) ? record[key] : undefined

// LDML inserts omitted core groups first and expands "others" in root order.
// https://www.unicode.org/reports/tr35/tr35-collation.html#Script_Reordering
function compileReordering(codes: readonly string[]): number[] {
  const {codes: groupsByCode, starts} = rootOrder()
  const groups: number[] = []
  const explicit = new SetConstructor<number>()
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]
    if (code === 'others' || code === 'Zzzz') {
      append(groups, -1)
      continue
    }
    const group = ownValue(groupsByCode, code)
    if (group === undefined || apply(setHas, explicit, [group])) continue
    append(groups, group)
    apply(setAdd, explicit, [group])
  }
  const ranks: number[] = []
  let rank = 1
  const core = ['space', 'punct', 'symbol', 'currency', 'digit']
  for (let i = 0; i < core.length; i++) {
    const group = groupsByCode[core[i]]
    if (apply(setHas, explicit, [group])) continue
    setDataProperty(ranks, group, rank++)
    apply(setAdd, explicit, [group])
  }
  let placedOthers = false
  for (let i = 0; i <= groups.length; i++) {
    const group = i < groups.length ? groups[i] : -1
    if (group !== -1) {
      setDataProperty(ranks, group, rank++)
    } else if (!placedOthers) {
      for (let other = 0; other < starts.length; other++) {
        if (!apply(setHas, explicit, [other]))
          setDataProperty(ranks, other, rank++)
      }
      placedOthers = true
    }
  }
  return ranks
}

export function reorderPrimary(weight: number, ranks: readonly number[]): number {
  const {starts} = rootOrder()
  // The field separator and the trailing block have fixed positions.
  const primary = weight / PRIMARY_SCALE
  if (primary < starts[0]) return weight
  if (primary >= TRAILING_START)
    return (ranks.length + 1) * REORDERING_STRIDE + weight
  let lo = 0
  let hi = starts.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (starts[mid] <= primary) lo = mid + 1
    else hi = mid
  }
  return ranks[lo - 1] * REORDERING_STRIDE + weight
}

function cloneElement(
  element: CollationElement,
  level: number,
  weight: number
): CollationElement {
  return [
    level === 0 ? weight : element[0],
    level === 1 ? weight : element[1],
    level === 2 ? weight : element[2],
    level === 3 ? weight : element[3],
    level === 0 ? element[4] | SCALED_PRIMARY : element[4],
  ]
}

function relationLevel(rule: Relation): number {
  // LDML relation operators map to UCA strength levels: < primary, <<
  // secondary, <<< tertiary, <<<< quaternary, and = identical.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Orderings
  switch (rule[1]) {
    case 'primary':
      return 0
    case 'secondary':
      return 1
    case 'tertiary':
      return 2
    case 'quaternary':
      return 3
    default:
      return 4
  }
}

const NO_MAPPINGS: TailoringMappings = {entries: new MapConstructor(), suppressed: new SetConstructor()}
function addTailoredRelation(
  mappings: TailoringMappings,
  rule: Relation,
  elements: readonly CollationElement[]
) {
  const value = normalize(rule[2])
  const rootCases: number[] = []
  const root = collationElements(value, NO_MAPPINGS, false)
  for (let i = 0; i < root.length; i++) {
    if (root[i][0] !== 0) append(rootCases, elementCase(root[i]))
  }
  let primaryCount = 0
  for (let i = 0; i < elements.length; i++) {
    if (elements[i][0] !== 0) primaryCount++
  }
  // LDML distributes root case bits across tailored primary CEs.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Case_Parameters
  const tailored: CollationElement[] = []
  let index = 0
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i]
    if (element[0] === 0) {
      append(tailored, element)
      continue
    }
    let caseWeight = index < rootCases.length ? rootCases[index] : 0
    if (index === primaryCount - 1) {
      for (let j = index + 1; j < rootCases.length; j++) {
        if (rootCases[j] !== caseWeight) {
          caseWeight = 1
          break
        }
      }
    }
    append(tailored, [
      element[0],
      element[1],
      element[2],
      element[3],
      (element[4] & ~(3 << CASE_SHIFT)) |
        CASE_OVERRIDE |
        (caseWeight << CASE_SHIFT),
    ])
    index++
  }
  // Extension CEs keep their own weights and case bits.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Expansions
  if (rule[3])
    appendAll(tailored, collationElements(normalize(rule[3]), mappings, false))
  const codePoints = stringToCodePoints(value)
  if (!codePoints.length) return
  addMapping(mappings.entries, {
    prefix: rule[4] ? stringToCodePoints(normalize(rule[4])) : [],
    codePoints,
    elements: tailored,
  })
}

function addTailoredRelationGroup(
  mappings: TailoringMappings,
  resetValue: string,
  before: 1 | 2 | 3 | undefined,
  relations: Relation[]
) {
  // LDML rule chains are a reset (&) followed by relations. [before n] inserts
  // relations before the reset at the requested strength; otherwise each
  // relation is assigned weights after the reset anchor.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Orderings
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Logical_Reset_Positions
  const logical = ownValue(rootOrder().resets, resetValue)
  const root = logical
    ? [logical]
    : collationElements(normalize(resetValue), mappings, false)
  const anchorElements: CollationElement[] = []
  for (let i = 0; i < root.length; i++) {
    const element = root[i]
    // Tailoring adjusts the tertiary value independently of the root case bits.
    // https://www.unicode.org/reports/tr35/tr35-collation.html#Case_Parameters
    append(anchorElements, [
      element[0],
      element[1],
      tertiaryWeight(element),
      element[3],
      element[4] | CASE_OVERRIDE,
    ])
  }
  if (!anchorElements.length) {
    return
  }

  const totalByLevel = [0, 0, 0, 0, 0]
  for (let i = 0; i < relations.length; i++)
    totalByLevel[relationLevel(relations[i])]++

  const seenByLevel = [0, 0, 0, 0]
  let previousElements = anchorElements
  let secondaryAnchor = anchorElements
  for (let i = 0; i < relations.length; i++) {
    const relation = relations[i]
    const level = relationLevel(relation)
    if (level === 4) {
      addTailoredRelation(mappings, relation, previousElements)
      continue
    }
    seenByLevel[level]++
    // LDML Part 5 §3.4 Orderings: modify the last CE at the operator's
    // strength or stronger, preserving preceding expansion elements.
    // https://www.unicode.org/reports/tr35/tr35-collation.html#Orderings
    // https://github.com/unicode-org/cldr/blob/acd6d88ae493633240e19a87a721076a8a75c310/docs/ldml/tr35-collation.md#L765-L775
    const source =
      level >= 2
        ? previousElements
        : level === 1
          ? secondaryAnchor
          : anchorElements
    let index = source.length - 1
    for (; index >= 0; index--) {
      let weight = 0
      while (weight <= level && source[index][weight] === 0) weight++
      if (weight <= level) break
    }
    const baseElement: CollationElement =
      index < 0 ? [0, 0, 0, 0, 0] : source[index]
    const anchorWeight =
      level === 0 ? primaryWeight(baseElement) : baseElement[level]
    const offset =
      before === level + 1 &&
      (level !== 1 || secondaryAnchor === anchorElements)
        ? seenByLevel[level] - totalByLevel[level] - 1
        : seenByLevel[level]
    const element = cloneElement(baseElement, level, anchorWeight + offset)
    previousElements = []
    for (let j = 0; j < index; j++) append(previousElements, source[j])
    append(previousElements, element)
    // A secondary relation stays within the most recent primary group.
    // https://www.unicode.org/reports/tr35/tr35-collation.html#Orderings
    if (level === 0) {
      secondaryAnchor = previousElements
      seenByLevel[1] = 0
    }
    addTailoredRelation(mappings, relation, previousElements)
  }
}

function findTailoringLocale(locale: string, collation: string): string {
  while (locale !== 'root' && !ownValue(ownValue(collationRules, locale) ?? {}, collation)) {
    const separator = apply(lastIndexOf, locale, ['-'])
    locale = separator < 0 ? 'root' : apply(stringSlice, locale, [0, separator])
  }
  return locale
}

function suppressContractions(
  mappings: TailoringMappings,
  points: readonly number[]
) {
  // Remove existing contexts for these targets. Later rules may add them again.
  // https://www.unicode.org/reports/tr35/tr35-collation.html#Special_Purpose_Commands
  for (let i = 0; i < points.length; i++) {
    const point = points[i]
    apply(setAdd, mappings.suppressed, [point])
    const bucket = apply(mapGet, mappings.entries, [point]) as
      | Mapping[]
      | undefined
    if (!bucket) continue
    const singles: Mapping[] = []
    for (let j = 0; j < bucket.length; j++) {
      if (!bucket[j].prefix.length && bucket[j].codePoints.length === 1)
        append(singles, bucket[j])
    }
    apply(mapSet, mappings.entries, [point, singles])
  }
}

const RELATIONS: Record<string, string> = {
  __proto__: null as never,
  p: 'primary',
  s: 'secondary',
  t: 'tertiary',
  q: 'quaternary',
  i: 'identical',
}
function unpackRule(rule: PackedRule): Setting | Reset | Relation {
  const [head, expansion, prefix] = isArray(rule) ? rule : [rule]
  if (head === '=') return ['setting', expansion, prefix] as never
  const kind = head[0]
  if (kind === '&') return ['reset', apply(stringSlice, head, [1])]
  if (kind <= '9') return ['reset', apply(stringSlice, head, [2]), (kind === '1' ? 1 : kind === '2' ? 2 : 3)]
  return ['relation', RELATIONS[kind], apply(stringSlice, head, [1]), expansion, prefix]
}

function applyTailoring(
  locale: string,
  collation: string,
  tailoring: CompiledTailoring,
  active: Set<string>
) {
  const key = locale + '|' + collation
  if (apply(setHas, active, [key])) return
  apply(setAdd, active, [key])
  const rules = ownValue(ownValue(collationRules, locale) ?? {}, collation) ?? []
  let reset: Reset | undefined
  let relations: Relation[] = []

  function flushRelations() {
    if (reset && relations.length > 0) {
      addTailoredRelationGroup(tailoring, reset[1], reset[2], relations)
    }
    relations = []
  }

  for (let i = 0; i < rules.length; i++) {
    const rule = unpackRule(rules[i])
    if (rule[0] === 'setting') {
      flushRelations()
      reset = undefined
      const value = rule[2]
      if (rule[1] === 'backwards') tailoring.backwardsSecondary = value === '2'
      if (rule[1] === 'reorder' && isArray(value))
        tailoring.reordering = compileReordering(value as readonly string[])
      if (rule[1] === 'strength') tailoring.tertiaryStrength = value === '3'
      if (rule[1] === 'suppressContractions' && isArray(value))
        suppressContractions(tailoring, value as readonly number[])
      // Apply imports in order without touching the host's RegExp state.
      // ECMA-402 §10.3.3.1 https://tc39.es/ecma402/#sec-collator-comparestrings
      // https://www.unicode.org/reports/tr35/tr35-collation.html#Special_Purpose_Commands
      if (rule[1] === 'import' && typeof value === 'string') {
        const extension = apply(lastIndexOf, value, [COLLATION_EXTENSION])
        const locale =
          extension < 0 ? value : apply(stringSlice, value, [0, extension])
        const type =
          extension < 0
            ? 'standard'
            : apply(stringSlice, value, [
                extension + COLLATION_EXTENSION.length,
              ])
        const source = findTailoringLocale(
          locale === 'und' ? 'root' : locale,
          type
        )
        applyTailoring(source, type, tailoring, active)
      }
    } else if (rule[0] === 'reset') {
      flushRelations()
      reset = rule
    } else if (rule[0] === 'relation') {
      append(relations, rule)
    }
  }
  flushRelations()
  apply(setDelete, active, [key])
}

export function tailoringEntries(
  locale: string,
  collation: string
): CompiledTailoring {
  const source = findTailoringLocale(locale, collation)
  const key = source + '|' + collation
  const cached: CompiledTailoring | undefined = apply(mapGet, compiled, [key])
  if (cached) return cached
  const tailoring: CompiledTailoring = {
    entries: new MapConstructor(),
    suppressed: new SetConstructor(),
    backwardsSecondary: false,
  }
  applyTailoring(source, collation, tailoring, new SetConstructor())
  apply(mapSet, compiled, [key, tailoring])
  return tailoring
}
