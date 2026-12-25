// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9519 — where a character, a word and a sentence end: the rules of the Unicode Standard Annex 29. Each function takes
// the start of a segment and answers its end, so it needs nothing of the text in front of it. The names of the rules (GB,
// WB, SB) are those of the annex, the letters of the classes those of scripts/generate-intl-break-data.mjs.
import { positionOf } from "../shared/intrinsics.js";
import { GRAPHEME_CLASSES, SENTENCE_CLASSES, WORD_CLASSES } from "./break-data.js";
import { codePointAt } from "./intrinsics.js";

const ENTRY = 5;
const DIGITS = ENTRY - 1;

/** The first code point of the run that starts at `entry` of `table`. */
function runStart(table: string, entry: number): number {
  let value = 0;
  for (let index = entry * ENTRY; index < entry * ENTRY + DIGITS; index++) {
    const code = codePointAt(table, index);
    // The digits after 9 are the letters from `a`, whose code is 97.
    value = value * 36 + (code <= 57 ? code - 48 : code - 87);
  }
  return value;
}

/** The class of `point` in `table`. */
function classOf(table: string, point: number): string {
  let low = 0;
  let high = table.length / ENTRY;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (runStart(table, middle) <= point) low = middle;
    else high = middle;
  }
  return table[low * ENTRY + DIGITS]!;
}

/** The class of the character of `text` at `position`, or the empty text behind the end. */
function classAt(table: string, text: string, position: number): string {
  return position < text.length ? classOf(table, codePointAt(text, position)) : "";
}

/** The position behind the character at `position`. */
function behind(text: string, position: number): number {
  return position + (codePointAt(text, position) > 0xffff ? 2 : 1);
}

/** Whether `name`, a class, is one of `classes`. The empty text is none. */
function isOneOf(name: string, classes: string): boolean {
  return name !== "" && positionOf(classes, name, 0) >= 0;
}

/** The class of a syllable of Hangul: `H` with a last consonant, `h` without. */
function syllableClass(name: string, text: string, position: number): string {
  return name === "h" && (codePointAt(text, position) - 0xac00) % 28 !== 0 ? "H" : name;
}

function graphemeClassAt(text: string, position: number): string {
  return syllableClass(classAt(GRAPHEME_CLASSES, text, position), text, position);
}

/** GB6 to GB8: whether two parts of a syllable of Hangul stand together. */
function joinsSyllable(last: string, next: string): boolean {
  if (last === "l") return isOneOf(next, "lvhH");
  if (last === "v" || last === "h") return next === "v" || next === "t";
  return (last === "t" || last === "H") && next === "t";
}

/** The end of the grapheme cluster that starts at `start`. */
export function graphemeEnd(text: string, start: number): number {
  let last = graphemeClassAt(text, start);
  let position = behind(text, start);
  // GB3 to GB5.
  if (last === "R") return classAt(GRAPHEME_CLASSES, text, position) === "N" ? position + 1 : position;
  if (last === "N" || last === "C") return position;
  // What a joiner or a linker can join: `e` a pictograph, `i` a consonant, and `k` a consonant with a linker behind it. So a linker
  // at the start of a text joins nothing.
  let open = last === "k" ? "" : last;
  for (; position < text.length; position = behind(text, position)) {
    const next = graphemeClassAt(text, position);
    const joins =
      isOneOf(next, "xykzs") ||
      (last === "p" && !isOneOf(next, "RNC")) ||
      joinsSyllable(last, next) ||
      (open === "k" && next === "i") ||
      (open === "e" && last === "z" && next === "e") ||
      (open === "r" && last === "r" && next === "r");
    if (!joins) return position;
    if (isOneOf(next, "ier")) open = open === "r" ? "" : next;
    else if (open === "i" && next === "k") open = "k";
    // GB9c allows only the marks of Indic_Conjunct_Break between the consonants, GB11 any mark between the pictograph and the joiner.
    else if (next === "s" || (next === "x" && open !== "e")) open = "";
    last = next;
  }
  return position;
}

/** The marks and formats that WB4 and SB5 pass over. */
const PASSED = "xfz";

/** The class of the first character from `position` on that no rule passes over. */
function classPast(table: string, text: string, position: number): string {
  let past = position;
  while (isOneOf(classAt(table, text, past), PASSED)) past = behind(text, past);
  return classAt(table, text, past);
}

const LETTERS = "aAh";

/** WB5 to WB13b: whether `next` belongs to the word that ends with `before` and `last`. `after` answers the class behind `next`. */
function joinsWord(before: string, last: string, next: string, after: () => string): boolean {
  if (isOneOf(last, LETTERS)) {
    if (isOneOf(next, "aAh0_") || (last === "h" && next === "'")) return true;
    return isOneOf(next, ":.'") ? isOneOf(after(), LETTERS) : last === "h" && next === '"' && after() === "h";
  }
  if (last === "0") return isOneOf(next, "aAh0_") || (isOneOf(next, ",.'") && after() === "0");
  if (last === "k") return next === "k" || next === "_";
  if (last === "_") return isOneOf(next, "aAh0k_");
  if (isOneOf(before, LETTERS) && isOneOf(last, ":.'") && isOneOf(next, LETTERS)) return true;
  if (before === "h" && last === '"') return next === "h";
  return before === "0" && isOneOf(last, ",.'") && next === "0";
}

/** The end of the word, or of what stands between two words, that starts at `start`. */
export function wordEnd(text: string, start: number): number {
  let before = "";
  let last = classAt(WORD_CLASSES, text, start);
  // The class of the character in front of the position, also of one that WB4 passes over.
  let adjacent = last;
  let position = behind(text, start);
  // WB3 and WB3a.
  if (last === "R") return classAt(WORD_CLASSES, text, position) === "N" ? position + 1 : position;
  if (last === "N" || last === "C") return position;
  for (; position < text.length; position = behind(text, position)) {
    const next = classAt(WORD_CLASSES, text, position);
    if (isOneOf(next, PASSED)) {
      adjacent = next;
      continue;
    }
    const after = () => classPast(WORD_CLASSES, text, behind(text, position));
    const joins =
      (adjacent === "z" && isOneOf(next, "eA")) ||
      (adjacent === " " && next === " ") ||
      (last === "r" && next === "r" && before !== "r") ||
      joinsWord(before, last, next, after);
    if (!joins) return position;
    before = last;
    last = adjacent = next;
  }
  return position;
}

/** Whether a word of the language is in `text` between two breaks, and not only spaces or punctuation. */
export function hasWord(text: string, start: number, end: number): boolean {
  for (let position = start; position < end; position = behind(text, position)) {
    if (isOneOf(classAt(WORD_CLASSES, text, position), "aAhko0")) return true;
  }
  return false;
}

/** SB8: whether the sentence goes on with a lowercase letter, with nothing before it that starts or ends one. */
function goesOnInLowercase(text: string, start: number): boolean {
  let position = start;
  while (position < text.length && !isOneOf(classAt(SENTENCE_CLASSES, text, position), "oAaRNC.!"))
    position = behind(text, position);
  return classAt(SENTENCE_CLASSES, text, position) === "a";
}

/** The end of the sentence that starts at `start`. */
export function sentenceEnd(text: string, start: number): number {
  let before = "";
  let last = "";
  // `.` or `!` once the sentence may end, and what followed: nothing, `)` for closing marks, a space.
  let terminator = "";
  let trail = "";
  for (let position = start; position < text.length; position = behind(text, position)) {
    const next = classAt(SENTENCE_CLASSES, text, position);
    if (last === "R") return next === "N" ? position + 1 : position;
    if (last === "N" || last === "C") return position;
    if (next === "x" && position > start) continue;
    if (terminator !== "" && !isOneOf(next, "RNC ") && !(next === ")" && trail !== " ")) {
      const joins =
        isOneOf(next, ",.!") ||
        (terminator === "." &&
          ((trail === "" && (next === "0" || (next === "A" && isOneOf(before, "aA")))) ||
            goesOnInLowercase(text, position)));
      if (!joins) return position;
      terminator = "";
    }
    if (isOneOf(next, ".!")) {
      terminator = next;
      trail = "";
      before = last;
    } else if (terminator !== "") trail = next;
    last = next;
  }
  return text.length;
}
