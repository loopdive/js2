// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The steps the Array.prototype algorithms (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`) share over any array-like `this`:
 * ToObject of the receiver, LengthOfArrayLike, the key of an index, and Set / DeletePropertyOrThrow with `true`; and
 * the integer conversions LengthOfArrayLike shares with CreateListFromArrayLike (`dynamic-function-methods.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { WRAPPER_DATA } from "./builtin-prototype-keys.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { TO_OBJECT, getNamed, realmCall, typeError, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, STRING, carried, numberConst } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";

type Arm = (result: IrValueId) => IrInstr[];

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
 * The run-time abort for a String or String object whose index properties the method reads or defines: the realm
 * lacks a String's own index properties (indexOf), and push with arguments Sets an index before it fails on `length`.
 */
export const stringIndices =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string): Arm =>
  (result) =>
    b.abort(instr, `Array.prototype.${method} on a String: the realm lacks its index properties`, result);

/**
 * ToObject(`this`) of `call` into the object `body` reads, into `result`; a String or a String object answers
 * `onString` instead ({@link stringMutation} or {@link stringIndices}). Null and undefined are ToObject's TypeError.
 */
export function arrayLikeReceiver(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: string,
  onString: Arm,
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
      if (kind === "string") return onString(r);
      const converted = toObjectOf(b, receiver, kind, r);
      if (!converted) return typeErrorAnswer(b, instr, TO_OBJECT, r);
      if (converted.wrapper && !b.program.objects.wrappers.has(converted.wrapper))
        return b.abort(instr, `Array.prototype.${method} receiver needs an unheld primitive wrapper`, r);
      return converted.instrs;
    },
    receiverKinds(b, receiver, detached),
    CARRIER,
  );
  if (!b.program.objects.wrappers.has("String")) return [...toObject, ...body(object)(result)];
  const [absent, data, string] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...toObject,
    { kind: "const", value: { kind: "null", ty: CARRIER }, result: absent, resultType: CARRIER },
    ...b.selectorCall("js.object.wrapper-data", [object, absent], WRAPPER_DATA.slot, data),
    b.intrinsic(instr, "js.value.is_string", [data], string),
    b.branch(string, onString, body(object), result, CARRIER),
  ];
}

/** max(0, `value`) into `result` (NaN gives 0). */
export function nonNegative(b: ObjectStaticBuilders, value: IrValueId, result: IrValueId): IrInstr[] {
  const [zero, positive] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    { kind: "binary", op: "f64.gt", lhs: value, rhs: zero, result: positive, resultType: BOOLEAN },
    b.branch(
      positive,
      // `value + 0` is `value` itself for a positive value: the arm's own copy of it.
      (r) => [{ kind: "binary", op: "f64.add", lhs: value, rhs: zero, result: r, resultType: F64 }],
      (r) => [numberConst(0, r)],
      result,
      F64,
    ),
  ];
}

/** ToIntegerOrInfinity(`value`) (§7.1.5) into `result`, except that NaN stays NaN: each caller's clamp answers it. */
export function toIntegerOrInfinity(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const converted = b.fresh();
  return [
    ...b.toNumber(instr, value, converted),
    { kind: "unary", op: "f64.trunc", rand: converted, result, resultType: F64 },
  ];
}

/** Get(`object`, "length") through ToIntegerOrInfinity, at least 0, into `result`; the caller applies its limit. */
export function readArrayLikeLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [value, whole] = [b.fresh(), b.fresh()];
  const length = getNamed(b, object, "length", value);
  return [
    ...length.instrs,
    length.get,
    ...toIntegerOrInfinity(b, instr, value, whole),
    ...nonNegative(b, whole, result),
  ];
}

/**
 * LengthOfArrayLike(`object`) (§7.3.18): ToLength of its `length`, at most 2^53 - 1, into `result`; `max` holds
 * 2^53 - 1 after it, for a caller's own bound.
 */
export function lengthOfArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
  max = b.fresh(),
): IrInstr[] {
  const unbounded = b.fresh();
  return [
    ...readArrayLikeLength(b, instr, object, unbounded),
    numberConst(Number.MAX_SAFE_INTEGER, max),
    b.intrinsic(instr, "math.min", [unbounded, max], result),
  ];
}

/** `nonEmpty` where the LengthOfArrayLike `length` is above 0, else `empty` (where `length` is +0), into `result`. */
export function whereNonEmpty(
  b: ObjectStaticBuilders,
  length: IrValueId,
  nonEmpty: Arm,
  empty: Arm,
  result: IrValueId,
): IrInstr[] {
  const [zero, positive] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    { kind: "binary", op: "f64.gt", lhs: length, rhs: zero, result: positive, resultType: BOOLEAN },
    b.branch(positive, nonEmpty, empty, result, CARRIER),
  ];
}

/** ToString(`index`) of an integral Number as a property key, into `key`. */
export function indexKey(b: ObjectStaticBuilders, index: IrValueId, key: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [
    { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: text, resultType: STRING },
    carried(text, key),
  ];
}

/** Nothing where `ok` holds, else the TypeError `message` (the `true` of Set and DeletePropertyOrThrow). */
function requireSuccess(b: ObjectStaticBuilders, ok: IrValueId, message: string): IrInstr {
  return {
    kind: "if.stmt",
    cond: ok,
    then: [],
    else: typeError({ ...b, carrier: CARRIER }, message),
    result: null,
    resultType: null,
  };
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

/** Set(`object`, "length", `length`, true) by Array.prototype.<method>. */
export function setLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  length: IrValueId,
): IrInstr[] {
  const [text, key, boxed] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    b.text("length", text),
    carried(text, key),
    b.intrinsic(instr, "js.number.box", [length], boxed),
    ...setOrThrow(b, method, object, key, boxed),
  ];
}
