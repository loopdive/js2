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
import { emptyArray, lengthOfArrayLike, requireInBounds } from "./dynamic-array-like.js";
import { createIndex, type PropertyName } from "./dynamic-index-operations.js";
import { branded, builtinMethodChain, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { toIndex, viewedBufferBrands } from "./dynamic-buffer.js";
import { iteratorMethodOf } from "./dynamic-for-of.js";
import { overIterable, type IterableConsumer, type Search } from "./dynamic-iterated-values.js";
import { ELEMENT_CONSTRUCTORS, requireContentType } from "./dynamic-typed-array-content.js";
import {
  allocated,
  copyElements,
  copyThroughClone,
  fromBuffer,
  realmElementOf,
  setTypedArrayElement,
} from "./dynamic-typed-array-elements.js";
import type { Construct } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  ownAllocation,
  realmCall,
  requiresNew,
  type Allocation,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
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
export const listOf = (b: ObjectStaticBuilders): IterableConsumer => ({
  over: (values) => (result) => [
    ...emptyArray(b, result),
    ...values((value, index) => [createIndex(result, index, value)]),
  ],
});

/** The array-like that {@link listOf} leaves in place of its list, read from the object itself. */
export const itself =
  (object: IrValueId): Arm =>
  (r) => [carried(object, r)];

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
  const what = "a TypedArray";
  const search: Search = (opened, lacking) =>
    iteratorMethodOf(b, instr, source, kind, what, opened, lacking(itself(source)));
  const iterate: Arm = (r) => {
    const items = b.fresh();
    return [
      ...overIterable(b, instr, what, source, search, listOf(b), itself)(items),
      ...fromArrayLike(b, instr, element, items, r),
    ];
  };
  // A function or a proxy has no internal slot of a TypedArray or an ArrayBuffer.
  if (!isOrdinaryObject(kind)) return iterate(result);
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
 * `new` of the TypedArray constructor whose element type is the i32 `element`: without an argument or with a
 * primitive, AllocateTypedArray of ToIndex of it (§23.2.5.1 steps 4 and 7); with an object (a function or a proxy too),
 * {@link fromObject}.
 */
function typedArrayConstruction(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  args: readonly IrValueId[],
  allocate: Allocation,
  result: IrValueId,
): IrInstr[] {
  // GetPrototypeFromConstructor precedes iteration and buffer offset coercion, but follows ToIndex of a primitive length.
  const first = args[0];
  const ofLength: Arm = (r) => {
    const length = b.fresh();
    return [...toIndex(b, instr, first, length), ...allocate(allocated(length)(element))(r)];
  };
  if (first === undefined) return ofLength(result);
  return b.answeringProxies.kindChain(
    instr,
    first,
    result,
    (kind, r) => (IS_OBJECT[kind] ? allocate((s) => fromObject(b, instr, element, args, s, kind))(r) : ofLength(r)),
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
  allocate: Allocation = ownAllocation,
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, ctor, result);
  if (withoutNew) return withoutNew;
  const element = b.fresh();
  return [
    i32Const(ELEMENT_CONSTRUCTORS.indexOf(ctor), element),
    ...typedArrayConstruction(b, instr, element, args, allocate, result),
  ];
}

/**
 * Whether `callee` is a TypedArray constructor: one construction for them all, with the element type
 * `realmElementOf` finds, over the arguments `answer` is given.
 */
export function typedArrayConstructorTest(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  answer: (construct: (args: readonly IrValueId[], allocate: Allocation) => Arm) => Arm,
): BuiltinMethodTest {
  const { instrs, found, element } = realmElementOf(b, instr, callee);
  const construct = (args: readonly IrValueId[], allocate: Allocation) => (r: IrValueId) =>
    typedArrayConstruction(b, instr, element, args, allocate, r);
  return { instrs, cond: found, answer: answer(construct) };
}

/** `new callee(…)` where `callee` may be a TypedArray constructor passed as a value, `otherwise` for any other callee. */
export function constructTypedArrayThroughValue(b: ObjectStaticBuilders, instr: Construct, otherwise: Arm): IrInstr[] {
  const typed = () => typedArrayConstructorTest(b, instr, instr.callee, (make) => make(instr.args, ownAllocation));
  return builtinMethodChain(b, [typed], otherwise, CARRIER)(instr.result!);
}

/**
 * (§10.4.5.5, IntegerIndexedElementSet) The [[Set]] of `value` under `name` on `object` into the Boolean `result`: where
 * `object` is a TypedArray and `name` an index or a canonical numeric string (`js.object.typed-array-key` answers an
 * index, -1 for one past the elements), the conversion of `value` first, then the element write, which ignores an
 * invalid index; else `ordinary`. The realm's `js.object.set` writes a Number to a Number element itself, so where
 * every element is one a value that is a Number is `ordinary`'s.
 */
export function typedArrayElementWrite(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  name: PropertyName,
  value: IrValueId,
  ordinary: Arm,
  result: IrValueId,
): IrInstr[] {
  if (!holdsFamily(b.program, "bigintArray") && b.kinds.kindsOf(value).every((kind) => kind === "number"))
    return ordinary(result);
  const writeAt =
    (index: IrValueId): Arm =>
    (r) => [...setTypedArrayElement(b, instr, object, index, value), booleanConst(true, r)];
  if ("index" in name) {
    const typed = b.fresh();
    return [
      ...b.memberAccess.answeringProxies.splitKinds(
        instr,
        object,
        isOrdinaryObject,
        (r) => b.selectorCall("js.object.has-brand", [object], REALM_BRAND.typedArray, r),
        () => (r) => [booleanConst(false, r)],
        typed,
        BOOLEAN,
      ),
      b.branch(typed, writeAt(name.index), ordinary, result, BOOLEAN),
    ];
  }
  const [index, ordinaryKey, element] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    realmCall("js.object.typed-array-key", [object, name.key], index),
    numberConst(-2, ordinaryKey),
    { kind: "binary", op: "f64.gt", lhs: index, rhs: ordinaryKey, result: element, resultType: BOOLEAN },
    b.branch(element, writeAt(index), ordinary, result, BOOLEAN),
  ];
}
