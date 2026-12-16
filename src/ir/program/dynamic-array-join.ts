// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { STRING_ELEMENTS, indexKey, type Elements, type ElementsOf } from "./dynamic-array-like.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";

import { appendText, emptyText } from "./slot-instrs.js";

const METHOD = "join";

/**
 * Array.prototype.join (including borrowed calls), and (#8070) %TypedArray.prototype%.join over `elementsOf`, reads the
 * actual receiver before visiting its indexed properties.
 */
export const arrayJoin =
  (elementsOf: ElementsOf) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const elements = elementsOf(b, call, METHOD);
    const join = (object: IrValueId) => (r: IrValueId) =>
      joinElements(b, call.instr, elements, object, call.args[0], r);
    return elements.receive(join, result, STRING_ELEMENTS);
  };

/** Length is snapshotted before separator conversion. Every index uses ordinary Get, including holes. */
function joinElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  elements: Elements,
  object: IrValueId,
  separator: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const [length, separatorText, zero] = Array.from({ length: 3 }, b.fresh);
  const output = b.slot(`${METHOD} output`, { kind: "externref" });
  const append = (text: IrValueId) => appendText(b, instr, output, text);
  const defaultSeparator = (r: IrValueId) => [b.text(",", r)];
  const separatorConversion = () => {
    if (separator === undefined) return defaultSeparator(separatorText);
    const missing = b.holds(instr, separator, ["undefined"]);
    return [
      ...missing.instrs,
      b.branch(missing.cond, defaultSeparator, (r) => b.stringOf(instr, separator, r), separatorText),
    ];
  };
  const visit = (index: IrValueId): IrInstr[] => {
    const [nonfirst, key, element, elementText] = Array.from({ length: 4 }, b.fresh);
    const absent = b.holds(instr, element, ["undefined", "null"]);
    return [
      { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
      statementIf(nonfirst, append(separatorText)),
      ...indexKey(b, index, key),
      realmCall("js.object.get", [object, key, object], element),
      ...absent.instrs,
      statementIf(absent.cond, [], [...b.stringOf(instr, element, elementText), ...append(elementText)]),
    ];
  };
  return [
    ...elements.length(object, length),
    ...separatorConversion(),
    numberConst(0, zero),
    ...emptyText(b, output),
    ...indexLoop(b, `${METHOD} index`, zero, length, visit),
    readSlot(output, result, CARRIER),
  ];
}
