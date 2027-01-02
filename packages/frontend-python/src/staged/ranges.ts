// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Range endpoints are Python integers. Only len(), not iteration, requires a Py_ssize_t. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import { integer } from "./wide-integers.js";
import type { Evaluator } from "./evaluator.js";
import { exactPlaces, MAX_SSIZE, requireIndex } from "./indices.js";
import { Cells, IteratorObject, NONE, type Range, tuple, type Value, typeName } from "./values.js";

export function needsExactRange({ start, stop, step }: Range): boolean {
  return (
    start.kind === "wide" ||
    stop.kind === "wide" ||
    step.kind === "wide" ||
    (start.kind === "int" && stop.kind === "int" && !Number.isSafeInteger(stop.value - start.value))
  );
}

export function exactRange({ start, stop, step }: Range) {
  if (
    (start.kind !== "int" && start.kind !== "wide") ||
    (stop.kind !== "int" && stop.kind !== "wide") ||
    (step.kind !== "int" && step.kind !== "wide")
  )
    return undefined;
  const first = BigInt(start.value),
    end = BigInt(stop.value),
    by = BigInt(step.value);
  const span = by < 0n ? first - end : end - first;
  const count = span <= 0n ? 0n : 1n + (span - 1n) / (by < 0n ? -by : by);
  return { first, by, count };
}

/** The sequence identity used by CPython's range_hash, independent of the written stop. */
export function rangeKey(range: Range, at: Node) {
  const { count, first, by } = exactRange(range) ?? refuse("range bounds must be known to determine its key", at);
  return tuple([integer(count), count ? integer(first) : NONE, count > 1n ? integer(by) : NONE]);
}

export function knownLength(range: Range): number | bigint | undefined {
  const { start, stop, step } = range;
  if (!needsExactRange(range) && start.kind === "int" && stop.kind === "int" && step.kind === "int")
    return Math.max(0, Math.ceil((stop.value - start.value) / step.value));
  const n = exactRange(range)?.count;
  return n !== undefined && n <= Number.MAX_SAFE_INTEGER ? Number(n) : n;
}

/** CPython uses longrange_iterator whenever a bound or the iteration count
 * can overflow C long. Keep the remaining count on the rollback-aware heap. */
export class LongRangeCursor extends Cells {
  constructor(
    readonly first: bigint,
    readonly by: bigint,
    readonly count: bigint,
  ) {
    super([["remaining", integer(count)]]);
  }
  remaining(at: Node): bigint {
    const n = this.get("remaining");
    return n?.kind === "int" || n?.kind === "wide"
      ? BigInt(n.value)
      : refuse("this range iterator is consumed at run time", at);
  }
  rest(at: Node): Range {
    const stop = this.first + this.count * this.by;
    return {
      kind: "range",
      start: integer(stop - this.remaining(at) * this.by),
      stop: integer(stop),
      step: integer(this.by),
    };
  }
  skip(run: Evaluator, state: Value, at: Node): Value {
    if (state.kind !== "int" && state.kind !== "wide")
      return raise("TypeError", "state must be an int, not " + typeName(state), at);
    const n = this.remaining(at),
      skip = BigInt(state.value);
    if (skip > 0n) run.heap.set(this, "remaining", integer(skip < n ? n - skip : 0n));
    return NONE;
  }
}

export function longIterator(run: Evaluator, range: Range): IteratorObject | undefined {
  const { start, stop, step } = range;
  if (start.kind === "int" && stop.kind === "int" && step.kind === "int") {
    const lo = -MAX_SSIZE - 1,
      hi = MAX_SSIZE;
    const fits = (v: number) => v >= lo && v <= hi;
    if (fits(start.value) && fits(stop.value) && fits(step.value)) {
      const n = knownLength(range)!;
      if (!n || (n <= hi && fits(stop.value + step.value - Math.sign(step.value)))) return;
    }
  }
  const bounds = exactRange(range);
  if (!bounds) return;
  const { first, by, count } = bounds;
  const cursor = new LongRangeCursor(first, by, count);
  return new IteratorObject(
    "longrange_iterator",
    (at) => {
      run.live?.proceed(at);
      const n = cursor.remaining(at);
      if (!n) return;
      run.heap.set(cursor, "remaining", integer(n - 1n));
      return integer(first + (count - n) * by);
    },
    undefined,
    undefined,
    () => range,
    cursor,
  );
}

export function itemOfRange(run: Evaluator, range: Range, index: Value, at: Node): Value {
  const bounds = exactRange(range);
  if (!bounds) return refuse("an item of a range known only at run time is not supported", at);
  const { first, by, count } = bounds;
  const item = (place: bigint) => integer(first + place * by);
  if (index.kind === "slice") {
    const [start, stop, stride] = exactPlaces(run, index, count, at);
    return { kind: "range", start: item(start), stop: item(stop), step: integer(by * stride) };
  }
  const pos = requireIndex(run, index, at, "range indices must be integers or slices, not " + typeName(index));
  if (pos.kind === "dynamic") return refuse("a range index known only at run time is not supported", at);
  let place = BigInt(pos.value);
  if (place < 0n) place += count;
  if (place < 0n || place >= count) return raise("IndexError", "range object index out of range", at);
  return item(place);
}
