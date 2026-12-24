// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { isUncoercible, type BuiltinCall, type InPlaceCall, type Call } from "./builtin-method-algorithms.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, localeStringRungs, receiverTagAnswer } from "./dynamic-builtin-methods.js";
import {
  STRING_ELEMENTS,
  typedArrayElements,
  arrayLikeElements,
  arrayLikeObject,
  lengthOfArrayLike,
  type Elements,
  type ElementsOf,
} from "./dynamic-array-like.js";
import { getIndex } from "./dynamic-index-operations.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import { getNamedOf, objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, namedKey, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsFamily, IS_OBJECT, objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { ARRAY_TO_LOCALE_STRING_HELPER, ARRAY_TO_STRING_HELPER } from "./to-primitive-variants.js";
import { sharedCall } from "./shared-function-family.js";
import { BOOLEAN, CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";

import { appendText, emptyText } from "./slot-instrs.js";

const METHOD = "join";

/**
 * Array.prototype.join (including borrowed calls), and (#8070) %TypedArray.prototype%.join over `elementsOf`, reads the
 * actual receiver before visiting its indexed properties.
 */
export const arrayJoin =
  (elementsOf: ElementsOf) =>
  (b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId): IrInstr[] => {
    const elements = elementsOf(b, call, METHOD);
    const join = (object: IrValueId) => (r: IrValueId) =>
      joinElements(b, call.instr, elements.length, object, call.args[0], r);
    return elements.receive(join, result, STRING_ELEMENTS);
  };

/** Each present element is the receiver of its own toLocaleString, even when GetV needs a wrapper. */
export function arrayToLocaleString(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  if (b.program.sharedToPrimitive)
    return [sharedCall(call.instr, ARRAY_TO_LOCALE_STRING_HELPER, [call.receiver], result, CARRIER)];
  return elementsToLocaleString(arrayLikeElements)(b, call, result);
}

export const sharedArrayToLocaleString = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  elementsToLocaleString(arrayLikeElements)(
    b,
    { instr, receiver: instr.args[0]!, detached: true, args: [] },
    instr.result!,
  );

/**
 * (#8590) Array.prototype.toLocaleString over `elementsOf`: %TypedArray%.prototype.toLocaleString (§23.2.3.31) is
 * Array.prototype's over [[ArrayLength]], once ValidateTypedArray admits the receiver.
 */
export const elementsToLocaleString =
  (elementsOf: ElementsOf) =>
  (
    b: ObjectStaticBuilders,
    call: Pick<BuiltinCall, "instr" | "receiver" | "detached" | "args">,
    result: IrValueId,
  ): IrInstr[] => {
    const elements = elementsOf(b, call, "toLocaleString");
    const convert = (element: IrValueId, text: IrValueId) => elementToLocaleString(b, call.instr, element, text);
    const join = (object: IrValueId) => (r: IrValueId) =>
      joinElements(b, call.instr, elements.length, object, undefined, r, convert);
    return elements.receive(join, result, STRING_ELEMENTS);
  };

/** Invoke(`receiver`, "toLocaleString") of one present element, whose String is `text`. */
function elementToLocaleString(b: ObjectStaticBuilders, instr: Call, receiver: IrValueId, text: IrValueId): IrInstr[] {
  const [wrapper, callee, returned] = Array.from({ length: 3 }, b.fresh);
  const callable = b.callable(instr, callee);
  const key = namedKey(b, "toLocaleString");
  const elementCall = { instr, callee, receiver, detached: false, args: [] };
  const invoke = builtinMethodChain(
    b,
    [
      ...localeStringRungs(b.program).map((rung) => () => rung.test(b, elementCall)),
      ...(b.program.sharedToPrimitive
        ? [
            () =>
              identityTest(b, instr, realmMethodId("Array.prototype", "toLocaleString"), callee, (r) => [
                sharedCall(instr, ARRAY_TO_LOCALE_STRING_HELPER, [receiver], r, CARRIER),
              ]),
          ]
        : []),
    ],
    (r) => callbackCall(b, instr, "Array.prototype.toLocaleString", callee, receiver, [], r),
    CARRIER,
  );
  return [
    ...arrayLikeObject(b, instr, receiver, b.kinds.kindsOf(receiver), "toLocaleString element", undefined, wrapper),
    ...key.instrs,
    objectOperation(b, "get", [wrapper, key.key, receiver], callee),
    ...callable.instrs,
    b.branch(
      callable.cond,
      invoke,
      (r) => typeErrorAnswer(b, instr, "toLocaleString is not callable", r),
      returned,
      CARRIER,
    ),
    ...b.stringOf(instr, returned, text),
  ];
}

/** Array.prototype.join's separator as a String into `result`: "," where it is missing or `undefined`. */
export function separatorText(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  separator: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const absent = (r: IrValueId) => [b.text(",", r)];
  if (separator === undefined) return absent(result);
  const missing = b.holds(instr, separator, ["undefined"]);
  return [...missing.instrs, b.branch(missing.cond, absent, (r) => b.stringOf(instr, separator, r), result)];
}

/** Where a join has come to: the slot it accumulates in, the separator's text, the element's index and the constant 0. */
export interface JoinStep {
  readonly output: number;
  readonly separator: IrValueId;
  readonly index: IrValueId;
  readonly zero: IrValueId;
}

/** One element of a join, which `read` defines: the separator before every one but the first, then its text, if any. */
export function joinElement(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { output, separator, index, zero }: JoinStep,
  element: IrValueId,
  read: IrInstr[],
  convert = (value: IrValueId, text: IrValueId) => b.stringOf(instr, value, text),
): IrInstr[] {
  const [nonfirst, text] = [b.fresh(), b.fresh()];
  const absent = b.holds(instr, element, ["undefined", "null"]);
  return [
    { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
    statementIf(nonfirst, appendText(b, instr, output, separator)),
    ...read,
    ...absent.instrs,
    statementIf(absent.cond, [], [...convert(element, text), ...appendText(b, instr, output, text)]),
  ];
}

/** Length is snapshotted before separator conversion. Every index uses ordinary Get, including holes. */
function joinElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  lengthOf: Elements["length"],
  object: IrValueId,
  separator: IrValueId | undefined,
  result: IrValueId,
  convert?: (element: IrValueId, text: IrValueId) => IrInstr[],
): IrInstr[] {
  const [length, text, zero] = Array.from({ length: 3 }, b.fresh);
  const output = b.slot(`${METHOD} output`, { kind: "externref" });
  const visit = (index: IrValueId): IrInstr[] => {
    const element = b.fresh();
    const read = getIndex(b, object, index, element);
    return joinElement(b, instr, { output, separator: text, index, zero }, element, read, convert);
  };
  return [
    ...lengthOf(object, length),
    ...separatorText(b, instr, separator, text),
    numberConst(0, zero),
    ...emptyText(b, output),
    ...indexLoop(b, `${METHOD} index`, zero, length, visit),
    readSlot(output, result, CARRIER),
  ];
}

/**
 * §23.1.3.36 Array.prototype.toString of `receiver` (of `kinds`), into `result`: ToObject(this), then
 * {@link joinOrTag} of that object, which a program with shared conversions calls as one function
 * (`ARRAY_TO_STRING_HELPER`) rather than writing the join loop at every conversion site. OrdinaryToPrimitive of an
 * array reaches it as a conversion method (`dynamic-builtin-methods.ts`).
 */
export function arrayToString(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  result: IrValueId,
): IrInstr[] {
  const object = b.fresh();
  // ToObject answers the object itself or a primitive's wrapper; `undefined` and `null` threw.
  const objects = [
    ...new Set(kinds.filter((kind) => !isUncoercible(kind)).map((kind) => (IS_OBJECT[kind] ? kind : "object"))),
  ];
  return [
    ...arrayLikeObject(b, instr, receiver, kinds, "Array.prototype.toString receiver", undefined, object),
    ...(b.program.sharedToPrimitive
      ? [sharedCall(instr, ARRAY_TO_STRING_HELPER, [object], result, CARRIER)]
      : joinOrTag(b, instr, object, objects, result)),
  ];
}

/** `ARRAY_TO_STRING_HELPER(object)`, the shared function's body: {@link joinOrTag} of an object of any held kind. */
export const sharedArrayToString = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  joinOrTag(b, instr, instr.args[0]!, objectKinds(b.kinds.kindsOf(instr.args[0]!)), instr.result!);

/**
 * Get(`object`, "join") called on `object` (of the object kinds `objects`) where it is callable, the realm's own join
 * in place (no separator), else Object.prototype.toString's tag of the object.
 */
function joinOrTag(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  objects: readonly CarrierKind[],
  result: IrValueId,
): IrInstr[] {
  const join = b.fresh();
  const callable = b.callable(instr, join);
  const read = getNamedOf(b, object, METHOD, join);
  // The method identity selects the algorithm, even for borrowed or replaced joins.
  const call = { instr, receiver: object, args: [], detached: true };
  const realmJoin = () =>
    identityTest(b, instr, realmMethodId("Array.prototype", METHOD), join, (r) =>
      joinElements(b, instr, (o, s) => lengthOfArrayLike(b, instr, o, s).instrs, object, undefined, r),
    );
  const typedJoin = () =>
    identityTest(b, instr, realmMethodId("TypedArray.prototype", METHOD), join, (r) =>
      arrayJoin(typedArrayElements)(b, call, r),
    );
  const called = builtinMethodChain(
    b,
    [realmJoin, ...(holdsFamily(b.program, "typedArray") ? [typedJoin] : [])],
    (r) => callbackCall(b, instr, "Array.prototype.toString", join, object, [], r),
    CARRIER,
  );
  return [
    ...read.instrs,
    read.get,
    ...callable.instrs,
    b.branch(callable.cond, called, receiverTagAnswer(b, b.program, instr, object, objects), result, CARRIER),
  ];
}
