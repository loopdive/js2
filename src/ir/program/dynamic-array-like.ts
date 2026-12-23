// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The steps the Array.prototype algorithms (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`) share over any array-like `this`:
 * ToObject of the receiver, LengthOfArrayLike (whose read of `length` CreateListFromArrayLike shares,
 * `dynamic-function-methods.ts`), the key of an index, the visit of a possibly absent element, and Set /
 * DeletePropertyOrThrow with `true`.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { DETACHED_BUFFER_MESSAGE, REALM_BRAND, isFamilyPrimitive } from "./builtin-prototype-keys.js";
import { MEMBER_ACCESS_ARM, OBJECT_TAG, article, type CarrierKind, holdsFamily } from "./dynamic-value-kinds.js";
import { branded, receiverKinds, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import { heldObjectOf } from "./dynamic-object-constructors.js";
import { getNamedOf, objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  TO_OBJECT,
  argumentCount,
  isStringObject,
  realmCall,
  typeError,
  typeErrorAnswer,
} from "./dynamic-realm-calls.js";
import { forEachArgument, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import { BOOLEAN, CARRIER, F64, STRING, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { unlessStringObject } from "./own-property-guards.js";
import type { Arm } from "./dynamic-value-chains.js";

/**
 * The answer of pop, and of push without arguments, on a String or String object: their first write fails, as a
 * String's `length` is non-writable and its characters are non-configurable (pop deletes its last character or Sets
 * `length`, push Sets `length`), so the TypeError precedes any observable step.
 */
export const stringMutation =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string): Arm =>
  (result) =>
    typeErrorAnswer(b, instr, `Array.prototype.${method} cannot change a String's length or characters`, result);

/**
 * (#8581) `written` of `object`, except a String object where `writes` holds: its first Set or deletion fails, the
 * TypeError ({@link stringMutation}).
 */
export const unlessStringWrite = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  writes: (some: IrValueId) => IrInstr[],
  written: Arm,
): Arm => {
  if (!b.program.objects.mayHoldStringObjects) return written;
  return (r) => {
    const [some, fails] = [b.fresh(), b.fresh()];
    const stringObject = isStringObject(b, instr, object);
    return [
      ...stringObject.instrs,
      ...writes(some),
      booleanOf("i32.and", stringObject.string, some, fails),
      b.branch(fails, stringMutation(b, instr, method), written, r, CARRIER),
    ];
  };
};

/**
 * The `onString` of a method that reads a String's elements as an array-like (join, forEach, every, filter): a String converts to its String
 * object like any primitive, and a String object reads through {@link unlessStringObject}.
 */
export const STRING_ELEMENTS = Symbol("string elements");

/**
 * ToObject(`this`) of `call` into the object `body` reads, into `result`; a String or a String object answers
 * `onString` instead (e.g. {@link stringMutation}), unless it is {@link STRING_ELEMENTS}. Null and undefined are
 * ToObject's TypeError. Omit `onString` for a method that keeps the boxed String as a whole value.
 */
export function arrayLikeReceiver(
  b: ObjectStaticBuilders,
  call: InPlaceCall,
  method: string,
  onString: Arm | typeof STRING_ELEMENTS | undefined,
  body: (object: IrValueId) => Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, detached } = call;
  const object = b.fresh();
  const kinds = receiverKinds(b, receiver, detached);
  const string = typeof onString === "function" ? onString : undefined;
  const toObject = arrayLikeObject(b, instr, receiver, kinds, `Array.prototype.${method} receiver`, string, object);
  if (onString === undefined) return [...toObject, ...body(object)(result)];
  if (onString === STRING_ELEMENTS)
    return [...toObject, ...unlessStringObject(b, instr, b.program, object, undefined, body(object))(result)];
  if (!b.program.objects.mayHoldStringObjects) return [...toObject, ...body(object)(result)];
  const stringObject = isStringObject(b, instr, object);
  return [...toObject, ...stringObject.instrs, b.branch(stringObject.string, onString, body(object), result, CARRIER)];
}

/**
 * ToObject of `value` (held as one of `kinds`) into `object`, for `reader` to read as an array-like: a String answers
 * `onString` where given. Null and undefined are ToObject's TypeError; a primitive whose wrapper the realm does not
 * hold, and (#8120) a Symbol or a BigInt, whose wrapper objects are not implemented, are the run-time abort.
 */
export function arrayLikeObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  kinds: readonly CarrierKind[],
  reader: string,
  onString: Arm | undefined,
  object: IrValueId,
): IrInstr[] {
  return b.answeringProxies.kindChain(
    instr,
    value,
    object,
    (kind, r) => {
      if (kind === "string" && onString) return onString(r);
      if (MEMBER_ACCESS_ARM[kind] === "type-error") return typeErrorAnswer(b, instr, TO_OBJECT, r);
      if (isFamilyPrimitive(kind))
        return b.abort(instr, `${reader} of ${article(kind)}: ${OBJECT_TAG[kind]} objects are not implemented`, r);
      return (
        heldObjectOf(b, b.program.objects, value, kind, r) ??
        b.abort(instr, `${reader} needs an unheld primitive wrapper`, r)
      );
    },
    kinds,
    CARRIER,
  );
}

/**
 * The object a `from` reads its elements off where `items`, of `kind`, has no iterator: {@link arrayLikeObject}, but for
 * a primitive without a prototype the program can reach, whose object holds nothing: only the reads could see it. (A
 * String's object holds its characters; a program that iterates one always holds String.prototype.)
 */
export const arrayLikeItems =
  (b: ObjectStaticBuilders, instr: IrInstr, items: IrValueId, kind: CarrierKind, reader: string): Arm =>
  (r) =>
    MEMBER_ACCESS_ARM[kind] === "primitive" && primitiveBase(b.memberAccess, kind) === undefined
      ? [realmCall("js.object.create-default", [], r)]
      : arrayLikeObject(b, instr, items, [kind], reader, undefined, r);

/**
 * What an algorithm Array.prototype shares with (#8070) %TypedArray.prototype% asks of its receiver: the receiver step
 * (ToObject, or ValidateTypedArray), then `body` of the object whose elements it reads, into `result` (`onString`: as
 * {@link arrayLikeReceiver}'s, which a TypedArray never is); and that object's length (LengthOfArrayLike, or
 * [[ArrayLength]]) into the Number `result`.
 */
export interface Elements {
  readonly receive: (
    body: (object: IrValueId) => Arm,
    result: IrValueId,
    onString?: Arm | typeof STRING_ELEMENTS,
  ) => IrInstr[];
  readonly length: (object: IrValueId, result: IrValueId) => IrInstr[];
  /**
   * (#8168) A callback method visits every index below the length without HasProperty: a TypedArray's (§23.2.3), whose
   * element reads `undefined` once its buffer is detached.
   */
  readonly dense?: true;
}
/** The {@link Elements} of the receiver of `call` to the built-in `<prototype>.<method>`. */
export type ElementsOf = (b: ObjectStaticBuilders, call: InPlaceCall, method: string) => Elements;

/** Array.prototype's: any array-like. */
export const arrayLikeElements: ElementsOf = (b, call, method) => ({
  receive: (body, result, onString) => arrayLikeReceiver(b, call, method, onString, body, result),
  length: (object, result) => lengthOfArrayLike(b, call.instr, object, result).instrs,
});

export type ReceiverCheck = (
  b: ObjectStaticBuilders,
  call: InPlaceCall,
  method: string,
  whole: Arm,
  result: IrValueId,
) => IrInstr[];

/** RequireInternalSlot ([[TypedArrayName]]) of the receiver of `call` to `method`, then `whole`, into `result`. */
export const requireTypedArray: ReceiverCheck = (b, call, method, whole, result) =>
  requireReceiverBrand(b, call, REALM_BRAND.typedArray, "%TypedArray%", method, whole, result);

/** ValidateTypedArray (§23.2.4.4): {@link requireTypedArray}, then (#8168) the TypeError where it is out of bounds. */
export const validateTypedArray: ReceiverCheck = (b, call, method, whole, result) =>
  requireTypedArray(b, call, method, (r) => [...requireInBounds(b, call.receiver), ...whole(r)], result);

/**
 * A TypedArray receiver's elements, for the Array.prototype algorithms: its [[ArrayLength]] is the length. `receive`
 * has no `onString` case, as ValidateTypedArray answers a String's TypeError before any element is read. (#8098) map
 * and filter take it with their own visits, which create their result by TypedArraySpeciesCreate (§23.2.4.1).
 */
export const typedArrayElements: ElementsOf = (b, call, method) => ({
  receive: (body, result) => validateTypedArray(b, call, method, body(call.receiver), result),
  length: (object, result) => [arrayLength(object, result)],
  dense: true,
});

/** (#8070) A TypedArray's [[ArrayLength]], a Number, into `result`: (#8168) 0 where it is out of bounds. */
export const arrayLength = (object: IrValueId, result: IrValueId): IrInstr =>
  realmCall("js.object.typed-array-count", [object], result);

/** (#8168) ValidateTypedArray's TypeError (§23.2.4.4) where the TypedArray `object` is out of bounds (detached). */
export function requireInBounds(b: ObjectStaticBuilders, object: IrValueId): IrInstr[] {
  const outOfBounds = b.fresh();
  return [
    realmCall("js.object.typed-array-out-of-bounds", [object], outOfBounds),
    statementIf(outOfBounds, typeError({ ...b, carrier: CARRIER }, DETACHED_BUFFER_MESSAGE)),
  ];
}

/** The instructions of a read of `length`, and the "length" key they build (for a later Set of it). */
export interface LengthRead {
  readonly instrs: IrInstr[];
  readonly key: IrValueId;
}

/**
 * Get(`object`, "length") truncated, at least 0, into `result`; the caller applies its limit. NaN and -0 become +0.
 */
export function readArrayLikeLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): LengthRead {
  const [value, whole] = [b.fresh(), b.fresh()];
  const length = getNamedOf(b, object, "length", value);
  return {
    key: length.key,
    instrs: [
      ...length.instrs,
      length.get,
      ...truncatedNumber(b, instr, value, whole),
      ...nonNegative(b, whole, result),
    ],
  };
}

/** LengthOfArrayLike(`object`) (§7.3.18): ToLength of its `length`, at most 2^53 - 1, into `result`. */
export function lengthOfArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): LengthRead {
  const [unbounded, max] = [b.fresh(), b.fresh()];
  const length = readArrayLikeLength(b, instr, object, unbounded);
  return {
    key: length.key,
    instrs: [
      ...length.instrs,
      numberConst(Number.MAX_SAFE_INTEGER, max),
      b.intrinsic(instr, "math.min", [unbounded, max], result),
    ],
  };
}

/** `positive` where the Number `value` is above 0, else `otherwise`, into the carrier `result`. */
export function wherePositive(
  b: ObjectStaticBuilders,
  value: IrValueId,
  positive: Arm,
  otherwise: Arm,
  result: IrValueId,
): IrInstr[] {
  const [zero, above] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    { kind: "binary", op: "f64.gt", lhs: value, rhs: zero, result: above, resultType: BOOLEAN },
    b.branch(above, positive, otherwise, result, CARRIER),
  ];
}

/** ToString(`index`) of an integral Number as a property key, into `key`. */
export function indexKey(b: ObjectStaticBuilders, index: IrValueId, key: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [
    { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: text, resultType: STRING },
    carried(text, key),
  ];
}

/** (#8098) Get(`object`, ToString(`index`)) of an integral Number `index` into `value`. */
export function getIndex(b: ObjectStaticBuilders, object: IrValueId, index: IrValueId, value: IrValueId): IrInstr[] {
  const key = b.fresh();
  return [...indexKey(b, index, key), objectOperation(b, "get", [object, key, object], value)];
}

/**
 * HasProperty(`object`, `key`), then where it holds Get(`object`, `key`) and `present` of the value, else `absent`: an
 * Array.prototype algorithm's visit of a possibly absent element.
 */
export function presentElement(
  b: ObjectStaticBuilders,
  object: IrValueId,
  key: IrValueId,
  present: (value: IrValueId) => IrInstr[],
  absent: IrInstr[] = [],
): IrInstr[] {
  const [has, value] = [b.fresh(), b.fresh()];
  return [
    objectOperation(b, "has", [object, key], has),
    statementIf(has, [objectOperation(b, "get", [object, key, object], value), ...present(value)], absent),
  ];
}

/** CreateDataProperty(`object`, ToString(`index`), `value`), `descriptor` being the full data descriptor word. */
export function defineIndex(
  b: ObjectStaticBuilders,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
  descriptor: IrValueId,
): IrInstr[] {
  const key = b.fresh();
  return [...indexKey(b, index, key), realmCall("js.object.define-data", [object, key, value, descriptor])];
}

/**
 * (#8096) ArrayCreate(0) into `array`: the list a collecting algorithm fills with {@link createDataElement}, or with
 * {@link appendAt} at the index slot `count`, which starts at 0.
 */
export function emptyArray(b: ObjectStaticBuilders, array: IrValueId, count?: number): IrInstr[] {
  const length = b.fresh();
  return [
    numberConst(0, length),
    realmCall("js.object.create-array", [length], array),
    ...(count === undefined ? [] : [writeSlot(count, length)]),
  ];
}

/** CreateDataProperty(`object`, `key`, `value`) on an ordinary object that takes it. */
export function createDataProperty(
  b: Pick<ObjectStaticBuilders, "fresh">,
  object: IrValueId,
  key: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [numberConst(FULL_DATA_DESCRIPTOR, word), realmCall("js.object.define-data", [object, key, value, word])];
}

/**
 * (#8096) {@link defineIndex} with the full data descriptor: CreateDataProperty(`array`, ToString(`index`), `value`).
 */
export function createDataElement(
  b: ObjectStaticBuilders,
  array: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [numberConst(FULL_DATA_DESCRIPTOR, word), ...defineIndex(b, array, index, value, word)];
}

/**
 * CreateArrayFromList of the arguments of the caller vector `vector` from the index `from` on (all of them by
 * default), into `result`: the list a proxy's trap receives, and (#8383) a rest parameter's value.
 */
export function argumentArray(
  b: ObjectStaticBuilders,
  vector: IrValueId,
  from: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const [count, zero, descriptor, after, length] = Array.from({ length: 5 }, b.fresh);
  const start = from ?? zero;
  const tail: IrInstr[] = from
    ? [
        { kind: "binary", op: "f64.sub", lhs: count, rhs: from, result: after, resultType: F64 },
        ...nonNegative(b, after, length),
      ]
    : [];
  return [
    argumentCount(vector, count),
    numberConst(0, zero),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    ...tail,
    realmCall("js.object.create-array", [from ? length : count], result),
    ...forEachArgument(b, "argument array", vector, start, count, (value, index) => {
      if (!from) return defineIndex(b, result, index, value, descriptor);
      const at = b.fresh();
      return [
        { kind: "binary", op: "f64.sub", lhs: index, rhs: from, result: at, resultType: F64 },
        ...defineIndex(b, result, at, value, descriptor),
      ];
    }),
  ];
}

/** `__ir_argument_array(vector, from)`: {@link argumentArray}, an Array, into the call's result. */
export function argumentArrayCall(b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [vector, from] = instr.args as readonly [IrValueId, IrValueId];
  b.kinds.learn(instr.result!, ["object"]);
  return argumentArray(b, vector, from, instr.result!);
}

/**
 * {@link createDataElement} of `value` at the index `slot` holds, then that slot's successor: the append of a loop
 * that collects into `list` (filter's selection, sort's list of elements).
 */
export function appendAt(b: ObjectStaticBuilders, slot: number, list: IrValueId, value: IrValueId): IrInstr[] {
  const [at, next] = [b.fresh(), b.fresh()];
  return [
    readSlot(slot, at),
    ...createDataElement(b, list, at, value),
    ...successor(b, at, next),
    writeSlot(slot, next),
  ];
}

/**
 * {@link presentElement} of `source` at ToString(`index`), defined ({@link defineIndex}) on `target` at `index`
 * shifted by `shift` (`index - from` for slice, `index + start` for concat): their copy of one element.
 */
export function copyPresent(
  b: ObjectStaticBuilders,
  source: IrValueId,
  index: IrValueId,
  target: IrValueId,
  shift: { readonly op: "f64.add" | "f64.sub"; readonly by: IrValueId },
  descriptor: IrValueId,
): IrInstr[] {
  const key = b.fresh();
  return [
    ...indexKey(b, index, key),
    ...presentElement(b, source, key, (value) => {
      const at = b.fresh();
      return [
        { kind: "binary", op: shift.op, lhs: index, rhs: shift.by, result: at, resultType: F64 },
        ...defineIndex(b, target, at, value, descriptor),
      ];
    }),
  ];
}

/**
 * pop and (#8512) shift of a realm array whose elements the realm proves to be plain own data: `remove` answers the
 * removed value, or `null` before any change, where `ordinary` runs the specified steps.
 */
export function unlessRemovedByRealm(
  b: ObjectStaticBuilders,
  call: InPlaceCall,
  remove: "js.object.try-array-pop" | "js.object.try-array-shift",
  ordinary: Arm,
  result: IrValueId,
): IrInstr[] {
  const [removed, missed] = [b.fresh(), b.fresh()];
  return [
    realmCall(remove, [call.receiver], removed),
    { kind: "unary", op: "ref.is_null", rand: removed, result: missed, resultType: BOOLEAN },
    b.branch(missed, ordinary, (r) => [carried(removed, r)], result, CARRIER),
  ];
}

/** Nothing where `ok` holds, else the TypeError `message` (the `true` of Set and DeletePropertyOrThrow). */
function requireSuccess(b: ObjectStaticBuilders, ok: IrValueId, message: string): IrInstr {
  return statementIf(ok, [], typeError({ ...b, carrier: CARRIER }, message));
}

/** Set(`object`, `key`, `value`, true) by Array.prototype.<method>. */
export function setOrThrow(
  b: ObjectStaticBuilders,
  method: string,
  object: IrValueId,
  key: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const ok = b.fresh();
  return [
    objectOperation(b, "set", [object, key, value, object], ok),
    requireSuccess(b, ok, `Cannot set property in Array.prototype.${method}`),
  ];
}

/** DeletePropertyOrThrow(`object`, `key`) by Array.prototype.<method>. */
export function deleteOrThrow(b: ObjectStaticBuilders, method: string, object: IrValueId, key: IrValueId): IrInstr[] {
  const deleted = b.fresh();
  return [
    objectOperation(b, "delete", [object, key], deleted),
    requireSuccess(b, deleted, `Cannot delete property in Array.prototype.${method}`),
  ];
}

/** Set(`object`, "length", `length`, true) by Array.prototype.<method>, under the "length" key `key`. */
export function setLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  key: IrValueId,
  length: IrValueId,
): IrInstr[] {
  const boxed = b.fresh();
  return [b.intrinsic(instr, "js.number.box", [length], boxed), ...setOrThrow(b, method, object, key, boxed)];
}

/** The length an array iterator's `next` reads of what it iterates on each step (§23.1.5.2.1), into the Number `result`. */
type IteratedLength = (object: IrValueId, result: IrValueId) => IrInstr[];

/** The default iterators, whose `next` walks the indices of what they iterate. */
export type IndexedFamily = "array" | "typedArray";

/**
 * The length `family`'s iterator reads: an Array's LengthOfArrayLike, a TypedArray's own length, (#8168) the TypeError
 * where it is out of bounds.
 */
export const iteratedLength =
  (b: ObjectStaticBuilders, instr: IrInstr, family: IndexedFamily): IteratedLength =>
  (object, result) =>
    family === "array"
      ? lengthOfArrayLike(b, instr, object, result).instrs
      : [...requireInBounds(b, object), arrayLength(object, result)];

/**
 * `arm` of the family whose length an array iterator over `object` reads (§23.1.5.2.1): a TypedArray's where `object`
 * carries its brand, whichever method created the iterator, else an Array's; of `type`.
 */
export const byIndexedFamily = (
  b: ObjectStaticBuilders,
  object: IrValueId,
  arm: (family: IndexedFamily) => Arm,
  type: IrType = CARRIER,
): Arm =>
  holdsFamily(b.program, "typedArray")
    ? branded(b, object, REALM_BRAND.typedArray, arm("typedArray"), arm("array"), type)
    : arm("array");

/**
 * {@link getIndex} into `value`: the value a default iterator yields at the Number `index`. (#8126) A realm array's own
 * data element is read without making its key (`js.object.try-array-index-read`, which answers `null` for any other).
 */
export function elementAt(b: ObjectStaticBuilders, object: IrValueId, index: IrValueId, value: IrValueId): IrInstr[] {
  if (!holdsFamily(b.program, "array")) return getIndex(b, object, index, value);
  const [element, missed] = [b.fresh(), b.fresh()];
  return [
    realmCall("js.object.try-array-index-read", [object, index], element),
    { kind: "unary", op: "ref.is_null", rand: element, result: missed, resultType: BOOLEAN },
    b.branch(
      missed,
      (r) => getIndex(b, object, index, r),
      (r) => [carried(element, r)],
      value,
      CARRIER,
    ),
  ];
}
