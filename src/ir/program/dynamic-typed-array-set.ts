// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8120) %TypedArray.prototype%'s methods that write a range of elements into the validated receiver, beside the
 * others (`dynamic-typed-array-methods.ts`): set, from an array-like or another TypedArray, and copyWithin, from the
 * receiver itself. A TypedArray source is copied through a clone (`copyThroughClone`), as it may share the receiver's
 * buffer.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { arrayLength, arrayLikeObject, lengthOfArrayLike } from "./dynamic-array-like.js";
import { branded } from "./dynamic-builtin-methods.js";
import { nonNegative, relativeIndex, relativeRange, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, typeErrorAnswer, TO_OBJECT } from "./dynamic-realm-calls.js";
import { copyElements, copyThroughClone } from "./dynamic-typed-array-elements.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

/** The read of a source's length into the Number `length`, and the copy of its first `count` elements. */
type ReadLength = (length: IrValueId) => IrInstr[];
type Copy = (count: IrValueId) => IrInstr[];

/**
 * %TypedArray%.prototype.set (§23.2.3.26) of the validated receiver: ToIntegerOrInfinity of the offset, the RangeError
 * where it is negative, then SetTypedArrayFromTypedArray of a TypedArray source and SetTypedArrayFromArrayLike of any
 * other value, ToObject first: each the RangeError where the source's length from the offset passes the receiver's
 * end, else the copy; the answer is `undefined`.
 */
export const typedArraySet =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [source, offset],
    } = call;
    const [whole, zero, negative, at] = Array.from({ length: 4 }, b.fresh);
    const outOfBounds: Arm = (s) => rangeErrorAnswer(b, instr, "offset is out of bounds", s);
    const fitting =
      (readLength: ReadLength, copy: Copy): Arm =>
      (s) => {
        const [length, last, targetLength, past] = Array.from({ length: 4 }, b.fresh);
        const copied: Arm = (t) => [...copy(length), b.intrinsic(instr, "js.value.undefined", [], t)];
        return [
          ...readLength(length),
          { kind: "binary", op: "f64.add", lhs: length, rhs: at, result: last, resultType: F64 },
          arrayLength(receiver, targetLength),
          { kind: "binary", op: "f64.gt", lhs: last, rhs: targetLength, result: past, resultType: BOOLEAN },
          b.branch(past, outOfBounds, copied, s, CARRIER),
        ];
      };
    const fromObject = (object: IrValueId): Arm =>
      branded(
        b,
        object,
        REALM_BRAND.typedArray,
        fitting(
          (length) => [arrayLength(object, length)],
          (count) => copyThroughClone(b, instr, "set index", object, [zero, count], receiver, at),
        ),
        fitting(
          (length) => lengthOfArrayLike(b, instr, object, length).instrs,
          (count) => copyElements(b, instr, "set index", object, [zero, count], receiver, at),
        ),
      );
    const fromSource: Arm = (s) => {
      if (source === undefined) return typeErrorAnswer(b, instr, TO_OBJECT, s);
      const object = b.fresh();
      const onString: Arm = (t) =>
        b.abort(instr, "%TypedArray%.prototype.set of a String: the realm lacks its index properties", t);
      const kinds = b.kinds.kindsOf(source);
      return [
        ...arrayLikeObject(b, instr, source, kinds, "%TypedArray%.prototype.set source", onString, object),
        ...fromObject(object)(s),
      ];
    };
    return [
      ...(offset === undefined ? [numberConst(0, whole)] : truncatedNumber(b, instr, offset, whole)),
      numberConst(0, zero),
      { kind: "binary", op: "f64.lt", lhs: whole, rhs: zero, result: negative, resultType: BOOLEAN },
      ...nonNegative(b, whole, at),
      b.branch(negative, outOfBounds, fromSource, r, CARRIER),
    ];
  };

/**
 * %TypedArray%.prototype.copyWithin (§23.2.3.6) of the validated receiver: the relative target, start and end in that
 * order, then the elements from start, as many as fit before both the end and the receiver's end, moved to the target;
 * the receiver is the answer.
 */
export const typedArrayCopyWithin =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [target, start, end],
    } = call;
    const [length, to, room, count, last] = Array.from({ length: 5 }, b.fresh);
    const range = relativeRange(b, instr, start, end, length);
    return [
      arrayLength(receiver, length),
      ...relativeIndex(b, instr, target, length, to),
      ...range.instrs,
      { kind: "binary", op: "f64.sub", lhs: length, rhs: to, result: room, resultType: F64 },
      b.intrinsic(instr, "math.min", [range.count, room], count),
      { kind: "binary", op: "f64.add", lhs: range.from, rhs: count, result: last, resultType: F64 },
      ...copyThroughClone(b, instr, "copyWithin index", receiver, [range.from, last], receiver, to),
      carried(receiver, r),
    ];
  };
