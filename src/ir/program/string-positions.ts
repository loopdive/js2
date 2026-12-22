// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7693) The integer arithmetic on string positions, written once for the String methods
 * (`string-method-algorithms.ts`) and a string's own index keys (`string-own-properties.ts`). A position is an i32:
 * ToIntegerOrInfinity saturates (`i32.trunc_sat_f64_s` maps NaN to 0 and ±∞ to the i32 bounds, which lie outside every
 * native string, whose length fits an i32), so clamping to the string after the saturation answers as the exact value.
 */
import type { IrBinop, IrInstr, IrUnop, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import { BOOLEAN, F64 } from "./dynamic-value-types.js";

/** +∞ as a position: past the end of every string. */
export const PAST_THE_END = 2 ** 31 - 1;

/** The first code unit of each surrogate half, and how many each half spans. */
const [LEADING, TRAILING, SURROGATES] = [0xd800, 0xdc00, 0x400];

/** The length of the native string `text`, a Number, into `result`. */
export const stringLength = (text: IrValueId, result: IrValueId): IrInstr => ({
  kind: "string.len",
  value: text,
  result,
  resultType: F64,
});

/** The position arithmetic, each value's instruction appended to `body`, the caller's buffer, as it is made. */
export type Positions = ReturnType<typeof positions>;

export function positions(fresh: () => IrValueId, body: IrInstr[]) {
  const emit = (instr: (result: IrValueId) => IrInstr): IrValueId => {
    const result = fresh();
    body.push(instr(result));
    return result;
  };
  const binary = (op: IrBinop, resultType: IrType) => (lhs: IrValueId, rhs: IrValueId) =>
    emit((result) => ({ kind: "binary", op, lhs, rhs, result, resultType }));
  const unary = (op: IrUnop, resultType: IrType) => (rand: IrValueId) =>
    emit((result) => ({ kind: "unary", op, rand, result, resultType }));
  const select = (condition: IrValueId, whenTrue: IrValueId, whenFalse: IrValueId) =>
    emit((result) => ({ kind: "select", condition, whenTrue, whenFalse, result, resultType: I32 }));
  const constant = (value: number) =>
    emit((result) => ({ kind: "const", value: { kind: "i32", value }, result, resultType: I32 }));
  const [add, sub] = [binary("i32.add", I32), binary("i32.sub", I32)];
  const below = binary("i32.lt_s", BOOLEAN);
  /** ToIntegerOrInfinity of the Number `number`. */
  const integer = unary("i32.trunc_sat_f64_s", I32);
  /** The Number of the position or index `at`. */
  const asNumber = unary("f64.convert_i32_s", F64);
  const min = (a: IrValueId, b: IrValueId) => select(below(a, b), a, b);
  const max = (a: IrValueId, b: IrValueId) => select(below(a, b), b, a);
  const both = binary("i32.and", BOOLEAN);
  /** (#8129) Whether `value` lies in `[first, first + count)`. */
  const inRange = (value: IrValueId, first: number, count: number) =>
    binary("i32.lt_u", BOOLEAN)(sub(value, constant(first)), constant(count));
  /** The code unit of the string carrier `string` at `at`; past the end, whose code unit is NaN, 0. */
  const unitAt = (string: IrValueId, at: IrValueId) =>
    integer(emit((result) => realmCall("js.object.string-char-code-at", [string, at], result)));
  return {
    constant,
    integer,
    asNumber,
    select,
    add,
    sub,
    below,
    min,
    max,
    unitAt,
    inRange,
    /** (#8360) Whether a surrogate pair of the string carrier `string` starts at `at`. */
    pairAt: (string: IrValueId, at: IrValueId) =>
      both(
        inRange(unitAt(string, at), LEADING, SURROGATES),
        inRange(unitAt(string, add(at, constant(1))), TRAILING, SURROGATES),
      ),
    both,
    /** The length of the native string `text`. */
    length: (text: IrValueId) => integer(emit((result) => stringLength(text, result))),
    /** Whether the Number `number` is NaN. */
    isNaN: (number: IrValueId) => binary("f64.ne", BOOLEAN)(number, number),
    /** Whether the Number `number`, whose ToIntegerOrInfinity is `at`, is an index below `length` (−0 is 0). */
    isIndex: (number: IrValueId, at: IrValueId, length: IrValueId) =>
      both(binary("f64.eq", BOOLEAN)(asNumber(at), number), binary("i32.lt_u", BOOLEAN)(at, length)),
    /** §22.1.3.22 step 4: `n` from the end where it is negative, clamped to `[0, length]`. */
    relative: (n: IrValueId, length: IrValueId) =>
      select(below(n, constant(0)), max(add(length, n), constant(0)), min(n, length)),
    /** The end of the one code unit at `at`: `at` itself, an empty substring, where it is past the end. */
    unitEnd: (at: IrValueId, length: IrValueId) => select(below(at, length), add(at, constant(1)), at),
  };
}
