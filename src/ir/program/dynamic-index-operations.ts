// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8552) The element of an object at an integer index, a Number from 0 to 2^53 - 1 (-0 is 0): the five operations on it
 * (`INDEX_OPERATIONS`), which take the Number and no text key, the same operations on a property that is named by a key
 * or by an index ({@link PropertyName}), and the test of a key known only at run time.
 */
import type { OwnPropertyKey } from "./own-property-guards.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { objectOperation } from "./dynamic-object-operations.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, STRING, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { PAST_THE_END, positions } from "./string-positions.js";

type OperationBuilders = Pick<ChainBuilders, "branch" | "fresh" | "kinds">;

/** ToString(`index`) of an integral Number as a property key, into `key`. */
export function indexKey(b: OperationBuilders, index: IrValueId, key: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [
    { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: text, resultType: STRING },
    carried(text, key),
  ];
}

/**
 * `ordinary` into `result`, or (#8541) `byKey` for a proxy, whose trap takes the element's key. The object is tested where it
 * may be one: a key would take the elements of an ordinary array out of their dense storage.
 */
function operationAt(
  b: OperationBuilders,
  object: IrValueId,
  index: IrValueId,
  ordinary: (result: IrValueId) => IrInstr,
  byKey: (key: IrValueId, result: IrValueId) => IrInstr,
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  if (!b.kinds.kindsOf(object).includes("proxy")) return [ordinary(result)];
  const key = b.fresh();
  const isProxy = b.fresh();
  return [
    realmCall("js.object.is-proxy", [object], isProxy),
    b.branch(
      isProxy,
      (r) => [...indexKey(b, index, key), byKey(key, r)],
      (r) => [ordinary(r)],
      result,
      resultType,
    ),
  ];
}

/** Get(`object`, `index`) into `value`. */
export const getIndex = (b: OperationBuilders, object: IrValueId, index: IrValueId, value: IrValueId): IrInstr[] =>
  operationAt(
    b,
    object,
    index,
    (r) => getBy(object, { index }, object, r),
    (key, r) => objectOperation(b, "get", [object, key, object], r),
    value,
    CARRIER,
  );

/** HasProperty(`object`, `index`) into the Boolean `has`. */
export const hasIndex = (b: OperationBuilders, object: IrValueId, index: IrValueId, has: IrValueId): IrInstr[] =>
  operationAt(
    b,
    object,
    index,
    (r) => hasBy(object, { index }, r),
    (key, r) => objectOperation(b, "has", [object, key], r),
    has,
    BOOLEAN,
  );

/** Set(`object`, `index`, `value`) into the Boolean `ok`. */
export const setIndex = (
  b: OperationBuilders,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
  ok: IrValueId,
): IrInstr[] =>
  operationAt(
    b,
    object,
    index,
    (r) => setBy(object, { index }, value, r),
    (key, r) => objectOperation(b, "set", [object, key, value, object], r),
    ok,
    BOOLEAN,
  );

/** The [[Delete]] of `object` at `index` into the Boolean `deleted`. */
export const deleteIndex = (b: OperationBuilders, object: IrValueId, index: IrValueId, deleted: IrValueId): IrInstr[] =>
  operationAt(
    b,
    object,
    index,
    (r) => deleteBy(object, { index }, r),
    (key, r) => objectOperation(b, "delete", [object, key], r),
    deleted,
    BOOLEAN,
  );

/** CreateDataPropertyOrThrow(`object`, `index`, `value`), no proxy's: the realm's define throws its TypeError. */
export const createIndex = (object: IrValueId, index: IrValueId, value: IrValueId): IrInstr =>
  realmCall("js.object.create-index", [object, index, value]);

/** What names a property of an object that is no proxy: its key, or the integer index it is an element at. */
export type PropertyName = OwnPropertyKey | { readonly index: IrValueId };

/** Get(`object`, `name`) with the `this` value `receiver`, which an element's Get takes to be `object`, into `value`. */
export const getBy = (object: IrValueId, name: PropertyName, receiver: IrValueId, value: IrValueId): IrInstr =>
  "index" in name
    ? realmCall("js.object.get-index", [object, name.index], value)
    : realmCall("js.object.get", [object, name.key, receiver], value);

/** HasProperty(`object`, `name`) into the Boolean `has`. */
export const hasBy = (object: IrValueId, name: PropertyName, has: IrValueId): IrInstr =>
  "index" in name
    ? realmCall("js.object.has-index", [object, name.index], has)
    : realmCall("js.object.has", [object, name.key], has);

/** Set(`object`, `name`, `value`) into the Boolean `ok`. */
export const setBy = (object: IrValueId, name: PropertyName, value: IrValueId, ok: IrValueId): IrInstr =>
  "index" in name
    ? realmCall("js.object.set-index", [object, name.index, value], ok)
    : realmCall("js.object.set", [object, name.key, value, object], ok);

/** The [[Set]] `ordinary`, or that of a TypedArray's element, which converts `value`, where the program holds TypedArrays. */
export const convertingSet = (
  { typedArrayWrite }: Pick<MemberAccessBuilders, "typedArrayWrite">,
  instr: IrInstr,
  object: IrValueId,
  name: PropertyName,
  value: IrValueId,
  ordinary: Arm,
): Arm => (typedArrayWrite ? (ok) => typedArrayWrite(instr, object, name, value, ordinary, ok) : ordinary);

/** The [[Delete]] of `object` at `name` into the Boolean `deleted`. */
export const deleteBy = (object: IrValueId, name: PropertyName, deleted: IrValueId): IrInstr =>
  "index" in name
    ? realmCall("js.object.delete-index", [object, name.index], deleted)
    : realmCall("js.object.delete", [object, name.key], deleted);

/** The integer index the constant key `name` is the text of, written as a Number, if it is one's. */
export function constantIndex(
  b: Pick<MemberAccessBuilders, "fresh">,
  name: string,
): { readonly index: IrValueId; readonly instrs: IrInstr[] } | undefined {
  const position = integerIndexOf(name);
  if (position === undefined) return undefined;
  const index = b.fresh();
  return { index, instrs: [numberConst(position, index)] };
}

export function integerIndexOf(name: string): number | undefined {
  const index = Number(name);
  return Number.isSafeInteger(index) && index >= 0 && String(index) === name ? index : undefined;
}

/** Whether `condition` holds and `object` is an ordinary object: the value and what computes it. */
function andOrdinary(
  b: Pick<MemberAccessBuilders, "fresh">,
  condition: IrValueId,
  object: IrValueId,
): [IrValueId, IrInstr[]] {
  const [ordinary, both] = [b.fresh(), b.fresh()];
  return [
    both,
    [realmCall("js.object.is-ordinary-carrier", [object], ordinary), booleanOf("i32.and", condition, ordinary, both)],
  ];
}

/** `ofNumber` where `value` is a Number, else `other`, which a proxy takes too. */
export const whereNumber = (
  b: Pick<MemberAccessBuilders, "answeringProxies">,
  instr: IrInstr,
  value: IrValueId,
  ofNumber: Arm,
  other: Arm,
  result: IrValueId,
  type: IrType,
): IrInstr[] =>
  b.answeringProxies.splitKinds(
    instr,
    value,
    (kind) => kind === "number",
    ofNumber,
    () => other,
    result,
    type,
  );

/** The Number that `key` is into `number`, or NaN, which is no index. */
export const numberOrNaN = (
  b: Pick<MemberAccessBuilders, "answeringProxies" | "intrinsic">,
  instr: IrInstr,
  key: IrValueId,
  number: IrValueId,
): IrInstr[] =>
  whereNumber(
    b,
    instr,
    key,
    (r) => [b.intrinsic(instr, "js.number.unbox", [key], r)],
    (r) => [numberConst(NaN, r)],
    number,
    F64,
  );

/**
 * The element of a dense array at the Number `index`, and whether the runtime `missed` it. (#10769) An element that is
 * undefined counts as missed too: the caller reads it again in the general way. The test of the index stands here and not in the runtime: a loop can then count it as an integer (`wide-values.ts`, `convert-indexes.ts`, which
 * know the test by its upper bound). A Number that is no index is passed as -1, which is past the end of every array.
 */
export function denseElement(
  b: Pick<MemberAccessBuilders, "anyKind" | "fresh">,
  instr: IrInstr,
  object: IrValueId,
  index: IrValueId,
  { element, missed }: { readonly element: IrValueId; readonly missed: IrValueId },
): IrInstr[] {
  const body: IrInstr[] = [];
  const p = positions(b.fresh, body);
  const at = p.integer(index);
  const place = p.select(p.isIndex(index, at, p.constant(PAST_THE_END)), at, p.constant(-1));
  body.push(
    realmCall("js.object.dense-element", [object, place], element),
    ...b.anyKind(instr, ["undefined"], element, missed),
  );
  return body;
}

/**
 * `element` of the once-evaluated `key` where it holds an integer index, else `other`: a Number that is none (1.5, -1,
 * 2^53) is a key by its text, like any other value. (#8954) With `object`, `element` where that is an ordinary object
 * besides. One branch asks both, so `other` is written once.
 */
export function whereIndex(
  b: Pick<MemberAccessBuilders, "answeringProxies" | "branch" | "fresh" | "intrinsic" | "kindsOf">,
  instr: IrInstr,
  key: IrValueId,
  element: (index: IrValueId) => Arm,
  other: Arm,
  result: IrValueId,
  resultType: IrType,
  object?: IrValueId,
): IrInstr[] {
  if (!b.kindsOf(key).includes("number")) return other(result);
  const [number, magnitude, limit, bounded, whole, isIndex] = Array.from({ length: 6 }, b.fresh);
  const [holds, ofObject] = object === undefined ? [isIndex, []] : andOrdinary(b, isIndex, object);
  // One comparison: |key|, at most 2^53 - 1 and without its fraction, equals the key only where that is an index.
  return [
    ...numberOrNaN(b, instr, key, number),
    { kind: "unary", op: "f64.abs", rand: number, result: magnitude, resultType: F64 },
    numberConst(Number.MAX_SAFE_INTEGER, limit),
    b.intrinsic(instr, "math.min", [magnitude, limit], bounded),
    { kind: "unary", op: "f64.trunc", rand: bounded, result: whole, resultType: F64 },
    booleanOf("f64.eq", whole, number, isIndex),
    ...ofObject,
    b.branch(holds, element(number), other, result, resultType),
  ];
}
