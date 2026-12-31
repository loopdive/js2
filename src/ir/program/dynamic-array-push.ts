// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  lengthOfArrayLike,
  setGivenOrThrow,
  setLength,
  stringMutation,
  unlessAnsweredByRealm,
  wherePositive,
} from "./dynamic-array-like.js";
import { callArguments } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, numberConst, sum } from "./dynamic-value-types.js";

/** Where a method puts its arguments: the index of the first, and what makes room for them before. */
interface Place {
  readonly start: IrValueId;
  readonly instrs: IrInstr[];
}
type PlaceOf = (b: ObjectStaticBuilders, object: IrValueId, length: IrValueId, count: IrValueId) => Place;

/** Sets each argument `given` visits on `object`, in order, at `start` plus its position in the call. */
export const setArguments = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  start: IrValueId,
  given: ReturnType<typeof callArguments>,
): IrInstr[] =>
  given.each((value, position) => {
    const index = b.fresh();
    return [sum(start, position, index), ...setGivenOrThrow(b, instr, method, object, index, value)];
  });

/**
 * Array.prototype.push (§23.1.3.23), and (#8512) unshift: `method` Sets its arguments at the indices from `placeOf` on,
 * in order, then `length`, and answers the new length; a length past 2^53 - 1 is the TypeError before any Set. A call
 * through the realm's built-in caller reads its arguments from the caller's vector. (#9735) On a String, the Set of
 * `length` is the TypeError; a program without String objects has none to see the elements before.
 */
export const insertArguments =
  (method: string, placeOf: PlaceOf) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr } = call;
    const insert =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const [length, count, end, max, fits] = Array.from({ length: 5 }, b.fresh);
        const read = lengthOfArrayLike(b, instr, object, length);
        const given = callArguments(b, `${method} index`, call, count);
        return [
          ...read.instrs,
          given.count,
          sum(length, count, end),
          numberConst(Number.MAX_SAFE_INTEGER, max),
          { kind: "binary", op: "f64.le", lhs: end, rhs: max, result: fits, resultType: BOOLEAN },
          b.branch(
            fits,
            (s) => {
              const place = placeOf(b, object, length, count);
              return [
                ...place.instrs,
                ...setArguments(b, instr, method, object, place.start, given),
                ...setLength(b, instr, method, object, read.key, end),
                b.intrinsic(instr, "js.number.box", [end], s),
              ];
            },
            (s) => typeErrorAnswer(b, instr, `Array.prototype.${method} would make the length exceed 2^53 - 1`, s),
            r,
            CARRIER,
          ),
        ];
      };
    const onString = b.program.objects.mayHoldStringObjects ? undefined : stringMutation(b, instr, method);
    return arrayLikeReceiver(b, call, method, onString, insert, result);
  };

/** `insertAll`, but that the realm's `insert` tries a call with one argument first. */
export const insertOne =
  (insert: "js.object.try-array-push-one" | "js.object.try-array-unshift-one", insertAll: Algorithm): Algorithm =>
  (b, call, result) => {
    const [value, ...others] = call.args;
    const ordinary: Arm = (r) => insertAll(b, call, r);
    if (call.argumentVector !== undefined || value === undefined || others.length > 0) return ordinary(result);
    return unlessAnsweredByRealm(b, insert, [call.receiver, value], ordinary)(result);
  };

const pushOrdinary = insertArguments("push", (_b, _object, length) => ({ start: length, instrs: [] }));

/** Array.prototype.push. */
export const arrayPush = insertOne("js.object.try-array-push-one", pushOrdinary);
