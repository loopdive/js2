// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The _codecs primitives used by CPython's UTF-16 and UTF-32 modules. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import type { Call } from "../builtins.js";
import { readBuffer } from "../byte-codecs.js";
import { byteWidth } from "../byte-methods.js";
import { raise } from "../errors.js";
import { isKnownTrue } from "../operators.js";
import { takes, type Signature } from "../signatures.js";
import { bytes, int, str, tuple, type Value } from "../values.js";
import { codecFailure, codecInput, utf8Buffer } from "./codec-primitives.js";

type Size = 2 | 4;
type Input = ReturnType<typeof codecInput>;

function label(size: Size, order: number) {
  return "utf-" + size * 8 + (order === 0 ? "" : order < 0 ? "-le" : "-be");
}

function word(code: number, size: Size, big: boolean): string {
  let data = "";
  for (let i = 0; i < size; i++) {
    const c = String.fromCharCode((code >>> (8 * i)) & 255);
    data = big ? c + data : data + c;
  }
  return data;
}

function encode(input: Input, errors: Value | undefined, size: Size, order: number, at: Node) {
  const put = (n: number) => word(n, size, order > 0);
  const fail = codecFailure(label(size, order), input, errors, at);
  const pass = errors?.kind === "str" && errors.value === "surrogatepass";
  let data = order === 0 ? put(0xfeff) : "",
    count = 0;
  for (const c of input.value) {
    const n = c.codePointAt(0)!;
    if (n >= 0xd800 && n <= 0xdfff && !pass) data += fail(count, count + 1, "surrogates not allowed", put);
    else if (size === 2 && n >= 0x10000) data += put(0xd800 + ((n - 0x10000) >> 10)) + put(0xdc00 + (n & 1023));
    else data += put(n);
    count++;
  }
  return tuple([bytes(data), int(count)]);
}

function decode(
  input: Input,
  errors: Value | undefined,
  size: Size,
  order: number,
  final: boolean,
  extended: boolean,
  at: Node,
) {
  const data = input.value;
  let i = 0,
    out = "";
  if (!order && data.length >= size) {
    if (data.startsWith(word(0xfeff, size, false))) order = -1;
    else if (data.startsWith(word(0xfeff, size, true))) order = 1;
    if (order) i = size;
  }
  const fail = codecFailure(label(size, order || -1), input, errors, at);
  const pass = errors?.kind === "str" && errors.value === "surrogatepass";
  const get = (pos: number) => {
    let n = 0;
    for (let k = 0; k < size; k++) n = n * 256 + data.charCodeAt(pos + (order > 0 ? k : size - 1 - k));
    return n;
  };
  while (i + size <= data.length) {
    const n = get(i);
    if (n > 0x10ffff) out += fail(i, i + size, "code point not in range(0x110000)");
    else if (n < 0xd800 || n > 0xdfff) out += String.fromCodePoint(n);
    else {
      if (size === 2 && n < 0xdc00) {
        if (i + 4 > data.length && !final) break;
        const low = i + 4 <= data.length ? get(i + 2) : undefined;
        if (low !== undefined && low >= 0xdc00 && low <= 0xdfff) {
          out += String.fromCharCode(n, low);
          i += 4;
          continue;
        }
        if (low === undefined && !pass) {
          out += fail(i, data.length, "unexpected end of data");
          i = data.length;
          break;
        }
      }
      if (pass) {
        if (n >= 0xdc00 && /[\ud800-\udbff]$/.test(out))
          return refuse("adjacent surrogate code points cannot share a UTF-16 pair", at);
        out += String.fromCharCode(n);
      } else {
        const reason =
          size === 4
            ? "code point in surrogate code point range(0xd800, 0xe000)"
            : n < 0xdc00
              ? "illegal UTF-16 surrogate"
              : "illegal encoding";
        out += fail(i, i + size, reason);
      }
    }
    i += size;
  }
  if (final && i < data.length) {
    out += fail(i, data.length, "truncated data");
    i = data.length;
  }
  const pair = [str(out), int(i)];
  return tuple(extended ? [...pair, int(order)] : pair);
}

function operation(name: string, max: number, call: Call): Signature<Call> {
  return takes(
    [0, Infinity],
    (run, args, at, kw) => {
      if (kw.size) return raise("TypeError", name + "() takes no keyword arguments", at);
      if (!args.length) return raise("TypeError", name + " expected at least 1 argument, got 0", at);
      if (args.length > max)
        return raise("TypeError", name + " expected at most " + max + " arguments, got " + args.length, at);
      return call(run, args, at, kw);
    },
    "**",
  );
}

function codecs(size: Size) {
  const result: Record<string, Signature<Call>> = {};
  for (const order of [0, -1, 1]) {
    const prefix = label(size, order).replaceAll("-", "_");
    const enc = prefix + "_encode";
    result[enc] = operation(enc, order ? 2 : 3, (run, [v, errors, endian], at) => {
      const input = codecInput(v!, errors, enc, true, at);
      return encode(input, errors, size, endian ? byteWidth(run, endian, at, true) : order, at);
    });
    for (const extended of order ? [false] : [false, true]) {
      const dec = prefix + (extended ? "_ex_decode" : "_decode");
      result[dec] = operation(dec, extended ? 4 : 3, (run, [v, errors, third, last], at) => {
        const source = v?.kind === "instance" ? bytes(readBuffer(run, v, at)) : v!;
        const input = codecInput(source, errors, dec, false, at);
        const endian = extended && third ? byteWidth(run, third, at, true) : order;
        const final = extended ? last : third;
        return decode(input, errors, size, endian, !!final && isKnownTrue(run, final, at), extended, at);
      });
    }
  }
  return result;
}

export const WIDE_CODECS = {
  ...codecs(2),
  ...codecs(4),
  readbuffer_encode: operation("readbuffer_encode", 2, (run, [value, errors], at) => {
    const data = value?.kind === "str" ? utf8Buffer(value, at) : bytes(readBuffer(run, value!, at));
    codecInput(data, errors, "readbuffer_encode", false, at);
    return tuple([data, int(data.value.length)]);
  }),
};
