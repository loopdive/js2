// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The sort of a number vector: the bottom-up merge sort of the realm Array (`program/dynamic-merge-sort.ts`),
 * with the same comparisons in the same order, on two f64 vectors.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { IN_BOUNDS, irVal, irVec, type IrType, type IrValueId } from "../nodes.js";
import { declarePlace, I32, i32, placeLoop, whileLoop } from "./place-loops.js";

const F64: IrType = irVal({ kind: "f64" });
const NUMBERS: IrType = irVec(F64, true);

/** Whether `left`, which stood first, sorts after `right`: an i32 that is 0 or 1. */
export type SortsAfter = (left: IrValueId, right: IrValueId) => IrValueId;

type Pair = readonly [IrValueId, IrValueId];

/**
 * Sorts `vector`, whose elements `copy` gives as a new vector. `after` may read the vector and may throw: it still finds
 * the old elements, which the sorted ones replace at the end.
 */
export function emitMergeSort(b: IrFunctionBuilder, vector: IrValueId, copy: () => IrValueId, after: SortsAfter): void {
  const length = b.emitVecLenI32(vector);
  const lists: Pair = [copy(), copy()];
  const width = declarePlace(b, "__run", i32(b, 1));
  // Which of the lists holds the runs. A pass merges them into the other one.
  const holder = declarePlace(b, "__runs_in", i32(b, 0));
  const list = (held: IrValueId, [first, second]: Pair): IrValueId =>
    b.emitIfElseValue(
      held,
      () => second,
      () => first,
      NUMBERS,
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
          merge(b, [from, into], [start, middle, high], after);
          b.emitSlotWrite(low, high);
        },
      );
      b.emitSlotWrite(width, b.emitBinary("i32.add", run, run, I32));
      b.emitSlotWrite(holder, b.emitUnary("i32.eqz", held, I32));
    },
  );
  const sorted = list(b.emitSlotRead(holder), lists);
  move(b, [sorted, vector], [i32(b, 0), length], (place) => place);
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
      const [x, y] = [b.emitVecGet(from, i, F64, IN_BOUNDS), b.emitVecGet(from, j, F64, IN_BOUNDS)];
      const place = b.emitBinary("i32.add", i, taken(j, middle), I32);
      const rightFirst = after(x, y);
      b.emitVecSet(into, place, b.emitSelect(rightFirst, y, x, F64), IN_BOUNDS);
      b.emitSlotWrite(right, b.emitBinary("i32.add", j, rightFirst, I32));
      b.emitSlotWrite(left, b.emitBinary("i32.add", i, b.emitUnary("i32.eqz", rightFirst, I32), I32));
    },
  );
  const [i, j] = [b.emitSlotRead(left), b.emitSlotRead(right)];
  const ahead = taken(j, middle);
  move(b, [from, into], [i, middle], (place) => b.emitBinary("i32.add", place, ahead, I32));
  // The left run is spent, so what is left of the right one is where it belongs.
  move(b, [from, into], [j, high], (place) => place);
}

function move(
  b: IrFunctionBuilder,
  [from, into]: Pair,
  [start, end]: Pair,
  target: (place: IrValueId) => IrValueId,
): void {
  placeLoop(b, start, end, (place) =>
    b.emitVecSet(into, target(place), b.emitVecGet(from, place, F64, IN_BOUNDS), IN_BOUNDS),
  );
}
