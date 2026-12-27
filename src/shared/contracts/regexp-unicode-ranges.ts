// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Inclusive code-point ranges, sorted and coalesced. */
export type CpRanges = Array<[number, number]>;

/** The ranges of `0..max` outside `ranges`. */
export function complementRanges(ranges: readonly (readonly [lo: number, hi: number])[], max: number): CpRanges {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: CpRanges = [];
  let next = 0;
  for (const [lo, hi] of sorted) {
    if (lo > next) out.push([next, lo - 1]);
    next = Math.max(next, hi + 1);
  }
  if (next <= max) out.push([next, max]);
  return out;
}

/** One string containing every non-surrogate code point (U+0000…U+10FFFF),
 *  concatenated in order. Adjacent entries can never combine into surrogate
 *  pairs (no lone surrogates present), so a `g`-mode scan visits each code
 *  point exactly once. ~2.2M code units; built lazily, once per process. */
let allCodePointsString: string | null = null;

function getAllCodePointsString(): string {
  if (allCodePointsString !== null) return allCodePointsString;
  const chunks: string[] = [];
  let chunk: number[] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue; // lone surrogates probed separately
    chunk.push(cp);
    if (chunk.length === 4096) {
      chunks.push(String.fromCodePoint(...chunk));
      chunk = [];
    }
  }
  if (chunk.length > 0) chunks.push(String.fromCodePoint(...chunk));
  allCodePointsString = chunks.join("");
  return allCodePointsString;
}

/** Enumeration cache: `source \0 flags` → ranges. Property escapes and
 *  common classes repeat heavily across a compile. */
const enumCache = new Map<string, CpRanges>();

/** Coalesce a sorted code-point list into inclusive ranges. */
function toRanges(sorted: number[]): CpRanges {
  const out: CpRanges = [];
  for (const cp of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && cp === last[1] + 1) last[1] = cp;
    else out.push([cp, cp]);
  }
  return out;
}

/**
 * Enumerate the exact code-point membership of a class-like atom under the
 * given flag string (must include `u` or `v`; may include `i`). `source` is
 * the literal pattern text of the atom: `[...]` (negation included), a
 * `\p{…}`/`\P{…}` escape, or a single (escaped) character.
 *
 * Throws the caller's refusal when the host rejects the source (the
 * caller's host-oracle pass should have caught genuinely invalid patterns
 * already) or when the atom can match strings (`\q{…}`).
 */
export function hostUnicodeClassRanges(
  source: string,
  flagStr: string,
  unsupported: (reason: string) => Error,
): CpRanges {
  const key = `${source}\0${flagStr}`;
  const cached = enumCache.get(key);
  if (cached !== undefined) return cached;

  if (source.includes("\\q{")) {
    throw unsupported("\\q{…} string disjunction — matches strings, not code points");
  }

  let scanRe: RegExp;
  let probeRe: RegExp;
  try {
    scanRe = new RegExp(source, `g${flagStr}`);
    probeRe = new RegExp(`^(?:${source})$`, flagStr);
  } catch (e) {
    throw unsupported(`host rejected class source ${JSON.stringify(source)}: ${(e as Error).message}`);
  }

  const matched: number[] = [];
  const big = getAllCodePointsString();
  for (const m of big.matchAll(scanRe)) {
    const cp = m[0].codePointAt(0)!;
    if (m[0].length !== (cp > 0xffff ? 2 : 1)) {
      // A class atom must match exactly one code point per match; anything
      // longer means v-mode string semantics leaked through — fail loud.
      throw unsupported(`class source ${JSON.stringify(source)} matched a multi-code-point string`);
    }
    matched.push(cp);
  }
  // Lone surrogates can't live in the scan string — probe the 2048 directly.
  for (let cp = 0xd800; cp <= 0xdfff; cp++) {
    if (probeRe.test(String.fromCharCode(cp))) matched.push(cp);
  }
  matched.sort((a, b) => a - b);
  const ranges = toRanges(matched);
  enumCache.set(key, ranges);
  return ranges;
}

const generalCategoryTables = new WeakMap<readonly string[], readonly number[]>();
/** The General_Category partition as `start << 5 | category`, sorted. Each code point is in one of `categories`. */
export function generalCategorySpans(categories: readonly string[]): readonly number[] {
  const prior = generalCategoryTables.get(categories);
  if (prior !== undefined) return prior;
  // One pass over all categories: a scan per category costs about ten times as much.
  const runs = new RegExp(categories.map((short) => `(\\p{${short}}+)`).join("|"), "gu");
  const packed: number[] = [];
  for (const [run, ...groups] of getAllCodePointsString().matchAll(runs))
    packed.push((run.codePointAt(0)! << 5) | groups.findIndex((group) => group !== undefined));
  // The scanned string has no lone surrogates. They are one category, unlike their neighbours U+D7FF and U+E000.
  packed.push((0xd800 << 5) | categories.findIndex((short) => new RegExp(`\\p{${short}}`, "u").test("\ud800")));
  packed.sort((a, b) => a - b);
  generalCategoryTables.set(categories, packed);
  return packed;
}

/** A property a RegExp names in `\p{…}`: the spellings of it and its members as `lo, hi, lo, hi, …`. */
export interface UnicodeProperty {
  readonly names: readonly string[];
  readonly bounds: readonly number[];
}
/** The names that `texts` spell in a `\p{…}` or `\P{…}`, whether or not they are properties. */
export function spelledPropertyNames(texts: Iterable<string>): ReadonlySet<string> {
  const names = new Set<string>();
  for (const text of texts) for (const [, name] of text.matchAll(/\\[pP]\{([\w=]+)\}/g)) names.add(name!);
  return names;
}
/** The properties `texts` spell in a `\p{…}` or `\P{…}`, but for the names `known` answers. Aliases share a row. */
export function spelledUnicodeProperties(
  texts: Iterable<string>,
  known: (name: string) => boolean,
): readonly UnicodeProperty[] {
  const rows = new Map<string, { names: string[]; bounds: readonly number[] }>();
  for (const name of spelledPropertyNames(texts)) {
    if (known(name) || !namesProperty(name)) continue;
    const bounds = hostUnicodeClassRanges(`\\p{${name}}`, "u", (reason) => new RangeError(reason)).flat();
    const row = rows.get(bounds.join());
    if (row) row.names.push(name);
    else rows.set(bounds.join(), { names: [name], bounds });
  }
  return [...rows.values()];
}
function namesProperty(name: string): boolean {
  try {
    new RegExp(`\\p{${name}}`, "u");
    return true;
  } catch {
    return false; // No property of code points: a pattern that spells it is refused.
  }
}
