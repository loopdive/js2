// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8122) The sort of SortIndexedProperties (§23.1.3.30.1 step 4): a list of values, a realm Array of its `count`
 * elements, ordered by a comparison that may call program code. Bottom-up merge sort: stable, as the specification
 * requires, and O(n log n) calls of the comparison. Each pass merges the runs of one list into the other, which then
 * holds the next pass's runs.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { emptyArray } from "./dynamic-array-like.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import { INDEX, VALUE, indexLoop, readSlot, slotLoop, successor, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, CARRIER, F64, booleanConst, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

/** Whether `x` sorts after `y` (SortCompare(x, y) > 0), into the Boolean `after`. */
export type SortAfter = (x: IrValueId, y: IrValueId, after: IrValueId) => IrInstr[];

/** The `count` values of the realm Array `list`, sorted by `after`, into the realm Array `result`. */
export function mergeSort(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  list: IrValueId,
  count: IrValueId,
  after: SortAfter,
  result: IrValueId,
): IrInstr[] {
  const [source, target] = [b.slot("sort source", VALUE), b.slot("sort target", VALUE)];
  const [scratch, one] = [b.fresh(), b.fresh()];
  const pass = (width: IrValueId, doubled: IrValueId): IrInstr[] => {
    const [from, into, zero] = Array.from({ length: 3 }, b.fresh);
    const merges = (low: IrValueId, high: IrValueId): IrInstr[] => {
      const middle = b.fresh();
      return [
        ...runEnd(b, instr, [low, width, count], middle),
        ...runEnd(b, instr, [low, doubled, count], high),
        ...merge(b, [from, into], [low, middle, high], after),
      ];
    };
    return [
      readSlot(source, from, CARRIER),
      readSlot(target, into, CARRIER),
      { kind: "binary", op: "f64.add", lhs: width, rhs: width, result: doubled, resultType: F64 },
      numberConst(0, zero),
      ...slotLoop(b, b.slot("sort run", INDEX), zero, (low, r) => [booleanOf("f64.lt", low, count, r)], merges),
      writeSlot(source, into),
      writeSlot(target, from),
    ];
  };
  return [
    writeSlot(source, list),
    ...emptyArray(b, scratch),
    writeSlot(target, scratch),
    numberConst(1, one),
    ...slotLoop(b, b.slot("sort width", INDEX), one, (width, r) => [booleanOf("f64.lt", width, count, r)], pass),
    readSlot(source, result, CARRIER),
  ];
}

/** `min(low + width, count)`, where a run from `low` ends, into `end`. */
function runEnd(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  [low, width, count]: readonly [IrValueId, IrValueId, IrValueId],
  end: IrValueId,
): IrInstr[] {
  const unbounded = b.fresh();
  return [
    { kind: "binary", op: "f64.add", lhs: low, rhs: width, result: unbounded, resultType: F64 },
    b.intrinsic(instr, "math.min", [unbounded, count], end),
  ];
}

/**
 * The runs of `from` at `[low, middle)` and `[middle, high)` merged into `into` at `[low, high)`: the right run's head
 * goes first only where the left one is spent or its head sorts after it, which keeps equal values in order.
 */
function merge(
  b: ObjectStaticBuilders,
  [from, into]: readonly [IrValueId, IrValueId],
  [low, middle, high]: readonly [IrValueId, IrValueId, IrValueId],
  after: SortAfter,
): IrInstr[] {
  const [left, right] = [b.slot("sort left", INDEX), b.slot("sort right", INDEX)];
  const place = (index: IrValueId) => {
    const [i, j, leftLive, rightLive, rightFirst] = Array.from({ length: 5 }, b.fresh);
    const take = (slot: number, head: IrValueId): IrInstr[] => {
      const [value, next] = [b.fresh(), b.fresh()];
      return [
        ...getIndex(b, from, head, value),
        createIndex(into, index, value),
        ...successor(b, head, next),
        writeSlot(slot, next),
      ];
    };
    const ordered = (r: IrValueId): IrInstr[] => {
      const [x, y] = [b.fresh(), b.fresh()];
      return [...getIndex(b, from, i, x), ...getIndex(b, from, j, y), ...after(x, y, r)];
    };
    return [
      readSlot(left, i),
      readSlot(right, j),
      booleanOf("f64.lt", i, middle, leftLive),
      booleanOf("f64.lt", j, high, rightLive),
      b.branch(
        rightLive,
        (r) => [b.branch(leftLive, ordered, (s) => [booleanConst(true, s)], r, BOOLEAN)],
        (r) => [booleanConst(false, r)],
        rightFirst,
        BOOLEAN,
      ),
      statementIf(rightFirst, take(right, j), take(left, i)),
    ];
  };
  return [writeSlot(left, low), writeSlot(right, middle), ...indexLoop(b, "sort index", low, high, place)];
}
