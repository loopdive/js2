// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) The steps on one TypedArray that the constructors (`dynamic-typed-array.ts`), the statics and the
 * prototype's methods share, below all of them: a new TypedArray of a length or a view on a buffer, the element type
 * of a realm TypedArray constructor and the Set of one element.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { TYPED_ARRAY_CONSTRUCTORS } from "./builtin-prototype-keys.js";
import { toIndex, unlessUndefined } from "./dynamic-buffer.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, carried, numberConst } from "./dynamic-value-types.js";

/** The new TypedArray of the element type `element` (an i32, as `js.object.create-typed-array` takes it). */
export type Creation = (element: IrValueId) => Arm;

/** AllocateTypedArray (§23.2.5.1.1) of the Number `length` elements. */
export const allocated =
  (length: IrValueId): Creation =>
  (element) =>
  (r) => [realmCall("js.object.create-typed-array", [length, element], r)];

/** InitializeTypedArrayFromArrayBuffer (§23.2.5.1.3): a view of `element` on the realm ArrayBuffer `buffer`. */
export function fromBuffer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  [buffer, byteOffset, length]: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [offset, view, toEnd] = [b.fresh(), b.fresh(), b.fresh()];
  const window = (count: IrValueId) => realmCall("js.object.typed-array-length", [view, count]);
  return [
    ...toIndex(b, instr, byteOffset, offset),
    realmCall("js.object.create-typed-array-view", [buffer!, offset, element], view),
    ...unlessUndefined(
      b,
      instr,
      length,
      () => {
        const count = b.fresh();
        return [...toIndex(b, instr, length, count), window(count)];
      },
      [numberConst(NaN, toEnd), window(toEnd)],
    ),
    carried(view, result),
  ];
}

/**
 * (#8098) Set(`target`, ToString(`index`), `value`, true) of the TypedArray `target` at an integral `index`
 * (IntegerIndexedElementSet, §10.4.5.16): ToNumber of `value`, then the element write, nothing past its elements.
 */
export function setTypedArrayElement(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const number = b.fresh();
  return [...b.toNumber(instr, value, number), realmCall("js.object.typed-array-set", [target, index, number])];
}

/**
 * The element type of the TypedArray constructor the value `callee` is (an i32, -1 for any other value) and, as a
 * Boolean, whether it is one.
 */
export function realmElementOf(b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId) {
  const [element, none, found] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    element,
    found,
    instrs: [
      ...typedArrayElementOf(b, instr, callee, element),
      i32Const(-1, none),
      { kind: "binary", op: "i32.ne", lhs: element, rhs: none, result: found, resultType: BOOLEAN },
    ] satisfies IrInstr[],
  };
}

/** {@link realmElementOf}'s element type. */
function typedArrayElementOf(b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId, result: IrValueId): IrInstr[] {
  return TYPED_ARRAY_CONSTRUCTORS.reduceRight<Arm>(
    (otherwise, name, element) => (r) => {
      const [ctor, same] = [b.fresh(), b.fresh()];
      return [
        ...b.realmIntrinsic(`%${name}%`, ctor),
        b.intrinsic(instr, "js.value.strict_eq", [callee, ctor], same),
        b.branch(same, (s) => [i32Const(element, s)], otherwise, r, I32),
      ];
    },
    (r) => [i32Const(-1, r)],
  )(result);
}
