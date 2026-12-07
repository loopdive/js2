// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Array.prototype.join (§23.1.3.18) and (#7914) the two methods written over it: toString (§23.1.3.36), which calls
 * the `join` its array holds (else answers Object.prototype.toString's tag), and toLocaleString (§23.1.3.32), join's
 * loop over each element's own toLocaleString.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { STRING_ELEMENTS, arrayLikeReceiver, indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { identityTest, builtinMethodChain, tagAnswer } from "./dynamic-builtin-methods.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";
import { appendText, emptyText } from "./slot-instrs.js";

/** An element's text, from the element (never `undefined` or `null`), into `text`. */
type ElementText = (element: IrValueId, text: IrValueId) => IrInstr[];

/** Array.prototype.join (including borrowed calls) reads the actual receiver before visiting its indexed properties. */
export function arrayJoin(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const join = (object: IrValueId) => (r: IrValueId) =>
    joinElements(b, call.instr, object, call.args[0], (element, text) => b.stringOf(call.instr, element, text), r);
  return arrayLikeReceiver(b, call, "join", STRING_ELEMENTS, join, result);
}

/**
 * toString: Get(array, "join"), then the realm's join on the array where it is %Array.prototype.join%, Call(join,
 * array) where it is any other callable, else Object.prototype.toString's tag of the array.
 */
export function arrayToString(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const answer =
    (array: IrValueId): Arm =>
    (r) => {
      const [join, callable] = [b.fresh(), b.fresh()];
      const read = getNamed(b, array, "join", join);
      const realmJoin = () =>
        identityTest(b, instr, realmMethodId("Array.prototype", "join"), join, (s) =>
          joinElements(b, instr, array, undefined, (element, text) => b.stringOf(instr, element, text), s),
        );
      const other: Arm = (s) => [
        ...b.anyKind(instr, ["function"], join, callable),
        b.branch(callable, (t) => invoke(b, instr, array, join, t), tagAnswer(b, b.program, instr, array), s, CARRIER),
      ];
      return [...read.instrs, read.get, ...builtinMethodChain(b, [realmJoin], other, CARRIER)(r)];
    };
  return arrayLikeReceiver(b, call, "toString", undefined, answer, result);
}

/**
 * toLocaleString: join's loop with the separator ",", each element's text ToString(Invoke(element, "toLocaleString")).
 * A primitive element's method is its prototype's built-in, which the realm cannot call yet: the run-time abort.
 */
export function arrayToLocaleString(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const localeText: ElementText = (element, text) => {
    const answer = b.fresh();
    const viaObject = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
      if (!IS_OBJECT[kind]) return b.abort(instr, "Array.prototype.toLocaleString of a primitive element", r);
      const method = b.fresh();
      const read = getNamed(b, element, "toLocaleString", method);
      return [...read.instrs, read.get, ...invoke(b, instr, element, method, r)];
    };
    return [
      ...b.kindChain(instr, element, answer, viaObject, b.kinds.kindsOf(element), CARRIER),
      ...b.stringOf(instr, answer, text),
    ];
  };
  const join = (object: IrValueId) => (r: IrValueId) => joinElements(b, instr, object, undefined, localeText, r);
  return arrayLikeReceiver(b, call, "toLocaleString", STRING_ELEMENTS, join, result);
}

/** Call(`method`, `receiver`) without arguments into `result`; without the dispatcher, the run-time abort. */
function invoke(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  method: IrValueId,
  result: IrValueId,
): IrInstr[] {
  if (!b.program.objects.functions) return b.abort(instr, "Array method call requires the realm's dispatcher", result);
  const target = irClosureMethodReference(0);
  return [{ kind: "call", target, args: [receiver, method], result, resultType: CARRIER }];
}

/**
 * Length is snapshotted before separator conversion. Every index uses ordinary Get, including holes; an `undefined`
 * or `null` element is the empty text, any other is `elementText`'s.
 */
function joinElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  separator: IrValueId | undefined,
  elementText: ElementText,
  result: IrValueId,
): IrInstr[] {
  const [length, separatorText, zero] = Array.from({ length: 3 }, b.fresh);
  const output = b.slot("join output", { kind: "externref" });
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
    const [nonfirst, key, element, text] = Array.from({ length: 4 }, b.fresh);
    const absent = b.holds(instr, element, ["undefined", "null"]);
    return [
      { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
      statementIf(nonfirst, append(separatorText)),
      ...indexKey(b, index, key),
      realmCall("js.object.get", [object, key, object], element),
      ...absent.instrs,
      statementIf(absent.cond, [], [...elementText(element, text), ...append(text)]),
    ];
  };
  return [
    ...lengthOfArrayLike(b, instr, object, length).instrs,
    ...separatorConversion(),
    numberConst(0, zero),
    ...emptyText(b, output),
    ...indexLoop(b, "join index", zero, length, visit),
    readSlot(output, result, CARRIER),
  ];
}
