// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { TO_OBJECT, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";
import { unlessStringObject } from "./own-property-guards.js";

const statement = { result: null, resultType: null };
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
      if (!converted) return typeErrorAnswer(b, instr, TO_OBJECT, r);
      if (converted.wrapper && !b.program.objects.wrappers.has(converted.wrapper))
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
  const [length, separatorText, zero, one, empty, initial] = Array.from({ length: 6 }, b.fresh);
  const [current, more, index, nonfirst, key, element, elementText, next] = Array.from({ length: 8 }, b.fresh);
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
    ...lengthOfArrayLike(b, instr, object, length),
    ...separatorConversion(),
    numberConst(0, zero),
    numberConst(1, one),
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
        ...indexKey(b, index, key),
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
