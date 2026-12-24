// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) Strings and property names as node's console writes them inside an object. */

const REPLACED = ["\\b", "\\t", "\\n", "\\x0B", "\\f", "\\r"];
/** The two hexadecimal digits of `byte`. */
const HEX_DIGITS = "0123456789abcdef";
export const byteText = (byte: number): string => HEX_DIGITS.charAt(byte >> 4) + HEX_DIGITS.charAt(byte & 15);
const escaped = (code: number): string =>
  code === 92 ? "\\\\" : code >= 8 && code <= 13 ? REPLACED[code - 8] : `\\x${byteText(code).toUpperCase()}`;
const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** `text` with the control characters, backslashes and lone surrogates written as escapes, and `quote` too. */
export function escapeText(text: string, quote: number): string {
  let result = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    let written: string | undefined;
    if (code === quote) written = `\\${text[i]}`;
    else if (code < 32 || code === 92 || (code > 126 && code < 160)) written = escaped(code);
    else if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(i + 1))) i++;
    else if (isHighSurrogate(code) || isLowSurrogate(code))
      written = `\\u${byteText(code >> 8)}${byteText(code & 255)}`;
    if (written === undefined) continue;
    result += text.slice(start, i) + written;
    start = i + 1;
  }
  return result + text.slice(start);
}

/** In single quotes, or in the first of `"` and a backtick that saves an escape. */
export function quoteText(text: string): string {
  let quote = "'";
  if (text.includes("'")) {
    if (!text.includes('"')) quote = '"';
    else if (!text.includes("`") && !text.includes("${")) quote = "`";
  }
  return quote + escapeText(text, quote === "'" ? 39 : -1) + quote;
}

/** Whether `key` stands in an object without quotes. */
export function isPlainName(key: string): boolean {
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    const letter = (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 95;
    if (!letter && !(i > 0 && code >= 48 && code <= 57)) return false;
  }
  return key !== "";
}

const isWide = (code: number): boolean =>
  code >= 0x1100 &&
  (code <= 0x115f ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0x3247 && code !== 0x303f) ||
    (code >= 0x3250 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0xa4c6) ||
    (code >= 0xa960 && code <= 0xa97c) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6b) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd));
const hasNoWidth = (code: number): boolean =>
  code <= 0x1f ||
  (code >= 0x7f && code <= 0x9f) ||
  (code >= 0x300 && code <= 0x36f) ||
  (code >= 0x200b && code <= 0x200f) ||
  (code >= 0x20d0 && code <= 0x20ff) ||
  (code >= 0xfe00 && code <= 0xfe0f) ||
  (code >= 0xfe20 && code <= 0xfe2f);

/** The columns a terminal needs for `text`. */
export function textWidth(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i)!;
    if (code > 0xffff) i++;
    if (!hasNoWidth(code)) width += isWide(code) ? 2 : 1;
  }
  return width;
}

/** `more(2, "item")` is "... 2 more items". */
export const more = (count: number, what: string): string => `... ${count} more ${what}${count > 1 ? "s" : ""}`;
