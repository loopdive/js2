// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { WRAPPER_DATA } from "./builtin-prototype-keys.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { readArrayLikeLength } from "./dynamic-function-methods.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeError, typeErrorThen } from "./dynamic-realm-calls.js";
import { mayHoldStringObjects } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";

const number = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result,
  resultType: F64,
});

function requireSuccess(b: ObjectStaticBuilders, cond: IrValueId, message: string): IrInstr {
  return {
    kind: "if.stmt",
    cond,
    then: [],
    else: typeError({ ...b, carrier: CARRIER }, message),
    result: null,
    resultType: null,
  };
}

/** Array.prototype.pop (§23.1.3.22) reads the last element, deletes it, then writes length, even for an empty receiver. */
export function arrayPop(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const object = b.fresh();
  const fail = (message: string, r: IrValueId) =>
    typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(instr, "js.value.undefined", [], r));
  // A String exotic's length is immutable and its character indices are non-configurable own data properties.
  const failOnString = (r: IrValueId) =>
    fail("Array.prototype.pop cannot remove a character or set a String's length", r);
  const toObject = b.kindChain(
    instr,
    receiver,
    object,
    (kind, r) => {
      if (kind === "string") return failOnString(r);
      const converted = toObjectOf(b, receiver, kind, r);
      if (!converted) return fail("Cannot convert undefined or null to object", r);
      if (converted.wrapper && !b.program.objects.wrappers.has(converted.wrapper))
        return b.abort(instr, "Array.prototype.pop receiver needs an unheld primitive wrapper", r);
      return converted.instrs;
    },
    receiverKinds(b, receiver, detached),
    CARRIER,
  );
  const pop = (r: IrValueId) => popObject(b, instr, object, r);
  if (!mayHoldStringObjects(b.program.objects)) return [...toObject, ...pop(result)];
  const [absent, data, string] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...toObject,
    { kind: "const", value: { kind: "null", ty: CARRIER }, result: absent, resultType: CARRIER },
    ...b.selectorCall("js.object.wrapper-data", [object, absent], WRAPPER_DATA.slot, data),
    b.intrinsic(instr, "js.value.is_string", [data], string),
    b.branch(string, failOnString, pop, result, CARRIER),
  ];
}

function popObject(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  const [unbounded, max, length, lengthText, lengthKey, zero, nonempty] = Array.from({ length: 7 }, b.fresh);
  const setLength = (value: IrValueId): IrInstr[] => {
    const [boxed, ok] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.number.box", [value], boxed),
      realmCall("js.object.set", [object, lengthKey, boxed, object], ok),
      requireSuccess(b, ok, "Cannot set length in Array.prototype.pop"),
    ];
  };
  return [
    ...readArrayLikeLength(b, instr, object, unbounded),
    number(Number.MAX_SAFE_INTEGER, max),
    b.intrinsic(instr, "math.min", [unbounded, max], length),
    b.text("length", lengthText),
    carried(lengthText, lengthKey),
    number(0, zero),
    { kind: "binary", op: "f64.gt", lhs: length, rhs: zero, result: nonempty, resultType: BOOLEAN },
    b.branch(
      nonempty,
      (element) => {
        const [one, index, text, key, deleted] = Array.from({ length: 5 }, b.fresh);
        return [
          number(1, one),
          { kind: "binary", op: "f64.sub", lhs: length, rhs: one, result: index, resultType: F64 },
          { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: text, resultType: STRING },
          carried(text, key),
          realmCall("js.object.get", [object, key, object], element),
          realmCall("js.object.delete", [object, key], deleted),
          requireSuccess(b, deleted, "Cannot delete property in Array.prototype.pop"),
          ...setLength(index),
        ];
      },
      (empty) => [...setLength(zero), b.intrinsic(instr, "js.value.undefined", [], empty)],
      result,
      CARRIER,
    ),
  ];
}
