// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8070) %TypedArray.prototype%'s methods by the callee's identity (§23.2.3), beside the constructors
 * (`dynamic-typed-array.ts`): ValidateTypedArray of the receiver, the TypeError for any other `this`, then the
 * method's algorithm. Where the specification defines one as Array.prototype's with [[ArrayLength]] for the length,
 * it is Array.prototype's own over {@link typedArrayElements}; a method the realm does not model yet is the run-time
 * abort, after the validation.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ITERATION_KINDS, type TypedArrayMethod } from "./builtin-prototype-keys.js";
import { arrayIteratorMethod } from "./dynamic-array-iterators.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayCallback, callbackMethod } from "./dynamic-array-callback.js";
import { arrayIncludes, arrayIndexOf, arrayLastIndexOf } from "./dynamic-array-index-of.js";
import { arrayAt } from "./dynamic-array-at.js";
import { arrayJoin, elementsToLocaleString } from "./dynamic-array-join.js";
import {
  arrayLength,
  requireInBounds,
  type ReceiverCheck,
  requireTypedArray,
  validateTypedArray,
  typedArrayElements,
} from "./dynamic-array-like.js";
import { arrayReduce } from "./dynamic-array-reduce.js";
import { reverseOf } from "./dynamic-array-reverse.js";
import { typedArraySort } from "./dynamic-array-sort.js";
import { DOWN, indexLoop, UP } from "./dynamic-index-loop.js";
import { relativeEnd, relativeIndex } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { typedArrayFilter, typedArrayMap, typedArraySlice, typedArraySubarray } from "./dynamic-typed-array-copies.js";
import { typedArrayCopyWithin, typedArraySet } from "./dynamic-typed-array-set.js";
import type { Arm } from "./dynamic-value-chains.js";
import { carried, numberConst } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

/**
 * %TypedArray.prototype%.fill (§23.2.3.9): ToNumber of the value once, the relative start and end, (#8168) the
 * TypeError where they left the receiver out of bounds, then each element between them written; the receiver is the
 * answer.
 */
const fill = (b: ObjectStaticBuilders, call: BuiltinCall): Arm => {
  const {
    instr,
    receiver,
    args: [value, start, end],
  } = call;
  return (r) => {
    const [length, number, from] = [b.fresh(), b.fresh(), b.fresh()];
    const to = relativeEnd(b, instr, end, length);
    return [
      arrayLength(receiver, length),
      ...(value === undefined ? [numberConst(NaN, number)] : b.toNumber(instr, value, number)),
      ...relativeIndex(b, instr, start, length, from),
      ...to.instrs,
      ...requireInBounds(b, receiver),
      ...indexLoop(b, "fill index", from, to.end, (index) => [
        realmCall("js.object.typed-array-set", [receiver, index, number]),
      ]),
      carried(receiver, r),
    ];
  };
};

/** The algorithm of the method `name` that runs `whole` of the receiver `check` admits. */
const checked =
  (check: ReceiverCheck) =>
  (name: TypedArrayMethod, whole: (b: ObjectStaticBuilders, call: BuiltinCall) => Arm): Algorithm =>
  (b, call, result) =>
    check(b, call, name, whole(b, call), result);
const validated = checked(validateTypedArray);
/** (#8168) `set` and `subarray` test the bounds only after converting their arguments (§23.2.3.26, §23.2.3.30). */
const required = checked(requireTypedArray);

const ALGORITHMS: ReadonlyMap<TypedArrayMethod, Algorithm> = new Map([
  ["at", arrayAt(typedArrayElements)],
  ["copyWithin", validated("copyWithin", typedArrayCopyWithin)],
  ["every", arrayCallback("every", typedArrayElements)],
  ["fill", validated("fill", fill)],
  ["filter", callbackMethod("filter", typedArrayFilter, typedArrayElements)],
  ["find", arrayCallback("find", typedArrayElements)],
  ["findIndex", arrayCallback("findIndex", typedArrayElements)],
  ["findLast", arrayCallback("findLast", typedArrayElements)],
  ["findLastIndex", arrayCallback("findLastIndex", typedArrayElements)],
  ["forEach", arrayCallback("forEach", typedArrayElements)],
  ["includes", arrayIncludes(typedArrayElements)],
  ["indexOf", arrayIndexOf(typedArrayElements)],
  ["join", arrayJoin(typedArrayElements)],
  ["lastIndexOf", arrayLastIndexOf(typedArrayElements)],
  ["map", callbackMethod("map", typedArrayMap, typedArrayElements)],
  ["reduce", arrayReduce("reduce", UP)(typedArrayElements)],
  ["reduceRight", arrayReduce("reduceRight", DOWN)(typedArrayElements)],
  ["reverse", reverseOf(typedArrayElements)],
  ["set", required("set", typedArraySet)],
  ["slice", validated("slice", typedArraySlice)],
  ["some", arrayCallback("some", typedArrayElements)],
  ["sort", typedArraySort(typedArrayElements)],
  ["subarray", required("subarray", typedArraySubarray)],
  ["toLocaleString", elementsToLocaleString(typedArrayElements)],
  ...ITERATION_KINDS.map((kind): [TypedArrayMethod, Algorithm] => [
    kind,
    arrayIteratorMethod(kind, typedArrayElements),
  ]),
]);

/** The %TypedArray.prototype% method `name` called on the receiver of `call`, into the carrier `result`. */
export function typedArrayMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: TypedArrayMethod,
  result: IrValueId,
): IrInstr[] {
  const algorithm = ALGORITHMS.get(name);
  if (algorithm) return algorithm(b, call, result);
  const unmodelled: Arm = (r) => b.abort(call.instr, `%TypedArray%.prototype.${name} on a TypedArray`, r);
  return validateTypedArray(b, call, name, unmodelled, result);
}
