// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The steps the Array.prototype algorithms (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`) share over any array-like `this`:
 * ToObject of the receiver, LengthOfArrayLike, the key of an index, and Set / DeletePropertyOrThrow with `true`.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { WRAPPER_DATA } from "./builtin-prototype-keys.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { readArrayLikeLength } from "./dynamic-function-methods.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeError, typeErrorThen } from "./dynamic-realm-calls.js";
import { CARRIER, STRING, carried, numberConst } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";

type Arm = (result: IrValueId) => IrInstr[];

/** The TypeError `message`, answering `undefined` into `result` where it is caught. */
export const failure = (b: ObjectStaticBuilders, instr: IrInstr, message: string, result: IrValueId): IrInstr[] =>
  typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(instr, "js.value.undefined", [], result));

/**
 * The answer of a method that writes `length` on a String or String object: its length is immutable and its character
 * indices are non-configurable, so the method's first failing Set or Delete is the TypeError.
 */
export const stringMutation =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string): Arm =>
  (result) =>
    failure(b, instr, `Array.prototype.${method} cannot change a String's length or characters`, result);

/**
 * ToObject(`this`) of `call` into the object `body` reads, into `result`; a String or a String object answers
 * `onString` instead, as the realm lacks their index properties. Null and undefined are ToObject's TypeError.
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
      if (!converted) return failure(b, instr, "Cannot convert undefined or null to object", r);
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

/** LengthOfArrayLike(`object`) (§7.3.18): ToLength of its `length`, at most 2^53 - 1. */
export function lengthOfArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [unbounded, max] = [b.fresh(), b.fresh()];
  return [
    ...readArrayLikeLength(b, instr, object, unbounded),
    numberConst(Number.MAX_SAFE_INTEGER, max),
    b.intrinsic(instr, "math.min", [unbounded, max], result),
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
