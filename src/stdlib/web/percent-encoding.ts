// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) Percent encoding of the URL Standard (§1.3) and the form serialization (§5) over it. */

import { utf8Bytes } from "../encoding/utf8.js";
import { utf8Text } from "./utf8-text.js";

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

/** `text`, well-formed, with the characters of `set` escaped. */
export function escapeText(text: string, set: EscapeSet): string {
  let result = "";
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const point = text.codePointAt(index)!;
    if (point < 128 && !set[point]) continue;
    result += text.slice(start, index);
    if (point < 128) result += escaped(point);
    else for (const byte of utf8Bytes(String.fromCodePoint(point))) result += escaped(byte);
    if (point > 0xffff) index++;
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

/** `text` with its escapes decoded as UTF-8. */
export function unescapeText(text: string): string {
  let result = "";
  let start = 0;
  for (let index = text.indexOf("%"); index >= 0; index = text.indexOf("%", index + 1)) {
    const bytes: number[] = [];
    const first = index;
    for (let byte = escapeAt(text, index); byte >= 0; byte = escapeAt(text, index)) {
      bytes.push(byte);
      index += 3;
    }
    if (bytes.length === 0) continue;
    result += text.slice(start, first) + utf8Text(bytes);
    start = index;
    // The loop goes on behind the character that is no escape.
    index--;
  }
  return start === 0 ? text : result + text.slice(start);
}

export const unescapeForm = (text: string): string => unescapeText(text.replaceAll("+", " "));
