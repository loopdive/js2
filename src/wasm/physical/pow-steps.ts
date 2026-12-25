// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The steps of `pow` that work on the bits of a double (`src/stdlib/math/pow.ts`), with an f64-only ABI. Indices and
// exponents stay integers from the bits to the table: as numbers they would cost more than the rest of `pow`.
import type { NeutralFunction, PlainInstr } from "../model/neutral-instructions.js";
import { bitsOfParam, type LeafBody } from "./f64-words.js";

/** The bits of 0.7057, where the intervals start: 0x3fe6955500000000. */
const INTERVALS_START = 0x3fe6955500000000n;

/** The distance of `x` from the start of the intervals: 12 bits of octave, 7 bits of interval, 45 bits below. */
const DISTANCE: readonly PlainInstr[] = [
  ...bitsOfParam(0),
  { op: "i64.const", value: INTERVALS_START },
  { op: "i64.sub" },
];

/** `(x) ->` the k with x = 2^k * z and z in [0.7057, 1.4115), for a positive normal `x`. */
export function buildPowOctaveBody(): LeafBody {
  return {
    locals: [],
    body: [...DISTANCE, { op: "i64.const", value: 52n }, { op: "i64.shr_s" }, { op: "f64.convert_i64_s" }],
  };
}

/** `(x) ->` that z. */
export function buildPowReducedBody(): LeafBody {
  return {
    locals: [],
    body: [
      ...bitsOfParam(0),
      ...DISTANCE,
      { op: "i64.const", value: -(1n << 52n) },
      { op: "i64.and" },
      { op: "i64.sub" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}

/** Element `stride * (the low 7 bits of the i64 `index` leaves) + offset` of the array in the global `array`. */
function elementOf(
  index: readonly PlainInstr[],
  stride: number,
  offset: number,
  array: number,
  arrayType: number,
): NeutralFunction {
  return {
    locals: [],
    body: [
      { op: "global.get", index: array },
      ...index,
      { op: "i32.wrap_i64" },
      { op: "i32.const", value: 127 },
      { op: "i32.and" },
      { op: "i32.const", value: stride },
      { op: "i32.mul" },
      { op: "i32.const", value: offset },
      { op: "i32.add" },
      { op: "sequence.get", type: arrayType },
    ],
  };
}

/** `(x) ->` entry `offset` of the three that the table holds for the interval of z. */
export const buildPowIntervalEntryBody =
  (offset: number) =>
  (array: number, arrayType: number): NeutralFunction =>
    elementOf([...DISTANCE, { op: "i64.const", value: 45n }, { op: "i64.shr_u" }], 3, offset, array, arrayType);

/**
 * `(s) ->` entry `offset` of the two that the table holds for n mod 128, where `s` is n + 1.5 * 2^52: the low bits of
 * such a sum are those of the integer n.
 */
export const buildPowStepEntryBody =
  (offset: number) =>
  (array: number, arrayType: number): NeutralFunction =>
    elementOf(bitsOfParam(0), 2, offset, array, arrayType);

/** `(v, s) -> v * 2^floor(n / 128)` for the same `s`, where the result is a normal double. */
export function buildPowScaleBody(): LeafBody {
  return {
    locals: [],
    body: [
      ...bitsOfParam(0),
      ...bitsOfParam(1),
      { op: "i64.const", value: 7n },
      { op: "i64.shr_u" },
      { op: "i64.const", value: 52n },
      { op: "i64.shl" },
      { op: "i64.add" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}
