// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  indexKey,
  lengthOfArrayLike,
  setLength,
  setOrThrow,
  stringMutation,
  wherePositive,
} from "./dynamic-array-like.js";
import { callArguments } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

/** Where a method puts its arguments: the index of the first, and what makes room for them before. */
interface Place {
  readonly start: IrValueId;
  readonly instrs: IrInstr[];
}
type PlaceOf = (b: ObjectStaticBuilders, object: IrValueId, length: IrValueId, count: IrValueId) => Place;

/** Sets each argument `given` visits on `object`, in order, at `start` plus its position in the call. */
export const setArguments = (
  b: ObjectStaticBuilders,
  method: string,
  object: IrValueId,
  start: IrValueId,
  given: ReturnType<typeof callArguments>,
): IrInstr[] =>
  given.each((value, position) => {
    const [index, key] = [b.fresh(), b.fresh()];
    return [
      { kind: "binary", op: "f64.add", lhs: start, rhs: position, result: index, resultType: F64 },
      ...indexKey(b, index, key),
      ...setOrThrow(b, method, object, key, value),
    ];
  });

/**
 * Array.prototype.push (§23.1.3.23), and (#8512) unshift: `method` Sets its arguments at the indices from `placeOf` on,
 * in order, then `length`, and answers the new length; a length past 2^53 - 1 is the TypeError before any Set. A call
 * through the realm's built-in caller reads its arguments from the caller's vector. On a String, a call without
 * arguments is the TypeError of its Set of `length`; with arguments it would first define an index on the String
 * object, which the realm cannot: the run-time abort.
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
          { kind: "binary", op: "f64.add", lhs: length, rhs: count, result: end, resultType: F64 },
          numberConst(Number.MAX_SAFE_INTEGER, max),
          { kind: "binary", op: "f64.le", lhs: end, rhs: max, result: fits, resultType: BOOLEAN },
          b.branch(
            fits,
            (s) => {
              const place = placeOf(b, object, length, count);
              return [
                ...place.instrs,
                ...setArguments(b, method, object, place.start, given),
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
    return arrayLikeReceiver(b, call, method, onString(b, call, method), insert, result);
  };

const pushOrdinary = insertArguments("push", (_b, _object, length) => ({ start: length, instrs: [] }));

/** Array.prototype.push; one argument on a realm array with room is the realm's fast append. */
export function arrayPush(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { args, argumentVector } = call;
  const ordinary = (r: IrValueId) => pushOrdinary(b, call, r);
  if (argumentVector !== undefined || args.length !== 1) return ordinary(result);
  const [newLength, missed] = [b.fresh(), b.fresh()];
  return [
    realmCall("js.object.try-array-push-one", [call.receiver, args[0]!], newLength),
    { kind: "unary", op: "ref.is_null", rand: newLength, result: missed, resultType: BOOLEAN },
    b.branch(missed, ordinary, (r) => [carried(newLength, r)], result, CARRIER),
  ];
}

/** The run-time abort of push and unshift with arguments on a String or String object. */
const STRING_INDEX = "on a String: it would define an index on its String object, then fail to set its length";

/** `method` on a String: the TypeError without arguments, else the abort; a vector's count decides at run time. */
function onString(b: ObjectStaticBuilders, { instr, args, argumentVector }: BuiltinCall, method: string) {
  const mutation = stringMutation(b, instr, method);
  const indices = (r: IrValueId) => b.abort(instr, `Array.prototype.${method} ${STRING_INDEX}`, r);
  if (argumentVector === undefined) return args.length === 0 ? mutation : indices;
  return (r: IrValueId): IrInstr[] => {
    const count = b.fresh();
    return [argumentCount(argumentVector, count), ...wherePositive(b, count, indices, mutation, r)];
  };
}
