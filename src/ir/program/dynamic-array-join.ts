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
import { appendText, countedLoop, emptyText, number, read, when, type LoopConstants } from "./slot-instrs.js";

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
  const [unbounded, max, length, separatorText] = Array.from({ length: 4 }, b.fresh);
  const output = b.slot("join output", { kind: "externref" });
  const append = (text: IrValueId): IrInstr[] => appendText(b, instr, output, text);
  const defaultSeparator = (r: IrValueId) => [b.text(",", r)];
  const separatorConversion = () => {
    if (separator === undefined) return defaultSeparator(separatorText);
    const missing = b.holds(instr, separator, ["undefined"]);
    return [
      ...missing.instrs,
      b.branch(missing.cond, defaultSeparator, (r) => b.stringOf(instr, separator, r), separatorText),
    ];
  };
  const element = (index: IrValueId, { zero }: LoopConstants): IrInstr[] => {
    const [nonfirst, indexText, key, value, elementText] = Array.from({ length: 5 }, b.fresh);
    const absent = b.holds(instr, value, ["undefined", "null"]);
    return [
      { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
      when(nonfirst, append(separatorText)),
      { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: indexText, resultType: STRING },
      carried(indexText, key),
      realmCall("js.object.get", [object, key, object], value),
      ...absent.instrs,
      when(absent.cond, [], [...b.stringOf(instr, value, elementText), ...append(elementText)]),
    ];
  };
  return [
    ...readArrayLikeLength(b, instr, object, unbounded),
    number(Number.MAX_SAFE_INTEGER, max),
    b.intrinsic(instr, "math.min", [unbounded, max], length),
    ...separatorConversion(),
    ...emptyText(b, output),
    ...countedLoop(b, length, b.slot("join index", { kind: "f64" }), element),
    read(output, result, CARRIER),
  ];
}
