// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The sort of a vector: the bottom-up merge sort of the realm Array (`program/dynamic-merge-sort.ts`), with the
 * same comparisons in the same order, on two vectors.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { IN_BOUNDS, irVal, irVec, type IrType, type IrValueId } from "../nodes.js";
import { declarePlace, I32, i32, placeLoop, whileLoop } from "./place-loops.js";

/** Whether `left`, which stood first, sorts after `right`: an i32 that is 0 or 1. */
export type SortsAfter = (left: IrValueId, right: IrValueId) => IrValueId;

/** What a comparison function answered says that `left` sorts after `right`. */
export const isAbove = (b: IrFunctionBuilder, order: IrValueId): IrValueId =>
  b.emitBinary("f64.gt", order, b.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" })), I32);

/** The order of a sort without one. */
export const isTextAfter = (b: IrFunctionBuilder, left: IrValueId, right: IrValueId): IrValueId =>
  b.emitBinary("i32.gt_s", b.emitIntrinsic("js.value.string_compare", [left, right])!, i32(b, 0), I32);

type Pair = readonly [IrValueId, IrValueId];

/** How many elements to sort, of which type, and two vectors with room for them: the first one has them. */
export interface Unsorted {
  readonly length: IrValueId;
  readonly element: IrType;
  readonly lists: Pair;
}

/** Which of the two vectors has the elements in their order at the end. */
export function emitMergeSort(
  b: IrFunctionBuilder,
  { length, element, lists }: Unsorted,
  after: SortsAfter,
): IrValueId {
  const width = declarePlace(b, "__run", i32(b, 1));
  // Which of the lists holds the runs. A pass merges them into the other one.
  const holder = declarePlace(b, "__runs_in", i32(b, 0));
  const list = (held: IrValueId, [first, second]: Pair): IrValueId =>
    b.emitIfElseValue(
      held,
      () => second,
      () => first,
      irVec(element, true),
    );
  whileLoop(
    b,
    () => b.emitBinary("i32.lt_s", b.emitSlotRead(width), length, I32),
    () => {
      const held = b.emitSlotRead(holder);
      const run = b.emitSlotRead(width);
      const from = list(held, lists);
      const into = list(held, [lists[1], lists[0]]);
      const low = declarePlace(b, "__low", i32(b, 0));
      whileLoop(
        b,
        () => b.emitBinary("i32.lt_s", b.emitSlotRead(low), length, I32),
        () => {
          const start = b.emitSlotRead(low);
          const middle = runEnd(b, start, run, length);
          const high = runEnd(b, middle, run, length);
          merge(b, element, [from, into], [start, middle, high], after);
          b.emitSlotWrite(low, high);
        },
      );
      b.emitSlotWrite(width, b.emitBinary("i32.add", run, run, I32));
      b.emitSlotWrite(holder, b.emitUnary("i32.eqz", held, I32));
    },
  );
  return list(b.emitSlotRead(holder), lists);
}

/** `min(start + run, length)`. */
function runEnd(b: IrFunctionBuilder, start: IrValueId, run: IrValueId, length: IrValueId): IrValueId {
  const end = b.emitBinary("i32.add", start, run, I32);
  return b.emitSelect(b.emitBinary("i32.lt_s", end, length, I32), end, length, I32);
}

/**
 * Merges the runs `[low, middle)` and `[middle, high)`. While both have an element, the right one goes first only where
 * the left one sorts after it, which keeps equal elements in order. The choice is no branch: it cannot be foreseen.
 */
function merge(
  b: IrFunctionBuilder,
  element: IrType,
  [from, into]: Pair,
  [low, middle, high]: readonly [IrValueId, IrValueId, IrValueId],
  after: SortsAfter,
): void {
  const left = declarePlace(b, "__left", low);
  const right = declarePlace(b, "__right", middle);
  const taken = (end: IrValueId, run: IrValueId): IrValueId => b.emitBinary("i32.sub", end, run, I32);
  whileLoop(
    b,
    () =>
      b.emitBinary(
        "i32.and",
        b.emitBinary("i32.lt_s", b.emitSlotRead(left), middle, I32),
        b.emitBinary("i32.lt_s", b.emitSlotRead(right), high, I32),
        I32,
      ),
    () => {
      const [i, j] = [b.emitSlotRead(left), b.emitSlotRead(right)];
      const [x, y] = [b.emitVecGet(from, i, element, IN_BOUNDS), b.emitVecGet(from, j, element, IN_BOUNDS)];
      const place = b.emitBinary("i32.add", i, taken(j, middle), I32);
      const rightFirst = after(x, y);
      b.emitVecSet(into, place, choose(b, rightFirst, [y, x], element), IN_BOUNDS);
      b.emitSlotWrite(right, b.emitBinary("i32.add", j, rightFirst, I32));
      b.emitSlotWrite(left, b.emitBinary("i32.add", i, b.emitUnary("i32.eqz", rightFirst, I32), I32));
    },
  );
  const [i, j] = [b.emitSlotRead(left), b.emitSlotRead(right)];
  const ahead = taken(j, middle);
  copyPlaces(b, element, [from, into], [i, middle], (place) => b.emitBinary("i32.add", place, ahead, I32));
  // The left run is spent, so what is left of the right one is where it belongs.
  copyPlaces(b, element, [from, into], [j, high]);
}

/** A `select` without a type takes no references. */
const choose = (b: IrFunctionBuilder, cond: IrValueId, [one, other]: Pair, type: IrType): IrValueId =>
  isNumeric(type)
    ? b.emitSelect(cond, one, other, type)
    : b.emitIfElseValue(
        cond,
        () => one,
        () => other,
        type,
      );

const isNumeric = (type: IrType): boolean =>
  type.kind === "val" && (type.val.kind === "f64" || type.val.kind === "i32");

export function copyPlaces(
  b: IrFunctionBuilder,
  element: IrType,
  [from, into]: Pair,
  [start, end]: Pair,
  target: (place: IrValueId) => IrValueId = (place) => place,
): void {
  placeLoop(b, start, end, (place) =>
    b.emitVecSet(into, target(place), b.emitVecGet(from, place, element, IN_BOUNDS), IN_BOUNDS),
  );
}
