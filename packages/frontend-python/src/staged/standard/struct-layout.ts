// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython _struct format plan for the same wasm32 ABI as the staged sys module. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import type { Evaluator } from "../evaluator.js";
import { str, type Value } from "../values.js";

export interface Field {
  code: string;
  count: number;
  width: number;
  offset: number;
}
export interface Layout {
  format: string;
  little: boolean;
  fields: Field[];
  size: number;
  items: number;
}
export type Fail = (message: string) => never;
export const sizes: Readonly<Record<string, number>> = {
  x: 1,
  c: 1,
  s: 1,
  p: 1,
  "?": 1,
  b: 1,
  B: 1,
  h: 2,
  H: 2,
  e: 2,
  i: 4,
  I: 4,
  l: 4,
  L: 4,
  f: 4,
  n: 4,
  N: 4,
  P: 4,
  q: 8,
  Q: 8,
  d: 8,
  F: 8,
  D: 16,
};
const limit = 2147483647;
function layout(format: string, fail: Fail): Layout {
  if (format.includes("\0")) return fail("embedded null character");
  const prefix = format[0] ?? "@";
  let i = "@<>=!".includes(prefix) ? 1 : 0;
  const native = !i || prefix === "@";
  const fields: Field[] = [];
  let size = 0,
    items = 0;
  while (i < format.length) {
    if (/[ \t\r\n\v\f]/.test(format[i]!)) {
      i++;
      continue;
    }
    const start = i;
    let count = 0;
    while (i < format.length && /[0-9]/.test(format[i]!)) {
      count = count * 10 + Number(format[i++]);
      if (count > limit) return fail("total struct size too long");
    }
    if (i === format.length) return fail("repeat count given without format specifier");
    if (start === i) count = 1;
    const code = format[i++]!;
    const width = sizes[code];
    if (!width || (!native && "nNP".includes(code))) return fail("bad char in struct format");
    const alignment = native ? ("FD".includes(code) ? width / 2 : width) : 1;
    size += (alignment - (size % alignment)) % alignment;
    const string = code === "s" || code === "p";
    if (code !== "x" && (string || count)) {
      fields.push({ code, count: string ? 1 : count, width: string ? count : width, offset: size });
      items += string ? 1 : count;
    }
    size += count * width;
    if (size > limit) return fail("total struct size too long");
  }
  return { format, little: prefix !== ">" && prefix !== "!", fields, size, items };
}

export function structError(run: Evaluator, at: Node): Fail {
  return (message) => {
    const error = run.importModule("_struct", at).cells.get("error");
    if (error?.kind !== "class") return refuse("struct.error is unavailable", at);
    const value = run.call(error, { values: [str(message)], keywords: new Map() }, at);
    if (value.kind !== "instance") return refuse("expected a struct.error instance", at);
    return run.raiseText("struct.error", str(message), at, { value });
  };
}

export function plans() {
  const cache = new Map<string, Layout>();
  function get(run: Evaluator, input: Value, at: Node): Layout {
    if (input.kind !== "str" && input.kind !== "bytes")
      return input.kind === "dynamic"
        ? refuse("struct needs a known format", at)
        : run.raiseText("TypeError", str("Struct() argument 1 must be a str or bytes object"), at);
    const format = input.value;
    const found = cache.get(format);
    if (found) return found;
    if (input.kind === "str" && /[\x80-\uffff]/.test(format)) run.callMethod(input, "encode", [str("ascii")], at);
    const result = layout(format, structError(run, at));
    if (cache.size >= 100) cache.clear();
    cache.set(format, result);
    return result;
  }
  return { get, clear: () => cache.clear() };
}
