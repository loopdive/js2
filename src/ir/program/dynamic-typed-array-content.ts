// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8653) A TypedArray's [[ContentType]] on the dynamic-value legalization, below the steps that use it
 * (`dynamic-typed-array-elements.ts`): the TypedArray constructors a program holds, the conversion of a value to an
 * element (§10.4.5.16 step 1: ToBigInt for a BigInt array, ToNumber for any other) and the TypeError where two
 * TypedArrays' content types differ. A program that holds no BigInt array has one content type and tests nothing.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  TYPED_ARRAY_CONSTRUCTORS,
  realmArrayElements,
  type BigIntArrayConstructor,
  type TypedArrayConstructor,
} from "./builtin-prototype-keys.js";
import { bigintOf } from "./dynamic-bigint.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeError } from "./dynamic-realm-calls.js";
import { anyOf, i32Const, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

const holdsBigInts = (program: LegalizationProgram): boolean => holdsFamily(program, "bigintArray");

/** The constructors of {@link realmArrayElements}: one's position is its element type, as the realm's contracts take it. */
const elementConstructors = (bigints: boolean): readonly (TypedArrayConstructor | BigIntArrayConstructor)[] =>
  realmArrayElements(bigints).map((element) => `${element}Array` as const);

/** The TypedArray constructors `program` holds. */
export const heldElementConstructors = (program: LegalizationProgram) => elementConstructors(holdsBigInts(program));

/** Every TypedArray constructor, whether a program holds it or not. */
export const ELEMENT_CONSTRUCTORS = elementConstructors(true);

/** Whether the element type `element` (an i32) holds BigInts, into the Boolean `result`. */
function isBigIntElement(b: ObjectStaticBuilders, element: IrValueId, result: IrValueId): IrInstr[] {
  const first = b.fresh();
  return [
    i32Const(TYPED_ARRAY_CONSTRUCTORS.length, first),
    { kind: "binary", op: "i32.ge_s", lhs: element, rhs: first, result, resultType: BOOLEAN },
  ];
}

/** Whether the element type `element` (an i32) is one of `names` (at least one). */
export const isElementType = (
  b: ObjectStaticBuilders,
  element: IrValueId,
  names: readonly (TypedArrayConstructor | BigIntArrayConstructor)[],
): Arm =>
  anyOf(
    b,
    names.map((name) => (r) => {
      const code = b.fresh();
      return [i32Const(ELEMENT_CONSTRUCTORS.indexOf(name), code), booleanOf("i32.eq", element, code, r)];
    }),
  );

/** `then` where the element type `element` (an i32) holds BigInts, else `otherwise`, each a carrier answer. */
export const whereBigIntElement = (b: ObjectStaticBuilders, element: IrValueId, then: Arm, otherwise: Arm): Arm =>
  holdsBigInts(b.program)
    ? (r) => {
        const ofBigInts = b.fresh();
        return [...isBigIntElement(b, element, ofBigInts), b.branch(ofBigInts, then, otherwise, r, CARRIER)];
      }
    : otherwise;

/** Whether the TypedArray `typedArray` holds BigInts, into the Boolean `result`. */
export function isBigIntArray(b: ObjectStaticBuilders, typedArray: IrValueId, result: IrValueId): IrInstr[] {
  const element = b.fresh();
  return [realmCall("js.object.typed-array-element", [typedArray], element), ...isBigIntElement(b, element, result)];
}

/** ToNumber of `value` (absent: `undefined`) into the f64 `result`. */
const toNumber = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId | undefined, result: IrValueId) =>
  value === undefined ? [numberConst(NaN, result)] : b.toNumber(instr, value, result);

/**
 * The conversion of `value` (absent: `undefined`) to an element of the TypedArray `target`, and the write of the
 * converted value at an integral index, which ignores an invalid one (TypedArraySetElement, §10.4.5.16), of `target`
 * or of another TypedArray of its content type.
 */
export function elementConversion(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  value: IrValueId | undefined,
): { readonly instrs: IrInstr[]; readonly write: (index: IrValueId, into?: IrValueId) => IrInstr } {
  const converted = b.fresh();
  if (!holdsBigInts(b.program))
    return {
      instrs: toNumber(b, instr, value, converted),
      write: (index, into = target) => realmCall("js.object.typed-array-set", [into, index, converted]),
    };
  const ofBigInts = b.fresh();
  return {
    instrs: [
      ...isBigIntArray(b, target, ofBigInts),
      b.branch(
        ofBigInts,
        (r) => bigintOf(b, instr, value, r, "reject"),
        (r) => {
          const number = b.fresh();
          return [...toNumber(b, instr, value, number), b.intrinsic(instr, "js.number.box", [number], r)];
        },
        converted,
        CARRIER,
      ),
    ],
    write: (index, into = target) => realmCall("js.object.typed-array-set-converted", [into, index, converted]),
  };
}

/** The TypeError where the TypedArray `typedArray` and the element type `element` (an i32) differ in content type. */
export function requireContentType(b: ObjectStaticBuilders, typedArray: IrValueId, element: IrValueId): IrInstr[] {
  if (!holdsBigInts(b.program)) return [];
  const [own, other, differ] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...isBigIntArray(b, typedArray, own),
    ...isBigIntElement(b, element, other),
    { kind: "binary", op: "i32.ne", lhs: own, rhs: other, result: differ, resultType: BOOLEAN },
    statementIf(
      differ,
      typeError({ ...b, carrier: CARRIER }, "Cannot mix BigInt and other types, use explicit conversions"),
    ),
  ];
}

/** {@link requireContentType} of two TypedArrays. */
export function requireSameContentType(b: ObjectStaticBuilders, one: IrValueId, other: IrValueId): IrInstr[] {
  if (!holdsBigInts(b.program)) return [];
  const element = b.fresh();
  return [realmCall("js.object.typed-array-element", [other], element), ...requireContentType(b, one, element)];
}
