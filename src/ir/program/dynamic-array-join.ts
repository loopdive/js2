// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { STRING_ELEMENTS, arrayLikeReceiver, indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { appendText, countedLoop, emptyText, read, when, type LoopConstants } from "./slot-instrs.js";

const METHOD = "join";

/** Array.prototype.join (including borrowed calls) reads the actual receiver before visiting its indexed properties. */
export function arrayJoin(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const join = (object: IrValueId) => (r: IrValueId) => joinElements(b, call.instr, object, call.args[0], r);
  return arrayLikeReceiver(b, call, METHOD, STRING_ELEMENTS, join, result);
}

/** Length is snapshotted before separator conversion. Every index uses ordinary Get, including holes. */
function joinElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  separator: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const [length, separatorText] = [b.fresh(), b.fresh()];
  const output = b.slot(`${METHOD} output`, { kind: "externref" });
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
    const [nonfirst, key, value, elementText] = Array.from({ length: 4 }, b.fresh);
    const absent = b.holds(instr, value, ["undefined", "null"]);
    return [
      { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
      when(nonfirst, append(separatorText)),
      ...indexKey(b, index, key),
      realmCall("js.object.get", [object, key, object], value),
      ...absent.instrs,
      when(absent.cond, [], [...b.stringOf(instr, value, elementText), ...append(elementText)]),
    ];
  };
  return [
    ...lengthOfArrayLike(b, instr, object, length).instrs,
    ...separatorConversion(),
    ...emptyText(b, output),
    ...countedLoop(b, length, b.slot(`${METHOD} index`, { kind: "f64" }), element),
    read(output, result, CARRIER),
  ];
}
