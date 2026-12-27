// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3665 — compile-time finite Unicode string sets for RegExp `v` mode.
 *
 * A Unicode set can contain both one-code-point members and finite strings.
 * Keep the former in compact ranges (the existing CPCLASS representation) and
 * the latter in a keyed map. Set algebra is completed before the parser lowers
 * the result to existing CPCLASS/concat/alternation nodes; the Wasm VM does not
 * gain a second string-set engine.
 */
import { RegexUnsupportedError } from "./bytecode.js";
import { foldClassRangesUnicode } from "./casefold.js";
import { UNICODE_STRING_PROPERTY_DATA } from "./unicode-string-data.generated.js";
import { complementRanges } from "../shared/contracts/regexp-unicode-ranges.js";
import { enumerateClassRanges, parseStringDisjunction, type CpRanges } from "./unicode.js";

const MAX_CODE_POINT = 0x10ffff;
const PROPERTY_NAMES = [
  "Basic_Emoji",
  "Emoji_Keycap_Sequence",
  "RGI_Emoji",
  "RGI_Emoji_Flag_Sequence",
  "RGI_Emoji_Modifier_Sequence",
  "RGI_Emoji_Tag_Sequence",
  "RGI_Emoji_ZWJ_Sequence",
] as const;

export type UnicodeStringPropertyName = (typeof PROPERTY_NAMES)[number];

/** Invariant: `strings` contains only zero- or multi-code-point sequences.
 * One-code-point members are normalized into `ranges`. */
export interface UnicodeStringSet {
  ranges: CpRanges;
  strings: Map<string, readonly number[]>;
}

const propertyNameSet = new Set<string>(PROPERTY_NAMES);
const propertyCache = new Map<UnicodeStringPropertyName, UnicodeStringSet>();

function sequenceKey(sequence: readonly number[]): string {
  return sequence.join(",");
}

function singletonRanges(codePoints: number[]): CpRanges {
  codePoints.sort((left, right) => left - right);
  const ranges: CpRanges = [];
  for (const cp of codePoints) {
    const last = ranges[ranges.length - 1];
    if (last !== undefined && cp <= last[1] + 1) last[1] = Math.max(last[1], cp);
    else ranges.push([cp, cp]);
  }
  return ranges;
}

function fromSequences(sequences: Iterable<readonly number[]>): UnicodeStringSet {
  const singles: number[] = [];
  const strings = new Map<string, readonly number[]>();
  for (const sequence of sequences) {
    if (sequence.length === 1) singles.push(sequence[0]!);
    else strings.set(sequenceKey(sequence), sequence);
  }
  return { ranges: singletonRanges(singles), strings };
}

function unionRanges(left: CpRanges, right: CpRanges): CpRanges {
  const sorted = [...left, ...right].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const result: CpRanges = [];
  for (const [lo, hi] of sorted) {
    const last = result[result.length - 1];
    if (last !== undefined && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else result.push([lo, hi]);
  }
  return result;
}

function intersectRanges(left: CpRanges, right: CpRanges): CpRanges {
  const result: CpRanges = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const [leftLo, leftHi] = left[leftIndex]!;
    const [rightLo, rightHi] = right[rightIndex]!;
    const lo = Math.max(leftLo, rightLo);
    const hi = Math.min(leftHi, rightHi);
    if (lo <= hi) result.push([lo, hi]);
    if (leftHi < rightHi) leftIndex++;
    else rightIndex++;
  }
  return result;
}

function subtractRanges(left: CpRanges, right: CpRanges): CpRanges {
  const result: CpRanges = [];
  let rightIndex = 0;
  for (const [leftLo, leftHi] of left) {
    let cursor = leftLo;
    while (rightIndex < right.length && right[rightIndex]![1] < cursor) rightIndex++;
    let scan = rightIndex;
    while (scan < right.length && right[scan]![0] <= leftHi) {
      const [rightLo, rightHi] = right[scan]!;
      if (rightLo > cursor) result.push([cursor, Math.min(leftHi, rightLo - 1)]);
      cursor = Math.max(cursor, rightHi + 1);
      if (cursor > leftHi) break;
      scan++;
    }
    if (cursor <= leftHi) result.push([cursor, leftHi]);
  }
  return result;
}

function union(left: UnicodeStringSet, right: UnicodeStringSet): UnicodeStringSet {
  return {
    ranges: unionRanges(left.ranges, right.ranges),
    strings: new Map([...left.strings, ...right.strings]),
  };
}

function intersect(left: UnicodeStringSet, right: UnicodeStringSet): UnicodeStringSet {
  const strings = new Map<string, readonly number[]>();
  for (const [key, sequence] of left.strings) {
    if (right.strings.has(key)) strings.set(key, sequence);
  }
  return { ranges: intersectRanges(left.ranges, right.ranges), strings };
}

function subtract(left: UnicodeStringSet, right: UnicodeStringSet): UnicodeStringSet {
  const strings = new Map(left.strings);
  for (const key of right.strings.keys()) strings.delete(key);
  return { ranges: subtractRanges(left.ranges, right.ranges), strings };
}

function decodeProperty(name: Exclude<UnicodeStringPropertyName, "RGI_Emoji">): UnicodeStringSet {
  const encoded = UNICODE_STRING_PROPERTY_DATA[name];
  const sequences = encoded.split(",").map((item) => item.split(".").map((cp) => Number.parseInt(cp, 36)));
  return fromSequences(sequences);
}

export function isUnicodeStringPropertyName(name: string): name is UnicodeStringPropertyName {
  return propertyNameSet.has(name);
}

/** Decode one Unicode 17 property lazily. RGI_Emoji is the normative union of
 * the six generated source properties and is not duplicated in the table. */
export function unicodeStringProperty(name: UnicodeStringPropertyName): UnicodeStringSet {
  const cached = propertyCache.get(name);
  if (cached !== undefined) return cached;
  let value: UnicodeStringSet;
  if (name === "RGI_Emoji") {
    value = PROPERTY_NAMES.filter((part) => part !== "RGI_Emoji")
      .map((part) => unicodeStringProperty(part))
      .reduce(union);
  } else {
    value = decodeProperty(name);
  }
  propertyCache.set(name, value);
  return value;
}

/** Resolve an exact positive property escape, or null for a code-point
 * property. Negative properties of strings are host SyntaxErrors. */
function unicodeStringPropertyEscape(source: string): UnicodeStringSet | null {
  const match = /^\\p\{([^}]+)\}$/.exec(source);
  if (match === null || !isUnicodeStringPropertyName(match[1]!)) return null;
  return unicodeStringProperty(match[1]!);
}

function findClosingBrace(source: string, start: number): number {
  for (let index = start; index < source.length; index++) {
    if (source[index] !== "\\") {
      if (source[index] === "}") return index;
      continue;
    }
    if (source[index + 1] === "u" && source[index + 2] === "{") {
      index += 3;
      while (index < source.length && source[index] !== "}") index++;
    } else {
      index++;
    }
  }
  throw new RegexUnsupportedError("unterminated \\q{…} string disjunction");
}

function findClosingClass(source: string, start: number): number {
  let depth = 1;
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === "\\") {
      if (source[index + 1] === "q" && source[index + 2] === "{") {
        index = findClosingBrace(source, index + 3);
      } else {
        index++;
      }
      continue;
    }
    if (source[index] === "[") depth++;
    else if (source[index] === "]" && --depth === 0) return index;
  }
  throw new RegexUnsupportedError("unterminated nested v-mode class");
}

function splitTopLevel(source: string, operator: "&&" | "--"): string[] | null {
  const parts: string[] = [];
  let start = 0;
  let found = false;
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\\") {
      if (source[index + 1] === "q" && source[index + 2] === "{") {
        index = findClosingBrace(source, index + 3);
      } else if ((source[index + 1] === "p" || source[index + 1] === "P") && source[index + 2] === "{") {
        index = source.indexOf("}", index + 3);
        if (index < 0) throw new RegexUnsupportedError("unterminated Unicode property escape");
      } else {
        index++;
      }
      continue;
    }
    if (source[index] === "[") {
      index = findClosingClass(source, index);
      continue;
    }
    if (source.startsWith(operator, index)) {
      parts.push(source.slice(start, index));
      start = index + operator.length;
      index++;
      found = true;
    }
  }
  if (!found) return null;
  parts.push(source.slice(start));
  return parts;
}

const codePointsOnly = (ranges: CpRanges): UnicodeStringSet => ({ ranges, strings: new Map() });

/**
 * MaybeSimpleCaseFolding (§22.2.2.8): under `i` a set stands for all that folds as a member does. The ranges hold every
 * such character, a string the least one for each of its characters, so the operators compare foldings.
 */
function caseFolded(set: UnicodeStringSet, ignoreCase: boolean): UnicodeStringSet {
  if (!ignoreCase) return set;
  const least = (cp: number): number => foldClassRangesUnicode([[cp, cp]])[0]![0];
  const { strings } = fromSequences([...set.strings.values()].map((sequence) => sequence.map(least)));
  return { ranges: foldClassRangesUnicode(set.ranges), strings };
}

/** An escape for a set of characters: a property, or one of `\d`, `\s` and `\w`; a capital letter for its complement. */
const SET_ESCAPE = /\\(?:([dsw])|([DSW])|(p)\{[^}]*\}|(P)\{[^}]*\})/y;

/** The set of an escape. Its complement is that of the folded set, which the host gets wrong for `P`. */
function escapedSet(source: string, ignoreCase: boolean): UnicodeStringSet {
  const letter = source[1]!;
  const positive = `\\${letter.toLowerCase()}${source.slice(2)}`;
  const set = caseFolded(
    unicodeStringPropertyEscape(source) ?? codePointsOnly(enumerateClassRanges(positive, "v")),
    ignoreCase,
  );
  return letter === positive[1] ? set : codePointsOnly(complementRanges(set.ranges, MAX_CODE_POINT));
}

function evalUnionBody(source: string, ignoreCase: boolean): UnicodeStringSet {
  const parts: UnicodeStringSet[] = [];
  let ordinary = "";
  const flushOrdinary = (): void => {
    if (ordinary !== "") parts.push(caseFolded(codePointsOnly(enumerateClassRanges(`[${ordinary}]`, "v")), ignoreCase));
    ordinary = "";
  };
  const operand = (end: number, set: UnicodeStringSet): number => {
    flushOrdinary();
    parts.push(set);
    return end;
  };

  for (let index = 0; index < source.length; ) {
    SET_ESCAPE.lastIndex = index;
    const setEscape = SET_ESCAPE.exec(source)?.[0];
    if (source[index] === "[") {
      const end = findClosingClass(source, index) + 1;
      index = operand(end, evaluateClassSet(source.slice(index, end), ignoreCase));
    } else if (source.startsWith("\\q{", index)) {
      const end = findClosingBrace(source, index + 3);
      const strings = fromSequences(parseStringDisjunction(source.slice(index + 3, end)));
      index = operand(end + 1, caseFolded(strings, ignoreCase));
    } else if (setEscape !== undefined) {
      index = operand(index + setEscape.length, escapedSet(setEscape, ignoreCase));
    } else {
      const length = source[index] === "\\" || source.codePointAt(index)! > 0xffff ? 2 : 1;
      ordinary += source.slice(index, index + length);
      index += length;
    }
  }
  flushOrdinary();
  return parts.reduce(union, codePointsOnly([]));
}

/**
 * Evaluate a full `[…]` v-mode class, or a set escape alone (§22.2.2.9 CompileToCharSet). Operators are found only at
 * the current nesting level; nested classes are recursively evaluated.
 */
export function evaluateClassSet(source: string, ignoreCase: boolean): UnicodeStringSet {
  if (!source.startsWith("[")) return escapedSet(source, ignoreCase);
  if (!source.endsWith("]")) {
    throw new RegexUnsupportedError(`expected a complete v-mode class, got ${JSON.stringify(source)}`);
  }
  const negated = source[1] === "^";
  const body = source.slice(negated ? 2 : 1, -1);
  const operands = (parts: string[]): UnicodeStringSet[] => parts.map((part) => evalUnionBody(part, ignoreCase));
  const intersections = splitTopLevel(body, "&&");
  const differences = intersections === null ? splitTopLevel(body, "--") : null;
  const set =
    intersections !== null
      ? operands(intersections).reduce(intersect)
      : differences !== null
        ? operands(differences).reduce(subtract)
        : evalUnionBody(body, ignoreCase);
  if (!negated) return set;
  if (set.strings.size > 0) throw new RegexUnsupportedError("negated v-mode class may not contain strings");
  return codePointsOnly(complementRanges(set.ranges, MAX_CODE_POINT));
}
