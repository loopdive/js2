// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The values of the literals of C. */
import { refuse } from "./diagnostics.js";
import type { NumberExpression } from "./syntax.js";
import type { Token } from "./tokens.js";
import {
  DOUBLE,
  FLOAT,
  INT,
  type IntegerType,
  LONG,
  LONG_LONG,
  UNSIGNED,
  UNSIGNED_LONG,
  UNSIGNED_LONG_LONG,
} from "./types.js";

const ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};
const INTEGER = /^(0[xX][\da-fA-F]+|0[bB][01]+|\d+)([uU]?)([lL]{0,2})([uU]?)$/;
const FLOATING = /^(\d*\.?\d*(?:[eE][+-]?\d+)?)([fFlL]?)$/;

export function numberOf(token: Token): NumberExpression {
  const { text, position } = token;
  const whole = INTEGER.exec(text);
  if (whole) {
    const [, digits, before, long, after] = whole as unknown as readonly string[];
    const isOctal = /^0\d/.test(digits!);
    const value = BigInt(isOctal ? `0o${digits!.slice(1)}` : digits!);
    const isUnsigned = Boolean(before || after);
    const type = integerType(value, isUnsigned, long!.length, isUnsigned || /^0./.test(digits!));
    if (!type) refuse(`${text} has more than 64 bits`, token);
    return { kind: "number", type, value, position };
  }
  const [, digits, suffix] = FLOATING.exec(text) ?? [];
  if (!digits || digits === ".") refuse(`the number ${text} is not supported`, token);
  const isFloat = suffix === "f" || suffix === "F";
  const value = Number(digits);
  return { kind: "number", type: isFloat ? FLOAT : DOUBLE, value: isFloat ? Math.fround(value) : value, position };
}

/** The first type that has the value: a decimal number without `u` only becomes a signed one. */
function integerType(
  value: bigint,
  isUnsigned: boolean,
  longs: number,
  mayBeUnsigned: boolean,
): IntegerType | undefined {
  const pairs = [
    [INT, UNSIGNED],
    [LONG, UNSIGNED_LONG],
    [LONG_LONG, UNSIGNED_LONG_LONG],
  ] as const;
  for (const [signed, unsigned] of pairs.slice(longs)) {
    const bits = BigInt(signed.size * 8);
    if (!isUnsigned && value < 1n << (bits - 1n)) return signed;
    if (mayBeUnsigned && value < 1n << bits) return unsigned;
  }
  return undefined;
}

export function characterOf(token: Token): NumberExpression {
  const bytes = bytesOf(token);
  if (bytes.length !== 1) refuse(`${token.text} is not one character`, token);
  return { kind: "number", type: INT, value: BigInt(new Int8Array(bytes)[0]!), position: token.position };
}

/** The bytes of a string or a character without the quotes, in UTF-8. */
export function bytesOf(token: Token): number[] {
  const bytes: number[] = [];
  const parts = token.text.slice(1, -1).matchAll(/\\(?:x([\da-fA-F]+)|([0-7]{1,3})|([\s\S]))|[^\\]+/g);
  for (const [text, hexadecimal, octal, letter] of parts) {
    if (hexadecimal) bytes.push(parseInt(hexadecimal, 16) & 0xff);
    else if (octal) bytes.push(parseInt(octal, 8) & 0xff);
    else bytes.push(...new TextEncoder().encode(letter === undefined ? text : (ESCAPES[letter] ?? letter)));
  }
  return bytes;
}
