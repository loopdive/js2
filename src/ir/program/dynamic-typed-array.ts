// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) `new` of a TypedArray constructor (§23.2.5.1) on the dynamic-value legalization, beside the buffers'
 * (`dynamic-buffer.ts`): the steps that can run the program's code, in the specification's order (ToIndex of a length,
 * an offset or a view's length, LengthOfArrayLike of a source and Get and ToNumber of each of its elements), then the
 * realm's contracts, which own the slots and their RangeErrors (`realm-typed-array-bodies.ts`). The element type is
 * an i32 the contracts take as a value, so one construction serves a constructor named in the source and one reached
 * through a value ({@link typedArrayElementOf}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, TYPED_ARRAY_CONSTRUCTORS, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { toIndex } from "./dynamic-buffer.js";
import { defaultIteratedArray } from "./dynamic-for-of.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { I32, i32Const } from "./dynamic-value-chains.js";
import { isOrdinaryObject } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** An absent or `undefined` `value` is `absent`, any other `present`, into the carrier or f64 `result`. */
function unlessUndefined(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  absent: Arm,
  present: Arm,
  result: IrValueId,
  type = CARRIER,
): IrInstr[] {
  if (value === undefined) return absent(result);
  if (!b.kinds.kindsOf(value).includes("undefined")) return present(result);
  const test = b.fresh();
  return [...b.anyKind(instr, ["undefined"], value, test), b.branch(test, absent, present, result, type)];
}

/** InitializeTypedArrayFromArrayBuffer (§23.2.5.1.3): a view of `element` on the realm ArrayBuffer `buffer`. */
function fromBuffer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  [buffer, byteOffset, length]: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [offset, view, count] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...toIndex(b, instr, byteOffset, offset),
    realmCall("js.object.create-typed-array-view", [buffer!, offset, element], view),
    ...unlessUndefined(
      b,
      instr,
      length,
      (r) => [numberConst(NaN, r)],
      (r) => toIndex(b, instr, length, r),
      count,
      F64,
    ),
    realmCall("js.object.typed-array-length", [view, count]),
    carried(view, result),
  ];
}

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
  const [length, zero] = [b.fresh(), b.fresh()];
  return [
    ...lengthOfArrayLike(b, instr, source, length).instrs,
    realmCall("js.object.create-typed-array", [length, element], result),
    numberConst(0, zero),
    ...indexLoop(b, "typed array source index", zero, length, (index) => {
      const [key, value, number] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...indexKey(b, index, key),
        realmCall("js.object.get", [source, key, source], value),
        ...b.toNumber(instr, value, number),
        realmCall("js.object.typed-array-set", [result, index, number]),
      ];
    }),
  ];
}

/**
 * The object `source` (§23.2.5.1 step 6): a realm ArrayBuffer is viewed; an Array with its default iterator, a
 * TypedArray, or an object without `@@iterator` is read as an array-like. Another iterable is not modelled.
 */
function fromObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const source = args[0]!;
  const branded =
    (brand: number, then: Arm, otherwise: Arm): Arm =>
    (r) => {
      const test = b.fresh();
      return [
        ...b.selectorCall("js.object.has-brand", [source], brand, test),
        b.branch(test, then, otherwise, r, CARRIER),
      ];
    };
  const copy =
    (from: IrValueId): Arm =>
    (r) =>
      fromArrayLike(b, instr, element, from, r);
  const array: Arm = (r) => {
    const values = b.fresh();
    return [...defaultIteratedArray(b, instr, source, values), ...copy(values)(r)];
  };
  const other: Arm = (r) => {
    const [key, method, absent] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...wellKnownSymbol(b, "iterator", key),
      realmCall("js.object.get", [source, key, source], method),
      ...b.anyKind(instr, ["undefined"], method, absent),
      b.branch(absent, copy(source), (s) => b.abort(instr, "a TypedArray from an iterable object", s), r, CARRIER),
    ];
  };
  return branded(
    REALM_BRAND.arrayBuffer,
    (r) => fromBuffer(b, instr, element, args, r),
    branded(REALM_BRAND.array, array, branded(REALM_BRAND.typedArray, copy(source), other)),
  )(result);
}

/**
 * `new` of the TypedArray constructor whose element type is the i32 `element`: without an argument or with a
 * primitive, AllocateTypedArray of ToIndex of it (§23.2.5.1 steps 4 and 7); with an object, {@link fromObject}.
 */
export function typedArrayConstruction(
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
    (kind, r) => (isOrdinaryObject(kind) ? fromObject(b, instr, element, args, r) : ofLength(r)),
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
