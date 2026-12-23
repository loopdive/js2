// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) `new` of a TypedArray constructor (§23.2.5.1) on the dynamic-value legalization, beside the buffers'
 * (`dynamic-buffer.ts`): the steps that can run the program's code, in the specification's order (ToIndex of a length,
 * an offset or a view's length, LengthOfArrayLike of a source and Get and ToNumber of each of its elements), then the
 * realm's contracts, which own the slots and their RangeErrors (`realm-typed-array-bodies.ts`). The element type is
 * an i32 the contracts take as a value, so one construction serves a constructor named in the source and one reached
 * through a value (`realmElementOf`). An element write converts its value here, where ToNumber may call the
 * program ({@link typedArrayElementWrite}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, type BigIntArrayConstructor, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { indexKey, lengthOfArrayLike, requireInBounds } from "./dynamic-array-like.js";
import { branded } from "./dynamic-builtin-methods.js";
import { toIndex, viewedBufferBrands } from "./dynamic-buffer.js";
import { iteratorMethodOf, type ValueLoop } from "./dynamic-for-of.js";
import { ELEMENT_CONSTRUCTORS, requireContentType } from "./dynamic-typed-array-content.js";
import {
  allocated,
  copyElements,
  copyThroughClone,
  fromBuffer,
  realmElementOf,
  setTypedArrayElement,
} from "./dynamic-typed-array-elements.js";
import { getPrototype, whereConstructor, type Construct } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, realmCall, requiresNew, typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst } from "./dynamic-value-types.js";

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
    ...allocated(length)(element)(result),
    numberConst(0, zero),
    ...copyElements(b, instr, "typed array source index", source, [zero, length], result, zero),
  ];
}

/**
 * IterableToList (§7.4.15) of the values `values` yields, into the fresh Array `result`: every value is listed before
 * the first ToNumber, which may change the source.
 */
export function listOf(b: ObjectStaticBuilders, values: ValueLoop, result: IrValueId): IrInstr[] {
  const zero = b.fresh();
  return [
    numberConst(0, zero),
    realmCall("js.object.create-array", [zero], result),
    ...values((value, index) => {
      const [key, ok] = [b.fresh(), b.fresh()];
      return [...indexKey(b, index, key), realmCall("js.object.set", [result, key, value, result], ok)];
    }),
  ];
}

/**
 * The object `source` (§23.2.5.1 step 6): a realm buffer is viewed; an object with a default iterator the realm
 * runs, or (#8097) a program's iterator, is listed, then copied; an object without `@@iterator` is read as an
 * array-like (`iteratorMethodOf`, whose aborts name any other).
 */
function fromObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
  kind: CarrierKind,
): IrInstr[] {
  const source = args[0]!;
  const copy =
    (from: IrValueId): Arm =>
    (r) =>
      fromArrayLike(b, instr, element, from, r);
  const listed =
    (values: ValueLoop): Arm =>
    (r) => {
      const list = b.fresh();
      return [...listOf(b, values, list), ...copy(list)(r)];
    };
  const iterate = iteratorMethodOf(b, instr, source, kind, "a TypedArray", listed, copy(source));
  if (kind === "function") return iterate(result);
  // InitializeTypedArrayFromTypedArray uses internal slots even when the
  // source shadows length or @@iterator. Equal element types copy raw bytes.
  const typed: Arm = (r) => {
    const [count, zero] = [b.fresh(), b.fresh()];
    return [
      ...requireInBounds(b, source),
      ...requireContentType(b, source, element),
      realmCall("js.object.typed-array-count", [source], count),
      ...allocated(count)(element)(r),
      numberConst(0, zero),
      ...copyThroughClone(b, instr, "constructor copy", source, [zero, count], r, zero),
    ];
  };
  const other = branded(b, source, REALM_BRAND.typedArray, typed, iterate);
  const viewed: Arm = (r) => fromBuffer(b, instr, element, args, r);
  return branded(b, source, viewedBufferBrands(b.program), viewed, other)(result);
}

/**
 * `build`'s new TypedArray, linked to `newTarget`'s prototype: GetPrototypeFromConstructor precedes iteration and
 * buffer offset coercion, but follows ToIndex for a primitive length. The result cannot escape before its link is
 * installed. A primitive prototype keeps the intrinsic default.
 */
const linkedToNewTarget =
  (b: ObjectStaticBuilders, instr: IrInstr, newTarget: IrValueId, build: Arm): Arm =>
  (result) => {
    const [proto, array] = [b.fresh(), b.fresh()];
    const link = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
      if (isOrdinaryObject(kind)) return [realmCall("js.object.set-prototype-link", [array, proto]), carried(array, r)];
      return IS_OBJECT[kind] ? b.abort(instr, "exotic TypedArray prototype", r) : [carried(array, r)];
    };
    return [
      ...getPrototype(b.functionOperations, newTarget, proto),
      ...build(array),
      ...b.kindChain(instr, proto, result, link, b.functionOperations.admitted, CARRIER),
    ];
  };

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
  newTarget?: IrValueId,
): IrInstr[] {
  const create = (build: Arm): Arm => (newTarget === undefined ? build : linkedToNewTarget(b, instr, newTarget, build));
  const first = args[0];
  const ofLength: Arm = (r) => {
    const length = b.fresh();
    return [...toIndex(b, instr, first, length), ...create(allocated(length)(element))(r)];
  };
  if (first === undefined) return ofLength(result);
  return b.kindChain(
    instr,
    first,
    result,
    (kind, r) =>
      isOrdinaryObject(kind) || kind === "function"
        ? create((s) => fromObject(b, instr, element, args, s, kind))(r)
        : ofLength(r),
    b.kinds.kindsOf(first),
    CARRIER,
  );
}

/** `new` of the realm's TypedArray constructor `ctor`; its call without `new` is the TypeError. */
export function dynamicTypedArrayConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: TypedArrayConstructor | BigIntArrayConstructor,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, ctor, result);
  if (withoutNew) return withoutNew;
  const element = b.fresh();
  return [
    i32Const(ELEMENT_CONSTRUCTORS.indexOf(ctor), element),
    ...typedArrayConstruction(b, instr, element, args, result),
  ];
}

/**
 * `new callee(…)` where `callee` may be a TypedArray constructor passed as a value: one construction for them all,
 * with the element type `realmElementOf` finds, and `otherwise` (the ordinary [[Construct]]) for any other
 * callee.
 */
export function constructTypedArrayThroughValue(b: ObjectStaticBuilders, instr: Construct, otherwise: Arm): IrInstr[] {
  return throughTypedArray(
    b,
    instr,
    instr.callee,
    (element) => (r) => typedArrayConstruction(b, instr, element, instr.args, r),
    otherwise,
  )(instr.result!);
}

function throughTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  typed: (element: IrValueId) => Arm,
  otherwise: Arm,
): Arm {
  const realm = realmElementOf(b, instr, callee);
  return (r) => [...realm.instrs, b.branch(realm.found, typed(realm.element), otherwise, r, CARRIER)];
}

/** §28.1.2. A matching intrinsic is already a constructor. Check an explicit
 * newTarget before any access to the caller-provided argument list. */
export function withTypedArrayTarget(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  newTarget: IrValueId | undefined,
  withList: (then: (list: IrValueId) => Arm) => Arm,
  otherwise: Arm,
): Arm {
  if (!holdsFamily(b.program, "typedArray")) return otherwise;
  const typed = (element: IrValueId) => {
    const construct = withList((vector) => reflectTypedArray(b, instr, element, vector, newTarget ?? target));
    return newTarget === undefined
      ? construct
      : whereConstructor(b.functionOperations, instr, newTarget, construct, (s) =>
          typeErrorAnswer(b, instr, "Value is not a constructor", s),
        );
  };
  return throughTypedArray(b, instr, target, typed, otherwise);
}

/** The vector has already been materialized in full. Missing arguments read as undefined. */
function reflectTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  vector: IrValueId,
  newTarget: IrValueId,
): Arm {
  const args = [0, 1, 2].map((i) => argumentOf(b, vector, i));
  return (r) => [
    ...args.flatMap((a) => a.instrs),
    ...typedArrayConstruction(
      b,
      instr,
      element,
      args.map((a) => a.value),
      r,
      newTarget,
    ),
  ];
}

/**
 * (§10.4.5.5, IntegerIndexedElementSet) The [[Set]] of `value` under `key` on `object` into the Boolean `result`: where
 * `object` is a TypedArray and `key` a canonical numeric string (`js.object.typed-array-key` answers an index, -1 for
 * one past the elements), the conversion of `value` first, then the element write, which ignores an invalid index;
 * else `ordinary`. The realm's `js.object.set` writes a Number to a Number element itself, so where every element is
 * one a value that is a Number is `ordinary`'s.
 */
export function typedArrayElementWrite(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  [object, key, value]: readonly [IrValueId, IrValueId, IrValueId],
  ordinary: Arm,
  result: IrValueId,
): IrInstr[] {
  if (!holdsFamily(b.program, "bigintArray") && b.kinds.kindsOf(value).every((kind) => kind === "number"))
    return ordinary(result);
  const [index, ordinaryKey, element] = [b.fresh(), b.fresh(), b.fresh()];
  const write: Arm = (r) => [...setTypedArrayElement(b, instr, object, index, value), booleanConst(true, r)];
  return [
    realmCall("js.object.typed-array-key", [object, key], index),
    numberConst(-2, ordinaryKey),
    { kind: "binary", op: "f64.gt", lhs: index, rhs: ordinaryKey, result: element, resultType: BOOLEAN },
    b.branch(element, write, ordinary, result, BOOLEAN),
  ];
}
