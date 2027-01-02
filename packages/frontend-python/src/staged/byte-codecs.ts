// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The class-level constructors and translation tables of bytes and bytearray. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { arrayView, ByteArray, isBuffer } from "./buffers.js";
import { binaryResult, byteMethod, contiguous } from "./byte-methods.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { bytes, type Builtin, typeName, type Value } from "./values.js";

/** Only the staged array module supplies a packed array. An arbitrary tobytes method is not a buffer. */
export function readBuffer(run: Evaluator, v: Value, at: Node, hex = false) {
  if (v.kind === "instance") {
    const view = arrayView(run, v, at);
    if (view) return view.read(at);
    v = v.scalarValue ?? v;
  }
  if (hex && v.kind !== "dynamic" && !isBuffer(v))
    return raise("TypeError", "fromhex() argument must be str or bytes-like, not " + typeName(v), at);
  return contiguous(v, at);
}

function digit(text: string, pos: number, at: Node) {
  const c = text.charCodeAt(pos);
  if (c >= 48 && c <= 57) return c - 48;
  const lower = c | 32;
  if (lower >= 97 && lower <= 102) return lower - 87;
  return invalid(pos, at);
}

function invalid(pos: number, at: Node): never {
  return raise("ValueError", "non-hexadecimal number found in fromhex() arg at position " + pos, at);
}

function decode(run: Evaluator, v: Value, at: Node) {
  const str = v.kind === "instance" ? v.strValue : v;
  const text = str?.kind === "str" ? str.value : readBuffer(run, v, at, true);
  // CPython checks ASCII up front only for Unicode inputs. Buffers are scanned in order.
  if (str?.kind === "str") {
    const bad = text.search(/[\x80-\uffff]/);
    if (bad >= 0) return invalid(bad, at);
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (/[ \t-\r]/.test(text[i]!)) continue;
    const high = digit(text, i, at);
    if (++i === text.length)
      return raise("ValueError", "fromhex() arg must contain an even number of hexadecimal digits", at);
    out += String.fromCharCode(high * 16 + digit(text, i, at));
  }
  return bytes(out);
}

function table(run: Evaluator, from: Value, to: Value, at: Node) {
  const a = readBuffer(run, from, at),
    b = readBuffer(run, to, at);
  if (a.length !== b.length) return raise("ValueError", "maketrans arguments must have same length", at);
  const map = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i));
  for (let i = 0; i < a.length; i++) map[a.charCodeAt(i)] = b[i]!;
  return bytes(map.join(""));
}

export function byteFactory(run: Evaluator, object: Value, name: string): Builtin | undefined {
  if (object.kind === "instance" && (object.cells.has(name) || object.slotValues?.has(name))) return;
  const owner = object.kind === "instance" ? object.type : object;
  const cls = owner.kind === "class" ? owner : undefined;
  if (cls?.find(name)) return;
  const type = cls
    ? cls.order.find((base) => base.builtin?.kind === "builtin" && (base.name === "bytes" || base.name === "bytearray"))
        ?.name
    : owner.kind === "builtin"
      ? owner.name
      : owner.kind;
  if (type !== "bytes" && type !== "bytearray") return;
  if (owner.kind === "builtin" && owner !== run.builtins.get(type)) return;
  return {
    kind: "builtin",
    name,
    self: name === "fromhex" ? (cls ?? run.builtins.get(type)) : undefined,
    call: ({ values, keywords }, at) => {
      if (keywords.size) return raise("TypeError", type + "." + name + "() takes no keyword arguments", at);
      if (name === "maketrans") {
        if (values.length !== 2) return raise("TypeError", "maketrans expected 2 arguments, got " + values.length, at);
        return table(run, values[0]!, values[1]!, at);
      }
      if (values.length !== 1)
        return raise("TypeError", type + ".fromhex() takes exactly one argument (" + values.length + " given)", at);
      const data = decode(run, values[0]!, at);
      if (cls) return run.construct(cls, { values: [data], keywords: new Map() }, at);
      return type === "bytes" ? data : new ByteArray(data);
    },
  };
}

export const TRANSLATE = byteMethod(
  "translate",
  1,
  2,
  (run, self, [value, del], at, kw) => {
    const map = value!.kind === "none" ? undefined : readBuffer(run, value!, at);
    if (map !== undefined && map.length !== 256)
      return raise("ValueError", "translation table must be 256 characters long", at);
    const arg = del ?? kw.get("delete");
    const remove = arg ? new Set(readBuffer(run, arg, at)) : undefined;
    if (!map && !remove?.size) return binaryResult(self, self.value, true);
    let result = "";
    for (const c of self.value) if (!remove?.has(c)) result += map ? map[c.charCodeAt(0)]! : c;
    return binaryResult(self, result, true);
  },
  undefined,
  "delete",
);
