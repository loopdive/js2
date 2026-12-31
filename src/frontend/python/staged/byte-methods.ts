// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A byte occupies one code unit in the evaluator, so string offsets are byte offsets. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { ByteArray, isBuffer, snapshot } from "./buffers.js";
import { locate, occurrences } from "./byte-search.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { MAX_SSIZE, ssize } from "./indices.js";
import { repeated } from "./scalars.js";
import { type MethodOf, type Signature, takes } from "./signatures.js";
import { bool, bytes, byteUnit, int, typeName, type Value } from "./values.js";

export type Binary = ByteArray | ReturnType<typeof bytes>;

/** Fresh mutable results even when a transformation leaves all bytes unchanged. */
export function binaryResult(self: Binary, data: string, reuse = false): Binary {
  if (self.kind === "bytearray") return new ByteArray(bytes(data));
  return reuse && self.value === data ? self : bytes(data);
}

/** Only these complete signatures can diagnose bad calls. Other builtins may support a subset. */
export function byteMethod(
  name: string,
  least: number,
  most: number,
  call: MethodOf<Binary>,
  ...names: (string | undefined)[]
): Signature<MethodOf<Binary>> {
  return takes(
    [0, Infinity],
    (run, self, args, at, keywords) => {
      const n = args.length;
      const full = self.kind + "." + name + "()";
      if (!names.length && keywords.size) return raise("TypeError", full + " takes no keyword arguments", at);
      if (names.length && n + keywords.size > most) {
        const limit = most === 1 ? "1 argument" : most + " arguments";
        return raise("TypeError", name + "() takes at most " + limit + " (" + (n + keywords.size) + " given)", at);
      }
      if (n < least || n > most) {
        if (most === 0) return raise("TypeError", full + " takes no arguments (" + n + " given)", at);
        if (names.length && n < least)
          return raise("TypeError", name + "() takes at least " + least + " positional argument (" + n + " given)", at);
        if (least === most) return raise("TypeError", full + " takes exactly one argument (" + n + " given)", at);
        const size = n < least ? least : most;
        const limit = (n < least ? "at least " : "at most ") + size + (size === 1 ? " argument" : " arguments");
        return raise("TypeError", name + " expected " + limit + ", got " + n, at);
      }
      for (const key of keywords.keys()) {
        const place = names.indexOf(key);
        if (place < 0) return raise("TypeError", name + "() got an unexpected keyword argument '" + key + "'", at);
        if (place < n)
          return raise(
            "TypeError",
            "argument for " + name + "() given by name ('" + key + "') and position (" + (place + 1) + ")",
            at,
          );
      }
      return call(run, self, args, at, keywords);
    },
    "**",
  );
}

export function contiguous(value: Value, at: Node): string {
  if (value.kind === "instance" && value.scalarValue?.kind === "bytes") return value.scalarValue.value;
  if (value.kind === "dynamic") return refuse("a buffer known only at run time is not supported", at);
  if (!isBuffer(value)) return raise("TypeError", `a bytes-like object is required, not '${typeName(value)}'`, at);
  if (value.kind === "memoryview" && !value.check(at).contiguous)
    return raise("BufferError", "memoryview: underlying buffer is not C-contiguous", at);
  return snapshot(value, at).value;
}

export function byteIndex(run: Evaluator, value: Value, at: Node, error: string): number {
  const x = run.special(value, "__index__", [], at) ?? value;
  if (x.kind === "dynamic") return refuse("a byte index known only at run time is not supported", at);
  if (x.kind === "int" || x.kind === "bool" || x.kind === "wide") return Number(x.value);
  return raise("TypeError", x === value ? error : "__index__ returned non-int (type " + typeName(x) + ")", at);
}

export function byteWidth(run: Evaluator, value: Value, at: Node, cInt = false) {
  const size = byteIndex(run, value, at, "'" + typeName(value) + "' object cannot be interpreted as an integer");
  return ssize(size, at, cInt ? "Python int too large to convert to C int" : undefined);
}

export function repeatBytes(run: Evaluator, self: Binary, times: Value, at: Node): Binary {
  const n = ssize(
    byteIndex(run, times, at, "can't multiply sequence by non-int of type '" + typeName(times) + "'"),
    at,
    "cannot fit 'int' into an index-sized integer",
  );
  if (n * self.value.length > MAX_SSIZE)
    return self.kind === "bytes"
      ? raise("OverflowError", "repeated bytes are too long", at)
      : raise("MemoryError", "", at);
  return binaryResult(self, repeated(self.value, n, at), n === 1 || !self.value);
}

function isBinary(value: Value) {
  return isBuffer(value) || (value.kind === "instance" && value.scalarValue?.kind === "bytes");
}

/** Mirror the temporary export a C operation holds while calling Python. */
export function pinned<T>(value: Value, call: () => T): T {
  if (value.kind !== "bytearray") return call();
  value.pins++;
  try {
    return call();
  } finally {
    value.pins--;
  }
}

function needle(run: Evaluator, self: Binary, value: Value, at: Node, membership = false): string {
  if (value.kind === "int" || value.kind === "bool") return byteUnit(value.value, "byte", at);
  if (isBinary(value) && !(membership && value.kind === "instance" && value.type.find("__index__")))
    return contiguous(value, at);
  // Membership asks for an integer first. On conversion failure CPython tries the
  // buffer protocol. find/count instead prefer a buffer and propagate index errors.
  let index: number;
  try {
    index = pinned(self, () =>
      byteIndex(run, value, at, "argument should be integer or bytes-like object, not '" + typeName(value) + "'"),
    );
  } catch (error) {
    if (!membership || !(error instanceof Raised)) throw error;
    return contiguous(value, at);
  }
  return byteUnit(index, "byte", at);
}

export function containsByte(run: Evaluator, self: Binary, value: Value, at: Node) {
  const wanted = needle(run, self, value, at, true);
  return bool(locate(self.value, wanted) >= 0);
}

function search(name: "find" | "rfind" | "index" | "rindex" | "count" | "startswith" | "endswith") {
  return byteMethod(name, 1, 3, (run, self, [part, from, to], at) => {
    const bound = (v: Value | undefined, fallback: number) =>
      v && v.kind !== "none"
        ? byteIndex(run, v, at, "slice indices must be integers or None or have an __index__ method")
        : fallback;
    const start = bound(from, 0),
      stop = bound(to, Infinity);
    const size = self.value.length;
    // Keep an out-of-range start distinct from the final valid empty match.
    const first = start < 0 ? Math.max(0, size + start) : start;
    const end = stop < 0 ? Math.max(0, size + stop) : Math.min(size, stop);
    if (name === "startswith" || name === "endswith") {
      const matches = (value: Value) => {
        const data = contiguous(value, at);
        return (
          data.length <= end - first && self.value.startsWith(data, name === "endswith" ? end - data.length : first)
        );
      };
      if (part!.kind === "tuple") return bool(part!.items.some(matches));
      if (!isBinary(part!))
        return raise("TypeError", `${name} first arg must be bytes or a tuple of bytes, not ${typeName(part!)}`, at);
      return bool(matches(part!));
    }
    const data = needle(run, self, part!, at);
    if (name === "count") return int(occurrences(self.value, data, first, end));
    const i = locate(self.value, data, first, end, name === "rfind" || name === "rindex");
    if (i >= 0) return int(i);
    return name === "index" || name === "rindex" ? raise("ValueError", "subsection not found", at) : int(-1);
  });
}

export const BYTE_SEARCH = {
  __contains__: byteMethod("__contains__", 1, 1, (run, self, [v], at) => containsByte(run, self, v!, at)),
  startswith: search("startswith"),
  endswith: search("endswith"),
  find: search("find"),
  rfind: search("rfind"),
  index: search("index"),
  rindex: search("rindex"),
  count: search("count"),
};
