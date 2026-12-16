// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) `new` of a TypedArray constructor (§23.2.5.1) on the dynamic-value legalization, beside the buffers'
 * (`dynamic-buffer.ts`): the steps that can run the program's code, in the specification's order (ToIndex of a length,
 * an offset or a view's length, LengthOfArrayLike of a source and Get and ToNumber of each of its elements), then the
 * realm's contracts, which own the slots and their RangeErrors (`realm-typed-array-bodies.ts`). The element type is
 * an i32 the contracts take as a value, so one construction serves a constructor named in the source and one reached
 * through a value ({@link typedArrayElementOf}). An element write converts its value here, where ToNumber may call the
 * program ({@link typedArrayElementWrite}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, TYPED_ARRAY_CONSTRUCTORS, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { branded } from "./dynamic-builtin-methods.js";
import { toIndex, unlessUndefined } from "./dynamic-buffer.js";
import { defaultIteratedArray } from "./dynamic-for-of.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { unmodelledKeyPath } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { I32, i32Const } from "./dynamic-value-chains.js";
import { isOrdinaryObject } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** InitializeTypedArrayFromArrayBuffer (§23.2.5.1.3): a view of `element` on the realm ArrayBuffer `buffer`. */
function fromBuffer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  [buffer, byteOffset, length]: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [offset, view, toEnd] = [b.fresh(), b.fresh(), b.fresh()];
  const window = (count: IrValueId) => realmCall("js.object.typed-array-length", [view, count]);
  return [
    ...toIndex(b, instr, byteOffset, offset),
    realmCall("js.object.create-typed-array-view", [buffer!, offset, element], view),
    ...unlessUndefined(
      b,
      instr,
      length,
      () => {
        const count = b.fresh();
        return [...toIndex(b, instr, length, count), window(count)];
      },
      [numberConst(NaN, toEnd), window(toEnd)],
    ),
    carried(view, result),
  ];
}

/** Each index below the Number `length` of `source` (`each` given its key), in order. */
const eachIndex = (
  b: ObjectStaticBuilders,
  length: IrValueId,
  each: (index: IrValueId, key: IrValueId) => IrInstr[],
): IrInstr[] => {
  const zero = b.fresh();
  return [
    numberConst(0, zero),
    ...indexLoop(b, "typed array source index", zero, length, (index) => {
      const key = b.fresh();
      return [...indexKey(b, index, key), ...each(index, key)];
    }),
  ];
};

/**
 * InitializeTypedArrayFromList / FromArrayLike (§23.2.5.1.4-5) of `source`: a TypedArray of its length, then each
 * element's Get and ToNumber, written in order.
 */
function fromArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  source: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const length = b.fresh();
  return [
    ...lengthOfArrayLike(b, instr, source, length).instrs,
    realmCall("js.object.create-typed-array", [length, element], result),
    ...eachIndex(b, length, (index, key) => {
      const [value, number] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.get", [source, key, source], value),
        ...b.toNumber(instr, value, number),
        realmCall("js.object.typed-array-set", [result, index, number]),
      ];
    }),
  ];
}

/**
 * IterableToList of the Array `array` whose iterator is the default one (§7.4.12), into the fresh Array `result`:
 * every element is read before the first ToNumber, which may change the source.
 */
function listOf(b: ObjectStaticBuilders, instr: IrInstr, array: IrValueId, result: IrValueId): IrInstr[] {
  const length = b.fresh();
  return [
    ...lengthOfArrayLike(b, instr, array, length).instrs,
    realmCall("js.object.create-array", [length], result),
    ...eachIndex(b, length, (_, key) => {
      const [value, ok] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.get", [array, key, array], value),
        realmCall("js.object.set", [result, key, value, result], ok),
      ];
    }),
  ];
}

/**
 * The object `source` (§23.2.5.1 step 6): a realm ArrayBuffer is viewed; an Array with its default iterator is
 * listed, then copied; a TypedArray, or an object without `@@iterator`, is read as an array-like. Another iterable,
 * and an object whose `@@iterator` the realm cannot resolve, are not modelled. A function carries no realm brand
 * (`js.object.has-brand` reads an ordinary object's flags), so it is only ever the array-like or iterable case.
 */
function fromObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
  isFunction: boolean,
): IrInstr[] {
  const source = args[0]!;
  const copy =
    (from: IrValueId): Arm =>
    (r) =>
      fromArrayLike(b, instr, element, from, r);
  const array: Arm = (r) => {
    const [values, list] = [b.fresh(), b.fresh()];
    return [...defaultIteratedArray(b, instr, source, values), ...listOf(b, instr, values, list), ...copy(list)(r)];
  };
  const other: Arm = (r) => {
    const [key, method, absent] = [b.fresh(), b.fresh(), b.fresh()];
    const unresolved = unmodelledKeyPath(b, instr, source, key, false);
    const read: Arm = (s) => [
      realmCall("js.object.get", [source, key, source], method),
      ...b.anyKind(instr, ["undefined"], method, absent),
      b.branch(absent, copy(source), (t) => b.abort(instr, "a TypedArray from an iterable object", t), s, CARRIER),
    ];
    return [
      ...wellKnownSymbol(b, "iterator", key),
      ...unresolved.instrs,
      b.branch(
        unresolved.unmodelled,
        (s) => b.abort(instr, "a TypedArray from an object whose @@iterator the realm does not know", s),
        read,
        r,
        CARRIER,
      ),
    ];
  };
  if (isFunction) return other(result);
  return branded(
    b,
    source,
    REALM_BRAND.arrayBuffer,
    (r) => fromBuffer(b, instr, element, args, r),
    branded(b, source, REALM_BRAND.array, array, branded(b, source, REALM_BRAND.typedArray, copy(source), other)),
  )(result);
}

/**
 * `new` of the TypedArray constructor whose element type is the i32 `element`: without an argument or with a
 * primitive, AllocateTypedArray of ToIndex of it (§23.2.5.1 steps 4 and 7); with an object (a function too),
 * {@link fromObject}.
 */
function typedArrayConstruction(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const first = args[0];
  const ofLength: Arm = (r) => {
    const length = b.fresh();
    return [...toIndex(b, instr, first, length), realmCall("js.object.create-typed-array", [length, element], r)];
  };
  if (first === undefined) return ofLength(result);
  return b.kindChain(
    instr,
    first,
    result,
    (kind, r) =>
      isOrdinaryObject(kind) || kind === "function"
        ? fromObject(b, instr, element, args, r, kind === "function")
        : ofLength(r),
    b.kinds.kindsOf(first),
    CARRIER,
  );
}

/** `new` of the realm's TypedArray constructor `ctor`; its call without `new` is the TypeError. */
export function dynamicTypedArrayConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: TypedArrayConstructor,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  if (instr.kind !== "dyn.construct") return typeErrorAnswer(b, instr, `Constructor ${ctor} requires 'new'`, result);
  const element = b.fresh();
  return [
    i32Const(TYPED_ARRAY_CONSTRUCTORS.indexOf(ctor), element),
    ...typedArrayConstruction(b, instr, element, args, result),
  ];
}

/**
 * `new callee(…)` where `callee` may be a TypedArray constructor passed as a value: one construction for the nine,
 * with the element type {@link typedArrayElementOf} finds, and `otherwise` (the ordinary [[Construct]]) for any other
 * callee.
 */
export function constructTypedArrayThroughValue(
  b: ObjectStaticBuilders,
  instr: IrInstr & {
    readonly callee: IrValueId;
    readonly args: readonly IrValueId[];
    readonly result: IrValueId | null;
  },
  otherwise: Arm,
): IrInstr[] {
  const [element, minusOne, found] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...typedArrayElementOf(b, instr, instr.callee, element),
    i32Const(-1, minusOne),
    { kind: "binary", op: "i32.ne", lhs: element, rhs: minusOne, result: found, resultType: BOOLEAN },
    b.branch(found, (r) => typedArrayConstruction(b, instr, element, instr.args, r), otherwise, instr.result!, CARRIER),
  ];
}

/** The element type of the TypedArray constructor the value `callee` is, -1 for any other value, as an i32. */
function typedArrayElementOf(b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId, result: IrValueId): IrInstr[] {
  return TYPED_ARRAY_CONSTRUCTORS.reduceRight<Arm>(
    (otherwise, name, element) => (r) => {
      const [ctor, same] = [b.fresh(), b.fresh()];
      return [
        ...b.realmIntrinsic(`%${name}%`, ctor),
        b.intrinsic(instr, "js.value.strict_eq", [callee, ctor], same),
        b.branch(same, (s) => [i32Const(element, s)], otherwise, r, I32),
      ];
    },
    (r) => [i32Const(-1, r)],
  )(result);
}

/**
 * (§10.4.5.5, IntegerIndexedElementSet) The [[Set]] of `value` under `key` on `object` into the Boolean `result`: where
 * `object` is a TypedArray and `key` a canonical numeric string (`js.object.typed-array-key` answers an index, -1 for
 * one past the elements), ToNumber of `value` first, then the element write, which ignores an invalid index; else
 * `ordinary`. The realm's `js.object.set` writes a Number to an element itself, so only a value that may be no Number
 * comes here.
 */
export function typedArrayElementWrite(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  [object, key, value]: readonly [IrValueId, IrValueId, IrValueId],
  ordinary: Arm,
  result: IrValueId,
): IrInstr[] {
  const [index, ordinaryKey, element] = [b.fresh(), b.fresh(), b.fresh()];
  const write: Arm = (r) => {
    const number = b.fresh();
    return [
      ...b.toNumber(instr, value, number),
      realmCall("js.object.typed-array-set", [object, index, number]),
      booleanConst(true, r),
    ];
  };
  return [
    realmCall("js.object.typed-array-key", [object, key], index),
    numberConst(-2, ordinaryKey),
    { kind: "binary", op: "f64.gt", lhs: index, rhs: ordinaryKey, result: element, resultType: BOOLEAN },
    b.branch(element, write, ordinary, result, BOOLEAN),
  ];
}
