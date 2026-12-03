// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { readArrayLikeLength } from "./dynamic-function-methods.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { canMakeWrapper } from "./dynamic-value-kinds.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { unlessStringObject } from "./own-property-guards.js";

const statement = { result: null, resultType: null };
const number = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result,
  resultType: F64,
});
const read = (slotIndex: number, result: IrValueId, resultType = F64): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result,
  resultType,
});
const write = (slotIndex: number, value: IrValueId): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value,
  ...statement,
});
const when = (cond: IrValueId, then: IrInstr[], otherwise: IrInstr[] = []): IrInstr => ({
  kind: "if.stmt",
  cond,
  then,
  else: otherwise,
  ...statement,
});

/** Array.prototype.join (including borrowed calls) reads the actual receiver before visiting its indexed properties. */
export function arrayJoin(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const object = b.fresh();
  const toObject = b.kindChain(
    instr,
    receiver,
    object,
    (kind, r) => {
      const converted = toObjectOf(b, receiver, kind, r);
      if (!converted)
        return typeErrorThen(
          { ...b, carrier: CARRIER },
          "Cannot convert undefined or null to object",
          b.intrinsic(instr, "js.value.undefined", [], r),
        );
      if (!canMakeWrapper(b.program.objects, converted.wrapper))
        return b.abort(instr, "Array.prototype.join receiver needs an unheld primitive wrapper", r);
      return converted.instrs;
    },
    receiverKinds(b, receiver, detached),
    CARRIER,
  );
  const join = (r: IrValueId) => joinElements(b, instr, object, call.args[0], r);
  return [...toObject, ...unlessStringObject(b, instr, b.program, object, undefined, join)(result)];
}

/** Length is snapshotted before separator conversion. Every index uses ordinary Get, including holes. */
function joinElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  separator: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const [unbounded, max, length, separatorText, zero, one, empty, initial] = Array.from({ length: 8 }, b.fresh);
  const [current, more, index, nonfirst, indexText, key, element, elementText, next] = Array.from(
    { length: 9 },
    b.fresh,
  );
  const output = b.slot("join output", { kind: "externref" });
  const i = b.slot("join index", { kind: "f64" });
  const append = (text: IrValueId): IrInstr[] => {
    const [stored, previous, joined, carrier] = Array.from({ length: 4 }, b.fresh);
    return [
      read(output, stored, CARRIER),
      b.intrinsic(instr, "js.value.as_string", [stored], previous),
      b.concat(previous, text, joined),
      carried(joined, carrier),
      write(output, carrier),
    ];
  };
  const defaultSeparator = (r: IrValueId) => [b.text(",", r)];
  const separatorConversion = () => {
    if (separator === undefined) return defaultSeparator(separatorText);
    const missing = b.holds(instr, separator, ["undefined"]);
    return [
      ...missing.instrs,
      b.branch(missing.cond, defaultSeparator, (r) => b.stringOf(instr, separator, r), separatorText),
    ];
  };
  const absent = b.holds(instr, element, ["undefined", "null"]);
  return [
    ...readArrayLikeLength(b, instr, object, unbounded),
    number(Number.MAX_SAFE_INTEGER, max),
    b.intrinsic(instr, "math.min", [unbounded, max], length),
    ...separatorConversion(),
    number(0, zero),
    number(1, one),
    b.text("", empty),
    carried(empty, initial),
    write(output, initial),
    write(i, zero),
    {
      kind: "while.loop",
      cond: [
        read(i, current),
        { kind: "binary", op: "f64.lt", lhs: current, rhs: length, result: more, resultType: BOOLEAN },
      ],
      condValue: more,
      body: [
        read(i, index),
        { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
        when(nonfirst, append(separatorText)),
        { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: indexText, resultType: STRING },
        carried(indexText, key),
        realmCall("js.object.get", [object, key, object], element),
        ...absent.instrs,
        when(absent.cond, [], [...b.stringOf(instr, element, elementText), ...append(elementText)]),
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        write(i, next),
      ],
      ...statement,
    },
    read(output, result, CARRIER),
  ];
}
