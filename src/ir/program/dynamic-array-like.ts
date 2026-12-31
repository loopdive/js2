// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The steps the Array.prototype algorithms (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`) share over any array-like `this`:
 * ToObject of the receiver, LengthOfArrayLike (whose read of `length` CreateListFromArrayLike shares,
 * `dynamic-function-methods.ts`), the visit of a possibly absent element and its copy, Set / DeletePropertyOrThrow with
 * `true` of an element, which (#8552) its index names, never a text key, and the Set of `length`.
 */
import { TYPED_ARRAY_SEARCH, type TypedArraySearch } from "../../runtime/contracts/realm-buffer-family.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { DETACHED_BUFFER_MESSAGE, IMMUTABLE_BUFFER_MESSAGE, REALM_BRAND } from "./builtin-prototype-keys.js";
import {
  MEMBER_ACCESS_ARM,
  type CarrierKind,
  holdsFamily,
  isOrdinaryObject,
  madeObjectKinds,
} from "./dynamic-value-kinds.js";
import { branded, receiverKinds, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import { heldObjectOf } from "./dynamic-object-constructors.js";
import { getNamedOf, objectOperation } from "./dynamic-object-operations.js";
import { createIndexOrThrow, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  TO_OBJECT,
  argumentCount,
  isStringObject,
  realmCall,
  typeError,
  typeErrorAnswer,
} from "./dynamic-realm-calls.js";
import { forEachArgument, indexLoop, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { convertingSet, createIndex, deleteIndex, getIndex, hasIndex, setIndex } from "./dynamic-index-operations.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  booleanOf,
  carried,
  difference,
  numberConst,
  statementIf,
  sum,
} from "./dynamic-value-types.js";
import { ordinaryOr } from "./dynamic-shared-named-access.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";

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
 * ToObject(`this`) of `call` into the object `body` reads, into `result`; a String or a String object answers
 * `onString` instead (e.g. {@link stringMutation}) where the method would write it. Null and undefined are ToObject's
 * TypeError. Omit `onString` for a method that reads a String as an array-like: (#8903) the realm's index operations
 * answer its characters.
 */
export function arrayLikeReceiver(
  b: ObjectStaticBuilders,
  call: InPlaceCall,
  method: string,
  onString: Arm | undefined,
  body: (object: IrValueId) => Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, detached } = call;
  const object = b.fresh();
  const kinds = receiverKinds(b, receiver, detached);
  const toObject = arrayLikeObject(b, instr, receiver, kinds, `Array.prototype.${method} receiver`, onString, object);
  if (onString === undefined || !b.program.objects.mayHoldStringObjects) return [...toObject, ...body(object)(result)];
  const stringObject = isStringObject(b, instr, object);
  return [...toObject, ...stringObject.instrs, b.branch(stringObject.string, onString, body(object), result, CARRIER)];
}

/** (#9718) The chain of `kinds` of an operation that mostly gets an ordinary object, for which it asks first. */
export function objectFirst(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  arm: (kind: CarrierKind, result: IrValueId) => IrInstr[],
  kinds: readonly CarrierKind[],
): IrInstr[] {
  const chain =
    (of: readonly CarrierKind[]): Arm =>
    (r) =>
      b.answeringProxies.kindChain(instr, value, r, arm, of, CARRIER);
  const object = kinds.find(isOrdinaryObject);
  const others = kinds.filter((kind) => !isOrdinaryObject(kind));
  if (object === undefined || others.length < 2) return chain(kinds)(result);
  return ordinaryOr(b.memberAccess, { recv: value }, (r) => arm(object, r), chain(others), result);
}

/**
 * ToObject of `value` (held as one of `kinds`) into `object`, for `reader` to read as an array-like: a String answers
 * `onString` where given. Null and undefined are ToObject's TypeError; a primitive whose wrapper the realm does not
 * hold is the run-time abort.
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
  return objectFirst(
    b,
    instr,
    value,
    object,
    (kind, r) => {
      if (kind === "string" && onString) return onString(r);
      if (MEMBER_ACCESS_ARM[kind] === "type-error") return typeErrorAnswer(b, instr, TO_OBJECT, r);
      return (
        heldObjectOf(b, b.program.objects, value, kind, r) ??
        b.abort(instr, `${reader} needs an unheld primitive wrapper`, r)
      );
    },
    kinds,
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
 * (ToObject, or ValidateTypedArray), then `body` of the object whose elements it reads, into `result`; and that
 * object's length (LengthOfArrayLike, or [[ArrayLength]]) into the Number `result`.
 */
export interface Elements {
  readonly receive: (body: (object: IrValueId) => Arm, result: IrValueId) => IrInstr[];
  readonly length: (object: IrValueId, result: IrValueId) => IrInstr[];
  /**
   * (#8168) A callback method visits every index below the length without HasProperty: a TypedArray's (§23.2.3), whose
   * element reads `undefined` once its buffer is detached.
   */
  readonly dense?: true;
  /**
   * (#9490) The index `search` finds for the Number `number` from the index `first` on among the first `length` elements,
   * else -1, into `result`.
   */
  readonly indexOfNumber?: (
    search: TypedArraySearch,
    [object, number, first, length]: readonly [IrValueId, IrValueId, IrValueId, IrValueId],
    result: IrValueId,
  ) => IrInstr[];
}
/** The {@link Elements} of the receiver of `call` to the built-in `<prototype>.<method>`. */
export type ElementsOf = (b: ObjectStaticBuilders, call: InPlaceCall, method: string) => Elements;

/** Array.prototype's: any array-like. */
export const arrayLikeElements: ElementsOf = (b, call, method) => ({
  receive: (body, result) => arrayLikeReceiver(b, call, method, undefined, body, result),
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

/** (#9725) The methods, and the functions of Atomics, that validate the TypedArray they are given for write access. */
const WRITING_METHODS: ReadonlySet<string> = new Set([
  ...["copyWithin", "fill", "reverse", "sort", "setFromBase64", "setFromHex"],
  ...["add", "and", "compareExchange", "exchange", "or", "store", "sub", "xor"],
]);

/**
 * ValidateTypedArray (§23.2.4.4): {@link requireTypedArray}, then (#8168) the TypeError where it is out of bounds,
 * (#9725) or immutable for a method that writes.
 */
export const validateTypedArray: ReceiverCheck = (b, call, method, whole, result) => {
  const valid: Arm = (r) => [
    ...requireInBounds(b, call.receiver),
    ...requireWriteAccess(b, call.receiver, method),
    ...whole(r),
  ];
  return requireTypedArray(b, call, method, valid, result);
};

/**
 * A TypedArray receiver's elements, for the Array.prototype algorithms: its [[ArrayLength]] is the length. (#8098) map
 * and filter take it with their own visits, which create their result by TypedArraySpeciesCreate (§23.2.4.1).
 */
export const typedArrayElements: ElementsOf = (b, call, method) => ({
  receive: (body, result) => validateTypedArray(b, call, method, body(call.receiver), result),
  length: (object, result) => [arrayLength(object, result)],
  dense: true,
  indexOfNumber: (search, operands, result) => {
    const mode = b.fresh();
    return [
      i32Const(TYPED_ARRAY_SEARCH[search], mode),
      realmCall("js.object.typed-array-search", [...operands, mode], result),
    ];
  },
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

/** (#9725) The TypeError where the buffer `object`, or the one that the view `object` is on, is immutable. */
export function requireMutable(b: ObjectStaticBuilders, object: IrValueId): IrInstr[] {
  if (!b.program.objects.immutableBuffers) return [];
  const immutable = b.fresh();
  return [
    realmCall("js.object.buffer-is-immutable", [object], immutable),
    statementIf(immutable, typeError({ ...b, carrier: CARRIER }, IMMUTABLE_BUFFER_MESSAGE)),
  ];
}

/** (#9725) {@link requireMutable} of the TypedArray `object` for a `method` that writes. */
export const requireWriteAccess = (b: ObjectStaticBuilders, object: IrValueId, method: string): IrInstr[] =>
  WRITING_METHODS.has(method) ? requireMutable(b, object) : [];

/** (#9725) The Boolean of `constant` where the view `object` is on an immutable buffer, else of `mutable`. */
export const whereImmutable =
  (b: ObjectStaticBuilders, object: IrValueId, constant: Arm, mutable: Arm): Arm =>
  (r) => {
    if (!b.program.objects.immutableBuffers) return mutable(r);
    const immutable = b.fresh();
    return [
      realmCall("js.object.buffer-is-immutable", [object], immutable),
      b.branch(immutable, constant, mutable, r, BOOLEAN),
    ];
  };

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

/**
 * HasProperty(`object`, `index`), then where it holds Get(`object`, `index`) and `present` of the value, else
 * `absent`: an Array.prototype algorithm's visit of a possibly absent element.
 */
export function presentElement(
  b: ObjectStaticBuilders,
  object: IrValueId,
  index: IrValueId,
  present: (value: IrValueId) => IrInstr[],
  absent: IrInstr[] = [],
): IrInstr[] {
  const [has, value] = [b.fresh(), b.fresh()];
  return [
    ...hasIndex(b, object, index, has),
    statementIf(has, [...getIndex(b, object, index, value), ...present(value)], absent),
  ];
}

/**
 * (#8096) ArrayCreate(0) into `array`: the list a collecting algorithm fills with {@link createIndex}, or with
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
 * CreateArrayFromList of the arguments of the caller vector `vector` from the index `from` on (all of them by
 * default), into `result`: the list a proxy's trap receives, and (#8383) a rest parameter's value.
 */
export function argumentArray(
  b: ObjectStaticBuilders,
  vector: IrValueId,
  from: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const [count, zero, after, length] = Array.from({ length: 4 }, b.fresh);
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
    ...tail,
    realmCall("js.object.create-array", [from ? length : count], result),
    ...forEachArgument(b, "argument array", vector, start, count, (value, index) => {
      if (!from) return [createIndex(result, index, value)];
      const at = b.fresh();
      return [
        { kind: "binary", op: "f64.sub", lhs: index, rhs: from, result: at, resultType: F64 },
        createIndex(result, at, value),
      ];
    }),
  ];
}

/** `__ir_argument_array(vector, from)`: {@link argumentArray}, an Array, into the call's result. */
export function argumentArrayCall(b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [vector, from] = instr.args as readonly [IrValueId, IrValueId];
  b.kinds.learn(instr.result!, madeObjectKinds(b.program));
  return argumentArray(b, vector, from, instr.result!);
}

/** The define of the element `value` at `index` of `list`. */
export type ElementDefine = (list: IrValueId, index: IrValueId, value: IrValueId) => IrInstr[];

/** {@link createIndex} on an array the algorithm made itself. */
const newArrayElement: ElementDefine = (list, index, value) => [createIndex(list, index, value)];

/** (#9073) {@link createIndexOrThrow} on the answer of ArraySpeciesCreate, which may be a proxy. */
export const speciesElement =
  (b: ObjectStaticBuilders, instr: IrInstr): ElementDefine =>
  (list, index, value) =>
    createIndexOrThrow(b, instr, list, index, value);

/**
 * `define` of `value` at the index `slot` holds, then that slot's successor: the append of a loop that collects into
 * `list` (filter's selection, sort's list of elements).
 */
export function appendAt(
  b: ObjectStaticBuilders,
  slot: number,
  list: IrValueId,
  value: IrValueId,
  define: ElementDefine = newArrayElement,
): IrInstr[] {
  const [at, next] = [b.fresh(), b.fresh()];
  return [readSlot(slot, at), ...define(list, at, value), ...successor(b, at, next), writeSlot(slot, next)];
}

/**
 * What the realm answers at once for the usual `operands`, or `null` before any change, where `ordinary` runs the
 * specified steps: push, pop and (#8512) shift, (#9718) unshift by one element of a dense array without a hole, and
 * (#9968) `Object.values` and `Object.entries`.
 */
export function unlessAnsweredByRealm(
  b: ObjectStaticBuilders,
  attempt:
    | `js.object.try-array-${"push-one" | "pop" | "shift" | "unshift-one"}`
    | `js.object.try-own-${"values" | "entries"}`,
  operands: readonly IrValueId[],
  ordinary: Arm,
): Arm {
  if (forcesMiss()) return ordinary;
  return (result) => {
    const [answer, missed] = [b.fresh(), b.fresh()];
    return [
      realmCall(attempt, operands, answer),
      { kind: "unary", op: "ref.is_null", rand: answer, result: missed, resultType: BOOLEAN },
      b.branch(missed, ordinary, (r) => [carried(answer, r)], result, CARRIER),
    ];
  };
}

/**
 * `steps`, unless the realm did the same at once, then `after`: it answers false before it does anything these steps
 * would not do again in the same order.
 */
export function unlessDoneByRealm(
  b: ObjectStaticBuilders,
  attempt: "js.object.try-copy-own" | "js.object.try-assign-own" | "js.object.try-append-range",
  args: IrValueId[],
  steps: IrInstr[],
  after: IrInstr[] = [],
): IrInstr[] {
  if (forcesMiss()) return steps;
  const done = b.fresh();
  return [realmCall(attempt, args, done), statementIf(done, after, steps)];
}

/** (#10025) The elements of `source` from the index `from` before `to`, and the index of the first one on `target`. */
export interface ElementRange {
  readonly source: IrValueId;
  readonly from: IrValueId;
  readonly to: IrValueId;
  readonly target: IrValueId;
  readonly at: IrValueId;
}

/** (#10025) `steps`, which define `range` on its target one by one, unless the realm appended it at once, then `after`. */
export const unlessAppendedAtOnce = (
  b: ObjectStaticBuilders,
  { target, at, source, from, to }: ElementRange,
  steps: IrInstr[],
  after?: IrInstr[],
): IrInstr[] => unlessDoneByRealm(b, "js.object.try-append-range", [target, at, source, from, to], steps, after);

/**
 * The present elements of `range` defined on its target by {@link speciesElement}, a hole as a hole: slice's and concat's
 * copy. The loop's index has the slot `name`.
 */
export function copyElements(b: ObjectStaticBuilders, instr: IrInstr, name: string, range: ElementRange): IrInstr[] {
  const define = speciesElement(b, instr);
  const steps = indexLoop(b, name, range.from, range.to, (index) =>
    presentElement(b, range.source, index, (value) => {
      const [offset, at] = [b.fresh(), b.fresh()];
      return [difference(index, range.from, offset), sum(range.at, offset, at), ...define(range.target, at, value)];
    }),
  );
  return unlessAppendedAtOnce(b, range, steps);
}

/** Nothing where `ok` holds, else the TypeError `message` (the `true` of Set and DeletePropertyOrThrow). */
function requireSuccess(b: ObjectStaticBuilders, ok: IrValueId, message: string): IrInstr {
  return statementIf(ok, [], typeError({ ...b, carrier: CARRIER }, message));
}

/** The [[Set]] `set` by Array.prototype.<method>, which throws where it answers false. */
const settingOrThrow = (b: ObjectStaticBuilders, method: string, set: Arm): IrInstr[] => {
  const ok = b.fresh();
  return [...set(ok), requireSuccess(b, ok, `Cannot set property in Array.prototype.${method}`)];
};

/** Set(`object`, `index`, `value`, true) by Array.prototype.<method>, of a value read from `object`, which a TypedArray holds as it is
 * (a proxy's own [[Set]] converts). */
export const setOrThrow = (
  b: ObjectStaticBuilders,
  method: string,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] => settingOrThrow(b, method, (ok) => setIndex(b, object, index, value, ok));

/** (#9207) {@link setOrThrow} of a value the program gives `instr`: a TypedArray converts it to an element first. */
export const setGivenOrThrow = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] => {
  const ordinary: Arm = (ok) => setIndex(b, object, index, value, ok);
  return settingOrThrow(b, method, convertingSet(b.memberAccess, instr, object, { index }, value, ordinary));
};

/** DeletePropertyOrThrow(`object`, `index`) by Array.prototype.<method>. */
export function deleteOrThrow(b: ObjectStaticBuilders, method: string, object: IrValueId, index: IrValueId): IrInstr[] {
  const deleted = b.fresh();
  return [
    ...deleteIndex(b, object, index, deleted),
    requireSuccess(b, deleted, `Cannot delete property in Array.prototype.${method}`),
  ];
}

/**
 * Set(`object`, "length", `length`, true) by Array.prototype.<method>, under the "length" key `key`. (#10025) Nothing for
 * a dense array, whose `length` is writable, where it is that number already.
 */
export function setLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  key: IrValueId,
  length: IrValueId,
): IrInstr[] {
  const [boxed, ok, holds] = [b.fresh(), b.fresh(), b.fresh()];
  const set = [
    b.intrinsic(instr, "js.number.box", [length], boxed),
    objectOperation(b, "set", [object, key, boxed, object], ok),
    requireSuccess(b, ok, `Cannot set property in Array.prototype.${method}`),
  ];
  if (forcesMiss()) return set;
  return withDenseLength(b, object, (held) => [booleanOf("f64.eq", held, length, holds), statementIf(holds, [], set)]);
}

/** The length an array iterator's `next` reads of what it iterates on each step (§23.1.5.2.1), into the Number `result`. */
type IteratedLength = (object: IrValueId, result: IrValueId) => IrInstr[];

/** The default iterators, whose `next` walks the indices of what they iterate. */
export type IndexedFamily = "array" | "typedArray";

/** The length of a dense array into the i32 `length`, -1 for any other object, and that as a Number. */
function denseLengthRead(object: IrValueId, length: IrValueId) {
  const asNumber = (result: IrValueId): IrInstr => ({
    kind: "unary",
    op: "f64.convert_i32_s",
    rand: length,
    result,
    resultType: F64,
  });
  return { read: realmCall("js.object.dense-length", [object], length), asNumber };
}

/** (#10025) `then` of the length of the array `object` as a Number, which is -1 where it is not a dense one. */
export function withDenseLength(
  b: ObjectStaticBuilders,
  object: IrValueId,
  then: (length: IrValueId) => IrInstr[],
): IrInstr[] {
  const length = b.fresh();
  const { read, asNumber } = denseLengthRead(object, b.fresh());
  return [read, asNumber(length), ...then(length)];
}

/** (#9968) LengthOfArrayLike(`object`), which a dense array holds as a number: a test instead of a property's search. */
function lengthOfUsualArray(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  if (forcesMiss()) return lengthOfArrayLike(b, instr, object, result).instrs;
  const [dense, zero, isDense] = [b.fresh(), b.fresh(), b.fresh()];
  const { read, asNumber } = denseLengthRead(object, dense);
  return [
    read,
    i32Const(0, zero),
    booleanOf("i32.ge_s", dense, zero, isDense),
    b.branch(
      isDense,
      (r) => [asNumber(r)],
      (r) => lengthOfArrayLike(b, instr, object, r).instrs,
      result,
      F64,
    ),
  ];
}

/**
 * The length `family`'s iterator reads: an Array's LengthOfArrayLike, a TypedArray's own length, (#8168) the TypeError
 * where it is out of bounds.
 */
export const iteratedLength =
  (b: ObjectStaticBuilders, instr: IrInstr, family: IndexedFamily): IteratedLength =>
  (object, result) =>
    family === "array"
      ? lengthOfUsualArray(b, instr, object, result)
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
