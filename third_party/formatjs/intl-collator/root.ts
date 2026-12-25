// js2: the table of root.js as runs, which FormatJS has as a trie of 60,000 nodes.
import readRoot from '#data/collation-root.json'
import {numbers} from '#packages/ecma402-abstract/packed.js'
import {append, rangeBefore, textParts} from '#packages/intl-collator/lists.js'

/** The weights of the levels 1 to 4 and the flags of ./elements.ts. */
export type CollationElement = readonly [
  primary: number,
  secondary: number,
  tertiary: number,
  quaternary: number,
  flags: number,
]

/** Elements for a sequence of code points, of which some count only behind `prefix`. */
export interface Mapping {
  readonly prefix: readonly number[]
  readonly codePoints: readonly number[]
  readonly elements: readonly CollationElement[]
}

// js2: the weights are the ranks of FormatJS's fractional weights, so that they are small numbers. Above those of the table
// come the ideographs, the code points without a character and the few weights that sort behind everything.
export const HAN_START = 0x10000
export const UNASSIGNED_START = 0x60000
export const TRAILING_START = 0x180000

/** What the order of the primary weights has beside the characters. */
interface RootOrder {
  /** The script groups by their code, and where each starts. */
  readonly codes: Record<string, number>
  readonly starts: readonly number[]
  /** The places that a rule can name, such as `[first variable]`. */
  readonly resets: Record<string, CollationElement>
  /** The weight in front of a number that is compared by its value. */
  readonly numeric: number
}

interface Root {
  readonly order: RootOrder
  /** The first and the last code point of each run, its first primary weight, what each next one adds, its weights. */
  readonly runs: readonly (readonly [number, number, number, number, number])[]
  readonly weights: readonly (readonly [number, number, number, number])[]
  /** The sequences and the code points with several elements, by the first code point. */
  readonly mappings: Map<number, Mapping[]>
  readonly prefixes: readonly Mapping[]
}

const apply = Reflect.apply
const MapConstructor = Map
const mapGet = Map.prototype.get
const mapSet = Map.prototype.set
const NO_CONTEXT: readonly number[] = []

function parseRuns(text: string): Root['runs'] {
  const runs: [number, number, number, number, number][] = []
  const texts = textParts(text, ';')
  let next = 0
  let lastPrimary = 0
  for (let index = 0; index < texts.length; index++) {
    const [gap, delta, weights, more, step] = numbers(texts[index])
    const first = next + gap
    const last = more === undefined ? first : first + more
    const primary = lastPrimary + delta
    const increment = step === undefined ? 0 : step
    append(runs, [first, last, primary, increment, weights])
    next = last + 1
    lastPrimary = primary + increment * (last - first)
  }
  return runs
}

const elementOf = (primary: number, [secondary, tertiary, quaternary, flags]: Root['weights'][number]): CollationElement => [
  primary,
  secondary,
  tertiary,
  quaternary,
  flags,
]

function parseMappings(text: string, weights: Root['weights']): Root['mappings'] {
  const mappings: Root['mappings'] = new MapConstructor()
  const texts = textParts(text, ';')
  for (let index = 0; index < texts.length; index++) {
    const [left, right] = textParts(texts[index], ':')
    const codePoints = numbers(left)
    const values = numbers(right)
    const elements: CollationElement[] = []
    for (let at = 0; at < values.length; at += 2) append(elements, elementOf(values[at], weights[values[at + 1]]))
    addMapping(mappings, {prefix: NO_CONTEXT, codePoints, elements})
  }
  return mappings
}

export function addMapping(mappings: Map<number, Mapping[]>, mapping: Mapping): void {
  const [first] = mapping.codePoints
  let bucket: Mapping[] | undefined = apply(mapGet, mappings, [first])
  if (bucket === undefined) {
    bucket = []
    apply(mapSet, mappings, [first, bucket])
  }
  append(bucket, mapping)
}

let root: Root | undefined
function rootData(): Root {
  if (root !== undefined) return root
  const {order, weights, runs, mappings, prefixes} = readRoot()
  return (root = {order, weights, runs: parseRuns(runs), mappings: parseMappings(mappings, weights), prefixes})
}

export const rootOrder = (): RootOrder => rootData().order
export const rootPrefixes = (): readonly Mapping[] => rootData().prefixes
export const rootMappings = (point: number): readonly Mapping[] | undefined =>
  apply(mapGet, rootData().mappings, [point])

/** The element of a code point that has a single one; undefined where the table has none. */
export function rootElement(point: number): CollationElement | undefined {
  const {runs, weights} = rootData()
  const index = rangeBefore(runs, point)
  if (index < 0) return undefined
  const [first, last, primary, step, kind] = runs[index]
  return point > last ? undefined : elementOf(primary + step * (point - first), weights[kind])
}
