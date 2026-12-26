// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9110) `sequence.matches`: sixteen elements compared at once, with a vector of four for each comparison. Its answer
// is narrowed to one bit for each element, the one at the lowest address first.

import type { Instr } from "../../wasm/model/instructions.js";
import { MATCHED_ELEMENTS, type SequenceMatches } from "../../wasm/model/neutral-instructions.js";
import { get, i32, op, set } from "./emit.js";
import type { SequenceLayout } from "./record-layout.js";

const VECTOR_BYTES = 16;

/** What the vectors are asked, and whether the relation holds where that does or where it does not. */
const COMPARISONS = {
  lt: { compare: op("i32x4.lt_s"), holds: true },
  ge: { compare: op("i32x4.lt_s"), holds: false },
  gt: { compare: op("i32x4.gt_s"), holds: true },
  le: { compare: op("i32x4.gt_s"), holds: false },
} as const;

/** `[value] -> []`: `values` holds the value in each lane. */
export const keepInEachLane = (values: number): Instr[] => [op("i32x4.splat"), set(values)];

/** `[] -> [count]`, where the offset of the first element counts from `address`. */
export function countMatches(
  { relation, direction }: SequenceMatches,
  { elements, elementSize }: SequenceLayout,
  { address, values }: Readonly<Record<"address" | "values", number>>,
): Instr[] {
  const { compare, holds } = COMPARISONS[relation];
  const lowest = direction === 1 ? [] : [i32((MATCHED_ELEMENTS - 1) * elementSize), op("i32.sub")];
  const compareVector = (vector: number): Instr[] => [
    get(address),
    ...lowest,
    { op: "v128.load", align: 0, offset: elements.offset + vector * VECTOR_BYTES },
    get(values),
    compare,
  ];
  const compareTwo = (vector: number): Instr[] => [
    ...compareVector(vector),
    ...compareVector(vector + 1),
    op("i16x8.narrow_i32x4_s"),
  ];
  const bits = [...compareTwo(0), ...compareTwo(2), op("i8x16.narrow_i16x8_s"), op("i8x16.bitmask")];
  // A bit of one is an element that fails now, and one behind them all ends the count.
  const failing = holds ? op("i32.xor") : op("i32.or");
  const end = 1 << MATCHED_ELEMENTS;
  if (direction === 1) return [...bits, i32(holds ? 2 * end - 1 : end), failing, op("i32.ctz")];
  return [...bits, i32(MATCHED_ELEMENTS), op("i32.shl"), i32((holds ? -end : 0) | (end >> 1)), failing, op("i32.clz")];
}
