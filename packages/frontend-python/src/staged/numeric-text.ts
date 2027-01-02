// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Decimal rendering shared by real and complex values at translation time. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { binary64 } from "./arithmetic.js";
import { raise } from "./errors.js";
import type { Complex } from "./values.js";

/** The shortest text that reads as the same float, as Python writes it. */
export function floatText(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (Object.is(value, -0)) return "-0.0";
  const [digits, exponent] = value.toExponential().split("e") as [string, string];
  const power = Number(exponent);
  if (power < -4 || power >= 16) return `${digits}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  const plain = /e/.test(String(value))
    ? value.toFixed(-power + digits.replace(/[-.]/g, "").length - 1)
    : String(value);
  return plain.includes(".") ? plain : `${plain}.0`;
}

/** Round the exact binary fraction once, including exact decimal halfway cases. */
function digits(n: number, places: number): string {
  if (!n) return "0";
  const [mantissa, shift] = binary64(n);
  const numerator = (mantissa << BigInt(Math.max(0, shift))) * 10n ** BigInt(Math.max(0, places));
  const denominator = (1n << BigInt(Math.max(0, -shift))) * 10n ** BigInt(Math.max(0, -places));
  const whole = numerator / denominator;
  const twice = (numerator % denominator) * 2n;
  return String(whole + BigInt(twice > denominator || (twice === denominator && whole % 2n === 1n)));
}

function point(raw: string, places: number, alternate: boolean) {
  if (places <= 0) return raw + "0".repeat(-places) + (alternate ? "." : "");
  const padded = raw.padStart(places + 1, "0");
  return padded.slice(0, -places) + "." + padded.slice(-places);
}

function magnitude(n: number, kind: string, precision: number, alternate: boolean): string {
  if (!Number.isFinite(n)) return floatText(n);
  if (kind === "f") return point(digits(n, precision), precision, alternate);
  let exponent = Number(n.toExponential().split("e")[1]);
  const count = kind === "e" ? precision + 1 : Math.max(1, precision);
  let raw = digits(n, count - exponent - 1).padStart(count, "0");
  if (raw.length > count) {
    exponent++;
    raw = raw.slice(0, count);
  }
  const scientific = kind === "e" || exponent < -4 || exponent >= count;
  let body = point(raw, count - 1 - (scientific ? 0 : exponent), alternate);
  if (kind !== "e" && !alternate && body.includes(".")) body = body.replace(/0+$/, "").replace(/\.$/, "");
  if (scientific) body += "e" + (exponent < 0 ? "-" : "+") + String(Math.abs(exponent)).padStart(2, "0");
  return body;
}

export function numericText(n: number, type: string, precision: number, alternate = false): string {
  const result = magnitude(Math.abs(n), type.toLowerCase(), precision, alternate);
  return (n < 0 || Object.is(n, -0) ? "-" : "") + (type === type.toUpperCase() ? result.toUpperCase() : result);
}
export const fixed = (n: number, precision: number) => numericText(n, "f", precision);

export function aligned(text: string, width: number, fill: string, side: string): string {
  if (side === "<") return text.padEnd(width, fill);
  if (side === ">") return text.padStart(width, fill);
  const before = Math.floor(Math.max(0, width - text.length) / 2);
  return (fill.repeat(before) + text).padEnd(width, fill);
}

/** Group from the right, with separators counted towards the field width.
 * If a pad digit starts a new group the result can exceed the requested width. */
function groupedDigits(digits: string, separator: string, step: number, width: number): string {
  const minimum = separator && width ? width - Math.floor((width - 1) / (step + 1)) : width;
  const padded = digits.padStart(minimum, "0");
  if (!separator || padded.length <= step) return padded;
  const groups = [];
  let end = padded.length;
  for (; end > step; end -= step) groups.push(padded.slice(end - step, end));
  groups.push(padded.slice(0, end));
  return groups.reverse().join(separator);
}

/** Keep all integer digits, including when a prefix or sign precedes the padding. */
export function decimalDigits(n: bigint, limit: number, at: Node): string {
  const size = n < 0n ? -n : n;
  // Avoid allocating an unbounded decimal representation just to reject it.
  if (limit && size >> BigInt(Math.floor(limit * Math.log2(10))) !== 0n && size >= 10n ** BigInt(limit))
    return raise(
      "ValueError",
      "Exceeds the limit (" +
        limit +
        " digits) for integer string conversion; use sys.set_int_max_str_digits() to increase the limit",
      at,
    );
  return n.toString();
}

export function integerText(n: bigint, spec: string, at: Node, limit: number): string | undefined {
  const match = /^(?:(.)?([<>^=]))?([+ -])?(#)?(0)?(\d+)?([,_])?([bdoxX])?$/.exec(spec);
  if (!match) return undefined;
  const [, fill, align, sign, alternate, zero, width, sep = "", type = "d"] = match;
  const size = Number(width ?? 0);
  if (size > 1000000) return refuse("numeric format is too large", at);
  if (type !== "d" && sep === ",") return raise("ValueError", "Cannot specify ',' with '" + type + "'.", at);
  const base = type === "b" ? 2 : type === "o" ? 8 : type === "d" ? 10 : 16;
  const prefix =
    (n < 0n ? "-" : sign === "+" || sign === " " ? sign : "") + (alternate && base !== 10 ? "0" + type : "");
  const pad = fill ?? (zero ? "0" : " ");
  const side = align ?? (zero ? "=" : ">");
  const widthAfterPrefix = Math.max(0, size - prefix.length);
  const sizeAbs = n < 0n ? -n : n;
  const digits = base === 10 ? decimalDigits(sizeAbs, limit, at) : sizeAbs.toString(base);
  const grouped = groupedDigits(
    type === "X" ? digits.toUpperCase() : digits,
    sep,
    base === 10 ? 3 : 4,
    side === "=" && pad === "0" ? widthAfterPrefix : 0,
  );
  return side === "=" ? prefix + grouped.padStart(widthAfterPrefix, pad) : aligned(prefix + grouped, size, pad, side);
}

export function complexText(z: Complex, spec: string, at: Node): string {
  const match = /^(?:(.)?([<>^=]))?([+ -])?(z)?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([a-zA-Z%])?$/.exec(spec);
  if (!match) return raise("ValueError", "Invalid format specifier '" + spec + "' for object of type 'complex'", at);
  const [, fill = " ", side = ">", sign, normalize, alternate, zero, width, sep, precision, type] = match;
  if (zero || fill === "0") return raise("ValueError", "Zero padding is not allowed in complex format specifier", at);
  if (side === "=") return raise("ValueError", "'=' alignment flag is not allowed in complex format specifier", at);
  if (type && !"eEfFgGn".includes(type))
    return raise("ValueError", "Unknown format code '" + type + "' for object of type 'complex'", at);
  if (Number(precision) > 1000 || Number(width) > 1000000) return refuse("complex format is too large", at);
  const component = (v: number, plus: string) => {
    const shortest = !type && precision === undefined;
    let body = shortest
      ? floatText(v).replace(/\.0$/, alternate ? "." : "")
      : numericText(v, !type || type === "n" ? "g" : type, Number(precision ?? 6), !!alternate);
    if (normalize && /^-0(?:\.0*)?(?:[eE][+-]\d+)?$/.test(body)) body = body.slice(1);
    if (sep) body = body.replace(/^-?\d+/, (s) => s.replace(/\B(?=(\d{3})+$)/g, sep));
    return body.startsWith("-") ? body : plus + body;
  };
  const prefix = sign === "+" || sign === " " ? sign : "";
  let text: string;
  if (!type && Object.is(z.real, 0)) text = component(z.imag, prefix) + "j";
  else {
    text = component(z.real, prefix) + component(z.imag, "+") + "j";
    if (!type) text = "(" + text + ")";
  }
  return aligned(text, Number(width ?? 0), fill, side);
}
