// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { isUncoercible, type BuiltinCall } from "./builtin-method-algorithms.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, tagAnswer } from "./dynamic-builtin-methods.js";
import {
  STRING_ELEMENTS,
  arrayLikeObject,
  indexKey,
  lengthOfArrayLike,
  type Elements,
  type ElementsOf,
} from "./dynamic-array-like.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, getNamed, realmCall } from "./dynamic-realm-calls.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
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
      joinElements(b, call.instr, elements.length, object, call.args[0], r);
    return elements.receive(join, result, STRING_ELEMENTS);
  };

/** Length is snapshotted before separator conversion. Every index uses ordinary Get, including holes. */
function joinElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  lengthOf: Elements["length"],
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
    ...lengthOf(object, length),
    ...separatorConversion(),
    numberConst(0, zero),
    ...emptyText(b, output),
    ...indexLoop(b, `${METHOD} index`, zero, length, visit),
    readSlot(output, result, CARRIER),
  ];
}

/**
 * §23.1.3.36 Array.prototype.toString of `receiver` (of `kinds`), into `result`: Get(ToObject(this), "join") called on
 * that object where it is callable, the realm's own join in place (no separator), else Object.prototype.toString's tag
 * of the object. OrdinaryToPrimitive of an array reaches it as a conversion method (`dynamic-builtin-methods.ts`).
 */
export function arrayToString(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  result: IrValueId,
): IrInstr[] {
  const [object, join, callable] = [b.fresh(), b.fresh(), b.fresh()];
  const read = getNamed(b, object, METHOD, join);
  const realmJoin = () =>
    identityTest(b, instr, realmMethodId("Array.prototype", METHOD), join, (r) =>
      joinElements(b, instr, (o, s) => lengthOfArrayLike(b, instr, o, s).instrs, object, undefined, r),
    );
  const called = builtinMethodChain(
    b,
    [realmJoin],
    (r) => callbackCall(b, instr, "Array.prototype.toString", join, object, [], r),
    CARRIER,
  );
  // ToObject answers the object itself or a primitive's wrapper; `undefined` and `null` threw.
  const objects = [
    ...new Set(kinds.filter((kind) => !isUncoercible(kind)).map((kind) => (IS_OBJECT[kind] ? kind : "object"))),
  ];
  return [
    ...arrayLikeObject(b, instr, receiver, kinds, "Array.prototype.toString receiver", undefined, object),
    ...read.instrs,
    read.get,
    b.intrinsic(instr, "js.value.is_function", [join], callable),
    b.branch(callable, called, tagAnswer(b, b.program, instr, object, objects), result, CARRIER),
  ];
}
