// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8540, #8938) What the Atomics functions (`dynamic-atomics.ts`) do with an element's value by its content type: a
 * Number in the f64 arithmetic of an operator, a BigInt in the realm's. The write converts to the element type modulo
 * its width, so no operation here has to stay within it.
 */
import type { BigIntArithmetic } from "../../shared/contracts/bigint-arithmetic.js";
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import { TYPED_ARRAY_CONSTRUCTORS, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { bigintOf } from "./dynamic-bigint.js";
import { integerOrInfinity } from "./dynamic-number-steps.js";
import { bigintArithmetic } from "./dynamic-numeric-operators.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { whereBigIntElement } from "./dynamic-typed-array-content.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

/** The operations of AtomicReadModifyWrite (§25.4.3.17) that combine the old value with the operand. */
export type AtomicOperation = Extract<BigIntArithmetic, "add" | "and" | "or" | "subtract" | "xor">;
const NUMBER_OPERATIONS: Readonly<Record<AtomicOperation, IrBinop>> = {
  add: "f64.add",
  and: "js.bitand",
  or: "js.bitor",
  subtract: "f64.sub",
  xor: "js.bitxor",
};

/** The steps on the values of one content type. A converted operand is an f64 for Numbers, a carrier for BigInts. */
export interface AtomicContent {
  /** The kind of the element's value, as the carrier a read answers. */
  readonly kind: "number" | "bigint";
  /** ToBigInt or ToIntegerOrInfinity of the argument `value`. */
  readonly operand: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
  /** The carrier value of a converted operand. */
  readonly valueOf: (instr: IrInstr, operand: IrValueId, result: IrValueId) => IrInstr[];
  /** The element's value `old` combined with a converted operand, as a converted operand. */
  readonly combine: (
    instr: IrInstr,
    operation: AtomicOperation,
    old: IrValueId,
    operand: IrValueId,
    result: IrValueId,
  ) => IrInstr[];
  /** Whether the value `old` of an element of the type `type` has the bits a converted operand has there. */
  readonly sameBits: (
    instr: IrInstr,
    type: IrValueId,
    old: IrValueId,
    operand: IrValueId,
    result: IrValueId,
  ) => IrInstr[];
  /** The write of a converted operand. */
  readonly write: (typedArray: IrValueId, index: IrValueId, operand: IrValueId) => IrInstr;
}

/** Whether any of `tests` (at least one) holds, into the Boolean `result`. */
export const anyOf = (b: ObjectStaticBuilders, tests: readonly Arm[]): Arm =>
  tests.reduce((any, next) => (r) => {
    const [before, last] = [b.fresh(), b.fresh()];
    return [...any(before), ...next(last), booleanOf("i32.or", before, last, r)];
  });

/** Whether the element type `type` is the one at any of `positions` in the realm's list. */
export const isElementType = (b: ObjectStaticBuilders, type: IrValueId, positions: readonly number[]): Arm =>
  anyOf(
    b,
    positions.map((position) => (r) => {
      const code = b.fresh();
      return [i32Const(position, code), booleanOf("i32.eq", type, code, r)];
    }),
  );

const numeric = (op: IrBinop, lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
  kind: "binary",
  op,
  lhs,
  rhs,
  result,
  resultType: F64,
});

/** The bits of a Number element of the type `type`, as a mask of ToInt32's. */
function elementMask(b: ObjectStaticBuilders, type: IrValueId, result: IrValueId): IrInstr[] {
  const ofTypes = (...names: readonly TypedArrayConstructor[]) =>
    isElementType(
      b,
      type,
      names.map((name) => TYPED_ARRAY_CONSTRUCTORS.indexOf(name)),
    );
  const [byte, half, byteMask, halfMask, wordMask, wider] = Array.from({ length: 6 }, b.fresh);
  return [
    ...ofTypes("Int8Array", "Uint8Array")(byte!),
    ...ofTypes("Int16Array", "Uint16Array")(half!),
    numberConst(0xff, byteMask!),
    numberConst(0xffff, halfMask!),
    numberConst(-1, wordMask!),
    { kind: "select", condition: half!, whenTrue: halfMask!, whenFalse: wordMask!, result: wider!, resultType: F64 },
    { kind: "select", condition: byte!, whenTrue: byteMask!, whenFalse: wider!, result, resultType: F64 },
  ];
}

const numbers = (b: ObjectStaticBuilders): AtomicContent => ({
  kind: "number",
  operand: (instr, value, result) => integerOrInfinity(b, instr, value, result),
  valueOf: (instr, operand, result) => [b.intrinsic(instr, "js.number.box", [operand], result)],
  combine: (instr, operation, old, operand, result) => {
    const [number, zero, bits] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...b.toNumber(instr, old, number),
      // An infinite operand has the bits of 0.
      numberConst(0, zero),
      numeric("js.bitor", operand, zero, bits),
      numeric(NUMBER_OPERATIONS[operation], number, bits, result),
    ];
  },
  sameBits: (instr, type, old, operand, result) => {
    const [number, difference, mask, differing, zero] = Array.from({ length: 5 }, b.fresh);
    return [
      ...b.toNumber(instr, old, number!),
      numeric("js.bitxor", number!, operand, difference!),
      ...elementMask(b, type, mask!),
      numeric("js.bitand", difference!, mask!, differing!),
      numberConst(0, zero!),
      booleanOf("f64.eq", differing!, zero!, result),
    ];
  },
  write: (typedArray, index, operand) => realmCall("js.object.typed-array-set", [typedArray, index, operand]),
});

/** The bits of a BigInt element, 2^64 - 1. */
const BIGINT_ELEMENT_MASK = String(2n ** 64n - 1n);

const bigints = (b: ObjectStaticBuilders): AtomicContent => ({
  kind: "bigint",
  operand: (instr, value, result) => bigintOf(b, instr, value, result, "reject"),
  valueOf: (_, operand, result) => [carried(operand, result)],
  combine: (instr, operation, old, operand, result) => bigintArithmetic(b, instr, operation, [old, operand], result),
  sameBits: (instr, _, old, operand, result) => {
    const [difference, digits, text, mask, differing, zero, order] = Array.from({ length: 7 }, b.fresh);
    return [
      ...bigintArithmetic(b, instr, "xor", [old, operand], difference!),
      b.text(BIGINT_ELEMENT_MASK, digits!),
      carried(digits!, text!),
      realmCall("js.object.bigint-from-string", [text!], mask!),
      ...bigintArithmetic(b, instr, "and", [difference!, mask!], differing!),
      numberConst(0, zero!),
      realmCall("js.object.bigint-compare-number", [differing!, zero!], order!),
      booleanOf("f64.eq", order!, zero!, result),
    ];
  },
  write: (typedArray, index, operand) => realmCall("js.object.typed-array-set-converted", [typedArray, index, operand]),
});

/** `steps` over the content of the element type `type` (an i32). */
export const byContent = (b: ObjectStaticBuilders, type: IrValueId, steps: (content: AtomicContent) => Arm): Arm =>
  whereBigIntElement(b, type, steps(bigints(b)), steps(numbers(b)));
