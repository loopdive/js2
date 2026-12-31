// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8120) %TypedArray.prototype%'s methods that write a range of elements into the validated receiver, beside the
 * others (`dynamic-typed-array-methods.ts`): set, from an array-like or another TypedArray, and copyWithin, from the
 * receiver itself. A TypedArray source may share the receiver's buffer (`copyTypedArray`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import {
  arrayLength,
  arrayLikeObject,
  lengthOfArrayLike,
  requireInBounds,
  requireMutable,
} from "./dynamic-array-like.js";
import { branded } from "./dynamic-builtin-methods.js";
import { nonNegative, relativeMove, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, typeErrorAnswer, TO_OBJECT } from "./dynamic-realm-calls.js";
import { requireSameContentType } from "./dynamic-typed-array-content.js";
import { copyBytes, copyElements, copyTypedArray, whereAny } from "./dynamic-typed-array-elements.js";
import { moveWithin } from "./dynamic-typed-array-resize.js";
import type { Arm } from "./dynamic-value-chains.js";
import { isOrdinaryObject, toObjectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

/**
 * %TypedArray%.prototype.set (§23.2.3.26) of a TypedArray receiver: (#9725) the TypeError where its buffer is
 * immutable, ToIntegerOrInfinity of the offset, the RangeError where it is negative, (#8168) the TypeError where the
 * receiver is out of bounds, then SetTypedArrayFromTypedArray of a TypedArray source (the TypeError where it is out of
 * bounds) and SetTypedArrayFromArrayLike of any other value, ToObject first: each the RangeError where the source's
 * length from the offset passes the receiver's end, else the copy; the answer is `undefined`.
 */
export const typedArraySet =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [source, offset],
    } = call;
    const [whole, zero, negative, at, targetLength] = Array.from({ length: 5 }, b.fresh);
    const outOfBounds: Arm = (s) => rangeErrorAnswer(b, instr, "offset is out of bounds", s);
    const fitting =
      (readLength: (length: IrValueId) => IrInstr[], copy: (count: IrValueId) => IrInstr[]): Arm =>
      (s) => {
        const [length, last, past] = Array.from({ length: 3 }, b.fresh);
        const copied: Arm = (t) => [...copy(length), b.intrinsic(instr, "js.value.undefined", [], t)];
        return [
          ...readLength(length),
          { kind: "binary", op: "f64.add", lhs: length, rhs: at, result: last, resultType: F64 },
          { kind: "binary", op: "f64.gt", lhs: last, rhs: targetLength, result: past, resultType: BOOLEAN },
          b.branch(past, outOfBounds, copied, s, CARRIER),
        ];
      };
    const fromTypedArray = (object: IrValueId): Arm =>
      fitting(
        (length) => [
          ...requireInBounds(b, object),
          ...requireSameContentType(b, receiver, object),
          arrayLength(object, length),
        ],
        (count) => copyTypedArray(b, instr, object, count, receiver, at),
      );
    const fromArrayLike = (object: IrValueId): Arm =>
      fitting(
        (length) => lengthOfArrayLike(b, instr, object, length).instrs,
        (count) => copyElements(b, instr, "set index", object, [zero, count], receiver, at),
      );
    // (#9028) Only an ordinary object carries a brand: a function and a proxy, one of a TypedArray too, are array-likes.
    const fromObject = (object: IrValueId, kinds: readonly CarrierKind[]): Arm => {
      const ordinary = branded(b, object, REALM_BRAND.typedArray, fromTypedArray(object), fromArrayLike(object));
      return (s) =>
        b.answeringProxies.splitKinds(
          instr,
          object,
          isOrdinaryObject,
          ordinary,
          () => fromArrayLike(object),
          s,
          CARRIER,
          kinds,
        );
    };
    const fromSource: Arm = (s) => {
      if (source === undefined) return typeErrorAnswer(b, instr, TO_OBJECT, s);
      const object = b.fresh();
      const kinds = b.kinds.kindsOf(source);
      return [
        ...requireInBounds(b, receiver),
        // Before the source's `length`, whose getter may resize or detach the receiver's buffer (§23.2.3.26.2 step 3).
        arrayLength(receiver, targetLength),
        ...arrayLikeObject(b, instr, source, kinds, "%TypedArray%.prototype.set source", undefined, object),
        ...fromObject(object, toObjectKinds(kinds))(s),
      ];
    };
    // ToIntegerOrInfinity, not ToIndex: an offset past 2^53 - 1 is the RangeError only after the source's length is read.
    return [
      ...requireMutable(b, receiver),
      ...(offset === undefined ? [numberConst(0, whole)] : truncatedNumber(b, instr, offset, whole)),
      numberConst(0, zero),
      { kind: "binary", op: "f64.lt", lhs: whole, rhs: zero, result: negative, resultType: BOOLEAN },
      ...nonNegative(b, whole, at),
      b.branch(negative, outOfBounds, fromSource, r, CARRIER),
    ];
  };

/**
 * %TypedArray%.prototype.copyWithin (§23.2.3.6) of the validated receiver: the relative target, start and end in that
 * order, then the elements from start, as many as fit before both the end and the receiver's end, (#8692) where a
 * conversion resized it too, moved to the target, (#8571) where there are any: only then does a receiver a conversion
 * detached throw. The receiver is the answer.
 */
export const typedArrayCopyWithin =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const { instr, receiver, args } = call;
    const [length, shift] = [b.fresh(), b.fresh()];
    const { to, from, count, last, instrs } = relativeMove(b, instr, args, length);
    return [
      arrayLength(receiver, length),
      ...instrs,
      ...whereAny(b, count, [
        ...requireInBounds(b, receiver),
        { kind: "binary", op: "f64.sub", lhs: to, rhs: from, result: shift, resultType: F64 },
        ...moveWithin(b, instr, receiver, { from, last, to }, (end) =>
          copyBytes(b, "count of a clone", receiver, [from, end], receiver, shift, b.fresh()),
        ),
      ]),
      carried(receiver, r),
    ];
  };
