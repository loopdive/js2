// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9723) The normalization forms of a text (UAX #15), compiled by the compiler itself: decomposition, canonical
 * ordering and composition of its code points. An unpaired surrogate is a code point nothing maps.
 *
 * The code points under way lie in two buffers: the low half of each in `low`, and in `high` its canonical combining
 * class times 256 plus its plane. The data are texts of 16-bit units (`normalization-data.ts`), laid out as
 * `packTables` of `scripts/gen-normalize-tables.mjs` says.
 */
import {
  NORMALIZATION_DATA,
  NORMALIZATION_KEYS,
  NORMALIZATION_SECTIONS,
  NORMALIZATION_VALUES,
} from "./normalization-data.js";
import { INT32, TEXT, TEXT_BUFFER, type LibraryFunction, type TextTable } from "../library-function.js";
import { TEXT_GET, TEXT_NEW, TEXT_OF, TEXT_SET } from "../text.js";

/**
 * The first code unit each form may change a text at: below it no code point decomposes, composes with its neighbour
 * or reorders (é, U+00E9, is the composed form of U+0065 U+0301). In the order of `NORMALIZATION_FORMS`.
 */
const UNCHANGED_BELOW = [0x300, 0xc0, 0xa0, 0xa0] as const;

/** The most code points that one decomposes into (U+FDFA). */
const LONGEST = 18;

/** The Hangul syllables and their parts, which compose by arithmetic (Unicode 3.12). */
const HANGUL = { S: 0xac00, L: 0x1100, V: 0x1161, T: 0x11a7, Ls: 19, Vs: 21, Ts: 28 } as const;
const SYLLABLES = HANGUL.Ls * HANGUL.Vs * HANGUL.Ts;

const table = (name: string, units: string): TextTable => ({ name, params: [INT32], result: INT32, units });
const KEY = table("Normalization_key", NORMALIZATION_KEYS);
const DATUM = table("Normalization_datum", NORMALIZATION_DATA);
const VALUE = table("Normalization_value", NORMALIZATION_VALUES);

/** The last of the records from `from` to before `to` whose key is not above `key`; the first one's is 0. */
const SEARCH: LibraryFunction = {
  name: "Normalization_search",
  params: [INT32, INT32, INT32],
  result: INT32,
  callees: [KEY],
  source: `
export function Normalization_search(from: number, to: number, key: number): number {
  let low = from | 0;
  let high = to | 0;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (Normalization_key(middle) > key) high = middle;
    else low = middle;
  }
  return low;
}
`,
};

/** The record of a kind that holds for a code point; where no plane has it, the first one, which says nothing. */
const recordOf = (name: string, planes: readonly (readonly [number, number])[]): LibraryFunction => ({
  name,
  params: [INT32],
  result: INT32,
  callees: [SEARCH],
  source: `
export function ${name}(cp: number): number {
  const plane = cp >> 16;
${planes.map(([from, to], plane) => `  if (plane === ${plane}) return Normalization_search(${from}, ${to}, cp & 65535);`).join("\n")}
  return ${planes[0]![0]};
}
`,
});
const CLASS_RECORD = recordOf("Normalization_classRecord", NORMALIZATION_SECTIONS.classes);
const DECOMPOSITION = recordOf("Normalization_decomposition", NORMALIZATION_SECTIONS.decompositions);
const COMPOSITION = recordOf("Normalization_composition", NORMALIZATION_SECTIONS.compositions);

/** The code point at `index` of the values, one or two units. */
const VALUE_AT: LibraryFunction = {
  name: "Normalization_valueAt",
  params: [INT32],
  result: INT32,
  callees: [VALUE],
  source: `
export function Normalization_valueAt(index: number): number {
  const unit = Normalization_value(index) | 0;
  if ((unit & 64512) !== ${0xd800}) return unit;
  return ((unit - ${0xd800}) << 10) + (Normalization_value(index + 1) - ${0xdc00}) + 65536;
}
`,
};

/** Inserts a code point that nothing maps at `at`, before those there of a higher class; answers the new end. */
const INSERT: LibraryFunction = {
  name: "Normalization_insert",
  params: [TEXT_BUFFER, TEXT_BUFFER, INT32, INT32],
  result: INT32,
  callees: [CLASS_RECORD, DATUM, TEXT_GET, TEXT_SET],
  source: `
export function Normalization_insert(low: unknown, high: unknown, at: number, cp: number): number {
  const order = cp < ${0x300} ? 0 : Normalization_datum(Normalization_classRecord(cp)) | 0;
  let i = at | 0;
  if (order > 0) {
    while (i > 0 && Text_get(high, i - 1) >> 8 > order) {
      Text_set(low, i, Text_get(low, i - 1));
      Text_set(high, i, Text_get(high, i - 1));
      i = (i - 1) | 0;
    }
  }
  Text_set(low, i, cp & 65535);
  Text_set(high, i, (order << 8) | (cp >> 16));
  return at + 1;
}
`,
};

/** Stores the parts of a Hangul syllable, or another code point that the data do not map, at `at`; answers the new end. */
const STORE: LibraryFunction = {
  name: "Normalization_store",
  params: [TEXT_BUFFER, TEXT_BUFFER, INT32, INT32],
  result: INT32,
  callees: [INSERT],
  source: `
export function Normalization_store(low: unknown, high: unknown, at: number, cp: number): number {
  const syllable = (cp - ${HANGUL.S}) | 0;
  if (syllable < 0 || syllable >= ${SYLLABLES}) return Normalization_insert(low, high, at, cp);
  const pair = (syllable / ${HANGUL.Ts}) | 0;
  const lead = (pair / ${HANGUL.Vs}) | 0;
  const trail = (syllable - pair * ${HANGUL.Ts}) | 0;
  let end = Normalization_insert(low, high, at, lead + ${HANGUL.L}) | 0;
  end = Normalization_insert(low, high, end, pair - lead * ${HANGUL.Vs} + ${HANGUL.V}) | 0;
  return trail === 0 ? end : Normalization_insert(low, high, end, trail + ${HANGUL.T});
}
`,
};

/**
 * Stores what the data map a code point to by its decomposition of one kind, or itself, each through `next`. The values
 * of a kind have no decomposition of that kind left; those of a canonical one may have a compatible one.
 */
const decomposed = (name: string, kind: "canonical" | "compatible", next: LibraryFunction): LibraryFunction => ({
  name,
  params: [TEXT_BUFFER, TEXT_BUFFER, INT32, INT32],
  result: INT32,
  callees: [DATUM, DECOMPOSITION, KEY, VALUE_AT, next],
  source: `
export function ${name}(low: unknown, high: unknown, at: number, cp: number): number {
  const record = cp < ${0xa0} ? ${NORMALIZATION_SECTIONS.decompositions[0][0]} : Normalization_decomposition(cp) | 0;
  const datum = Normalization_datum(record) | 0;
  let i = datum >> 1;
  const end = Normalization_datum(record + 1) >> 1;
  if (i === end || (datum & 1) === ${kind === "canonical" ? 0 : 1}) return ${next.name}(low, high, at, cp);
  let stored = at | 0;
  const first = Normalization_valueAt(i) | 0;
  i = (i + (first > 65535 ? 2 : 1)) | 0;
  if (i === end) return ${next.name}(low, high, stored, first + (cp & 65535) - Normalization_key(record));
  stored = ${next.name}(low, high, stored, first) | 0;
  while (i < end) {
    const value = Normalization_valueAt(i) | 0;
    i = (i + (value > 65535 ? 2 : 1)) | 0;
    stored = ${next.name}(low, high, stored, value) | 0;
  }
  return stored;
}
`,
});
const COMPATIBLE = decomposed("Normalization_compatible", "compatible", STORE);
const CANONICAL = decomposed("Normalization_canonical", "canonical", STORE);
const CANONICAL_COMPATIBLE = decomposed("Normalization_canonicalCompatible", "canonical", COMPATIBLE);

/** The composite of two code points, 0 for none. */
const COMPOSITE: LibraryFunction = {
  name: "Normalization_composite",
  params: [INT32, INT32],
  result: INT32,
  callees: [COMPOSITION, DATUM, KEY, VALUE_AT],
  source: `
export function Normalization_composite(first: number, second: number): number {
  const lead = (first - ${HANGUL.L}) | 0;
  const vowel = (second - ${HANGUL.V}) | 0;
  if (lead >= 0 && lead < ${HANGUL.Ls} && vowel >= 0 && vowel < ${HANGUL.Vs})
    return (lead * ${HANGUL.Vs} + vowel) * ${HANGUL.Ts} + ${HANGUL.S};
  const syllable = (first - ${HANGUL.S}) | 0;
  const trail = (second - ${HANGUL.T}) | 0;
  if (syllable >= 0 && syllable < ${SYLLABLES} && trail > 0 && trail < ${HANGUL.Ts}) {
    const pair = (syllable / ${HANGUL.Ts}) | 0;
    return syllable === pair * ${HANGUL.Ts} ? first + trail : 0;
  }
  const record = Normalization_composition(first) | 0;
  if (Normalization_key(record) !== (first & 65535)) return 0;
  let i = Normalization_datum(record) >> 1;
  const end = Normalization_datum(record + 1) >> 1;
  while (i < end) {
    const candidate = Normalization_valueAt(i) | 0;
    i = (i + (candidate > 65535 ? 2 : 1)) | 0;
    const composite = Normalization_valueAt(i) | 0;
    if (candidate === second) return composite;
    i = (i + (composite > 65535 ? 2 : 1)) | 0;
  }
  return 0;
}
`,
};

/** Composes the `count` ordered code points in place; answers how many are left. */
const COMPOSE: LibraryFunction = {
  name: "Normalization_compose",
  params: [TEXT_BUFFER, TEXT_BUFFER, INT32],
  result: INT32,
  callees: [COMPOSITE, TEXT_GET, TEXT_SET],
  source: `
export function Normalization_compose(low: unknown, high: unknown, count: number): number {
  let starter = -1;
  let last = 0;
  let end = 0;
  let i = 0;
  while (i < count) {
    const unit = Text_get(low, i) | 0;
    const rest = Text_get(high, i) | 0;
    i = (i + 1) | 0;
    const order = rest >> 8;
    let composite = 0;
    // Nothing between the two blocks it: no starter, and no code point of the same class or a higher one.
    if (starter >= 0 && (starter === end - 1 || (last > 0 && last < order))) {
      const first = (Text_get(high, starter) << 16) | Text_get(low, starter);
      composite = Normalization_composite(first, ((rest & 255) << 16) | unit) | 0;
    }
    if (composite > 0) {
      Text_set(low, starter, composite & 65535);
      Text_set(high, starter, composite >> 16);
    } else {
      if (order === 0) starter = end;
      last = order;
      Text_set(low, end, unit);
      Text_set(high, end, rest);
      end = (end + 1) | 0;
    }
  }
  return end;
}
`,
};

/** The text of `count` code points. */
const ENCODE: LibraryFunction = {
  name: "Normalization_encode",
  params: [TEXT_BUFFER, TEXT_BUFFER, INT32],
  result: TEXT,
  callees: [TEXT_GET, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Normalization_encode(low: unknown, high: unknown, count: number) {
  let length = count | 0;
  let i = 0;
  while (i < count) {
    if ((Text_get(high, i) & 255) > 0) length = (length + 1) | 0;
    i = (i + 1) | 0;
  }
  const text = Text_new(length);
  let at = 0;
  i = 0;
  while (i < count) {
    const unit = Text_get(low, i) | 0;
    const plane = Text_get(high, i) & 255;
    i = (i + 1) | 0;
    if (plane > 0) {
      Text_set(text, at, ${0xd800} + ((plane - 1) << 6) + (unit >> 10));
      at = (at + 1) | 0;
      Text_set(text, at, ${0xdc00} + (unit & 1023));
    } else Text_set(text, at, unit);
    at = (at + 1) | 0;
  }
  return Text_of(length, 0, text);
}
`,
};

/** Whether the units from `start` to before `end` are known to be in a form: below its first change, or unified ideographs. */
export const IS_NORMALIZED: LibraryFunction = {
  name: "Normalization_isKnown",
  params: [TEXT_BUFFER, INT32, INT32, INT32],
  result: INT32,
  callees: [TEXT_GET],
  source: `
export function Normalization_isKnown(text: unknown, start: number, end: number, form: number): number {
  const limit = ${UNCHANGED_BELOW.map((below, form) => (form < UNCHANGED_BELOW.length - 1 ? `form === ${form} ? ${below} : ` : below)).join("")};
  let i = start | 0;
  while (i < end) {
    const unit = Text_get(text, i) | 0;
    if (unit >= limit && (unit < ${0x4e00} || unit > ${0x9fff})) return 0;
    i = (i + 1) | 0;
  }
  return 1;
}
`,
};

/** Decomposes the units into buffers of `size` places; answers the count of code points, -1 where they may not fit. */
const DECOMPOSE: LibraryFunction = {
  name: "Normalization_decompose",
  params: [TEXT_BUFFER, TEXT_BUFFER, INT32, TEXT_BUFFER, INT32, INT32, INT32],
  result: INT32,
  callees: [CANONICAL, CANONICAL_COMPATIBLE, TEXT_GET],
  source: `
export function Normalization_decompose(
  low: unknown, high: unknown, size: number, text: unknown, start: number, end: number, form: number
): number {
  let count = 0;
  let i = start | 0;
  while (i < end) {
    if (count + ${LONGEST} > size) return -1;
    let cp = Text_get(text, i) | 0;
    i = (i + 1) | 0;
    if ((cp & 64512) === ${0xd800} && i < end) {
      const trail = Text_get(text, i) | 0;
      if ((trail & 64512) === ${0xdc00}) {
        cp = (((cp - ${0xd800}) << 10) + (trail - ${0xdc00}) + 65536) | 0;
        i = (i + 1) | 0;
      }
    }
    count = (form >= 2
      ? Normalization_canonicalCompatible(low, high, count, cp)
      : Normalization_canonical(low, high, count, cp)) | 0;
  }
  return count;
}
`,
};

/** The units from `start` to before `end` in the form of a number (`NORMALIZATION_FORMS`). */
export const NORMALIZED: LibraryFunction = {
  name: "Normalization_text",
  params: [TEXT_BUFFER, INT32, INT32, INT32],
  result: TEXT,
  callees: [COMPOSE, DECOMPOSE, ENCODE, TEXT_NEW],
  source: `
export function Normalization_text(text: unknown, start: number, end: number, form: number) {
  // Room for three code points a unit, as Hangul needs; a text that needs more gets room for the most there can be.
  const size = ((end - start) * 3 + ${LONGEST}) | 0;
  const low = Text_new(size);
  const high = Text_new(size);
  const count = Normalization_decompose(low, high, size, text, start, end, form) | 0;
  if (count >= 0)
    return Normalization_encode(low, high, form & 1 ? count : Normalization_compose(low, high, count));
  const most = ((end - start) * ${LONGEST} + ${LONGEST}) | 0;
  const lows = Text_new(most);
  const highs = Text_new(most);
  const stored = Normalization_decompose(lows, highs, most, text, start, end, form) | 0;
  return Normalization_encode(lows, highs, form & 1 ? stored : Normalization_compose(lows, highs, stored));
}
`,
};
