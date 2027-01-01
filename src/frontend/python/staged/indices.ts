// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Index and slice normalization shared by Python sequences and byte buffers. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { type Slice, typeName, type Value } from "./values.js";

/** Py_ssize_t on the 32-bit Python target. Slice endpoints are clipped separately. */
export const MAX_SSIZE = 0x7fff_ffff;
export function ssize(n: number, at: Node, message = "Python int too large to convert to C ssize_t"): number {
  return n < -MAX_SSIZE - 1 || n > MAX_SSIZE ? raise("OverflowError", message, at) : n;
}

/** What stands for an integer as an index or a bound. */
export const indexOf = (run: Evaluator, value: Value, at: Node): Value =>
  run.special(value, "__index__", [], at) ?? value;

/** CPython converts both C int and long to signed 32-bit values on WASI. */
export function numericIndex(run: Evaluator, value: Value, at: Node, error: string, what = "an index"): number {
  const x = indexOf(run, value, at);
  if (x.kind === "dynamic") return refuse(what + " known only at run time is not supported", at);
  if (x.kind === "int" || x.kind === "bool" || x.kind === "wide") return Number(x.value);
  return raise("TypeError", x === value ? error : "__index__ returned non-int (type " + typeName(x) + ")", at);
}

export function cInteger(
  run: Evaluator,
  value: Value,
  at: Node,
  type: "int" | "long" | "ssize_t" = "int",
  what?: string,
): number {
  const size = numericIndex(
    run,
    value,
    at,
    "'" + typeName(value) + "' object cannot be interpreted as an integer",
    what,
  );
  return ssize(size, at, "Python int too large to convert to C " + type);
}

export const indexIn = (run: Evaluator, index: Value, at: Node): Value =>
  index.kind === "slice"
    ? {
        ...index,
        start: indexOf(run, index.start, at),
        stop: indexOf(run, index.stop, at),
        step: indexOf(run, index.step, at),
      }
    : indexOf(run, index, at);

/** The index in a list or text with `length` parts that `index` means. */
export function position(index: Value, length: number, what: string, at: Node): number {
  if (index.kind === "wide") return raise("IndexError", "cannot fit 'int' into an index-sized integer", at);
  if (index.kind !== "int" && index.kind !== "bool") {
    const [kinds, given] =
      what === "string" ? ["integers", `'${typeName(index)}'`] : ["integers or slices", typeName(index)];
    return raise("TypeError", `${what.split(" ")[0]} indices must be ${kinds}, not ${given}`, at);
  }
  const wanted = Number(index.value);
  const place = wanted < 0 ? wanted + length : wanted;
  return place >= 0 && place < length
    ? place
    : raise("IndexError", what === "byte" ? "index out of range" : `${what} index out of range`, at);
}

/** Where a slice of `length` items starts, where it stops and its steps, as `slice.indices` gives them. */
export function placesOf({ start, stop, step }: Slice, length: number, at: Node): readonly [number, number, number] {
  const bound = (value: Value, otherwise: number): number =>
    value.kind === "none"
      ? otherwise
      : value.kind === "int" || value.kind === "bool"
        ? Number(value.value)
        : value.kind === "wide"
          ? value.value < 0n
            ? -Number.MAX_SAFE_INTEGER
            : Number.MAX_SAFE_INTEGER
          : value.kind === "dynamic"
            ? refuse("a slice with bounds known only at run time is not supported here", at)
            : raise("TypeError", "slice indices must be integers or None or have an __index__ method", at);
  const by = bound(step, 1);
  if (by === 0) return raise("ValueError", "slice step cannot be zero", at);
  // Backwards the places go from the last to the one before the first.
  const [least, most] = by > 0 ? [0, length] : [-1, length - 1];
  const place = (value: Value, otherwise: number): number => {
    if (value.kind === "none") return otherwise;
    const wanted = bound(value, 0);
    return Math.min(most, Math.max(least, wanted < 0 ? wanted + length : wanted));
  };
  return by > 0 ? [place(start, least), place(stop, most), by] : [place(start, most), place(stop, least), by];
}
