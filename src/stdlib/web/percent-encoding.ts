// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) Percent encoding of the URL Standard (§1.3) and the form serialization (§5) over it. */

const HEX = "0123456789ABCDEF";

/** Whether an ASCII character of a set is escaped; the C0 controls, DEL and everything after it always are. */
export type EscapeSet = readonly boolean[];

const escaping = (characters: string, set?: EscapeSet): EscapeSet =>
  Array.from(
    { length: 128 },
    (_, code) => set?.[code] === true || code < 32 || code === 127 || characters.includes(String.fromCharCode(code)),
  );

export const CONTROLS = escaping("");
export const FRAGMENT = escaping(' "<>`');
export const QUERY = escaping(' "#<>');
export const SPECIAL_QUERY = escaping("'", QUERY);
export const PATH = escaping("?^`{}", QUERY);
export const USERINFO = escaping("/:;=@[\\]|", PATH);
const FORM = escaping("$&+,!'()~%", USERINFO);

const escaped = (byte: number): string => `%${HEX[byte >> 4]}${HEX[byte & 15]}`;

/** The UTF-8 bytes of a code point after ASCII, each escaped. */
function escapedCodePoint(code: number): string {
  if (code < 0x800) return escaped(0xc0 | (code >> 6)) + escaped(0x80 | (code & 63));
  if (code < 0x10000)
    return escaped(0xe0 | (code >> 12)) + escaped(0x80 | ((code >> 6) & 63)) + escaped(0x80 | (code & 63));
  return (
    escaped(0xf0 | (code >> 18)) +
    escaped(0x80 | ((code >> 12) & 63)) +
    escaped(0x80 | ((code >> 6) & 63)) +
    escaped(0x80 | (code & 63))
  );
}

/** `text`, well-formed, with the characters of `set` escaped. */
export function escapeText(text: string, set: EscapeSet): string {
  let result = "";
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 128 && !set[code]) continue;
    result += text.slice(start, index);
    if (code < 128) result += escaped(code);
    else {
      const point = text.codePointAt(index)!;
      if (point > 0xffff) index++;
      result += escapedCodePoint(point);
    }
    start = index + 1;
  }
  return start === 0 ? text : result + text.slice(start);
}

export const escapeForm = (text: string): string => escapeText(text, FORM).replaceAll("%20", "+");

const hexDigit = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48;
  const letter = code | 32;
  return letter >= 97 && letter <= 102 ? letter - 87 : -1;
};

/** The byte that the escape at `index` spells, -1 where there is none. */
function escapeAt(text: string, index: number): number {
  if (text.charCodeAt(index) !== 37 || index + 2 >= text.length) return -1;
  const high = hexDigit(text.charCodeAt(index + 1));
  const low = hexDigit(text.charCodeAt(index + 2));
  return high < 0 || low < 0 ? -1 : high * 16 + low;
}

/** The code point of the UTF-8 sequence that begins with `first`, and its length: U+FFFD for what is none. */
function decodeSequence(first: number, next: (offset: number) => number): { point: number; length: number } {
  const size =
    first >= 0xf0 && first < 0xf5 ? 4 : first >= 0xe0 && first < 0xf0 ? 3 : first >= 0xc2 && first < 0xe0 ? 2 : 0;
  let point = first & (0xff >> (size + 1));
  for (let offset = 1; offset < size; offset++) {
    const byte = next(offset);
    let low = 0x80;
    let high = 0xbf;
    if (offset === 1) {
      if (first === 0xe0) low = 0xa0;
      else if (first === 0xed) high = 0x9f;
      else if (first === 0xf0) low = 0x90;
      else if (first === 0xf4) high = 0x8f;
    }
    if (byte < low || byte > high) return { point: 0xfffd, length: offset };
    point = (point << 6) | (byte & 63);
  }
  return size === 0 ? { point: 0xfffd, length: 1 } : { point, length: size };
}

/** `text` with its escapes decoded as UTF-8. */
export function unescapeText(text: string): string {
  let result = "";
  let start = 0;
  let index = text.indexOf("%");
  while (index >= 0) {
    const first = escapeAt(text, index);
    if (first < 0) {
      index = text.indexOf("%", index + 1);
      continue;
    }
    const at = index;
    const { point, length } =
      first < 128 ? { point: first, length: 1 } : decodeSequence(first, (offset) => escapeAt(text, at + offset * 3));
    result += text.slice(start, index) + String.fromCodePoint(point);
    start = index + length * 3;
    index = text.indexOf("%", start);
  }
  return start === 0 ? text : result + text.slice(start);
}

export const unescapeForm = (text: string): string => unescapeText(text.replaceAll("+", " "));
