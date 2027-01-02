// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The lexer and the unicode-escape codecs agree on escape boundaries. */
import { characterByName } from "./unicode.js";

const SHORT: Readonly<Record<string, string>> = {
  "\n": "",
  "\\": "\\",
  "'": "'",
  '"': '"',
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};
const ENCODE: Readonly<Record<string, string>> = { "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
export function escapedCode(code: number): string {
  const size = code < 256 ? 2 : code < 65536 ? 4 : 8;
  return (size === 2 ? "\\x" : size === 4 ? "\\u" : "\\U") + code.toString(16).padStart(size, "0");
}
export function encodeEscapes(text: string, raw: boolean): string {
  return text.replace(
    raw ? /[\u0100-\u{10ffff}]/gu : /[^\x20-\x7e]|\\/gu,
    (c) => ENCODE[c] ?? escapedCode(c.codePointAt(0)!),
  );
}

type Failure = (start: number, end: number, reason: string) => string;
type Mode = "text" | "bytes" | "raw";
export function decodeEscapes(
  data: string,
  mode: Mode,
  final: boolean,
  fail: Failure,
  invalid?: (code: number) => void,
): [string, number] {
  let result = "",
    i = 0;
  const raw = mode === "raw",
    bytes = mode === "bytes";
  while (i < data.length) {
    const start = data.indexOf("\\", i);
    if (start === -1) return [result + data.slice(i), data.length];
    result += data.slice(i, start);
    i = start + 1;
    if (i === data.length) {
      if (!final) return [result, start];
      result += raw ? "\\" : fail(start, i, "\\ at end of string");
      break;
    }
    const mark = data[i++]!;
    if (raw && mark !== "u" && mark !== "U") {
      result += "\\" + mark;
      continue;
    }
    if (mark === "x" || (!bytes && (mark === "u" || mark === "U"))) {
      const size = mark === "x" ? 2 : mark === "u" ? 4 : 8;
      const end = i + size;
      while (i < end && i < data.length && /[0-9a-fA-F]/.test(data[i]!)) i++;
      if (i !== end) {
        if (i === data.length && !final) return [result, start];
        result += fail(start, i, "truncated \\" + mark + "X".repeat(size) + " escape");
        continue;
      }
      const code = Number.parseInt(data.slice(start + 2, i), 16);
      result +=
        code > 0x10ffff
          ? fail(start, i, raw ? "\\Uxxxxxxxx out of range" : "illegal Unicode character")
          : String.fromCodePoint(code);
    } else if (!bytes && mark === "N") {
      const open = data[i] === "{";
      const end = open ? data.indexOf("}", ++i) : -1;
      if (end <= i) {
        if (open && end === -1) i = data.length;
        if (!final && i === data.length) return [result, start];
        result += fail(start, i, "malformed \\N character escape");
      } else {
        const name = data.slice(i, end);
        i = end + 1;
        result += characterByName(name) ?? fail(start, i, "unknown Unicode character name");
      }
    } else if (/[0-7]/.test(mark)) {
      while (i < start + 4 && i < data.length && /[0-7]/.test(data[i]!)) i++;
      const code = Number.parseInt(data.slice(start + 1, i), 8);
      if (code > 255) invalid?.(code);
      result += String.fromCharCode(bytes ? code & 255 : code);
    } else {
      if (SHORT[mark] === undefined) invalid?.(mark.charCodeAt(0));
      result += SHORT[mark] ?? "\\" + mark;
    }
  }
  return [result, i];
}
