// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Native memory layout. Slices can change the outer stride, inner axes stay packed. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { indexOf, MAX_SSIZE, ssize } from "./indices.js";
import { sizes } from "./standard/struct-layout.js";
import { typeName, type Value } from "./values.js";

function dimensions(shape: Value, rank: number, at: Node): readonly Value[] {
  if (shape.kind === "dynamic") return refuse("memoryview.cast needs a known shape", at);
  if (shape.kind !== "list" && shape.kind !== "tuple") return raise("TypeError", "shape must be a list or a tuple", at);
  const items = shape.kind === "tuple" ? shape.items : shape.known;
  if (!items) return refuse("memoryview.cast needs a known shape", at);
  if (items.length > 64) return raise("ValueError", "memoryview: number of dimensions must not exceed 64", at);
  if (rank !== 1 && items.length !== 1) return raise("TypeError", "memoryview: cast must be 1D -> ND or ND -> 1D", at);
  return items;
}

function checkedShape(items: readonly Value[], count: number, at: Node): number[] {
  let total = 1;
  const result = items.map((v) => {
    if (v.kind === "dynamic") return refuse("memoryview.cast needs known dimensions", at);
    if (v.kind !== "int" && v.kind !== "bool" && v.kind !== "wide")
      return raise("TypeError", "memoryview.cast(): elements of shape must be integers", at);
    const n = ssize(Number(v.value), at);
    if (n <= 0) return raise("ValueError", "memoryview.cast(): elements of shape must be integers > 0", at);
    total *= n;
    if (total > MAX_SSIZE) return raise("ValueError", "memoryview.cast(): product(shape) > SSIZE_MAX", at);
    return n;
  });
  if (total !== count) return raise("TypeError", "memoryview: product(shape) * itemsize != buffer size", at);
  return result;
}

export function castLayout(
  source: string,
  rank: number,
  nbytes: number,
  format: Value,
  shape: Value | undefined,
  at: Node,
) {
  if (format.kind === "dynamic") return refuse("memoryview.cast needs a known format", at);
  if (format.kind !== "str")
    return raise(
      "TypeError",
      `cast() argument 'format' must be str, not ${format.kind === "none" ? "None" : typeName(format)}`,
      at,
    );
  if ((shape || rank !== 1) && nbytes === 0)
    return raise("TypeError", "memoryview: cannot cast view with zeros in shape or strides", at);
  const items = shape && dimensions(shape, rank, at);
  const fmt = format.value;
  if (!/^@?[cbBhHiIlLqQnNfde?P]$/.test(fmt))
    return raise(
      "ValueError",
      "memoryview: destination format must be a native single character format prefixed with an optional '@'",
      at,
    );
  const code = fmt.at(-1)!;
  if (!"cbB".includes(source.at(-1)!) && !"cbB".includes(code))
    return raise("TypeError", "memoryview: cannot cast between two non-byte formats", at);
  const width = sizes[code]!;
  if (nbytes % width) return raise("TypeError", "memoryview: length is not a multiple of itemsize", at);
  const count = nbytes / width;
  return { format: fmt, shape: items ? checkedShape(items, count, at) : [count] };
}

export function coordinate(run: Evaluator, shape: readonly number[], key: Value, at: Node, writing = false): number {
  const rank = shape.length;
  if (!rank) {
    if ((key.kind === "tuple" && !key.items.length) || (writing && key.kind === "ellipsis")) return 0;
    return raise("TypeError", "invalid indexing of 0-dim memory", at);
  }
  const tuple = key.kind === "tuple";
  const values = tuple ? key.items.map((v) => indexOf(run, v, at)) : [key];
  if (tuple && values.length && values.every((v) => v.kind === "slice"))
    return raise(
      "NotImplementedError",
      writing
        ? "memoryview slice assignments are currently restricted to ndim = 1"
        : "multi-dimensional slicing is not implemented",
      at,
    );
  if (values.some((v) => v.kind === "dynamic"))
    return refuse("a byte index known only at run time is not supported", at);
  if (values.some((v) => v.kind !== "int" && v.kind !== "bool" && v.kind !== "wide"))
    return raise("TypeError", "memoryview: invalid slice key", at);
  if (values.length < rank)
    return raise(
      "NotImplementedError",
      tuple || writing ? "sub-views are not implemented" : "multi-dimensional sub-views are not implemented",
      at,
    );
  if (values.length > rank)
    return raise("TypeError", `cannot index ${rank}-dimension view with ${values.length}-element tuple`, at);
  let offset = 0;
  for (let i = 0; i < rank; i++) {
    const dim = shape[i]!;
    const v = values[i]!;
    if (v.kind !== "int" && v.kind !== "bool" && v.kind !== "wide")
      return raise("TypeError", "memoryview: invalid slice key", at);
    const index = Number(v.value);
    const pos = index < 0 ? index + dim : index;
    if (pos < 0 || pos >= dim) return raise("IndexError", `index out of bounds on dimension ${i + 1}`, at);
    offset = offset * dim + pos;
  }
  return offset;
}
