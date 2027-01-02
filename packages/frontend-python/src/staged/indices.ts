// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Index and slice normalization shared by Python sequences and byte buffers. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { deprecate } from "./standard/warnings.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { int, str, type Slice, typeName, type Value } from "./values.js";

type Text = Extract<Value, { kind: "str" }>;
const indexed = new WeakMap<Text, string | readonly string[]>();

/** UTF-16 indices already count Python characters unless the text contains
 * a surrogate pair. Amortize repeated indexing over the immutable value. */
export function lettersOf(text: Text): string | readonly string[] {
  const prior = text.value.length >= 64 ? indexed.get(text) : undefined;
  if (prior !== undefined) return prior;
  const letters = /[\u{10000}-\u{10ffff}]/u.test(text.value) ? [...text.value] : text.value;
  if (text.value.length >= 64) indexed.set(text, letters);
  return letters;
}

/** Py_ssize_t on the 32-bit Python target. Slice endpoints are clipped separately. */
export const MAX_SSIZE = 0x7fff_ffff;
export function ssize(n: number, at: Node, message = "Python int too large to convert to C ssize_t"): number {
  return n < -MAX_SSIZE - 1 || n > MAX_SSIZE ? raise("OverflowError", message, at) : n;
}

/** What stands for an integer as an index or a bound. */
export function indexOf(run: Evaluator, value: Value, at: Node): Value {
  if (value.kind !== "instance" && value.kind !== "class") return value;
  // CPython reads the integer payload before consulting an overridden __index__.
  if (value.kind === "instance" && value.scalarValue?.kind === "int") return value.scalarValue;
  const given = run.special(value, "__index__", [], at);
  if (!given) return value;
  if (given.kind === "int" || given.kind === "wide" || (given.kind === "dynamic" && given.type === "int")) return given;
  const message = "__index__ returned non-int (type " + typeName(given) + ")";
  const payload =
    given.kind === "bool" ? int(Number(given.value)) : given.kind === "instance" ? given.scalarValue : undefined;
  if (payload?.kind !== "int") return raise("TypeError", message, at);
  deprecate(
    run,
    message +
      ".  The ability to return an instance of a strict subclass of int is deprecated, and may be removed in a future version of Python.",
    at,
  );
  return payload;
}

/** operator.index, range and integer base conversion require an integer result. */
export function requireIndex(run: Evaluator, value: Value, at: Node, error?: string) {
  const bound = indexOf(run, value, at);
  if (bound.kind === "bool") return int(Number(bound.value));
  if (bound.kind === "int" || bound.kind === "wide" || (bound.kind === "dynamic" && bound.type === "int")) return bound;
  return raise("TypeError", error ?? "'" + typeName(value) + "' object cannot be interpreted as an integer", at);
}

/** CPython converts both C int and long to signed 32-bit values on WASI. */
export function numericIndex(run: Evaluator, value: Value, at: Node, error?: string, what = "an index"): number {
  const x = requireIndex(run, value, at, error);
  if (x.kind === "dynamic") return refuse(what + " known only at run time is not supported", at);
  return Number(x.value);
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
  if (place >= 0 && place < length) return place;
  const message = what === "byte" ? "index out of range" : what + " index out of range";
  return raise("IndexError", message, at, [str(message)]);
}

/** slice.indices() and range slicing keep arbitrary precision and convert the step first. */
export function exactPlaces(run: Evaluator, slice: Slice, count: bigint, at: Node): readonly [bigint, bigint, bigint] {
  if (count < 0n) return raise("ValueError", "length should not be negative", at);
  const bound = (v: Value): bigint => {
    const n = requireIndex(run, v, at, "slice indices must be integers or None or have an __index__ method");
    if (n.kind === "dynamic") return refuse("a slice with bounds known only at run time is not supported here", at);
    return BigInt(n.value);
  };
  const stride = slice.step.kind === "none" ? 1n : bound(slice.step);
  if (!stride) return raise("ValueError", "slice step cannot be zero", at);
  const low = stride > 0n ? 0n : -1n,
    high = count + low;
  const clip = (v: Value, otherwise: bigint) => {
    if (v.kind === "none") return otherwise;
    let n = bound(v);
    if (n < 0n) n += count;
    return n < low ? low : n > high ? high : n;
  };
  return [clip(slice.start, stride > 0n ? low : high), clip(slice.stop, stride > 0n ? high : low), stride];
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
