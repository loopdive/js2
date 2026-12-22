// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  objectToLocaleString,
  isUncoercible,
  type BuiltinCall,
  type InPlaceCall,
  type Call,
} from "./builtin-method-algorithms.js";
import { objectPrototypeMethodId, realmMethodId } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, tagAnswer } from "./dynamic-builtin-methods.js";
import {
  STRING_ELEMENTS,
  typedArrayElements,
  arrayLikeElements,
  arrayLikeObject,
  indexKey,
  lengthOfArrayLike,
  type Elements,
  type ElementsOf,
} from "./dynamic-array-like.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, getNamed, namedKey, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsFamily, IS_OBJECT, objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { numberDecimalFormat } from "./dynamic-number-format-methods.js";
import {
  ARRAY_TO_LOCALE_STRING_HELPER,
  ARRAY_TO_STRING_HELPER,
  sharedConversionCall,
} from "./to-primitive-variants.js";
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
    return [sharedConversionCall(call.instr, ARRAY_TO_LOCALE_STRING_HELPER, [call.receiver], result, CARRIER)];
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
  const [wrapper, callee, callable, returned] = Array.from({ length: 4 }, b.fresh);
  const key = namedKey(b, "toLocaleString");
  const elementCall = { instr, callee, receiver, detached: false, args: [] };
  const invoke = builtinMethodChain(
    b,
    [
      ...(holdsFamily(b.program, "object")
        ? [
            () =>
              identityTest(b, instr, objectPrototypeMethodId("toLocaleString"), callee, (r) =>
                objectToLocaleString(b, elementCall, r),
              ),
          ]
        : []),
      ...(b.program.objects.wrappers.has("Number")
        ? [
            () =>
              identityTest(b, instr, realmMethodId("Number.prototype", "toLocaleString"), callee, (r) =>
                numberDecimalFormat(b, elementCall, "toLocaleString", r),
              ),
          ]
        : []),
      ...(b.program.sharedToPrimitive
        ? [
            () =>
              identityTest(b, instr, realmMethodId("Array.prototype", "toLocaleString"), callee, (r) => [
                sharedConversionCall(instr, ARRAY_TO_LOCALE_STRING_HELPER, [receiver], r, CARRIER),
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
    realmCall("js.object.get", [wrapper, key.key, receiver], callee),
    b.intrinsic(instr, "js.value.is_function", [callee], callable),
    b.branch(
      callable,
      invoke,
      (r) => typeErrorAnswer(b, instr, "toLocaleString is not callable", r),
      returned,
      CARRIER,
    ),
    ...b.stringOf(instr, returned, text),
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
  convert = (element: IrValueId, text: IrValueId) => b.stringOf(instr, element, text),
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
      statementIf(absent.cond, [], [...convert(element, elementText), ...append(elementText)]),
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
      ? [sharedConversionCall(instr, ARRAY_TO_STRING_HELPER, [object], result, CARRIER)]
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
  const [join, callable] = [b.fresh(), b.fresh()];
  const read = getNamed(b, object, METHOD, join);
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
    b.intrinsic(instr, "js.value.is_function", [join], callable),
    b.branch(callable, called, tagAnswer(b, b.program, instr, object, objects), result, CARRIER),
  ];
}
