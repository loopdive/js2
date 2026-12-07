// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The steps the Array.prototype algorithms (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`) share over any array-like `this`:
 * ToObject of the receiver, LengthOfArrayLike (whose read of `length` CreateListFromArrayLike shares,
 * `dynamic-function-methods.ts`), the key of an index, and Set / DeletePropertyOrThrow with `true`.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import { canMakeWrapper } from "./dynamic-value-kinds.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  TO_OBJECT,
  argumentCount,
  getNamed,
  isStringObject,
  realmCall,
  typeError,
  typeErrorAnswer,
} from "./dynamic-realm-calls.js";
import { bySign, fromEnd, nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  STRING,
  booleanConst,
  carried,
  numberConst,
  statementIf,
  numberOf,
} from "./dynamic-value-types.js";
import { forEachArgument } from "./dynamic-index-loop.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { unlessStringObject } from "./own-property-guards.js";
import type { Arm } from "./dynamic-value-chains.js";

/**
 * The answer of pop, and of push without arguments, on a String or String object: their first write fails, as a
 * String's `length` is non-writable and its characters are non-configurable (pop deletes its last character or Sets
 * `length`, push Sets `length`), so the TypeError precedes any observable step.
 */
export const stringMutation =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string): Arm =>
  (result) =>
    typeErrorAnswer(b, instr, `Array.prototype.${method} cannot change a String's length or characters`, result);

/**
 * The `onString` of a method that reads a String's elements as an array-like (join): a String converts to its String
 * object like any primitive, and a String object reads through {@link unlessStringObject}.
 */
export const STRING_ELEMENTS = Symbol("string elements");

/**
 * ToObject(`this`) of `call` into the object `body` reads, into `result`; a String or a String object answers
 * `onString` instead (e.g. {@link stringMutation}), unless it is {@link STRING_ELEMENTS}. Null and undefined are
 * ToObject's TypeError. Omit `onString` for a method that keeps the boxed String as a whole value.
 */
export function arrayLikeReceiver(
  b: ObjectStaticBuilders,
  call: ReceiverCall,
  method: string,
  onString: Arm | typeof STRING_ELEMENTS | undefined,
  body: (object: IrValueId) => Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, detached } = call;
  const object = b.fresh();
  const toObject = b.kindChain(
    instr,
    receiver,
    object,
    (kind, r) => {
      if (kind === "string" && typeof onString === "function") return onString(r);
      const converted = toObjectOf(b, receiver, kind, r);
      if (!converted) return typeErrorAnswer(b, instr, TO_OBJECT, r);
      if (!canMakeWrapper(b.program.objects, converted.wrapper))
        return b.abort(instr, `Array.prototype.${method} receiver needs an unheld primitive wrapper`, r);
      return converted.instrs;
    },
    receiverKinds(b, receiver, detached),
    CARRIER,
  );
  if (onString === undefined) return [...toObject, ...body(object)(result)];
  if (onString === STRING_ELEMENTS)
    return [...toObject, ...unlessStringObject(b, instr, b.program, object, undefined, body(object))(result)];
  if (!b.program.objects.mayHoldStringObjects) return [...toObject, ...body(object)(result)];
  const stringObject = isStringObject(b, instr, object);
  return [...toObject, ...stringObject.instrs, b.branch(stringObject.string, onString, body(object), result, CARRIER)];
}

/** The instructions of a read of `length`, and the "length" key they build (for a later Set of it). */
export interface LengthRead {
  readonly instrs: IrInstr[];
  readonly key: IrValueId;
}

/**
 * Get(`object`, "length") truncated, at least 0, into `result`; the caller applies its limit. NaN and -0 become +0.
 */
export function readArrayLikeLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): LengthRead {
  const [value, whole] = [b.fresh(), b.fresh()];
  const length = getNamed(b, object, "length", value);
  return {
    key: length.key,
    instrs: [
      ...length.instrs,
      length.get,
      ...truncatedNumber(b, instr, value, whole),
      ...nonNegative(b, whole, result),
    ],
  };
}

/** LengthOfArrayLike(`object`) (§7.3.18): ToLength of its `length`, at most 2^53 - 1, into `result`. */
export function lengthOfArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): LengthRead {
  const [unbounded, max] = [b.fresh(), b.fresh()];
  const length = readArrayLikeLength(b, instr, object, unbounded);
  return {
    key: length.key,
    instrs: [
      ...length.instrs,
      numberConst(Number.MAX_SAFE_INTEGER, max),
      b.intrinsic(instr, "math.min", [unbounded, max], result),
    ],
  };
}

/** `positive` where the Number `value` is above 0, else `otherwise`, into the carrier `result`. */
export function wherePositive(
  b: ObjectStaticBuilders,
  value: IrValueId,
  positive: Arm,
  otherwise: Arm,
  result: IrValueId,
): IrInstr[] {
  const [zero, above] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    { kind: "binary", op: "f64.gt", lhs: value, rhs: zero, result: above, resultType: BOOLEAN },
    b.branch(above, positive, otherwise, result, CARRIER),
  ];
}

/**
 * (#7914) `present` over the argument `call` passes at `index`, else `absent`, into `result` of `type`: for an argument
 * whose absence differs from `undefined` (reduce's initial value, lastIndexOf's fromIndex, splice's counts). Known at
 * a method call's site; the vector's count decides in the realm's caller.
 */
export function whereArgument(
  b: ObjectStaticBuilders,
  call: ReceiverCall,
  index: number,
  present: (value: IrValueId) => Arm,
  absent: Arm,
  result: IrValueId,
  type: IrType,
): IrInstr[] {
  const vector = call.argumentVector;
  const value = call.args[index];
  if (vector === undefined || value === undefined) return value === undefined ? absent(result) : present(value)(result);
  const [count, position, passes] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    argumentCount(vector, count),
    numberConst(index, position),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: position, result: passes, resultType: BOOLEAN },
    b.branch(passes, present(value), absent, result, type),
  ];
}

/** The arguments a call passes from a position on: their `count` (its `instrs`), and a visit of each. */
export interface PassedArguments {
  readonly instrs: IrInstr[];
  readonly count: IrValueId;
  /** `visit` of each argument and its position from the first, in order; a vector's in the loop named `name`. */
  readonly each: (name: string, visit: (value: IrValueId, position: IrValueId) => IrInstr[]) => IrInstr[];
}

/**
 * (#7914) The arguments `call` passes from `from` on (push's, splice's items): known at a method call's site, read off
 * the vector in the realm's caller.
 */
export function argumentsFrom(b: ObjectStaticBuilders, call: ReceiverCall, from: number): PassedArguments {
  const count = b.fresh();
  const vector = call.argumentVector;
  if (vector === undefined) {
    const values = call.args.slice(from);
    return {
      instrs: [numberConst(values.length, count)],
      count,
      each: (_name, visit) =>
        values.flatMap((value, position) => {
          const at = b.fresh();
          return [numberConst(position, at), ...visit(value, at)];
        }),
    };
  }
  // From the first argument, the vector's count and index are the count and position themselves.
  if (from === 0)
    return {
      instrs: [argumentCount(vector, count)],
      count,
      each: (name, visit) => {
        const zero = b.fresh();
        return [numberConst(0, zero), ...forEachArgument(b, name, vector, zero, count, visit)];
      },
    };
  const [total, first, rest] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    instrs: [
      argumentCount(vector, total),
      numberConst(from, first),
      numberOf("f64.sub", total, first, rest),
      ...nonNegative(b, rest, count),
    ],
    count,
    each: (name, visit) =>
      forEachArgument(b, name, vector, first, total, (value, index) => {
        const position = b.fresh();
        return [numberOf("f64.sub", index, first, position), ...visit(value, position)];
      }),
  };
}

/**
 * (#7914) A relative index argument (indexOf's fromIndex, slice's and splice's start and end) into `result`:
 * ToIntegerOrInfinity(`value`) counted from `length` where it is negative, clamped to [0, `length`].
 */
export function relativeIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  length: IrValueId,
  result: IrValueId,
): IrInstr[] {
  return bySign(
    b,
    instr,
    value,
    (whole, r) => {
      const counted = b.fresh();
      return [fromEnd(whole, length, counted), ...nonNegative(b, counted, r)];
    },
    (whole, r) => {
      const positive = b.fresh();
      return [...nonNegative(b, whole, positive), b.intrinsic(instr, "math.min", [positive, length], r)];
    },
    result,
  );
}

/** ToString(`index`) of an integral Number as a property key, into `key`. */
export function indexKey(b: ObjectStaticBuilders, index: IrValueId, key: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [
    { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: text, resultType: STRING },
    carried(text, key),
  ];
}

/**
 * (#7914) CreateDataPropertyOrThrow(`target`, `key`, `value`) on a fresh realm array (ArraySpeciesCreate's), whose
 * define runs no program code and cannot fail.
 */
export function createDataProperty(
  b: ObjectStaticBuilders,
  target: IrValueId,
  key: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [numberConst(FULL_DATA_DESCRIPTOR, word), realmCall("js.object.define-data", [target, key, value, word])];
}

/** Nothing where `ok` holds, else the TypeError `message` (the `true` of Set and DeletePropertyOrThrow). */
function requireSuccess(b: ObjectStaticBuilders, ok: IrValueId, message: string): IrInstr {
  return statementIf(ok, [], typeError({ ...b, carrier: CARRIER }, message));
}

/** Set(`object`, `key`, `value`, true) by Array.prototype.<method>. */
export function setOrThrow(
  b: ObjectStaticBuilders,
  method: string,
  object: IrValueId,
  key: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const ok = b.fresh();
  return [
    realmCall("js.object.set", [object, key, value, object], ok),
    requireSuccess(b, ok, `Cannot set property in Array.prototype.${method}`),
  ];
}

/** DeletePropertyOrThrow(`object`, `key`) by Array.prototype.<method>. */
export function deleteOrThrow(b: ObjectStaticBuilders, method: string, object: IrValueId, key: IrValueId): IrInstr[] {
  const deleted = b.fresh();
  return [
    realmCall("js.object.delete", [object, key], deleted),
    requireSuccess(b, deleted, `Cannot delete property in Array.prototype.${method}`),
  ];
}

/** Set(`object`, "length", `length`, true) by Array.prototype.<method>, under the "length" key `key`. */
export function setLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  key: IrValueId,
  length: IrValueId,
): IrInstr[] {
  const boxed = b.fresh();
  return [b.intrinsic(instr, "js.number.box", [length], boxed), ...setOrThrow(b, method, object, key, boxed)];
}
